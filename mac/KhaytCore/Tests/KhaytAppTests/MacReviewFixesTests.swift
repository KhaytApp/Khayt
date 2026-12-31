import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The October 2026 review of the Mac app: an accepted quote invoiced as
/// `QUO-…`, a per-kilo price read off what is left on the roll, a search box
/// that was a picture of one, report labels that named two figures one word,
/// colour pills squeezed empty, a library search that cared how Arabic was
/// typed, and "VAT" in English on an Arabic job.
@MainActor
struct MacReviewFixesTests {

    // MARK: - 1. An accepted quote is numbered by the invoice counter

    static func quoteBook(status: String = "quote", extra: [String: JSONValue] = [:]) -> [String: JSONValue] {
        var job: [String: JSONValue] = [
            "id": .string("QUO-2026-0007"), "project": .string("Lamp"), "status": .string(status),
            "price": .number(100), "parts": .array([]),
            "invoiceNum": .null, "invoiceNumber": .null,
        ]
        for (k, v) in extra { job[k] = v }
        return [
            "printLog": .array([.object(job)]),
            "inventory": .array([]), "consumables": .array([]), "machines": .array([]),
            "clients": .array([]),
            "settings": .object(["invNumNext": .number(12), "invNumYear": .number(2026)]),
        ]
    }

    static func job(_ root: [String: JSONValue]) -> [String: JSONValue]? {
        guard case .array(let rows)? = root["printLog"], case .object(let job)? = rows.first else { return nil }
        return job
    }

    static func counter(_ root: [String: JSONValue]) -> JSONValue? {
        guard case .object(let s)? = root["settings"] else { return nil }
        return s["invNumNext"]
    }

    @Test("a quote moved to Pending is given the next invoice number, in the same write")
    func moveOutOfQuoteNumbersIt() async throws {
        let engine = try KhaytEngine()
        let words = Words()
        await words.load("en", engine: engine)
        var root = Self.quoteBook()
        _ = try await Shop.applyMove(to: &root, id: "QUO-2026-0007", stage: .pending,
                                     engine: engine, words: words)
        let job = try #require(Self.job(root))
        let year = Calendar.book.component(.year, from: Date())
        let expected = "INV-\(year)-" + (year == 2026 ? "0012" : "0001")
        #expect(job["invoiceNumber"] == .string(expected))
        #expect(job["invoiceNum"] == .string(expected))
        #expect(job["id"] == .string("QUO-2026-0007"), "the id is the record's key and is not renumbered")
        let next = Self.counter(root)
        #expect(next == .number(year == 2026 ? 13 : 2), "the counter that issued it moved in the same write")
    }

    @Test("undoing the approval keeps the number; approving again reuses it")
    func undoKeepsTheNumber() async throws {
        let engine = try KhaytEngine()
        let words = Words()
        await words.load("en", engine: engine)
        var root = Self.quoteBook()
        if case .object(var s)? = root["settings"] {
            s["invNumNext"] = .number(1)
            s["invNumYear"] = .number(Double(Calendar.book.component(.year, from: Date())))
            root["settings"] = .object(s)
        }
        let out = try await Shop.applyMove(to: &root, id: "QUO-2026-0007", stage: .pending,
                                           engine: engine, words: words)
        let moved = try #require(Self.job(root))
        let number = moved["invoiceNumber"]
        let year = Calendar.book.component(.year, from: Date())
        #expect(number == .string("INV-\(year)-0001"))
        #expect(Self.counter(root) == .number(2))

        _ = Shop.undoing(out.undo, in: &root)
        let undone = try #require(Self.job(root))
        #expect(undone["status"] == .string("quote"), "the undo put the status back")
        #expect(undone["invoiceNumber"] == number, "and left the number on the job")
        #expect(undone["invoiceNum"] == number)
        for key in ["issuedAt", "numberedBy", "issueDate"] {
            #expect(undone[key] == moved[key], "when and where it was issued goes with it: \(key)")
        }
        #expect(Self.counter(root) == .number(2), "the counter has no gap and no rewind")

        _ = try await Shop.applyMove(to: &root, id: "QUO-2026-0007", stage: .pending,
                                     engine: engine, words: words)
        let again = try #require(Self.job(root))
        #expect(again["invoiceNumber"] == number, "approving again spends no second number")
        #expect(Self.counter(root) == .number(2))
    }

    @Test("a phone job numbered by a move here keeps its flag through the undo, and is owed nothing (Fable, #3493)")
    func undoKeepsNumberedOnArrival() async throws {
        let engine = try KhaytEngine()
        let words = Words()
        await words.load("en", engine: engine)
        var root = Self.quoteBook(extra: ["numberOwed": .string(Shop.linkedComputerId())])
        let out = try await Shop.applyMove(to: &root, id: "QUO-2026-0007", stage: .pending,
                                           engine: engine, words: words)
        let moved = try #require(Self.job(root))
        #expect(moved["numberedOnArrival"] == .bool(true), "numbered here as the computer it names")
        #expect(moved["numberOwed"] == nil)
        let number = moved["invoiceNumber"]

        _ = Shop.undoing(out.undo, in: &root)
        let undone = try #require(Self.job(root))
        #expect(undone["status"] == .string("quote"), "the undo put the status back")
        #expect(undone["invoiceNumber"] == number, "and left the number")
        #expect(undone["numberedOnArrival"] == .bool(true), "and the flag the paper prints by")
        #expect(undone["numberOwed"] == nil, "and owes nothing: no marker put back on a numbered job")
    }

    @Test("approving on the board stamps the buyer and the kind; undoing keeps them (#2930 third read)")
    func boardApprovalStampsTheBuyer() async throws {
        let engine = try KhaytEngine()
        let words = Words()
        await words.load("en", engine: engine)
        var root = Self.quoteBook(extra: ["clientId": .string("C2")])
        root["clients"] = .array([.object(["id": .string("C2"), "name": .string("Acme Trading"),
                                           "cr": .string("1010123456"), "vat": .string("300000000000003")])])
        if case .object(var s)? = root["settings"] {
            s["enableZatca"] = .bool(true)
            root["settings"] = .object(s)
        }
        let buyer = JSONValue.object(["cr": .string("1010123456"), "vat": .string("300000000000003")])
        let out = try await Shop.applyMove(to: &root, id: "QUO-2026-0007", stage: .pending,
                                           engine: engine, words: words)
        let moved = try #require(Self.job(root))
        #expect(moved["invoiceBuyer"] == buyer)
        #expect(moved["invoiceType"] == .string("simplified"))

        _ = Shop.undoing(out.undo, in: &root)
        let undone = try #require(Self.job(root))
        #expect(undone["status"] == .string("quote"))
        #expect(undone["invoiceBuyer"] == buyer, "the undo keeps what was issued with the number")
        #expect(undone["invoiceType"] == .string("simplified"))
    }

    @Test("an early stamp on the quote is dropped by its first number, and the undo does not bring it back (#3251 review)")
    func earlyStampDroppedAndNotUndone() async throws {
        let engine = try KhaytEngine()
        let words = Words()
        await words.load("en", engine: engine)
        // Stamped before it had a number (an empty buyer and a kind), its customer not in the book, ZATCA off.
        let earlyBuyer = JSONValue.object(["cr": .string(""), "vat": .string("")])
        var root = Self.quoteBook(extra: ["clientId": .string("C-gone"), "invoiceBuyer": earlyBuyer,
                                          "invoiceType": .string("simplified"),
                                          "invoiceQr": .object(["text": .string("early")])])
        let out = try await Shop.applyMove(to: &root, id: "QUO-2026-0007", stage: .pending,
                                           engine: engine, words: words)
        let moved = try #require(Self.job(root))
        #expect(moved["invoiceNumber"] != nil)
        #expect(moved["invoiceBuyer"] == nil, "never an empty buyer kept from before the number")
        #expect(moved["invoiceType"] == nil, "no kind without ZATCA")

        _ = Shop.undoing(out.undo, in: &root)
        let undone = try #require(Self.job(root))
        #expect(undone["status"] == .string("quote"))
        #expect(undone["invoiceBuyer"] == nil, "the undo leaves the early stamp gone")
        #expect(undone["invoiceType"] == nil)
        #expect(moved["invoiceQr"] == nil && undone["invoiceQr"] == nil, "nor a QR from before the number")

        // The customer in the book: the buyer of now replaces the early one.
        var withBuyer = Self.quoteBook(extra: ["clientId": .string("C2"), "invoiceBuyer": earlyBuyer])
        withBuyer["clients"] = .array([.object(["id": .string("C2"), "name": .string("Acme Trading"),
                                                "cr": .string("1010123456"), "vat": .string("300000000000003")])])
        _ = try await Shop.applyMove(to: &withBuyer, id: "QUO-2026-0007", stage: .pending,
                                     engine: engine, words: words)
        let stamped = try #require(Self.job(withBuyer))
        #expect(stamped["invoiceBuyer"] == .object(["cr": .string("1010123456"), "vat": .string("300000000000003")]))
    }

    @Test("Renumber stamps the buyer from the book's customers, and an invoice issued without a number keeps its stamp (#3255 review)")
    func renumberStampsBuyerAndKeepsLegacy() async throws {
        let engine = try KhaytEngine()
        let buyer = JSONValue.object(["id": .string("C2"), "name": .string("Acme Trading"),
                                      "cr": .string("1010123456"), "vat": .string("300000000000003")])
        let accepted = Self.quoteBook(status: "pending", extra: ["clientId": .string("C2"),
                                                                 "quoteAcceptedAt": .string("2026-12-10")])
        let order = try #require(accepted["printLog"].flatMap { if case .array(let r) = $0 { return r.first } else { return nil } })
        guard case .object(let settings)? = accepted["settings"] else { Issue.record("no settings"); return }

        let withClients = try await engine.renumber(order: order, settings: settings, orders: [order], year: 2026, clients: [buyer])
        guard case .object(let stamped) = withClients.order else { Issue.record("no order"); return }
        #expect(withClients.number != nil)
        #expect(stamped["invoiceBuyer"] == .object(["cr": .string("1010123456"), "vat": .string("300000000000003")]),
                "a first number stamps the buyer of now, as the desktop does")

        // An invoice from before the number fields existed, with a credit note that stamped its tax at 15%:
        // the shop at 5% now, Renumber keeps the 15% its credit note says.
        let tax15 = JSONValue.object(["name": .string("VAT"), "rates": .array([.object(["percent": .number(15)])])])
        let legacy = JSONValue.object(["id": .string("INV-2024-0012"), "status": .string("completed"), "price": .number(100),
                                       "clientId": .string("C2"), "invoiceTax": tax15,
                                       "creditNotes": .array([.object(["id": .string("cn-1"), "amount": .number(10)])])])
        var now = settings
        now["enableVat"] = .bool(true); now["vatRate"] = .number(5)
        let kept = try await engine.renumber(order: legacy, settings: now, orders: [legacy], year: 2026, clients: [buyer])
        guard case .object(let legacyOut) = kept.order else { Issue.record("no order"); return }
        #expect(kept.number != nil)
        #expect(legacyOut["invoiceTax"] == tax15, "the invoice agrees with its own credit note")

        // The Shop passes the book's customers (a source check: renumberJob needs a live store).
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../Sources/KhaytApp/Shop+Jobs.swift"), encoding: .utf8)
        #expect(src.contains("clients: Self.rows(root, \"clients\"))"))
    }

    @Test("a quote cancelled is not given a number")
    func cancelledQuoteIsNotNumbered() async throws {
        let engine = try KhaytEngine()
        let words = Words()
        await words.load("en", engine: engine)
        var root = Self.quoteBook()
        _ = try await Shop.applyMove(to: &root, id: "QUO-2026-0007", stage: .cancelled,
                                     engine: engine, words: words)
        let job = try #require(Self.job(root))
        #expect(job["invoiceNumber"] == .null)
        #expect(Self.counter(root) == .number(12))
    }

    @Test("the customer's LAN approval numbers the job and advances the counter")
    func lanApprovalNumbersIt() async throws {
        let engine = try KhaytEngine()
        var root = Self.quoteBook()
        let approved = try await Shop.applyQuoteApproval(into: &root, engine: engine, jobId: "QUO-2026-0007",
                                                         nowIso: "2026-10-15T09:00:00.000Z")
        guard case .object(let order)? = approved else { Issue.record("no order"); return }
        #expect(order["invoiceNumber"] == .string("INV-2026-0012"))
        #expect(Self.job(root)?["invoiceNumber"] == .string("INV-2026-0012"), "the book holds the number too")
        #expect(Self.counter(root) == .number(13))
        // And the move goes on the job's trail, as Electron's renderer writes it.
        guard case .array(let trail)? = order["statusHistory"], case .object(let last)? = trail.last else {
            Issue.record("no status history"); return
        }
        #expect(last["status"] == .string("pending"))
        #expect(last["at"] == .string("2026-10-15T09:00:00.000Z"))
    }

    @Test("a LAN approval owes the quote_approved webhook in the desktop's shape")
    func lanApprovalOwesItsWebhook() async throws {
        let engine = try KhaytEngine()
        let job: JSONValue = .object(["id": .string("QUO-2026-0007"), "project": .string("Bracket"),
                                      "client": .string("Acme"), "status": .string("pending")])
        let settings: [String: JSONValue] = ["webhooks": .object([
            "enabled": .bool(true),
            "subscriptions": .array([.object(["id": .string("s1"), "url": .string("https://example.com/h"),
                                              "events": .array([.string("quote_approved")])])]),
        ])]
        let owed = try await engine.webhookDeliveries(
            order: job, effects: [WebhookEffect(kind: "webhook", event: "quote_approved", newStatus: nil)],
            settings: settings, shopName: "Khayt", clientName: "Acme", currency: "SAR",
            at: "2026-10-15T09:00:00.000Z", nowMs: 0)
        #expect(owed.count == 1)
        guard case .object(let wire)? = owed.first?.body, case .object(let body)? = wire["payload"],
              case .object(let payload)? = body["payload"] else { Issue.record("no payload"); return }
        #expect(payload["orderId"] == .string("QUO-2026-0007"))
        #expect(payload["newStatus"] == nil)
    }

    @Test("an approval refused changes nothing in the book")
    func refusedApprovalWritesNoCounter() async throws {
        let engine = try KhaytEngine()
        var root = Self.quoteBook(status: "pending")
        let result = try await engine.lanQuoteApply(store: .object(root), orderId: "QUO-2026-0007",
                                                    nowIso: "2026-10-15T09:00:00.000Z")
        #expect(result.error == "cannot_approve")
        let approved = try await Shop.applyQuoteApproval(into: &root, engine: engine, jobId: "QUO-2026-0007",
                                                         nowIso: "2026-10-15T09:00:00.000Z")
        #expect(approved == nil)
        #expect(root == Self.quoteBook(status: "pending"))
    }

    @Test("the shape an older build left — approved, no number — is owed one, once")
    func oldBookIsHealedOnIssue() async throws {
        let engine = try KhaytEngine()
        let old = JSONValue.object([
            "id": .string("QUO-2026-0003"), "status": .string("completed"),
            "quoteAcceptedAt": .string("2026-09-02"), "clientApprovedAt": .string("2026-09-02T10:00:00.000Z"),
        ])
        let settings: [String: JSONValue] = ["invNumNext": .number(40), "invNumYear": .number(2026)]
        let owed = try await engine.invoiceNumberOwed(order: old, settings: settings)
        #expect(owed)
        let first = try await engine.ensureInvoiceNumber(order: old, settings: settings, year: 2026)
        #expect(first.number == "INV-2026-0040")
        guard case .object(let after) = first.settings else { Issue.record("no settings"); return }
        let again = try await engine.ensureInvoiceNumber(order: first.order, settings: after, year: 2026)
        #expect(again.number == nil, "a second issue spends no second number")
    }

    @Test("an invoice the Mac issues carries the buyer's numbers and its kind, as issued (#2930 read)")
    func macIssuedInvoiceIsStamped() async throws {
        let engine = try KhaytEngine()
        let job = JSONValue.object([
            "id": .string("QUO-2026-0009"), "status": .string("completed"), "clientId": .string("C2"),
            "quoteAcceptedAt": .string("2026-12-02"), "clientApprovedAt": .string("2026-12-02T10:00:00.000Z"),
        ])
        let buyer = JSONValue.object(["id": .string("C2"), "name": .string("Acme Trading"),
                                      "cr": .string("1010123456"), "vat": .string("300000000000003")])
        let settings: [String: JSONValue] = ["invNumNext": .number(7), "invNumYear": .number(2026), "enableZatca": .bool(true)]
        let issued = try await engine.ensureInvoiceNumber(order: job, settings: settings, year: 2026, clients: [buyer])
        #expect(issued.number == "INV-2026-0007")
        guard case .object(let o) = issued.order else { Issue.record("no order"); return }
        #expect(o["invoiceType"] == .string("simplified"))
        #expect(o["invoiceBuyer"] == .object(["cr": .string("1010123456"), "vat": .string("300000000000003")]))
    }

    @Test("the sheet's number is the document's: invoice number for an accepted quote, id for a quote")
    func sheetNumberFollowsTheDocument() async throws {
        let shop = Shop()
        await shop.load(.sample)
        let accepted = JSONValue.object(["id": .string("QUO-2026-0007"), "status": .string("pending"),
                                         "quoteAcceptedAt": .string("2026-10-01"),
                                         "invoiceNumber": .string("INV-2026-0031")])
        let quote = JSONValue.object(["id": .string("QUO-2026-0008"), "status": .string("quote"),
                                      "invoiceNumber": .string("INV-2026-0031")])
        let older = JSONValue.object(["id": .string("QUO-2026-0007"), "status": .string("completed"),
                                      "invoiceNum": .string("INV-2026-0030")])
        let acceptedNumber = await shop.invoiceNumbering(of: accepted)
        let quoteNumber = await shop.invoiceNumbering(of: quote)
        let olderNumber = await shop.invoiceNumbering(of: older)
        #expect(acceptedNumber == .number("INV-2026-0031"))
        #expect(quoteNumber == .number("QUO-2026-0008"))
        #expect(olderNumber == .number("INV-2026-0030"))
        let name = InvoiceSheet.filename(nil, words: shop.words, number: "INV-2026-0031")
        #expect(name == "INV-2026-0031.pdf")
    }

    @Test("a plain job keeps printing its id when the shop's invoice prefix is its own (review B1)")
    func customPrefixKeepsTheId() async throws {
        let shop = Shop()
        await shop.load(.sample)
        let plain = JSONValue.object(["id": .string("ATH-2026-0012"), "status": .string("pending"),
                                      "invoiceNum": .string("INV-2026-0012"),
                                      "invoiceNumber": .string("INV-2026-0012")])
        let printed = await shop.invoiceNumbering(of: plain)
        #expect(printed == .number("ATH-2026-0012"))
    }

    @Test("a viewer who cannot number an accepted quote is told so, and no QUO-numbered invoice is drawn")
    func notIssuedWhenTheViewerCannotWrite() async throws {
        // The sample shop cannot be changed, so `issueInvoiceNumberIfOwed`
        // gives nothing; the job is still owed its number afterwards.
        let shop = Shop()
        await shop.load(.sample)
        #expect(!shop.canMoveJobs)
        let owed = JSONValue.object(["id": .string("QUO-2026-0007"), "status": .string("pending"),
                                     "quoteAcceptedAt": .string("2026-10-01")])
        let numbering = await shop.invoiceNumbering(of: owed)
        #expect(numbering == .notIssued)
        // An unapproved quote On hold is not owed one: it prints as itself.
        let held = JSONValue.object(["id": .string("ATH-2026-0014"), "status": .string("on_hold"),
                                     "hasQuote": .bool(true)])
        let heldNumber = await shop.invoiceNumbering(of: held)
        #expect(heldNumber == .number("ATH-2026-0014"))
        let en = shop.words.callIt("mac.invoice_not_issued")
        #expect(en == "Invoice number not issued yet")
    }

    @Test("invoiceNumberOwed: On hold with a quote and no yes is owed nothing; hasQuote alone decides nothing")
    func unapprovedHeldQuoteIsNotOwed() async throws {
        let engine = try KhaytEngine()
        let settings: [String: JSONValue] = ["invNumNext": .number(7), "invNumYear": .number(2026)]
        let held = JSONValue.object(["id": .string("QUO-2026-0014"), "status": .string("on_hold"),
                                     "hasQuote": .bool(true)])
        let approved = JSONValue.object(["id": .string("ATH-2026-0015"), "status": .string("on_hold"),
                                         "hasQuote": .bool(true), "clientApprovedAt": .string("2026-10-02T08:00:00Z")])
        let heldOwed = try await engine.invoiceNumberOwed(order: held, settings: settings)
        let approvedOwed = try await engine.invoiceNumberOwed(order: approved, settings: settings)
        #expect(!heldOwed)
        #expect(approvedOwed)
    }

    static func order(id: String, status: String) throws -> Order {
        let json: [String: Any] = ["id": id, "status": status, "project": "Lamp", "price": 100, "parts": []]
        return try JSONDecoder().decode(Order.self, from: JSONSerialization.data(withJSONObject: json))
    }

    // MARK: - 2. Per kilo is over what the roll held

    @Test("a half-used roll costs per kilo what the same roll cost new")
    func perKiloUsesTheFullSpool() {
        let halfUsed = SpoolSheet.perKilo(cost: 80, isNew: false, weight: 500, fullWeight: 1000)
        #expect(halfUsed == 80)
        let new = SpoolSheet.perKilo(cost: 80, isNew: true, weight: 1000, fullWeight: 0)
        #expect(new == 80)
        let unknown = SpoolSheet.perKilo(cost: 80, isNew: false, weight: 500, fullWeight: 0)
        #expect(unknown == nil, "no full weight is no figure, not the remainder's")
    }

    // MARK: - 6. Pills drop whole

    @Test("colour pills are offered two, then one, then none — never cut short")
    func pillChoicesDropWhole() {
        let three = JobTitleCell.pillChoices(["sand", "black", "red"])
        #expect(three == [["sand", "black"], ["sand"], []])
        #expect(JobTitleCell.pillChoices([]) == [[]])
    }

    // MARK: - 7. Library search

    @Test("Arabic spelled either way, width and case are one search")
    func searchFolds() {
        #expect(SearchText.contains("أحمد", "احمد"))
        #expect(SearchText.contains("إطار", "اطار"))
        #expect(SearchText.contains("آلة", "الة"))
        #expect(SearchText.contains("مكتبة", "مكتبه"))
        #expect(SearchText.contains("مستشفى", "مستشفي"))
        #expect(SearchText.contains("أَحْمَد", "احمد"))
        #expect(SearchText.contains("ＰＬＡ", "pla"))
        #expect(SearchText.contains("Café", "CAFE"))
        #expect(!SearchText.contains("benchy", "boat"))
    }

    @Test("a renamed model is still found by its file's name")
    func searchFindsTheFileName() throws {
        let json: [String: Any] = ["id": "m1", "name": "Boat",
                                   "sourceFile": ["filename": "Benchy_v3_0.4mm.3mf"]]
        let file = try JSONDecoder().decode(LibraryFile.self, from: JSONSerialization.data(withJSONObject: json))
        #expect(file.matches(search: "benchy"))
        #expect(file.matches(search: "BOAT"))
        #expect(!file.matches(search: "lamp"))
    }

    // MARK: - 5 and 8. Words

    @Test("the tax line is labelled in the app's language")
    func taxLabelIsArabicInArabic() async throws {
        let engine = try KhaytEngine()
        let words = Words()
        await words.load("ar", engine: engine)
        let label = Shop.taxLabel("VAT", words: words)
        #expect(label == "ضريبة القيمة المضافة")
        #expect(Shop.taxLabel("GST", words: words) == "GST", "a name the catalogue has no word for stays as written")
    }

    @Test("the reports name what each figure is, in both languages")
    func reportWords() async throws {
        let engine = try KhaytEngine()
        let en = Words()
        await en.load("en", engine: engine)
        let ar = Words()
        await ar.load("ar", engine: engine)
        #expect(en.callIt("mac.pnl_col_margin") == "Gross %")
        #expect(ar.callIt("mac.pnl_col_margin") == "مجمل الربح")
        #expect(en.callIt("mac.pnl_col_operating") == "Operating costs")
        #expect(ar.callIt("mac.pnl_col_operating") == "تكاليف التشغيل")
        let heading = Reports.Totals.netHeading(en)
        #expect(heading == "Net Income · all time")
    }
}
