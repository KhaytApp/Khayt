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

    @Test("a cap is written exactly: the currency's places, and more only when the figure needs them")
    func exactPlaces() {
        #expect(CurrencyDigits.exactPlaces(10.345, minor: 3) == 3)
        #expect(CurrencyDigits.exactPlaces(211.6, minor: 0) == 1)
        #expect(CurrencyDigits.exactPlaces(212, minor: 0) == 0)
        #expect(CurrencyDigits.exactPlaces(149.935, minor: 2) == 3)
        #expect(CurrencyDigits.exactPlaces(100, minor: 2) == 2)
        #expect(PaymentSheet.fieldPlaces(cap: 211.6, currency: "JPY") == 1)
        #expect(PaymentSheet.fieldPlaces(cap: 149.935, currency: "SAR") == 3)
        #expect(PaymentSheet.fieldPlaces(cap: nil, currency: "SAR") == 2)
        #expect(PaymentSheet.exactly(211.6, "JPY").contains("211.6"))
        #expect(PaymentSheet.exactly(149.935, "SAR").contains("149.935"))
    }

    @Test("one tap on a yen job owing 211.6 fills 211.6, the box holds it, and Save records it")
    func yenPaidInFull() async throws {
        let engine = try KhaytEngine()
        var o: [String: JSONValue] = ["id": .string("J1"), "price": .number(211.6), "paidAmount": .number(0),
                                      "paidGross": .bool(true), "status": .string("completed"),
                                      "date": .string("2026-12-01"), "currency": .string("JPY")]
        let settings: [String: JSONValue] = ["currency": .string("SAR")]
        let due = try await engine.cashDue(order: .object(o), settings: settings)
        let cap = try #require(due.cap)
        let full = try #require(PaymentSheet.paidInFull(due: due, recorded: 0, currency: "JPY"))
        #expect(full == 211.6)
        // What the box shows at its places is read back as the same figure.
        let places = PaymentSheet.fieldPlaces(cap: cap, currency: "JPY")
        let shown = String(format: "%.\(places)f", full)
        #expect(shown == "211.6")
        #expect(!PaymentSheet.isOver(typed: Double(shown)!, cap: cap, voided: false))
        let done = try await engine.recordPayment(order: .object(o), amount: Double(shown)!, method: "cash",
                                                  paidAt: "2026-12-08", today: "2026-12-08", settings: settings,
                                                  refuseOverCap: true)
        #expect(done.refused == nil)
        // A refusal above it names 211.6, never 212.
        o["paidAmount"] = .number(0)
        let over = try await engine.recordPayment(order: .object(o), amount: 300, method: "cash",
                                                  paidAt: "2026-12-08", today: "2026-12-08", settings: settings,
                                                  refuseOverCap: true)
        let words = Words()
        await words.load("en", engine: engine)
        do {
            try Shop.throwIfRefused(over, words: words, settings: settings)
            Issue.record("not refused")
        } catch let refusal as Shop.MoveRefused {
            #expect(refusal.sentence.contains("211.6"), Comment(rawValue: refusal.sentence))
            #expect(!refusal.sentence.contains("212"), Comment(rawValue: refusal.sentence))
        }
    }

    @Test("the sheet's cap and the rule's agree on a customer's KWD job with a carry onto it")
    func sheetCapMatchesTheRule() async throws {
        let engine = try KhaytEngine()
        let settings: [String: JSONValue] = ["currency": .string("SAR")]
        let clients: [JSONValue] = [.object(["id": .string("C1"), "name": .string("Sara"), "currency": .string("KWD")])]
        let donor: JSONValue = .object([
            "id": .string("V1"), "price": .number(500), "paidAmount": .number(500), "paidGross": .bool(true),
            "status": .string("completed"), "date": .string("2026-11-20"), "clientId": .string("C1"),
            "voidedAt": .string("2026-11-25T10:00:00Z"), "paidAtVoid": .number(500)])
        let job: JSONValue = .object([
            "id": .string("J1"), "price": .number(1000.345), "paidAmount": .number(0), "paidGross": .bool(true),
            "status": .string("completed"), "date": .string("2026-12-01"), "clientId": .string("C1")])
        let k = try await engine.carryAfterVoidForTests(donor: donor, job: job, amount: 200, settings: settings)
        let book = [k.job, k.donor]
        let sheet = try await engine.cashDue(order: k.job, settings: settings, orders: book, clients: clients)
        let rule = try await engine.recordPayment(order: k.job, amount: 5000, method: "cash", paidAt: "2026-12-08",
                                                  today: "2026-12-08", settings: settings, orders: book,
                                                  refuseOverCap: true, clients: clients)
        #expect(rule.refused == "over_owed")
        let cap = try #require(sheet.cap)
        #expect(abs(cap - (rule.cap ?? -1)) < 0.0005, "sheet \(cap) vs rule \(String(describing: rule.cap))")
        // And the sheet's own "paid in full" is one the rule accepts.
        let full = try #require(PaymentSheet.paidInFull(due: sheet, recorded: 0, currency: "KWD"))
        let ok = try await engine.recordPayment(order: k.job, amount: full, method: "cash", paidAt: "2026-12-08",
                                                today: "2026-12-08", settings: settings, orders: book,
                                                refuseOverCap: true, clients: clients)
        #expect(ok.refused == nil, "paid in full \(full) refused as \(ok.refused ?? "")")
    }
}
