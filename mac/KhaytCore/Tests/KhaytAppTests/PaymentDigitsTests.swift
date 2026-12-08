import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// A dinar job's payment at its own three digits (#3142 / #3145 reviews): the
/// refusal names the cap as 10.345, the one-tap "paid in full" fills exactly
/// what is owed and never lands above the cap, and a job with no currency of
/// its own is worked in its customer's (the Mac now hands the rule the clients).
@MainActor
struct PaymentDigitsTests {

    static func job(currency: String?, clientId: String? = nil) -> JSONValue {
        var o: [String: JSONValue] = ["id": .string("J1"), "price": .number(10.345), "paidAmount": .number(0),
                                      "paidGross": .bool(true), "status": .string("completed"),
                                      "date": .string("2026-12-01")]
        if let currency { o["currency"] = .string(currency) }
        if let clientId { o["clientId"] = .string(clientId) }
        return .object(o)
    }

    @Test("a typed 11 on a KWD job owing 10.345 is refused, and the cap is said as 10.345")
    func capAtTheJobsDigits() async throws {
        let engine = try KhaytEngine()
        let words = Words()
        await words.load("en", engine: engine)
        let settings: [String: JSONValue] = ["currency": .string("SAR")]
        let done = try await engine.recordPayment(order: Self.job(currency: "KWD"), amount: 11, method: "cash",
                                                  paidAt: "2026-12-08", today: "2026-12-08", settings: settings,
                                                  refuseOverCap: true)
        #expect(done.refused == "over_owed")
        #expect(done.currency == "KWD")
        do {
            try Shop.throwIfRefused(done, words: words, settings: settings)
            Issue.record("not refused")
        } catch let refusal as Shop.MoveRefused {
            #expect(refusal.sentence.contains("10.345"), Comment(rawValue: refusal.sentence))
            #expect(!refusal.sentence.contains("10.35 ") && !refusal.sentence.contains("10.35\u{00A0}"),
                    Comment(rawValue: refusal.sentence))
        }
    }

    @Test("a job with no currency of its own is worked in its customer's: KWD, so 10.345")
    func customersCurrency() async throws {
        let engine = try KhaytEngine()
        let words = Words()
        await words.load("en", engine: engine)
        let settings: [String: JSONValue] = ["currency": .string("SAR")]
        let clients: [JSONValue] = [.object(["id": .string("C1"), "name": .string("Sara"), "currency": .string("KWD")])]
        let done = try await engine.recordPayment(order: Self.job(currency: nil, clientId: "C1"), amount: 11,
                                                  method: "cash", paidAt: "2026-12-08", today: "2026-12-08",
                                                  settings: settings, refuseOverCap: true, clients: clients)
        #expect(done.refused == "over_owed")
        #expect(done.currency == "KWD", "the customer's, as lib orderCurrency reads it")
        do {
            try Shop.throwIfRefused(done, words: words, settings: settings)
            Issue.record("not refused")
        } catch let refusal as Shop.MoveRefused {
            #expect(refusal.sentence.contains("10.345"), Comment(rawValue: refusal.sentence))
        }
        // Without the clients (as before), the shop's currency.
        let before = try await engine.recordPayment(order: Self.job(currency: nil, clientId: "C1"), amount: 11,
                                                    method: "cash", paidAt: "2026-12-08", today: "2026-12-08",
                                                    settings: settings, refuseOverCap: true)
        #expect(before.currency == "SAR")
    }

    @Test("one tap 'paid in full' on a KWD job owing 10.345 fills 10.345: within the cap, Save on")
    func paidInFullNeverAboveTheCap() async throws {
        let engine = try KhaytEngine()
        let due = try await engine.cashDue(order: Self.job(currency: "KWD"), settings: ["currency": .string("SAR")])
        let full = try #require(PaymentSheet.paidInFull(due: due, recorded: 0, currency: "KWD"))
        #expect(full == 10.345)
        let cap = try #require(due.cap)
        #expect(full <= cap + 0.0005)
        #expect(!PaymentSheet.isOver(typed: full, cap: cap, voided: false), "Save stays on")
        // And the rule records it, not refuses it.
        let done = try await engine.recordPayment(order: Self.job(currency: "KWD"), amount: full, method: "cash",
                                                  paidAt: "2026-12-08", today: "2026-12-08",
                                                  settings: ["currency": .string("SAR")], refuseOverCap: true)
        #expect(done.refused == nil)
    }
}
