import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// #3098's independent money review, items 1–3, each through the Mac's own
/// code and bridges.
@MainActor
@Suite struct OverpaidReviewFixesTests {

    @Test("1 · Paid in full on a dinar job is the cap to the fils, and the sheet is not over it")
    func dinarPaidInFull() async throws {
        let engine = try KhaytEngine()
        let job: JSONValue = .object(["id": .string("K"), "status": .string("completed"), "price": .number(10.125),
                                      "paidAmount": .number(0), "currency": .string("KWD")])
        let due = try await engine.cashDue(order: job, settings: ["currency": .string("SAR")], orders: [job])
        let cap = try #require(due.cap)
        #expect(abs(cap - 10.125) < 0.00001, "the lib's manualCap keeps the fils")
        let full = try #require(PaymentSheet.paidInFull(due: due, recorded: 0, currency: "KWD"))
        #expect(abs(full - 10.125) < 0.00001, "the button offers \(full), the cap is \(cap)")
        #expect(!PaymentSheet.isOver(typed: full, cap: cap, voided: false), "pressing Paid in full left Save off")
        // Already paid in full: the button is off.
        #expect(PaymentSheet.paidInFull(due: due, recorded: 10.125, currency: "KWD") == nil)
        // A yen job has no minor unit.
        #expect(CurrencyDigits.round(1000.4, "JPY") == 1000 && CurrencyDigits.minor("jpy") == 0)
    }

    @Test("2 · on a USD shop a refund cannot exceed what is owed back once some was carried")
    func usdRefundNetsTheCarry() async throws {
        let engine = try KhaytEngine()
        let settings: [String: JSONValue] = ["currency": .string("USD")]
        // A settled job in the shop's currency (no `currency` of its own), and another one.
        var a: JSONValue = .object(["id": .string("A"), "status": .string("completed"), "price": .number(1150),
                                    "paidAmount": .number(1150), "paymentStatus": .string("paid"), "paidGross": .bool(true),
                                    "paidAt": .string("2026-10-01"), "date": .string("2026-11-01"), "trackingToken": .string("tok")])
        var b: JSONValue = .object(["id": .string("B"), "status": .string("completed"), "price": .number(200),
                                    "paidAmount": .number(0), "paymentStatus": .string("unpaid"), "paidGross": .bool(true),
                                    "date": .string("2026-11-01"), "trackingToken": .string("tokB")])
        // 300 more arrives through the portal, and a person says it is another payment: all owed back.
        let items: JSONValue = .array([.object(["token": .string("tok"), "payment": .object([
            "status": .string("paid"), "amount": .string("300"), "ref": .string("moyasar:usd1"), "at": .number(1793700000000)])])])
        let paid = try await engine.portalRecordPayment(items: items, pubToken: "tok", order: a, today: "2026-11-03",
                                                        settings: settings, clients: [], another: true,
                                                        orders: [a, b], overpaidWrites: true)
        #expect(paid.outcome == "overpaid" && abs((paid.overpaid ?? 0) - 300) < 0.0005, "\(paid.outcome)")
        a = paid.order
        // 200 of it carried onto B.
        let carry = try await engine.carryAfterVoid(from: a, to: b, id: "c-B", amount: 200, at: "2026-11-11",
                                                    orders: [a, b], settings: settings, clients: [])
        #expect(carry.refused == nil, "\(carry.refused ?? "")")
        b = carry.order
        // 100 is owed back now; a refund of 300 must be refused, and one of 100 accepted.
        let tooMuch = try await engine.recordRefundAfterVoid(order: a, amount: 300, at: "2026-11-12", method: "",
                                                             orders: [a, b], settings: settings, clients: [])
        #expect(tooMuch.refused == "bad_amount", "a 300 refund on 100 owed back was \(tooMuch.refused ?? "accepted")")
        #expect(abs((tooMuch.owed ?? -1) - 100) < 0.0005)
        let right = try await engine.recordRefundAfterVoid(order: a, amount: 100, at: "2026-11-12", method: "",
                                                           orders: [a, b], settings: settings, clients: [])
        #expect(right.refused == nil)
    }

    @Test("2 · the refund and the portal undo pass the shop's settings and customers, as the desktop does")
    func refundAndUndoCarryTheContext() throws {
        let dir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp")
        let refund = try String(contentsOf: dir.appending(path: "Shop+PaidAfterVoid.swift"), encoding: .utf8)
        #expect(refund.contains("orders: Self.rows(root, \"printLog\"), settings: Self.settings(root),\n                clients: Self.rows(root, \"clients\"))"))
        let portal = try String(contentsOf: dir.appending(path: "PortalOwner.swift"), encoding: .utf8)
        #expect(portal.contains("clients: Self.rows(root, \"clients\"))"))
    }

    @Test("3 · two mismatches under one tok: key are two rows, each dismissed on its own")
    func mismatchesAreTheirOwnRows() throws {
        let n = { (amount: Double) -> JSONValue in
            .object(["key": .string("tok:tok"), "outcome": .string("currency_mismatch"), "amount": .number(amount),
                     "paidIn": .string("USD"), "currency": .string("SAR"), "day": .string("2026-11-03")])
        }
        let job: JSONValue = .object(["id": .string("A"), "status": .string("completed"), "portalPayments": .array([n(50), n(70)])])
        let waiting = PortalMismatches.unresolved(job)
        #expect(waiting.count == 2 && Set(waiting).count == 2, "the rows' ids are the whole payment")
        let after = PortalMismatches.dismiss(job, key: "tok:tok", amount: 70, paidIn: "USD", now: "2026-11-04T00:00:00.000Z")
        #expect(after.ok && PortalMismatches.unresolved(after.order).map(\.amount) == [50], "the 70 went, the 50 waits")
        let inspector = try String(contentsOf: URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp/OrderInspector.swift"), encoding: .utf8)
        #expect(inspector.contains("ForEach(job.mismatches, id: \\.self)"))
    }
}
