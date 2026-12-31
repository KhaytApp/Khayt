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

    // MARK: - What leaves this Mac

    static func dollarJob() throws -> Order {
        try JSONDecoder().decode(Order.self, from: Data(#"{"id":"ORD-USD","project":"Hook","client":"Ann","status":"quote","price":100,"currency":"USD"}"#.utf8))
    }

    @Test("a dollar job's messages say dollars: a template, an update, a quote follow-up")
    func messagesSayTheJobsCurrency() async throws {
        let shop = await MessageTemplateTests.loaded()
        #expect(shop.currency != "USD")
        let job = try Self.dollarJob()
        #expect(shop.jobMoneyCode(job) == "USD")
        let template = MessageTemplate(id: "t", name: "t", body: "{{price}} {{currency}}")
        #expect(shop.fillMessage(template, for: job) == Money.figure(100) + " " + Money.mark("USD"))
        #expect(shop.whatsAppValues(for: job)["currency"] == "USD")
        #expect(shop.followUpText(for: job).contains(Money.text(100, "USD")))
    }

    @Test("a held Tabby payment is shown in the currency it was paid in")
    func heldPayment() throws {
        let job = try JSONDecoder().decode(Order.self, from: Data(#"{"id":"J","status":"pending","price":100,"currency":"USD","bnplLinks":[{"provider":"tabby","id":"p1","amount":375,"currency":"SAR","unapplied":true}]}"#.utf8))
        let held = try #require(job.heldBnpl.first)
        #expect(held.amount == 375 && held.currency == "SAR")
    }

    @Test("a figure in a message keeps its currency's own places")
    func places() throws {
        #expect(Money.figure(10.345, in: "KWD") == "10.345")
        #expect(Money.figure(500, in: "JPY") == "500")
        #expect(Money.figure(100, in: "SAR") == Money.figure(100))
    }

    /// A job that names no currency is in its customer's (`orderCurrency`), and so is its new
    /// credit note; a note issued before the symbol was kept is not reprinted in another one.
    @Test("a job without a currency of its own is said in its customer's, and an old credit note keeps its symbol")
    func customersCurrency() async throws {
        var root = PerfBook.synthesize(models: 1)
        root["settings"] = .object(["bizEn": .string("Athar"), "currency": .string("SAR")])
        root["clients"] = .array([.object(["id": .string("US"), "nameEn": .string("Ann"), "currency": .string("USD")])])
        root["printLog"] = .array([.object(["id": .string("a1b2c3"), "project": .string("Hook"), "price": .number(100),
                                            "clientId": .string("US"), "status": .string("completed"), "date": .string("2026-11-28")])])
        try await withPerfBook(root) { shop, _ in
            let job = try #require(shop.orders.first { $0.id == "a1b2c3" })
            let row = try #require(shop.orderRow("a1b2c3"))
            let engine = try #require(shop.engine)
            #expect(shop.jobMoneyCode(job) == "USD")
            #expect(shop.whatsAppValues(for: job)["currency"] == "USD")
            var c = try #require(await shop.creditNoteContext("a1b2c3"))
            #expect(c.snapshot["currencySymbol"] == c.symbol)
            #expect(c.symbolAsBefore != c.symbol)
            // Marks no other part of the paper can hold.
            c.symbol = "NEWMARK"
            c.symbolAsBefore = "OLDMARK"
            let old: JSONValue = .object(["id": .string("n1"), "amount": .number(40), "issuedAt": .string("2026-11-29")])
            let reprinted = try #require(await shop.creditNoteDocument(row: row, note: old, context: c, engine: engine, reprint: true))
            #expect(reprinted.html.contains("OLDMARK") && !reprinted.html.contains("NEWMARK"))
            let kept: JSONValue = .object(["id": .string("n2"), "amount": .number(40), "issuedAt": .string("2026-12-24"),
                                           "issued": .object(["currencySymbol": .string("KEPTMARK")])])
            let new = try #require(await shop.creditNoteDocument(row: row, note: kept, context: c, engine: engine, reprint: true))
            #expect(new.html.contains("KEPTMARK") && !new.html.contains("OLDMARK"))
            // Only the symbol was kept: its reprint is still said to be from current details.
            let says = "cn-reprint-note"
            #expect(reprinted.html.contains(says) && new.html.contains(says))
            // A carried note's first print keeps the symbol; one already kept stays.
            let order: JSONValue = .object(["creditNotes": .array([old, kept])])
            let first = Shop.keepingCurrency(order, noteId: "n1", symbol: "NEWMARK", code: "KWD", digits: "3")
            guard case .object(let o) = first, case .array(let notes)? = o["creditNotes"], case .object(let n1) = notes[0] else {
                Issue.record("no notes"); return
            }
            #expect(n1["issued"] == .object(["currencySymbol": .string("NEWMARK"), "currency": .string("KWD"), "digits": .string("3")]) && notes[1] == kept)
            #expect(Shop.keepingCurrency(order, noteId: "n2", symbol: "NEWMARK", code: "KWD", digits: "3") == order)
        }
    }

    /// Decided Dec 24: a paper already given does not change, its decimals included.
    @Test("a credit note is printed at the decimals it was issued with; none kept: two")
    func creditNoteDecimals() async throws {
        #expect(Shop.keptDigits([:]) == 2 && Shop.keptDigits(["digits": .string("x")]) == 2 && Shop.keptDigits(["digits": .string("9")]) == 2)
        #expect(Shop.keptDigits(["digits": .string("0")]) == 0)
        var root = PerfBook.synthesize(models: 1)
        root["settings"] = .object(["bizEn": .string("Athar"), "currency": .string("JPY")])
        root["printLog"] = .array([.object(["id": .string("a1b2c3"), "project": .string("Hook"), "price": .number(5000), "currency": .string("JPY"),
                                            "status": .string("completed"), "date": .string("2026-11-28")])])
        let engine = try KhaytEngine()
        let out = try await Shop.applyCredit(&root, id: "a1b2c3", amount: 1500, reason: "x", engine: engine, now: Date(), noteId: "n1",
                                             nothing: "none", gone: "gone", issued: ["currencySymbol": "JPY", "currency": "JPY", "digits": "0", "clientName": "Ann"],
                                             language: "en", year: 2026)
        guard case .object(let note)? = out.note, case .object(let kept)? = note["issued"] else { Issue.record("no note"); return }
        #expect(kept["digits"] == .string("0") && kept["currency"] == .string("JPY") && kept["currencySymbol"] == .string("JPY") && kept["clientName"] == .string("Ann"))
        try await withPerfBook(root) { shop, _ in
            let row = try #require(shop.orderRow("a1b2c3"))
            let c = try #require(await shop.creditNoteContext("a1b2c3"))
            let engine = try #require(shop.engine)
            #expect(c.places == 0 && c.snapshot["digits"] == "0" && c.snapshot["currency"] == "JPY")
            let new = try #require(await shop.creditNoteDocument(row: row, note: .object(note), context: c, engine: engine, reprint: true))
            #expect(new.html.contains("1,500") && !new.html.contains("1,500.00"))
            var before = kept
            before["digits"] = nil
            var old = note
            old["issued"] = .object(before)
            let paper = try #require(await shop.creditNoteDocument(row: row, note: .object(old), context: c, engine: engine, reprint: true))
            #expect(paper.html.contains("1,500.00"))
        }
    }

    /// Fable, Dec 25: three notes with no decimals kept, each printed as it was given (lib/invoice-reversal.js
    /// noteFromBeforePlaces). `customer`: the job's customer is in dinars, in a riyal shop.
    @Test("an old credit note prints the decimals it was given with, by the day it was issued", arguments: [
        (shop: "KWD", customer: false, day: "2026-12-01T09:00:00Z", symbol: "KWD", want: "25.00"),
        (shop: "SAR", customer: true, day: "2026-11-02T09:00:00Z", symbol: "", want: "25.00"),
        (shop: "SAR", customer: true, day: "2026-12-22T09:00:00Z", symbol: "KWD", want: "25.000"),
    ])
    func oldCreditNoteDecimals(shop currency: String, customer: Bool, day: String, symbol: String, want: String) async throws {
        var root = PerfBook.synthesize(models: 1)
        root["settings"] = .object(["bizEn": .string("Athar"), "currency": .string(currency)])
        root["clients"] = .array([.object(["id": .string("KW"), "nameEn": .string("Ann"), "currency": .string("KWD")])])
        var job: [String: JSONValue] = ["id": .string("a1b2c3"), "project": .string("Hook"), "price": .number(60),
                                        "status": .string("completed"), "date": .string("2026-11-01")]
        if customer { job["clientId"] = .string("KW") }
        root["printLog"] = .array([.object(job)])
        try await withPerfBook(root) { shop, _ in
            let row = try #require(shop.orderRow("a1b2c3"))
            let c = try #require(await shop.creditNoteContext("a1b2c3"))
            let engine = try #require(shop.engine)
            var note: [String: JSONValue] = ["id": .string("n1"), "amount": .number(25), "issuedAt": .string(day)]
            if !symbol.isEmpty { note["issued"] = .object(["currencySymbol": .string(symbol), "clientName": .string("Ann")]) }
            let doc = try #require(await shop.creditNoteDocument(row: row, note: .object(note), context: c, engine: engine, reprint: true))
            #expect(doc.html.contains("25.000") == (want == "25.000"))
            #expect(doc.html.contains("25.00"))
        }
    }

    @Test("a dinar customer's note on a job that names no currency prints all its decimals; an old one prints as given")
    func creditNoteOfACustomersCurrency() async throws {
        var root = PerfBook.synthesize(models: 1)
        root["settings"] = .object(["bizEn": .string("Athar"), "currency": .string("SAR")])
        root["clients"] = .array([.object(["id": .string("KW"), "nameEn": .string("Ann"), "currency": .string("KWD")])])
        root["printLog"] = .array([.object(["id": .string("a1b2c3"), "project": .string("Hook"), "price": .number(20.345),
                                            "clientId": .string("KW"), "status": .string("completed"), "date": .string("2026-11-28")])])
        try await withPerfBook(root) { shop, _ in
            let row = try #require(shop.orderRow("a1b2c3"))
            let c = try #require(await shop.creditNoteContext("a1b2c3"))
            let engine = try #require(shop.engine)
            #expect(c.code == "KWD" && c.places == 3)
            func note(_ issued: [String: JSONValue]) -> JSONValue {
                .object(["id": .string("n1"), "amount": .number(2.345), "issuedAt": .string("2026-12-24"), "issued": .object(issued)])
            }
            let kept: [String: JSONValue] = ["currencySymbol": .string(c.symbol), "clientName": .string("Ann")]
            var withDigits = kept
            withDigits["digits"] = .string("3")
            let new = try #require(await shop.creditNoteDocument(row: row, note: note(withDigits), context: c, engine: engine, reprint: false))
            #expect(new.html.contains("2.345") && !new.html.contains("2.350"))
            // The code it kept decides, whatever its symbol looks like today.
            var coded = withDigits
            coded["currency"] = .string("KWD")
            coded["currencySymbol"] = .string("OTHERMARK")
            let byCode = try #require(await shop.creditNoteDocument(row: row, note: note(coded), context: c, engine: engine, reprint: true))
            #expect(byCode.html.contains("2.345") && byCode.html.contains("OTHERMARK"))
            // None kept, issued after the customer's currency began to count: given with three.
            let late = try #require(await shop.creditNoteDocument(row: row, note: note(kept), context: c, engine: engine, reprint: true))
            #expect(late.html.contains("2.345"))
        }
    }

    @Test("a carried note is numbered with its currency, once; one that can't be numbered is not printed")
    func carriedNoteNumbered() async throws {
        var root = PerfBook.synthesize(models: 1)
        root["settings"] = .object(["bizEn": .string("Athar"), "currency": .string("KWD")])
        root["printLog"] = .array([.object([
            "id": .string("a1b2c3"), "project": .string("Hook"), "price": .number(20.345), "currency": .string("KWD"),
            "status": .string("completed"), "date": .string("2026-11-28"),
            "creditNotes": .array([.object(["id": .string("n1"), "amount": .number(2.345), "carried": .bool(true)])]),
        ])])
        try await withPerfBook(root) { shop, _ in
            #expect(await shop.numberCarriedCreditNote("a1b2c3", noteId: "nobody") == nil)
            guard case .object(let first)? = await shop.numberCarriedCreditNote("a1b2c3", noteId: "n1"),
                  case .object(let kept)? = first["issued"] else { Issue.record("not numbered"); return }
            #expect(kept["currency"] == .string("KWD") && kept["digits"] == .string("3") && kept["currencySymbol"] != nil)
            // Asked again with the note as it was shown: the number it has, not a second one.
            guard case .object(let again)? = await shop.numberCarriedCreditNote("a1b2c3", noteId: "n1") else { Issue.record("lost"); return }
            #expect(again["number"] == first["number"] && first["number"] != nil)
            shop.moveProblem = nil
            await shop.showCreditNote("a1b2c3", note: .object(["id": .string("gone"), "carried": .bool(true)]))
            #expect(shop.creditPaper == nil && shop.moveProblem != nil)
        }
    }

    @Test("an order webhook names the currency its price is in", arguments: ["USD", ""])
    func webhookSaysTheJobsCurrency(own: String) async throws {
        let engine = try KhaytEngine()
        let sent = try await engine.webhookDeliveries(
            order: .object(["id": .string("ORD-1"), "price": .number(100), "currency": .string(own)]),
            effects: [.init(kind: "order_webhook", event: "paid", newStatus: nil)],
            settings: ["eventWebhooks": .object(["enabled": .bool(true), "url": .string("https://example.com/h")])],
            shopName: "Khayt", clientName: "Ann", currency: "SAR", at: "2026-12-24T09:00:00.000Z", nowMs: 1_798_102_800_000)
        #expect(sent.count == 1)
        guard case .object(let payload)? = sent.first?.payload, case .object(let order)? = payload["order"] else {
            Issue.record("shape"); return
        }
        #expect(order["currency"] == .string(own.isEmpty ? "SAR" : "USD"))
    }

    /// An old job with no currency of its own is in its customer's, not the shop's (Dev Hub, Dec 25).
    @Test("no webhook is told the shop's currency for a job")
    func webhooksAskTheJob() throws {
        let app = PrinterFinderTests.repoRoot.appending(path: "mac/KhaytCore/Sources/KhaytApp")
        var calls = 0
        for file in try FileManager.default.contentsOfDirectory(at: app, includingPropertiesForKeys: nil)
        where file.pathExtension == "swift" {
            var rest = try String(contentsOf: file, encoding: .utf8)[...]
            while let r = rest.range(of: "engine.webhookDeliveries(") {
                rest = rest[r.upperBound...]
                calls += 1
                #expect(!rest.prefix(700).contains("currency: Self.shopCurrencyOf") && !rest.prefix(700).contains("currency: shopCurrencyOf"),
                        "\(file.lastPathComponent)")
            }
        }
        #expect(calls >= 10)
    }
}
