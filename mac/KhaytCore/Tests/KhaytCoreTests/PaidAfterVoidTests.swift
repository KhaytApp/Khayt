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
}
