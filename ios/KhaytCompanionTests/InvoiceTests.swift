import KhaytCore
import XCTest
@testable import KhaytCompanion

/// A job's invoice on the phone: the Mac's document from the book the phone
/// keeps, and the rules for when there is none.
@MainActor
final class InvoiceTests: XCTestCase {
    private var dir: URL!
    /// The book behind the last `reader` made, for a test that writes it.
    private var madeBook: CompanionBook?

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("inv-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    override func tearDown() async throws { try? FileManager.default.removeItem(at: dir) }

    /// The sample shop, changed by `edit`, behind a reader.
    private func reader(scope: BookScope.Taken? = SampleShop.scope(),
                        _ edit: (inout [String: JSONValue]) -> Void = { _ in }) throws -> BookReader {
        var store = SampleShop.book()
        edit(&store)
        let folder = dir.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let book = CompanionBook(directory: folder)
        try book.replace(with: store, scope: scope)
        madeBook = book
        return BookReader(book: book)
    }

    private func addOrder(_ store: inout [String: JSONValue], _ fields: [String: JSONValue]) {
        guard case .array(var rows)? = store["printLog"] else { return }
        var o: [String: JSONValue] = ["client": .string("Maya Chen"), "clientId": .string("C-3"),
                                      "date": .string("2026-10-20"), "price": .number(115),
                                      "parts": .array([.object(["qty": .number(1)])]), "rev": .number(1)]
        o.merge(fields) { _, new in new }
        rows.append(.object(o))
        store["printLog"] = .array(rows)
    }

    func testAJobsInvoiceIsTheSharedDocumentUnderItsNumber() async throws {
        let build = try await reader().invoice(orderId: "S-1038", language: "en")
        guard case .paper(let doc, let filename) = build else { return XCTFail("expected paper, got \(build)") }
        XCTAssertTrue(doc.html.contains("S-1038"), "a job that was never a quote prints its id as its number")
        XCTAssertTrue(doc.html.contains("Sample Print Shop"))
        XCTAssertTrue(doc.html.contains("Planter"))
        XCTAssertEqual(filename, "S-1038.pdf")
    }

    func testTheTaxIsSplitByTheShopsOwnRule() async throws {
        let r = try reader { store in
            guard case .object(var s)? = store["settings"] else { return }
            s["enableVat"] = .bool(true); s["vatRate"] = .number(15)
            store["settings"] = .object(s)
            self.addOrder(&store, ["id": .string("S-2001"), "status": .string("completed"), "project": .string("Sign")])
        }
        guard case .paper(let doc, _) = try await r.invoice(orderId: "S-2001", language: "en") else {
            return XCTFail("expected paper")
        }
        // 115 inclusive of 15%: the tax inside it is 15, and the paper says
        // it is included rather than adding it again.
        XCTAssertTrue(doc.html.contains("15.00"), "the tax line")
        XCTAssertTrue(doc.html.contains("VAT (15%)"))
        XCTAssertFalse(doc.html.contains("130.00"), "an inclusive price is not taxed twice")
    }

    func testQuotesAndCancelledJobsHaveNoInvoice() async throws {
        let r = try reader { store in
            self.addOrder(&store, ["id": .string("QUO-7"), "status": .string("quote")])
            self.addOrder(&store, ["id": .string("S-2002"), "status": .string("on_hold"), "hasQuote": .bool(true)])
            self.addOrder(&store, ["id": .string("S-2003"), "status": .string("cancelled")])
        }
        let quote = try await r.invoice(orderId: "QUO-7", language: "en")
        let held = try await r.invoice(orderId: "S-2002", language: "en")
        let cancelled = try await r.invoice(orderId: "S-2003", language: "en")
        let missing = try await r.invoice(orderId: "NOPE", language: "en")
        guard case .refused(.quote) = quote, case .refused(.quote) = held,
              case .refused(.cancelled) = cancelled, case .refused(.missing) = missing else {
            return XCTFail("\(quote) \(held) \(cancelled) \(missing)")
        }
    }

    func testThePhoneNeverNumbersAnAcceptedQuote() async throws {
        let r = try reader { store in
            // Accepted, moved on, and never drawn on the Mac: owed a number.
            self.addOrder(&store, ["id": .string("QUO-8"), "status": .string("pending"),
                                   "quoteAcceptedAt": .string("2026-10-21")])
            // Numbered on the Mac: prints that number.
            self.addOrder(&store, ["id": .string("QUO-9"), "status": .string("completed"),
                                   "quoteAcceptedAt": .string("2026-10-01"),
                                   "invoiceNumber": .string("INV-2026-0042"), "invoiceNum": .string("INV-2026-0042")])
        }
        let owed = try await r.invoice(orderId: "QUO-8", language: "en")
        guard case .refused(.notNumbered) = owed else { return XCTFail("\(owed)") }
        let book = try await r.wholeBook()
        guard case .object(let settings)? = book["settings"] else { return XCTFail() }
        XCTAssertNil(settings["invNumNext"], "the counter is untouched")

        guard case .paper(let doc, let filename) = try await r.invoice(orderId: "QUO-9", language: "en") else {
            return XCTFail("expected paper")
        }
        XCTAssertTrue(doc.html.contains("INV-2026-0042"))
        XCTAssertEqual(filename, "INV-2026-0042.pdf")
    }

    /// A proforma asks for payment before the work is invoiced: the shared
    /// paper with its proforma option, under the job's own id, no ZATCA QR,
    /// and nothing numbered — so even a job still owed a number has one.
    func testAProformaIsTheSharedPaperAndNumbersNothing() async throws {
        let r = try reader { store in
            guard case .object(var s)? = store["settings"] else { return }
            s["enableZatca"] = .bool(true)
            store["settings"] = .object(s)
            self.addOrder(&store, ["id": .string("QUO-8"), "status": .string("pending"),
                                   "quoteAcceptedAt": .string("2026-10-21")])
            self.addOrder(&store, ["id": .string("S-3001"), "status": .string("completed")])
            self.addOrder(&store, ["id": .string("S-3002"), "status": .string("printing"), "price": .number(0)])
        }
        guard case .paper(let doc, let filename) = try await r.invoice(orderId: "QUO-8", language: "en",
                                                                       proforma: true) else {
            return XCTFail("expected paper")
        }
        XCTAssertTrue(doc.html.lowercased().contains("proforma"))
        XCTAssertTrue(doc.html.contains("QUO-8"))
        XCTAssertFalse(doc.html.contains("alt=\"ZATCA\""), "a proforma is not a tax invoice")
        XCTAssertEqual(filename, "Proforma-QUO-8.pdf")
        let book = try await r.wholeBook()
        guard case .object(let settings)? = book["settings"] else { return XCTFail() }
        XCTAssertNil(settings["invNumNext"], "the counter is untouched")

        for refused in ["S-3001", "S-3002"] {
            let build = try await r.invoice(orderId: refused, language: "en", proforma: true)
            guard case .refused(.noProforma) = build else { return XCTFail("\(refused): \(build)") }
        }
    }

    /// Nobody has set its price: no paper says 0 (#3596). A price of 0 that
    /// somebody typed still has its invoice.
    func testAJobWithNoPriceSetGetsNoPaper() async throws {
        let r = try reader { store in
            self.addOrder(&store, ["id": .string("S-5001"), "status": .string("completed"), "price": .number(0),
                                   "priceToSet": .bool(true)])
            self.addOrder(&store, ["id": .string("S-5002"), "status": .string("printing"), "price": .number(5),
                                   "priceToSet": .bool(true)])
            self.addOrder(&store, ["id": .string("S-5003"), "status": .string("completed"), "price": .number(0)])
        }
        for (id, proforma) in [("S-5001", false), ("S-5002", false), ("S-5002", true)] {
            let build = try await r.invoice(orderId: id, language: "en", proforma: proforma)
            guard case .refused(.priceToSet) = build else { return XCTFail("\(id): \(build)") }
        }
        guard case .paper = try await r.invoice(orderId: "S-5003", language: "en") else { return XCTFail("a free job") }
        let rows = try await r.recentOrders()
        XCTAssertEqual(rows.first { $0.id == "S-5001" }?.priceToSet?.on, true)
        XCTAssertNil(rows.first { $0.id == "S-5002" }?.price ?? nil, "never the shipping alone")
        XCTAssertNil(rows.first { $0.id == "S-5003" }?.priceToSet)
        XCTAssertEqual(rows.first { $0.id == "S-5003" }?.price, 0)
    }

    /// The ZATCA QR's total and VAT are riyals: a scanner reads the bare
    /// number as SAR. A job saved in a client's currency is converted at the
    /// rate stored on it; with no stored rate there is no QR, and the paper
    /// says why in its place.
    func testTheZatcaQrStatesRiyalsOrSaysWhyNot() async throws {
        let r = try reader { store in
            guard case .object(var s)? = store["settings"] else { return }
            s["enableZatca"] = .bool(true); s["vat"] = .string("300000000000003")
            s["enableVat"] = .bool(true)   // without VAT a job has a plain invoice (`ZatcaPaper`)
            s["currency"] = .string("SAR")
            store["settings"] = .object(s)
            self.addOrder(&store, ["id": .string("S-4001"), "status": .string("completed")])
            self.addOrder(&store, ["id": .string("S-4002"), "status": .string("completed"),
                                   "currency": .string("EUR"), "fxRate": .number(4.05)])
            self.addOrder(&store, ["id": .string("S-4003"), "status": .string("completed"),
                                   "currency": .string("EUR")])
        }
        for ok in ["S-4001", "S-4002"] {
            guard case .paper(let doc, _) = try await r.invoice(orderId: ok, language: "en") else {
                return XCTFail("\(ok): expected paper")
            }
            XCTAssertTrue(doc.html.contains("alt=\"ZATCA\""), "\(ok) carries a QR")
            XCTAssertFalse(doc.html.contains("no saved rate"), ok)
        }
        guard case .paper(let doc, _) = try await r.invoice(orderId: "S-4003", language: "en") else {
            return XCTFail("expected paper")
        }
        XCTAssertFalse(doc.html.contains("alt=\"ZATCA\""), "no riyal figure, so no QR")
        XCTAssertTrue(doc.html.contains("no saved rate to state it in SAR"), "the reason prints in its place")
    }

    /// The Mac fills in a switch an older book never stored, and says so
    /// (`zatcaAssumed`). An invoice given out before that had no code: it
    /// prints without one again. One issued since says its kind, and has it.
    func testAnInvoiceGivenOutWithoutTheCodePrintsWithoutItAgain() async throws {
        func paper(_ more: [String: JSONValue], assumed: Bool = true) async throws -> String {
            let r = try reader { store in
                guard case .object(var s)? = store["settings"] else { return }
                s["enableZatca"] = .bool(true); s["vat"] = .string("300000000000003"); s["currency"] = .string("SAR")
                s["enableVat"] = .bool(true)
                if assumed { s[ZatcaPaper.assumed] = .bool(true) }
                store["settings"] = .object(s)
                self.addOrder(&store, ["id": .string("S-4201"), "status": .string("completed"),
                                       "invoiceNumber": .string("INV-2025-0009")].merging(more) { $1 })
            }
            guard case .paper(let doc, _) = try await r.invoice(orderId: "S-4201", language: "en") else {
                XCTFail("expected paper"); return ""
            }
            return doc.html
        }
        let code = "alt=\"ZATCA\""
        let given = try await paper([:])
        XCTAssertFalse(given.contains(code), "given out before the switch was filled in")
        let since = try await paper(["invoiceType": .string("simplified")])
        XCTAssertTrue(since.contains(code), "issued since, with its kind")
        let stored = try await paper([:], assumed: false)
        XCTAssertTrue(stored.contains(code), "a shop that switched it on itself: as before")
        let untaxed = try await paper(["invoiceType": .string("simplified"),
                                       "invoiceTax": .object(["untaxed": .bool(true)])], assumed: false)
        XCTAssertFalse(untaxed.contains(code), "issued as a plain invoice")
    }

    /// The switch on, no VAT charged: a job made here is numbered and stamped
    /// by the shop's computer (`ensureInvoiceNumber`, the rule it runs). Its
    /// invoice is a plain one, and still is when the shop charges VAT later.
    func testAnInvoiceNumberedOnArrivalWithoutVatStaysPlain() async throws {
        let engine = try KhaytEngine()
        var shop: [String: JSONValue] = [:]
        _ = try reader { store in if case .object(let s)? = store["settings"] { shop = s } }
        shop["enableZatca"] = .bool(true); shop["enableVat"] = .bool(false); shop["tax"] = nil
        shop["vat"] = .string("300000000000003"); shop["currency"] = .string("SAR")
        let made: [String: JSONValue] = ["id": .string("S-4301"), "status": .string("completed"), "client": .string("Maya Chen"),
                                         "date": .string("2026-12-25"), "price": .number(115), "numberOwed": .string("mac-1"),
                                         "parts": .array([.object(["qty": .number(1)])]), "rev": .number(1)]
        let given = try await engine.ensureInvoiceNumber(order: .object(made), settings: shop, year: 2026,
                                                         orders: [.object(made)], computer: "mac-1", now: Date())
        XCTAssertNotNil(given.number)
        guard case .object(let numbered) = given.order else { return XCTFail("no job") }
        for vat in [false, true] {
            let r = try reader { store in
                store["settings"] = .object(shop.merging(["enableVat": .bool(vat), "vatRate": .number(15)]) { $1 })
                self.addOrder(&store, numbered)
            }
            guard case .paper(let doc, _) = try await r.invoice(orderId: "S-4301", language: "en") else {
                return XCTFail("expected paper")
            }
            XCTAssertFalse(doc.html.contains("alt=\"ZATCA\""), "VAT charged today: \(vat)")
        }
    }

    /// The QR an invoice was first drawn with stays on its job: written once,
    /// drawn again though the job's rate changed since, and never written over
    /// a job that changed meanwhile.
    func testTheTaxQrIsKeptOnTheJobAndDrawnAgain() async throws {
        func shop(_ more: [String: JSONValue], scope: BookScope.Taken? = SampleShop.scope()) throws -> BookReader {
            try reader(scope: scope) { store in
                guard case .object(var s)? = store["settings"] else { return }
                s["enableZatca"] = .bool(true); s["vat"] = .string("300000000000003"); s["currency"] = .string("SAR")
                store["settings"] = .object(s)
                self.addOrder(&store, ["id": .string("S-4101"), "status": .string("completed"),
                                       "invoiceNumber": .string("INV-2026-0101"), "currency": .string("EUR"),
                                       "fxRate": .number(4)].merging(more) { _, b in b })
            }
        }
        func job(_ r: BookReader) async throws -> [String: JSONValue] {
            guard case .array(let rows)? = try await r.wholeBook()["printLog"] else { return [:] }
            for case .object(let o) in rows where o["id"] == .string("S-4101") { return o }
            return [:]
        }
        func draw(_ r: BookReader) async throws -> (html: String, keep: InvoiceQrKeep?, customerMissing: Bool) {
            let drawn = try await r.drawnInvoice(orderId: "S-4101", language: "en")
            guard case .paper(let doc, _) = drawn.build else { return ("", nil, false) }
            return (doc.html, drawn.keep, drawn.customerMissing)
        }
        func image(_ html: String) -> String? {
            html.range(of: "<img src=\"[^\"]+\" width=\"120\"", options: .regularExpression).map { String(html[$0]) }
        }

        let r = try shop([:]), book = try XCTUnwrap(madeBook)
        let first = try await draw(r)
        let keep = try XCTUnwrap(first.keep)
        XCTAssertNotNil(image(first.html))
        let untouched = try await job(r)
        XCTAssertNil(untouched["invoiceQr"], "a reader writes nothing")
        XCTAssertTrue(try keep.write(to: book))
        let kept = try await job(r)
        XCTAssertEqual(kept["invoiceQr"], keep.qr)

        // The rate changed since: the same QR, and nothing more to write.
        try book.updateRecord(.test, collection: "printLog", id: "S-4101") { $0["fxRate"] = .number(9) }
        let again = try await draw(r)
        XCTAssertEqual(image(again.html), image(first.html))
        XCTAssertNil(again.keep)

        // Another device's QR arrived between the drawing and the writing: it
        // stays, and the paper drawn again carries it.
        let two = try shop([:]), twoBook = try XCTUnwrap(madeBook)
        let mine = try await draw(two)
        guard case .object(var theirs) = keep.qr else { return XCTFail() }
        theirs["text"] = .string(try await otherSellersQr())
        try twoBook.updateRecord(.test, collection: "printLog", id: "S-4101") { $0["invoiceQr"] = .object(theirs) }
        XCTAssertFalse(try XCTUnwrap(mine.keep).write(to: twoBook))
        let redrawn = try await draw(two)
        XCTAssertNil(redrawn.keep)
        XCTAssertNotEqual(image(redrawn.html), image(mine.html))
        let theirJob = try await job(two)
        XCTAssertEqual(theirJob["invoiceQr"], .object(theirs))

        // The job changed between the drawing and the writing: not written.
        let other = try shop([:]), otherBook = try XCTUnwrap(madeBook)
        let drawn = try await draw(other)
        try otherBook.updateRecord(.test, collection: "printLog", id: "S-4101") { $0["price"] = .number(230) }
        XCTAssertFalse(try XCTUnwrap(drawn.keep).write(to: otherBook), "it says so, and the paper is drawn again")
        let changed = try await job(other)
        XCTAssertNil(changed["invoiceQr"])

        // Only some of the customers here. The job's own is one of them, or the
        // job says its currency: as ever. Neither: no QR, and why.
        let base = SampleShop.scope()
        var held = base.collections
        held["clients"] = .init(whole: false, sent: 1, available: 9_000)
        let some = BookScope.Taken(collections: held, omitted: base.omitted, takenAt: base.takenAt)
        for known: [String: JSONValue] in [["currency": .null], ["clientId": .string("C-away")]] {
            let drawn = try await draw(try shop(known, scope: some))
            XCTAssertNotNil(drawn.keep)
            XCTAssertNotNil(image(drawn.html))
        }
        let away: [String: JSONValue] = ["currency": .null, "clientId": .string("C-away")]
        let unknown = try await draw(try shop(away, scope: some))
        XCTAssertNil(unknown.keep)
        XCTAssertNil(image(unknown.html))
        XCTAssertTrue(unknown.customerMissing)
        XCTAssertFalse(unknown.html.contains("on this iPhone"), "said to the shop, not on the customer's paper")
        XCTAssertFalse(first.customerMissing)
        // Every customer is here, so that one was deleted: the shop's currency, as the computers say.
        let gone = try await draw(try shop(away))
        XCTAssertNotNil(image(gone.html))
    }

    /// The same invoice's QR as a device that names the shop otherwise made it.
    private func otherSellersQr() async throws -> String {
        try await KhaytEngine().zatcaPayload(sellerName: "Another device", vatNumber: "300000000000003",
                                             timestamp: "2026-10-20", total: "460.00", vatAmount: "0.00")
    }

    /// Looking at an invoice writes nothing. Sharing it keeps its QR: on the
    /// job, stamped, waiting to go to the shop's computer. Shared again,
    /// nothing is written.
    func testSharingTheInvoiceKeepsItsTaxQrForTheComputer() async throws {
        _ = try reader { store in
            guard case .object(var s)? = store["settings"] else { return }
            s["enableZatca"] = .bool(true); s["vat"] = .string("300000000000003"); s["currency"] = .string("SAR")
            store["settings"] = .object(s)
            self.addOrder(&store, ["id": .string("S-4102"), "status": .string("completed"),
                                   "invoiceNumber": .string("INV-2026-0102")])
        }
        let book = try XCTUnwrap(madeBook)
        try book.markSynced(try book.read())
        let settings = ConnectionSettings()
        let saved = (settings.host, settings.pin, settings.isPaired, settings.isSampleShop, settings.pairedByCode)
        defer { (settings.host, settings.pin, settings.isPaired, settings.isSampleShop, settings.pairedByCode) = saved }
        settings.host = ""; settings.pin = ""; settings.isPaired = true; settings.isSampleShop = true; settings.pairedByCode = false
        let api = KhaytAPIClient(settings: settings, book: book)
        func job() throws -> [String: JSONValue] {
            guard case .array(let rows)? = try book.read()["printLog"] else { return [:] }
            for case .object(let o) in rows where o["id"] == .string("S-4102") { return o }
            return [:]
        }
        let asIs = try job()
        guard case .paper(let seen, _) = await api.invoice(orderId: "S-4102").build else { return XCTFail("no paper") }
        XCTAssertEqual(try job(), asIs, "looking is no edit")
        let made = await api.invoiceToShare(orderId: "S-4102")
        guard case .paper(let shared, _) = made.build else { return XCTFail("no paper") }
        XCTAssertFalse(made.qrNotKept)
        XCTAssertEqual(shared.html, seen.html)
        let kept = try job()
        guard case .object(let qr)? = kept["invoiceQr"], case .string(let text)? = qr["text"] else {
            return XCTFail("the QR is not on the job")
        }
        XCTAssertFalse(text.isEmpty)
        XCTAssertEqual(kept["rev"], .number(2), "stamped as an edit")
        let waiting = try await BookReader(book: book).pendingChanges()
        XCTAssertEqual(waiting?.count, 1, "it goes to the shop's computer")
        let again = await api.invoiceToShare(orderId: "S-4102")
        guard case .paper = again.build else { return XCTFail("no paper") }
        XCTAssertEqual(try job(), kept)
    }

    func testAPartialHistoryPrintsNoLoyaltyBadge() async throws {
        let base = SampleShop.scope()
        var held = base.collections
        held["printLog"] = .init(whole: false, sent: 11, available: 900)
        let partial = BookScope.Taken(collections: held, omitted: base.omitted, takenAt: base.takenAt)
        let r = try reader(scope: partial) { store in
            guard case .object(var s)? = store["settings"] else { return }
            s["loyaltyEnabled"] = .bool(true)
            store["settings"] = .object(s)
        }
        XCTAssertFalse(r.holdsAll("printLog"))
        guard case .paper = try await r.invoice(orderId: "S-1036", language: "en") else {
            return XCTFail("a partial book still draws the invoice")
        }
    }

    func testTheShopsFieldsAreEnglishFirst() {
        let fields = ShopFields.document([
            "bizAr": .string("ورشة"), "addrAr": .string("الرياض"), "addrEn": .string(""), "taglineEn": .string("Made here"),
        ])
        XCTAssertEqual(fields["biz"], .string("ورشة"))
        XCTAssertEqual(fields["addr"], .string("الرياض"), "an empty English field falls through")
        XCTAssertEqual(fields["tagline"], .string("Made here"))
        XCTAssertEqual(fields["footer"], .string(""))
    }

    func testTheFileIsNamedAsTheMacNamesIt() {
        XCTAssertEqual(BookReader.invoiceFilename(number: "INV/2026:7", project: nil), "INV-2026-7.pdf")
        XCTAssertEqual(BookReader.invoiceFilename(number: "", project: "Planter"), "Planter.pdf")
    }

    // MARK: - A voided or credited invoice is stamped (Turki, Nov 2026)

    func testAVoidedInvoicePrintsStampedVoidWithItsDay() async throws {
        let r = try reader { store in
            self.addOrder(&store, ["id": .string("S-2101"), "status": .string("completed"), "project": .string("Sign"),
                                   "voidedAt": .string("2026-11-02T09:30:00.000Z"),
                                   "voidedReason": .string("Duplicate invoice"), "paymentStatus": .string("voided")])
            self.addOrder(&store, ["id": .string("S-2102"), "status": .string("completed"), "project": .string("Plain")])
        }
        guard case .paper(let doc, let filename) = try await r.invoice(orderId: "S-2101", language: "en") else {
            return XCTFail("a voided invoice still prints — stamped")
        }
        XCTAssertTrue(doc.html.contains("data-stamp=\"void\""), "the shared document stamps the paper")
        XCTAssertTrue(doc.html.contains("inv-reversal-mark"), "the word across the page")
        XCTAssertTrue(doc.html.contains(">VOID</span>"))
        XCTAssertTrue(doc.html.contains("This invoice was voided on"), "the heading line")
        XCTAssertTrue(doc.html.contains("2026"), "with the day")
        XCTAssertTrue(doc.html.contains("Reason: Duplicate invoice"))
        XCTAssertTrue(doc.html.contains("Sign"), "the shared document is still all there")
        XCTAssertEqual(filename, "S-2101.pdf")

        guard case .paper(let plain, _) = try await r.invoice(orderId: "S-2102", language: "en") else {
            return XCTFail("expected paper")
        }
        XCTAssertFalse(plain.html.contains("inv-reversal"), "a standing invoice carries no stamp")

        guard case .paper(let ar, _) = try await r.invoice(orderId: "S-2101", language: "ar") else {
            return XCTFail("expected paper")
        }
        XCTAssertTrue(ar.html.contains("ملغاة"), "stamped in the paper's language")
        XCTAssertTrue(ar.html.contains("dir=\"rtl\""))
        XCTAssertNil(ar.html.range(of: "[\u{0660}-\u{0669}]", options: .regularExpression), "Western digits")
    }

    func testAFullyCreditedInvoiceIsStampedCreditedAndAPartialCreditIsNot() async throws {
        let r = try reader { store in
            self.addOrder(&store, ["id": .string("S-2201"), "status": .string("completed"), "project": .string("Sign"),
                                   "creditNotes": .array([.object(["id": .string("cn1"), "amount": .number(115)])]),
                                   "creditedAt": .string("2026-11-03T12:00:00.000Z")])
            self.addOrder(&store, ["id": .string("S-2202"), "status": .string("completed"), "project": .string("Half"),
                                   "creditNotes": .array([.object(["id": .string("cn2"), "amount": .number(50)])])])
        }
        guard case .paper(let doc, _) = try await r.invoice(orderId: "S-2201", language: "en") else {
            return XCTFail("expected paper")
        }
        XCTAssertTrue(doc.html.contains("data-stamp=\"credited\""))
        XCTAssertTrue(doc.html.contains(">CREDITED</span>"))
        XCTAssertTrue(doc.html.contains("This invoice was credited in full on"))
        guard case .paper(let half, _) = try await r.invoice(orderId: "S-2202", language: "en") else {
            return XCTFail("expected paper")
        }
        XCTAssertFalse(half.html.contains("inv-reversal"), "a partial credit stamps nothing (lib/invoice-reversal.js)")
    }

    func testTheRulesPlaceholderReasonIsNotPrinted() async throws {
        let r = try reader { store in
            self.addOrder(&store, ["id": .string("S-2301"), "status": .string("completed"), "project": .string("Sign"),
                                   "voidedAt": .string("2026-11-02T09:30:00.000Z"), "voidedReason": .string("Voided")])
        }
        guard case .paper(let doc, _) = try await r.invoice(orderId: "S-2301", language: "en") else {
            return XCTFail("expected paper")
        }
        XCTAssertTrue(doc.html.contains("data-stamp=\"void\""))
        XCTAssertFalse(doc.html.contains("inv-reversal-reason"), "lib/invoice-reversal.js's placeholder is not a reason")
    }

    func testTheStylesheetIsTheDesktops() throws {
        let bundled = InvoicePaper.stylesheet
        XCTAssertTrue(bundled.contains(".inv"), "renderer/invoice.css is bundled and readable")
        let source = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appending(path: "../../renderer/invoice.css").standardized
        XCTAssertEqual(bundled, try String(contentsOf: source, encoding: .utf8),
                       "ios/KhaytCompanion/Resources/invoice.css has drifted from renderer/invoice.css")
    }
}
