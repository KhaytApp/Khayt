import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// Owed-back money a pay-later payment leaves on a job (`order.overpaid`,
/// #3141) crosses between the Mac and the desktop unchanged, both ways
/// (Dev Hub Dec 8): the Mac's write, stamped and saved as the file holds it,
/// then merged into the desktop's book by the shared sync rule
/// (lib/cloud-inbox.js), reads back the same; and the desktop's write
/// (lib/bnpl-confirm.js, the desktop's own code) merged into the Mac's book is
/// what the Mac's job page and Needs attention read, and survives a Mac edit
/// of another field byte for byte.
struct BnplSyncRoundTripTests {
    static let paid = BnplResult(ok: true, state: "paid", remoteStatus: "CLOSED")
    static let settings: [String: JSONValue] = ["currency": .string("SAR")]

    /// A job cut to 1000 whose Tabby link was made for 1150: 150 owed back.
    static func job(rev: Double, paid: Double = 0, link: Double = 1150) -> [String: JSONValue] {
        ["id": .string("J1"), "rev": .number(rev), "project": .string("Lamp"), "price": .number(1000),
         "paidAmount": .number(paid), "paidGross": .bool(true), "status": .string("completed"),
         "date": .string("2026-12-01"),
         "bnplLinks": .array([.object(["provider": .string("tabby"), "id": .string("pay_tabby_1"),
                                       "amount": .number(link), "currency": .string("SAR"),
                                       "state": .string("open")])])]
    }

    /// One side's write, as the file holds it: stamped (StoreWriter) and
    /// through bytes and back.
    static func written(_ before: [String: JSONValue], _ order: JSONValue) throws -> [String: JSONValue] {
        var after: [String: JSONValue] = ["printLog": .array([order])]
        StoreWriter.stampChanged(before: before, after: &after)
        let bytes = try JSONEncoder().encode(JSONValue.object(after))
        guard case .object(let back) = try JSONDecoder().decode(JSONValue.self, from: bytes) else { return [:] }
        return back
    }

    static func row(_ root: [String: JSONValue]) -> [String: JSONValue] {
        guard case .array(let rows)? = root["printLog"], case .object(let o)? = rows.first else { return [:] }
        return o
    }

    @Test("Mac → desktop: the Mac's owed-back money merges into the desktop's book unchanged")
    func macToDesktop() async throws {
        let engine = try KhaytEngine()
        let before: [String: JSONValue] = ["printLog": .array([.object(Self.job(rev: 3))])]
        let checked = try await engine.bnplApplyCheck(
            order: .object(Self.job(rev: 3)), provider: "tabby", id: "pay_tabby_1", result: Self.paid,
            today: "2026-12-08", at: "2026-12-08T10:00:00Z", settings: Self.settings,
            orders: [.object(Self.job(rev: 3))], overpaidWrites: Shop.bnplOverpaidWrites)
        #expect(checked.recorded?.overpaid == 150)
        let mac = try Self.written(before, checked.order)
        let macRow = Self.row(mac)
        let overpaid = try #require(macRow["overpaid"], "the Mac wrote no order.overpaid")

        // The desktop still holds the job as it was; the Mac's copy arrives.
        let merged = try await engine.mergeFromCloud(local: before, server: mac)
        let desk = Self.row(merged.store)
        #expect(desk["overpaid"] == overpaid)
        #expect(desk["paidAmount"] == .number(1000))
        #expect(desk == macRow)
        // And the desktop's own reading of it (lib owedBackOf): 150.
        let owed = try await engine.owedBackForTests(.object(desk), orders: [.object(desk)], settings: Self.settings)
        #expect(abs(owed - 150) < 0.0005)
    }

    @Test("desktop → Mac: the desktop's owed-back money is what the Mac reads, and a Mac edit keeps it")
    func desktopToMac() async throws {
        let engine = try KhaytEngine()
        let macBook: [String: JSONValue] = ["printLog": .array([.object(Self.job(rev: 3))])]
        // The desktop's write: lib/bnpl-confirm.js recordPaid, its own code.
        let desktopOrder = try await engine.desktopRecordPaidForTests(.object(Self.job(rev: 3)), settings: Self.settings)
        let desk = try Self.written(macBook, desktopOrder)
        let deskRow = Self.row(desk)
        let overpaid = try #require(deskRow["overpaid"], "the desktop wrote no order.overpaid")

        let merged = try await engine.mergeFromCloud(local: macBook, server: desk)
        let mac = Self.row(merged.store)
        #expect(mac["overpaid"] == overpaid)

        // What the Mac's job page and Owing read (carryFacts): 150 owed back.
        let facts = try await engine.carryFacts([.object(mac)], settings: Self.settings, clients: [])
        #expect(abs((facts["J1"]?.owedBack ?? 0) - 150) < 0.0005)
        #expect(abs((facts["J1"]?.overpaidIn ?? 0) - 150) < 0.0005)
        #expect(Shop.holdsAfterVoidMoney(.object(mac)))

        // A Mac edit of something else: overpaid is carried byte for byte.
        var edited = mac
        edited["notes"] = .string("Wrapped")
        let after = try Self.written(merged.store, .object(edited))
        #expect(Self.row(after)["overpaid"] == overpaid)
        #expect(Self.row(after)["rev"] != mac["rev"])
    }

    @Test("a held link written on the desktop shows on the Mac, and either side's answer sticks")
    func heldLinkBothWays() async throws {
        let engine = try KhaytEngine()
        // Already paid in full by hand: the desktop holds the Tabby 1000.
        let start = Self.job(rev: 5, paid: 1000, link: 1000)
        let held = try await engine.desktopRecordPaidForTests(.object(start), settings: Self.settings)
        let desk = try Self.written(["printLog": .array([.object(start)])], held)
        let merged = try await engine.mergeFromCloud(local: ["printLog": .array([.object(start)])], server: desk)
        let mac = Self.row(merged.store)

        let order = try JSONDecoder().decode(Order.self, from: JSONEncoder().encode(JSONValue.object(mac)))
        #expect(order.heldBnpl.map(\.id) == ["pay_tabby_1"])
        #expect(order.heldBnpl.first?.amount == 1000)

        // The Mac says "It was the same payment"; the desktop's own rule reads it settled.
        let dismissed = try #require(BnplHeld.dismiss(.object(mac), linkId: "pay_tabby_1", now: "2026-12-09T10:00:00Z"))
        let back = try Self.written(merged.store, dismissed)
        let again = try await engine.mergeFromCloud(local: desk, server: back)
        #expect(try await engine.desktopUnappliedForTests(.object(Self.row(again.store))) == 0)
        #expect(Self.row(again.store)["paidAmount"] == .number(1000))
    }
}

extension KhaytEngine {
    /// Test-only: the desktop's write, `renderer/bnpl-watch.js` as it runs
    /// there (settle, then lib recordPaid with overpaidWrites: true).
    func desktopRecordPaidForTests(_ order: JSONValue, settings: [String: JSONValue]) throws -> JSONValue {
        try runtime.call2("""
            (function (o, s) {
              var live = o.bnplLinks[0];
              KhaytBnplConfirm.settle(live, 'paid', 'CLOSED', '2026-12-08T09:00:00Z');
              KhaytBnplConfirm.recordPaid(o, live, '2026-12-08', { settings: s, orders: [o], overpaidWrites: true });
              return o;
            })(ARG0, ARG1)
            """, [order, .object(settings)], as: JSONValue.self)
    }

    /// Test-only: how many links the desktop's rule still holds on the job.
    func desktopUnappliedForTests(_ order: JSONValue) throws -> Int {
        Int(try runtime.call2("KhaytBnplConfirm.unappliedLinks(ARG0).length", [order], as: Double.self))
    }
}
