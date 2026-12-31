import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// What Tabby or Tamara says was captured is what the job is paid, all the way from the provider's
/// answer to the money on the job. A part captured or refunded payment was booked in full, in a
/// riyal shop too.
struct PaymentCapturedTests {
    typealias Row = [String: JSONValue]

    /// A 100 SAR job with one open link asking for all of it.
    static func job(_ provider: String, _ id: String) -> JSONValue {
        .object(["id": .string("J"), "price": .number(100), "paidAmount": .number(0), "paidGross": .bool(true),
                 "status": .string("completed"), "date": .string("2026-12-01"),
                 "bnplLinks": .array([.object(["provider": .string(provider), "id": .string(id), "amount": .number(100),
                                               "currency": .string("SAR"), "askedAmount": .number(100),
                                               "jobCurrency": .string("SAR"), "rate": .number(1), "state": .string("open"),
                                               "createdAt": .string("2026-12-24T09:00:00.000Z")])])])
    }

    static let cases: [(name: String, provider: String, answer: String, outcome: String, paid: Double, held: String?)] = [
        ("Tabby: 40 of 100 captured, then closed", "tabby",
         #"{"status":"CLOSED","amount":"100.00","currency":"SAR","captures":[{"amount":"40.00"}],"refunds":[]}"#, "paid", 40, nil),
        ("Tabby: 100 captured, 30 refunded", "tabby",
         #"{"status":"CLOSED","amount":"100.00","currency":"SAR","captures":[{"amount":"100.00"}],"refunds":[{"amount":"30.00"}]}"#,
         "paid", 70, nil),
        ("Tabby: captures not listed", "tabby",
         #"{"status":"CLOSED","amount":"100.00","currency":"SAR"}"#, "paid", 0, "amount"),
        ("Tabby: closed with nothing captured", "tabby",
         #"{"status":"CLOSED","amount":"100.00","currency":"SAR","captures":[]}"#, "closed", 0, nil),
        ("Tabby: all of it", "tabby",
         #"{"status":"CLOSED","amount":"100.00","currency":"SAR","captures":[{"amount":"100.00"}]}"#, "paid", 100, nil),
        ("Tamara: authorised, 20 cancelled", "tamara",
         #"{"status":"authorised","total_amount":{"amount":100,"currency":"SAR"},"canceled_amount":{"amount":20,"currency":"SAR"}}"#,
         "paid", 80, nil),
        ("Tamara: a part refunded", "tamara",
         #"{"status":"partially_refunded","total_amount":{"amount":100,"currency":"SAR"},"captured_amount":{"amount":100,"currency":"SAR"}}"#,
         "paid", 0, "amount"),
    ]

    @Test("the provider's answer decides what is booked on the job, or that it is held")
    func answerToMoney() async throws {
        let engine = try KhaytEngine()
        for c in Self.cases {
            let id = c.provider == "tabby" ? "pay-12345678" : "ord-12345678"
            let url = c.provider == "tabby" ? "https://api.tabby.sa/api/v2/payments/pay-12345678"
                : "https://api.tamara.co/merchants/orders/ord-12345678"
            let fake = BnplTests.Fake(["GET \(url)": (200, c.answer)])
            let result = try await BnplClient.run("check", args: .object([
                "provider": .string(c.provider), "id": .string(id), "currency": .string("SAR")]),
                key: "k", engine: engine, fetch: fake.fetch)
            let order = Self.job(c.provider, id)
            let done = try await engine.bnplApplyCheck(
                order: order, provider: c.provider, id: id, result: result, today: "2026-12-24",
                at: "2026-12-24T10:00:00.000Z", settings: ["currency": .string("SAR")], orders: [order])
            #expect(done.outcome == c.outcome, "\(c.name): \(done.outcome)")
            #expect(done.heldFor == c.held, "\(c.name): held \(done.heldFor ?? "no")")
            guard case .object(let after) = done.order else { Issue.record("\(c.name): shape"); continue }
            #expect(after["paidAmount"] == .number(c.paid), "\(c.name): \(String(describing: after["paidAmount"]))")
        }
    }

    @Test("every answer of the shared vectors reads the same in Swift, a null amount included")
    func vectors() async throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/payment-captured-vectors.json")
        let root = PaymentCurrencyVectorTests.object(try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)))
        let all = PaymentCurrencyVectorTests.rows(root?["cases"])
        #expect(all.count >= 21)
        let engine = try KhaytEngine()
        for c in all {
            let name = JSSemantics.text(c["name"])
            let replies = PaymentCurrencyVectorTests.rows(c["replies"]).map { r in
                BnplReply(ok: r["ok"] == .bool(true), status: Int(Shop.plainNumber(r["status"]) ?? 0), data: r["data"] ?? .null)
            }
            let step = try await engine.bnplPlan(flow: "check", args: try #require(c["args"]), replies: replies)
            let want = try JSONDecoder().decode(BnplResult.self, from: JSONEncoder().encode(try #require(c["result"])))
            #expect(step.result == want, "\(name)")
            // What the job is told: the same, with a null still a null.
            #expect(step.result?.json == c["result"], "\(name): \(String(describing: step.result?.json))")
        }
    }
}
