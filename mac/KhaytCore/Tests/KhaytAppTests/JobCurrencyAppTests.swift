import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A price kept in the shop's currency, on a job for a customer kept in another.
@MainActor
struct JobCurrencyAppTests {
    static let clients: [JSONValue] = [.object(["id": .string("US"), "currency": .string("USD")]),
                                       .object(["id": .string("KW"), "currency": .string("KWD")])]
    static func money(_ client: String?, usd: Double = 3.75) -> JobCurrency {
        JobCurrency.of(clientId: client, settings: ["currency": .string("SAR"),
                                                    "exchangeRates": .object(["USD": .number(usd)])], clients: clients)
    }

    @Test("changing the customer converts the product's own figure again, never the converted one")
    func customerChanged() {
        var fill = NewJobSheet.ProductPriceFill(own: 50)
        #expect(fill.fill(over: "", in: Self.money(nil)) == 50)
        #expect(fill.fill(over: "50", in: Self.money("US")) == 13.33)
        #expect(fill.shown == "13.33")
        // A new rate, then a currency with none, then nobody.
        #expect(fill.fill(over: "13.33", in: Self.money("US", usd: 4)) == 12.5)
        #expect(fill.fill(over: "12.5", in: Self.money("KW")) == 50)
        #expect(fill.fill(over: "50", in: Self.money(nil)) == 50)
    }

    @Test("a price somebody typed, or cleared, is left alone")
    func typedStays() {
        var fill = NewJobSheet.ProductPriceFill(own: 50)
        _ = fill.fill(over: "", in: Self.money(nil))
        #expect(fill.fill(over: "45", in: Self.money("US")) == nil)
        #expect(fill.fill(over: "", in: Self.money("US")) == nil)
        var none = NewJobSheet.ProductPriceFill()
        #expect(none.fill(over: "", in: Self.money("US")) == nil)
    }

    /// The order's total became the customer's money: 50 SAR, a 50 USD job.
    @Test("a paid web order from a customer kept in dollars stays in the shop's currency",
          arguments: [true, false])
    func webOrder(hasRate: Bool) async throws {
        let engine = try KhaytEngine()
        let scratch = try WebStoreOrdersTests.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        var root = try scratch.read()
        guard case .array(var clients)? = root["clients"], case .object(var nora)? = clients.first else {
            Issue.record("shape"); return
        }
        nora["currency"] = .string("USD")
        clients[0] = .object(nora)
        root["clients"] = .array(clients)
        var settings = Shop.settings(root)
        settings["exchangeRates"] = .object(hasRate ? ["USD": .number(3.75)] : [:])
        root["settings"] = .object(settings)
        try JSONEncoder().encode(root).write(to: scratch.url)

        var input = WebStoreOrdersTests.input
        input["priceOverride"] = .number(50)
        _ = try await WebStoreOrdersTests.put(WebStoreOrdersTests.payload(), intakeId: "1", input: input,
                                              into: scratch, engine: engine)
        let after = try scratch.read()
        let job = try #require(WebStoreOrdersTests.jobs(after).first)
        #expect(job["clientId"] == .string("CLI-1"))
        #expect(job["price"] == .number(50))
        #expect(job["currency"] == .string("SAR"))
        #expect(job["fxRate"] == nil)
        // What tax, deposits and payment links are said in.
        #expect(PortalPaymentQuestion.jobCurrency(.object(job), settings: Shop.settings(after),
                                                  clients: Shop.rows(after, "clients")) == "SAR")
    }

    @Test("a quote request with no price yet is left to be worked out in the customer's currency")
    func quoteRequest() {
        let settings: [String: JSONValue] = ["currency": .string("SAR"), "exchangeRates": .object(["USD": .number(3.75)])]
        func code(_ input: [String: JSONValue], _ isQuoteForm: Bool) -> String? {
            Shop.storeCurrency(input, isQuoteForm: isQuoteForm, settings: settings, clients: Self.clients)
        }
        #expect(code(["clientId": .string("US")], true) == nil)
        #expect(code(["clientId": .string("US"), "priceOverride": .number(9)], true) == "SAR")
        #expect(code(["clientId": .string("US")], false) == "SAR")
        // An ordinary order's record keeps the shape it had.
        #expect(code(["clientId": .string("SA")], false) == nil)
        #expect(code([:], false) == nil)
    }

    @Test("the job says when its currency is not its customer's")
    func jobSaysSo() async throws {
        let engine = try KhaytEngine()
        let words = Words()
        await words.load("en", engine: engine)
        let ann = Client(id: "US", nameEn: "Ann", currency: "USD")
        let line = try #require(MoneyBlock.currencyLine(job: "SAR", client: ann, words: words))
        #expect(line.contains("SAR") && line.contains("USD"))
        #expect(MoneyBlock.currencyLine(job: "USD", client: ann, words: words) == nil)
        #expect(MoneyBlock.currencyLine(job: "", client: ann, words: words) == nil)
        #expect(MoneyBlock.currencyLine(job: "SAR", client: Client(id: "SA"), words: words) == nil)
        #expect(MoneyBlock.currencyLine(job: "SAR", client: nil, words: words) == nil)
    }
}
