import Foundation
import Testing
@testable import KhaytCore

/// A payment on a voided invoice, through the shared rule (#2960): typed in by
/// a person it is refused and nothing changes; money a provider already took
/// (`received`, the Mac's pay-later watcher) is recorded and the job flagged
/// `paidAfterVoid`, never dropped.
struct PaidAfterVoidTests {
    static func voided() -> JSONValue {
        .object(["id": .string("J1"), "status": .string("completed"), "price": .number(100),
                 "paidAmount": .number(0), "voidedAt": .string("2026-12-01T10:00:00.000Z")])
    }

    @Test("typed in: refused, nothing written")
    func typedInIsRefused() async throws {
        let engine = try KhaytEngine()
        let done = try await engine.recordPayment(order: Self.voided(), amount: 100, method: "cash",
                                            paidAt: "2026-12-03", today: "2026-12-03")
        #expect(done.refused == "voided")
        #expect(done.refusedKey == "inv.already_voided")
        #expect(done.paidAfterVoid != true)
    }

    @Test("already received: recorded and flagged, never refused")
    func receivedIsRecordedAndFlagged() async throws {
        let engine = try KhaytEngine()
        let done = try await engine.recordPayment(order: Self.voided(), amount: 100, method: "tabby",
                                            paidAt: "2026-12-03", today: "2026-12-03", received: true)
        #expect(done.refused == nil, "money already taken was refused")
        #expect(done.paidAfterVoid == true)
        guard case .object(let o) = done.order, case .object(let flag)? = o["paidAfterVoid"] else {
            Issue.record("the job was not flagged"); return
        }
        #expect(flag["amount"] == .number(100))
        #expect(o["paidAmount"] == .number(100))
    }

    @Test("a portal payment on a voided job is recorded and flagged, and the flag reaches the Mac")
    func portalOnVoidedJob() async throws {
        let engine = try KhaytEngine()
        // As `lib/portal-owner.js` reads a portal response: the link's token,
        // and the provider's payment on it.
        let items: JSONValue = .array([.object([
            "token": .string("tok"),
            "payment": .object(["status": .string("paid"), "amount": .number(100), "ref": .string("pay_1"),
                                "at": .string("2026-12-03T08:00:00.000Z")]),
        ])])
        let done = try await engine.portalRecordPayment(items: items, pubToken: "tok", order: Self.voided(),
                                                        today: "2026-12-03", settings: [:], clients: [])
        #expect(done.outcome == "recorded", Comment(rawValue: "outcome \(done.outcome)"))
        #expect(done.paidAfterVoid == true, "the Mac would never say the job needs a refund")
        guard case .object(let o) = done.order else { Issue.record("no order"); return }
        #expect(o["paidAfterVoid"] != nil)
    }

    // MARK: - Refund, and what is owed back (Figma 220:151)

    static func flagged(_ amount: Double, refunded: Double? = nil, currency: String? = nil) -> JSONValue {
        var flag: [String: JSONValue] = ["amount": .number(amount), "at": .string("2026-12-02")]
        if let refunded { flag["refunded"] = .number(refunded) }
        var o: [String: JSONValue] = ["id": .string("J1"), "status": .string("completed"), "price": .number(700),
                                      "paidAmount": .number(1000), "voidedAt": .string("2026-12-01"),
                                      "paidAfterVoid": .object(flag)]
        if let currency { o["currency"] = .string(currency) }
        return .object(o)
    }

    @Test("a recorded refund takes owed back down; the voided invoice is untouched")
    func refundRecorded() async throws {
        let engine = try KhaytEngine()
        let done = try await engine.recordRefundAfterVoid(order: Self.flagged(300), amount: 100,
                                                          at: "2026-12-04", method: "transfer", orders: [Self.flagged(300)])
        #expect(done.refused == nil)
        guard case .object(let o) = done.order, case .object(let flag)? = o["paidAfterVoid"],
              case .array(let refunds)? = flag["refunds"] else { Issue.record("no refund on the job"); return }
        #expect(flag["refunded"] == .number(100))
        #expect(refunds.count == 1)
        #expect(o["voidedAt"] == .string("2026-12-01"), "the voided invoice was touched")
        #expect(o["paidAmount"] == .number(1000), "a recorded refund moved what was paid")
    }

    @Test("more than is owed back, or nothing owed back: refused, nothing changed")
    func refundRefused() async throws {
        let engine = try KhaytEngine()
        // 1000 paid, 300 of it after the void (an older record: no paidAtVoid,
        // so 700 before), 200 refunded: 800 owed back (Turki, Dec 4).
        let over = try await engine.recordRefundAfterVoid(order: Self.flagged(300, refunded: 200), amount: 900,
                                                          at: "2026-12-04", method: "cash", orders: [])
        #expect(over.refused == "bad_amount")
        #expect(over.owed == 800)
        let none = try await engine.recordRefundAfterVoid(order: Self.voided(), amount: 10,
                                                          at: "2026-12-04", method: "cash", orders: [])
        #expect(none.refused == "nothing_owed_back")
        let zero = try await engine.recordRefundAfterVoid(order: Self.flagged(300), amount: 0,
                                                          at: "2026-12-04", method: "cash", orders: [])
        #expect(zero.refused == "bad_amount")
    }

    @Test("what is owed back, summed in the shop's currency, refunds taken off, the rest skipped")
    func owedBackTotal() async throws {
        let engine = try KhaytEngine()
        let settings: [String: JSONValue] = ["currency": .string("SAR")]
        let rows: [JSONValue] = [Self.flagged(300), Self.flagged(300, refunded: 100), Self.voided()]
        // Each flagged job owes back all 1000 it took (700 before the void +
        // 300 after); 100 refunded off the second; the unpaid void owes none.
        #expect(try await engine.owedBackInBase(orders: rows, settings: settings, clients: []) == 1900)
        #expect(try await engine.owedBackInBase(orders: [], settings: settings, clients: []) == 0)
    }

    /// Turki, Dec 4: money paid BEFORE a void is owed back too — with no
    /// paid-after-void record on the job at all.
    @Test("a job paid only before its void owes it back, and the Owing total counts it")
    func paidOnlyBeforeTheVoid() async throws {
        let engine = try KhaytEngine()
        let settings: [String: JSONValue] = ["currency": .string("SAR")]
        let job: JSONValue = .object(["id": .string("B"), "status": .string("completed"), "price": .number(500),
                                      "currency": .string("SAR"), "paidAmount": .number(300),
                                      "voidedAt": .string("2026-12-01")])
        let facts = try await engine.carryFacts([job], settings: settings, clients: [])
        #expect(facts["B"]?.owedBack == 300)
        #expect(facts["B"]?.paidBeforeVoid == 300)
        #expect(try await engine.owedBackInBase(orders: [job], settings: settings, clients: []) == 300)
        // Never voided: nothing owed back, and no fact at all.
        guard case .object(var live) = job else { return }
        live["voidedAt"] = nil
        #expect(try await engine.carryFacts([.object(live)], settings: settings, clients: [])["B"] == nil)
    }

    /// A job saved in a customer's currency is counted at the rate it was
    /// converted at (`fxRate`), as the desktop's Owing row counts it.
    @Test("a EUR job owing 100 back at its saved 4.1 adds 410 riyals")
    func owedBackMultiCurrency() async throws {
        let engine = try KhaytEngine()
        let settings: [String: JSONValue] = ["currency": .string("SAR")]
        guard case .object(var eur) = Self.flagged(100, currency: "EUR") else { return }
        eur["fxRate"] = .number(4.1)
        let total = try await engine.owedBackInBase(orders: [.object(eur), Self.flagged(300)],
                                                    settings: settings, clients: [])
        // EUR: 1000 back (900 before + 100 after) at 4.1 = 4100; SAR: 1000.
        #expect(total == 5100, "\(total)")
    }

    /// "New invoice" copies the job for the same customer and parts — and
    /// none of its money: no paid amount, no receipts, no refunds.
    @Test("the new invoice's seed carries no money from the voided job")
    func reinvoiceCarriesNoMoney() async throws {
        let engine = try KhaytEngine()
        guard case .object(var row) = Self.flagged(300, refunded: 100) else { return }
        row["project"] = .string("Desk organiser")
        row["paidAt"] = .string("2026-11-20")
        row["paymentMethod"] = .string("tabby")
        row["carriedFrom"] = .object(["jobId": .string("V0"), "amount": .number(50), "id": .string("c0")])
        let input = try await engine.duplicateJobInput(.object(row))
        #expect(input["project"] == .string("Desk organiser"))
        for money in ["paidAmount", "paidAfterVoid", "paidAt", "paymentMethod", "voidedAt", "receipts", "refunds", "carriedFrom"] {
            #expect(input[money] == nil || input[money] == .null || input[money] == .number(0),
                    Comment(rawValue: "\(money) carried onto the new invoice: \(String(describing: input[money]))"))
        }
    }
}
