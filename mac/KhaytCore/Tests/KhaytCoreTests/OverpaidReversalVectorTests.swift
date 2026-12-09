import Foundation
import Testing
@testable import KhaytCore

/// Kept money corrected on the Mac is a dated reversal, never a removal (#3171, #3108 phase 1).
///
/// Every story in test/fixtures/overpaid-reversal-vectors.json starts from the
/// same job — SAR, price 1000, saved at 1150 with keep-the-rest on 2026-11-05
/// (paid 1000, 150 owed back) — and corrects it on 2026-12-08. The correction
/// is made here through the Mac's OWN calls (`engine.recordPayment` for the
/// take-back and the shrink, `engine.clearPayment` with the day for Clear
/// payment), and what they write must be the vector's `overpaid` exactly: the
/// receipt kept with `amount` lowered and `gross`, the reversal dated. Then the
/// Mac's cash flow (`engine.cashFlow`, its host row and `CashFlow.report`) must
/// place November and December as lib/cash-flow.js does: November never moves.
struct OverpaidReversalVectorTests {
    static func fixture() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/overpaid-reversal-vectors.json")
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)) else { return [:] }
        return root
    }
    static let settings: [String: JSONValue] = ["currency": .string("SAR")]

    /// The job every story starts from: 1150 saved on a 1000 job, 150 kept.
    static func saved() -> [String: JSONValue] {
        ["id": .string("J"), "price": .number(1000), "status": .string("completed"), "date": .string("2026-11-05"),
         "paidGross": .bool(true), "paidAmount": .number(1000), "paidAt": .string("2026-11-05"),
         "paymentStatus": .string("paid"),
         "overpaid": .object(["receipts": .array([.object([
             "key": .string("manual:s1:1150"), "at": .string("2026-11-05"), "amount": .number(150),
             "method": .string("cash"), "total": .number(1150)])]), "refunds": .array([])])]
    }

    static func stories(_ root: [String: JSONValue]) -> [[String: JSONValue]] {
        guard case .array(let list)? = root["stories"] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    /// What the vector's `cashFlow` says, as (month, collected, paidOut).
    static func months(_ v: JSONValue?) -> [String] {
        guard case .array(let rows)? = v else { return [] }
        return rows.compactMap {
            guard case .object(let m) = $0 else { return nil }
            return "\(JSSemantics.text(m["month"])) \(JSSemantics.number(m["collected"])) \(JSSemantics.number(m["paidOut"]))"
        }
    }

    func macCashFlow(_ engine: KhaytEngine, _ job: JSONValue) async throws -> [String] {
        let flow = try await engine.cashFlow(orders: [job], expenses: [], endMonth: "2026-12", months: 2,
                                       settings: Self.settings, clients: [])
        return flow.rows.map { "\($0.month) \($0.collected) \($0.paidOut)" }
    }

    /// ONLY CLEAR PAYMENT IS MADE HERE. The take-back and the shrink are the
    /// Record payment sheet's, and the shared rule makes them only with
    /// `ctx.overpaidWrites`, which the Mac's sheet does not pass yet: it keeps
    /// no money above the bill until its keep-excess port (#90; the rule's
    /// "without overpaid money, exactly the rule before keep-excess"). This
    /// test pins that too, so the day the sheet is ported it fails here and is
    /// moved to the vector's shape as Clear payment is. The sheet already hands
    /// the rule `today`, so its reversals will be dated the same way.
    @Test("the Mac's Clear payment writes the vector's overpaid exactly; its sheet leaves kept money alone until its port")
    func macWritesTheShape() async throws {
        let root = try Self.fixture()
        let stories = Self.stories(root)
        #expect(stories.count >= 4)
        let engine = try KhaytEngine()
        guard let cleared = stories.first(where: { JSSemantics.text($0["name"]).hasPrefix("cleared") }) else {
            Issue.record("no cleared story"); return
        }
        let job = Self.saved()
        let out = try await engine.clearPayment(order: .object(job), orders: [.object(job)], today: "2026-12-08")
        #expect(out.refused == nil)
        guard case .object(let written) = out.order else { Issue.record("no order"); return }
        #expect(written["overpaid"] == cleared["overpaid"], "the receipt kept at 0 with gross 150, the reversal dated 2026-12-08")
        #expect(JSSemantics.number(written["paidAmount"]) == JSSemantics.number(cleared["paidAfter"]))
        #expect(try await macCashFlow(engine, out.order) == Self.months(cleared["cashFlow"]), "November never moves")

        // The sheet, as the Mac calls it today: kept money untouched, never removed.
        for (label, price, amount, paidAt) in [("lowered to 1000", 1000.0, 1000.0, "2026-11-05"),
                                               ("1150 after a raise to 1100", 1100.0, 1150.0, "2026-12-08")] {
            var j = Self.saved()
            j["price"] = .number(price)
            let o = try await engine.recordPayment(order: .object(j), amount: amount, method: "cash", paidAt: paidAt,
                                                   today: "2026-12-08", settings: Self.settings, orders: [.object(j)])
            guard case .object(let w) = o.order else { Issue.record(Comment(rawValue: label)); continue }
            #expect(w["overpaid"] == j["overpaid"], Comment(rawValue: "\(label): the sheet does not touch kept money before its port"))
        }
    }

    @Test("every story's book, and the legacy one, reads month by month as lib/cash-flow.js reads it")
    func cashFlowOfEveryStory() async throws {
        let root = try Self.fixture()
        let engine = try KhaytEngine()
        for s in Self.stories(root) {
            let name = JSSemantics.text(s["name"])
            var job = Self.saved()
            job["overpaid"] = s["overpaid"]
            job["paidAmount"] = s["paidAfter"]
            if name.hasPrefix("shrunk") { job["price"] = .number(1100); job["paidAt"] = .string("2026-12-08") }
            // The job these months were read from (#3181): its payment log and paid day, as lib left them.
            if let log = s["paymentLog"], log != .null { job["paymentLog"] = log }
            if let at = s["paidAt"] { job["paidAt"] = at == .null ? nil : at }
            #expect(try await macCashFlow(engine, .object(job)) == Self.months(s["cashFlow"]), Comment(rawValue: name))
            // What is still kept reads as before, through the Mac's own reader.
            let kept = CashFlow.overpaidReceipts(job).reduce(0) { $0 + JSSemantics.number($1["amount"]) }
            #expect(abs(kept - JSSemantics.number(s["owedBack"])) < 0.0005, Comment(rawValue: "\(name): still kept"))
            // One reversal per key, as the lib counts them.
            guard case .array(let want)? = s["reversals"] else { continue }
            #expect(CashFlow.overpaidReversals(job).count == want.count, Comment(rawValue: "\(name): reversals"))
        }
        guard case .object(let legacy)? = root["legacy"] else { Issue.record("no legacy story"); return }
        var old = Self.saved()
        old["overpaid"] = legacy["overpaid"] ?? .null
        #expect(try await macCashFlow(engine, .object(old)) == Self.months(legacy["cashFlow"]), "an older book reads as it always did")
    }

    @Test("a receipt with no gross and no reversals reads exactly as before")
    func oldReceiptsUnchanged() {
        let job = Self.saved()
        #expect(CashFlow.overpaidReceiptsGross(job).map { JSSemantics.number($0["amount"]) } == [150])
        #expect(CashFlow.overpaidReversals(job).isEmpty)
    }
}
