import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// Every pay-later story in test/fixtures/price-cut-paid-vectors.json
/// (`via: "bnpl"`, #3141) through the Mac's own path: `bnplApplyCheck` (the
/// check and lib/bnpl-confirm.js recordPaid in one crossing), then the shop's
/// action on a held link: Apply (`bnplApplyHeld`) or "It was the same
/// payment" (`BnplHeld.dismiss`, native). With the flag each story states
/// (the Mac passes overpaidWrites: true, Dev Hub Dec 8).
struct BnplVectorTests {
    static func num(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }

    static func stories() throws -> [[String: JSONValue]] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/price-cut-paid-vectors.json")
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let rows)? = root["vectors"] else { return [] }
        return rows.compactMap { if case .object(let o) = $0, o["via"] == .string("bnpl") { return o }; return nil }
    }

    @Test("all the bnpl stories: what goes on the job, what is owed back, what is held, once")
    func everyStory() async throws {
        let engine = try KhaytEngine()
        let all = try Self.stories()
        #expect(all.count >= 17)
        let paid = BnplResult(ok: true, state: "paid", remoteStatus: "CLOSED")
        for v in all {
            let name = JSSemantics.text(v["name"])
            let currency = JSSemantics.text(v["currency"]).isEmpty ? "SAR" : JSSemantics.text(v["currency"])
            let typed = Self.num(v["typed"]) ?? 0
            let flag = v["overpaidWrites"] != .bool(false)
            var job: [String: JSONValue] = ["id": .string("J1"), "paidGross": .bool(true),
                                            "status": .string("completed"), "date": .string("2026-12-01")]
            if case .object(let given)? = v["job"] { job.merge(given) { _, b in b } }
            job["bnplLinks"] = .array([.object(["provider": .string("tabby"), "id": .string("pay_tabby_1"),
                                                "amount": .number(typed), "currency": .string(currency),
                                                "state": .string("open")])])
            let settings: [String: JSONValue] = ["currency": .string(currency)]
            func others(_ o: [String: JSONValue]) -> JSONValue { var c = o; c["bnplLinks"] = nil; return .object(c) }
            let before = others(job)

            let checked = try await engine.bnplApplyCheck(
                order: .object(job), provider: "tabby", id: "pay_tabby_1", result: paid,
                today: "2026-12-08", at: "2026-12-08T10:00:00Z", settings: settings, orders: [.object(job)],
                overpaidWrites: flag)
            #expect(checked.outcome == "paid", Comment(rawValue: "\(name): \(checked.outcome)"))
            var order = checked.order
            let held = checked.recorded?.unapplied == true
            if v["unchangedJob"] == .bool(true), case .object(let o) = order {
                #expect(others(o) == before, Comment(rawValue: "\(name): the job changed"))
            }

            if v["twice"] == .bool(true) {
                let again = try await engine.bnplApplyCheck(
                    order: order, provider: "tabby", id: "pay_tabby_1", result: paid,
                    today: "2026-12-08", at: "2026-12-08T10:05:00Z", settings: settings, orders: [order],
                    overpaidWrites: flag)
                #expect(again.order == order, Comment(rawValue: "\(name): a second confirmation changed the job"))
            }

            if case .string(let action)? = v["action"] {
                #expect(held, Comment(rawValue: "\(name): the link was not held"))
                guard case .object(var o) = order else { continue }
                if case .object(let after)? = v["after"] { o.merge(after) { _, b in b } }
                order = .object(o)
                let recordBefore = (o["paidAt"], o["paymentMethod"])
                func act(_ on: JSONValue) async throws -> (JSONValue, Bool) {
                    if action == "apply" {
                        let r = try await engine.bnplApplyHeld(order: on, linkId: "pay_tabby_1", today: "2026-12-09",
                                                               settings: settings, orders: [on], overpaidWrites: true)
                        return (r.order, r.outcome == "repeat")
                    }
                    if let d = BnplHeld.dismiss(on, linkId: "pay_tabby_1", now: "2026-12-09T10:00:00Z") { return (d, false) }
                    return (on, true)
                }
                order = try await act(order).0
                if v["keepsRecord"] == .bool(true), case .object(let a) = order {
                    #expect(a["paidAt"] == recordBefore.0 && a["paymentMethod"] == recordBefore.1,
                            Comment(rawValue: "\(name): the job's payment record was rewritten"))
                }
                #expect(BnplHeld.links(order).isEmpty, Comment(rawValue: "\(name): still held after \(action)"))
                if v["actionTwice"] == .bool(true) {
                    let (twice, repeated) = try await act(order)
                    #expect(repeated && twice == order, Comment(rawValue: "\(name): the second \(action) changed the job"))
                }
            } else {
                #expect(held == (v["unapplied"] == .bool(true)), Comment(rawValue: "\(name): held \(held)"))
            }

            let paidAfter = Self.num(Shop.asObject(order)?["paidAmount"]) ?? 0
            #expect(abs(paidAfter - (Self.num(v["paidAfter"]) ?? -1)) < 0.0005, Comment(rawValue: "\(name): paid \(paidAfter)"))
            let owed = try await engine.owedBackForTests(order, orders: [order], settings: settings)
            #expect(abs(owed - (Self.num(v["owedBack"]) ?? -1)) < 0.0005, Comment(rawValue: "\(name): owed back \(owed)"))
        }
    }
}

extension KhaytEngine {
    /// Test-only: lib/order-payment.js `owedBackOf`, what the job owes back.
    func owedBackForTests(_ order: JSONValue, orders: [JSONValue], settings: [String: JSONValue]) throws -> Double {
        try runtime.call2("KhaytOrderPayment.owedBackOf(ARG0, ARG1, { settings: ARG2, orders: ARG1 })",
                          [order, .array(orders), .object(settings)], as: Double.self)
    }
}
