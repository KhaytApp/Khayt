import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The phone's WhatsApp update runs `lib/whatsapp-message.js` through KhaytCore
/// on the book's own rows, and logs to the customer the way the Mac does.
final class WhatsAppUpdateTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var reader: BookReader!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "wa-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        reader = BookReader(book: book)
        try book.replace(with: [
            "settings": .object(["bizAr": .string("ورشة طويق"), "bizEn": .string("Tuwaiq Shop")]),
            "printLog": .array([.object(["id": .string("INV-7"), "status": .string("completed"),
                                         "clientId": .string("C-1"), "price": .number(120), "rev": .number(1)])]),
            "clients": .array([.object(["id": .string("C-1"), "nameAr": .string("سارة"),
                                        "phone": .string("055 123 4567"), "rev": .number(1)])]),
        ], scope: nil)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private func row(_ c: String, _ id: String) throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()[c] else { return [:] }
        for r in rows { if case .object(let o) = r, o["id"] == .string(id) { return o } }
        return [:]
    }

    func testAFinishedJobIsReadyAndWritesToTheCustomerInHerLanguage() async throws {
        let engine = try await reader.sharedEngine()
        let order = JSONValue.object(try row("printLog", "INV-7"))
        let milestone = try await engine.whatsAppMilestone(order: order)
        XCTAssertEqual(milestone, "ready")
        let update = try await engine.whatsAppUpdate(order: order, client: .object(try row("clients", "C-1")),
                                                     settings: ["bizAr": .string("ورشة طويق")], templates: [],
                                                     milestone: nil, lang: nil, shopLang: "en",
                                                     values: ["price": "120.00", "currency": "SAR", "due": ""])
        XCTAssertTrue(update.ok, update.reason)
        XCTAssertEqual(update.lang, "ar", "a customer written only in Arabic is written to in Arabic")
        XCTAssertEqual(update.e164, "+966551234567", "a local 05… number made international for wa.me")
        XCTAssertTrue(update.text.contains("INV-7") && update.text.contains("سارة"))
        XCTAssertTrue(update.isDefault)
    }

    /// A job in dollars told its customer "100.00 SAR" in a riyal shop.
    @MainActor
    func testAMessageWritesThePriceInTheJobsOwnCurrency() throws {
        func said(_ job: [String: JSONValue], customer: String?) throws -> String {
            var order: [String: JSONValue] = ["id": .string("J-1"), "status": .string("completed"),
                                              "clientId": .string("C-1"), "price": .number(100)]
            for (k, v) in job { order[k] = v }
            var c: [String: JSONValue] = ["id": .string("C-1"), "name": .string("Sara")]
            if let customer { c["currency"] = .string(customer) }
            try book.replace(with: ["settings": .object(["currency": .string("SAR")]),
                                    "printLog": .array([.object(order)]), "clients": .array([.object(c)])], scope: nil)
            let api = KhaytAPIClient(settings: ConnectionSettings(), protocols: [KeyedMac.self], book: book)
            let v = try XCTUnwrap(api.values("J-1"))
            return (v["price"] ?? "") + " " + (v["currency"] ?? "")
        }
        XCTAssertEqual(try said([:], customer: nil), "100.00 SAR")
        XCTAssertEqual(try said(["currency": .string("USD")], customer: "USD"), "100.00 USD")
        XCTAssertEqual(try said([:], customer: "USD"), "100.00 USD")
        XCTAssertEqual(try said(["currency": .string("SAR")], customer: "USD"), "100.00 SAR")
        XCTAssertEqual(try said(["currency": .string("KWD"), "price": .number(10.345)], customer: nil), "10.345 KWD")
    }

    /// The Owed list is in riyals; a reminder about a dollar job is not.
    @MainActor
    func testAReminderSaysWhatIsOwedInTheJobsCurrency() async throws {
        func job(_ id: String, _ more: [String: JSONValue]) -> JSONValue {
            var o: [String: JSONValue] = ["id": .string(id), "status": .string("completed"), "date": .string("2026-12-01"),
                                          "clientId": .string("C-1"), "price": .number(100)]
            for (k, v) in more { o[k] = v }
            return .object(o)
        }
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR"), "exchangeRates": .object(["USD": .number(3.75)])]),
            "printLog": .array([job("J-USD", ["currency": .string("USD"), "fxRate": .number(3.75), "paidAmount": .number(40)]),
                                job("J-SAR", [:])]),
            "clients": .array([.object(["id": .string("C-1"), "name": .string("Sara")])]),
        ], scope: nil)
        let api = KhaytAPIClient(settings: ConnectionSettings(), protocols: [KeyedMac.self], book: book)
        let dollars = await api.reminderAmount(orderId: "J-USD", listed: 225, shopCurrency: "SAR")
        XCTAssertEqual(dollars, Money.text(60, "USD"))
        let riyals = await api.reminderAmount(orderId: "J-SAR", listed: 100, shopCurrency: "SAR")
        XCTAssertEqual(riyals, Money.text(100, "SAR"))

        try book.replace(with: ["settings": .object(["currency": .string("KWD")]),
                                "printLog": .array([job("J-KWD", ["price": .number(10.345)])]),
                                "clients": .array([.object(["id": .string("C-1"), "name": .string("Sara")])])], scope: nil)
        let dinars = await api.reminderAmount(orderId: "J-KWD", listed: 10.345, shopCurrency: "KWD")
        XCTAssertEqual(dinars, "10.345 KWD")
    }

    /// The credit note names the currency its amount was typed in.
    func testACreditNoteIsInTheJobsCurrency() async throws {
        let engine = try await reader.sharedEngine()
        func code(_ job: [String: JSONValue]) async throws -> String? {
            var o: [String: JSONValue] = ["id": .string("J-1"), "clientId": .string("C-1"), "price": .number(100)]
            for (k, v) in job { o[k] = v }
            let store: [String: JSONValue] = [
                "settings": .object(["currency": .string("SAR")]), "printLog": .array([.object(o)]),
                "clients": .array([.object(["id": .string("C-1"), "name": .string("Sara"), "currency": .string("USD")])])]
            return await BookReader.creditNoteContext(store: store, row: .object(o), engine: engine, language: "en")?.symbol
        }
        let all = try await engine.currencies()
        let usd = try XCTUnwrap(all["USD"]?.symbol), sar = try XCTUnwrap(all["SAR"]?.symbol)
        let unmarked = try await code([:]), marked = try await code(["currency": .string("SAR")])
        XCTAssertEqual(unmarked, usd, "no currency of its own: its customer's")
        XCTAssertEqual(marked, sar)
    }

    /// A dinar note issued before decimals were kept, on a job billed in its
    /// customer's currency, was printed with two, and its reprint is that same
    /// paper; one issued from now on has its three. (A job with its own
    /// currency already printed the amount at three.)
    func testAnOldDinarCreditNoteReprintsWithItsTwoDecimals() async throws {
        let engine = try await reader.sharedEngine()
        let all = try await engine.currencies()
        let kwd = try XCTUnwrap(all["KWD"]?.symbol)
        func paper(_ issued: JSONValue?) async throws -> String {
            var note: [String: JSONValue] = ["id": .string("CN-1"), "number": .string("CN-1"), "amount": .number(2.345),
                                             "issuedAt": .string("2026-12-20")]
            note["issued"] = issued
            try book.replace(with: [
                "settings": .object(["currency": .string("SAR")]),
                "printLog": .array([.object(["id": .string("J-1"), "clientId": .string("C-1"), "price": .number(10),
                                             "creditNotes": .array([.object(note)])])]),
                "clients": .array([.object(["id": .string("C-1"), "name": .string("Sara"), "currency": .string("KWD")])]),
            ], scope: nil)
            guard case .paper(let doc, _) = try await reader.creditNotePaper(orderId: "J-1", noteId: "CN-1", language: "en")
            else { XCTFail("no paper"); return "" }
            return doc.html
        }
        let old = try await paper(.object(["currencySymbol": .string(kwd)]))
        XCTAssertFalse(old.contains("2.345"), "as given")
        XCTAssertNotNil(old.range(of: #"\b2\.3[45]\b"#, options: .regularExpression), "two places")
        let new = try await paper(.object(["currencySymbol": .string(kwd), "digits": .string("3")]))
        XCTAssertTrue(new.contains("2.345"))
        XCTAssertFalse(new.contains("2.350"), "never rounded first and then given a third digit")
        // The code it kept decides, whatever its symbol looks like today.
        let coded = try await paper(.object(["currencySymbol": .string("KD"), "currency": .string("KWD"), "digits": .string("3")]))
        XCTAssertTrue(coded.contains("2.345"))
        let bare = try await paper(nil)
        XCTAssertFalse(bare.contains("2.345"), "kept nothing: as given too")
        // Only its currency kept (a carried note): the rest prints as for a note that kept nothing.
        XCTAssertFalse(BookReader.keptMoreThanCurrency(["currencySymbol": .string(kwd), "digits": .string("3")]))
        XCTAssertTrue(BookReader.keptMoreThanCurrency(["currencySymbol": .string(kwd), "clientName": .string("Sara")]))
    }

    /// A note already given to a customer never changes its currency.
    func testAnIssuedCreditNoteKeepsTheCurrencyItWasPrintedWith() async throws {
        let engine = try await reader.sharedEngine()
        let all = try await engine.currencies()
        let usd = try XCTUnwrap(all["USD"]?.symbol), sar = try XCTUnwrap(all["SAR"]?.symbol)
        func paper(_ issued: JSONValue?) async throws -> String {
            var note: [String: JSONValue] = ["id": .string("CN-1"), "number": .string("CN-1"), "amount": .number(25),
                                             "issuedAt": .string("2026-10-01"), "reason": .string("Late")]
            note["issued"] = issued
            try book.replace(with: [
                "settings": .object(["currency": .string("SAR"), "bizEn": .string("Tuwaiq Shop")]),
                "printLog": .array([.object(["id": .string("J-1"), "clientId": .string("C-1"), "price": .number(100),
                                             "creditNotes": .array([.object(note)])])]),
                "clients": .array([.object(["id": .string("C-1"), "name": .string("Sara"), "currency": .string("USD")])]),
            ], scope: nil)
            guard case .paper(let doc, _) = try await reader.creditNotePaper(orderId: "J-1", noteId: "CN-1", language: "en")
            else { XCTFail("no paper"); return "" }
            return doc.html
        }
        let old = try await paper(nil)
        XCTAssertTrue(old.contains(sar), "kept none: as it was printed, in the shop's")
        XCTAssertFalse(old.contains(usd))
        let kept = try await paper(.object(["currencySymbol": .string(usd)]))
        XCTAssertTrue(kept.contains(usd), "kept one: that one")
    }

    func testOpeningItLogsToTheCustomerAndTheJobKnowsItWent() async throws {
        let engine = try await reader.sharedEngine()
        let at = Date(timeIntervalSince1970: 1_791_000_000)
        let entry = try await engine.whatsAppCommEntry(id: "CMM-1", at: at, text: "جاهز", orderId: "INV-7",
                                                       milestone: "ready", lang: "ar")
        try BookWriter(book: book).addCommEntry(clientId: "C-1", entry: entry)
        let client = try row("clients", "C-1")
        guard case .array(let log)? = client["commLog"], case .object(let line)? = log.first else { return XCTFail() }
        XCTAssertEqual(line["type"], .string("whatsapp"), "the shape the desktop's customer editor lists")
        XCTAssertEqual(client["rev"], .number(2), "stamped, so the line reaches the Mac")
        let sent = try await engine.whatsAppSentAt(commLog: log, orderId: "INV-7", milestone: "ready")
        XCTAssertEqual(sent, StoreWriter.iso(at))
    }

    func testAnUnusableNumberSaysWhy() async throws {
        let engine = try await reader.sharedEngine()
        // The shared rule decides the reason; the sheet must have a sentence for it.
        for phone in ["800 123 4567", "12", "05", "9200 12345"] {
            let chat = try await engine.whatsAppChat(phone: phone, text: "x")
            XCTAssertFalse(chat.ok, phone)
            XCTAssertEqual(WhatsAppSheet.reason(chat.reason), L10n.tr("wa.reason.\(chat.reason)"),
                           "no sentence for the rule's reason \(chat.reason)")
        }
    }
}
