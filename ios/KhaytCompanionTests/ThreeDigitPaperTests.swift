import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A job worked to the fils (#3122: `moneyDigits: 3`, a BHD/KWD/OMR job) is
/// invoiced and credited at three digits on the phone: the invoice's figures,
/// and a credit note for the whole of it, which leaves nothing owing.
final class ThreeDigitPaperTests: XCTestCase {
    private static let sharedEngine = Result { try KhaytEngine() }

    private func bhdJob(_ extra: [String: JSONValue] = [:]) -> [String: JSONValue] {
        var o: [String: JSONValue] = ["id": .string("B-1"), "status": .string("completed"), "project": .string("Bracket"),
                                      "date": .string("2026-12-01"), "price": .number(12.345), "currency": .string("BHD"),
                                      "moneyDigits": .number(3), "invoiceNumber": .string("INV-2026-0007"), "rev": .number(1)]
        for (k, v) in extra { o[k] = v }
        return o
    }

    /// A manager's received amount is sent at the job's digits (#3136 review),
    /// as the Mac's route rounds it: a dinar job's 10.342 is never 10.34.
    func testAManagersPaymentIsSentAtTheJobsDigits() {
        XCTAssertEqual(InvoiceTaxStamp.liveDigits(.object(bhdJob())), 3)
        XCTAssertEqual(KhaytAPIClient.receivedAmount(10.342, digits: 3), 10.342, accuracy: 1e-9)
        XCTAssertEqual(KhaytAPIClient.receivedAmount(0.002, digits: 3), 0.002, accuracy: 1e-9, "a fils left is payable")
        XCTAssertEqual(KhaytAPIClient.receivedAmount(10.342, digits: 2), 10.34, accuracy: 1e-9)
        XCTAssertEqual(KhaytAPIClient.receivedAmount(10.342, digits: 0), 10.34, accuracy: 1e-9, "two unless three")
    }

    func testTheJobsDigits() {
        XCTAssertEqual(BookReader.orderDigits(bhdJob()), 3)
        XCTAssertEqual(BookReader.orderDigits(["moneyDigits": .number(2)]), 2)
        XCTAssertEqual(BookReader.orderDigits([:]), 2)
        // A usable stamp decides: with digits 3, three; issued before #3122
        // (no digits), two — even on a job frozen at moneyDigits 3, as the
        // desktop and the Mac read it. An unusable stamp falls to moneyDigits.
        let stamp: [String: JSONValue] = ["name": .string("VAT"), "mode": .string("inclusive"), "registration": .string("VAT No."),
                                          "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"), "percent": .number(10)])]),
                                          "vatNumber": .string(""), "seller": .object(["bizEn": .string("Ward")])]
        var three = stamp; three["digits"] = .number(3)
        XCTAssertEqual(BookReader.orderDigits(["invoiceTax": .object(three)]), 3)
        XCTAssertEqual(BookReader.orderDigits(["invoiceTax": .object(stamp), "moneyDigits": .number(3)]), 2,
                       "a pre-#3122 stamp stays at two")
        XCTAssertEqual(BookReader.orderDigits(["invoiceTax": .object(["digits": .number(3)]), "moneyDigits": .number(3)]), 3,
                       "an unusable stamp: the job's own digits")
        XCTAssertEqual(BookReader.amount(12.345, digits: 3), "12.345")
        XCTAssertEqual(BookReader.amount(12.345), "12.35", "two, as before, by default")
    }

    func testAThreeDigitInvoiceStatesItsFils() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "bhd-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        try book.replace(with: ["settings": .object(["bizEn": .string("Ward"), "currency": .string("BHD"),
                                                     "enableVat": .bool(true), "vatRate": .number(10)]),
                                "printLog": .array([.object(bhdJob())]), "clients": .array([])], scope: nil)
        switch try await BookReader(book: book).invoice(orderId: "B-1", language: "en") {
        case .paper(let doc, _):
            XCTAssertTrue(doc.html.contains("12.345"), "the total to the fils")
            XCTAssertTrue(doc.html.contains("<td class=\"amount\">12.345"), "the line at the fils")
            XCTAssertFalse(doc.html.contains("<td class=\"amount\">12.35 "), "not the line at two")
        case .refused(let why):
            XCTFail("refused: \(why)")
        }
    }

    /// Fable's #3136 finding: a BHD 12.345 job credited in full made a 12.35
    /// note (A/R −0.005). With the job's digits the note is 12.345, and
    /// nothing is left to credit.
    func testAFullCreditAtThreeDigitsLeavesNothing() async throws {
        let engine = try Self.sharedEngine.get()
        let job: JSONValue = .object(bhdJob())
        let room = try await engine.creditRoom(job, digits: 3)
        XCTAssertEqual(room, 12.345)
        let out = try await engine.creditNote(job, amount: 12.345, reason: "", now: Date(), id: "CN-1",
                                              year: 2026, digits: 3)
        XCTAssertTrue(out.ok)
        guard case .object(let n)? = out.note else { return XCTFail("no note") }
        XCTAssertEqual(n["amount"], .number(12.345))
        XCTAssertNotNil(out.number, "numbered: a fils of room is room")
        let left = try await engine.creditRoom(out.order, digits: 3)
        XCTAssertEqual(left, 0)
        // Without digits, as before: two.
        let two = try await engine.creditRoom(job)
        XCTAssertEqual(two, 12.35)
    }
    /// test/fixtures/three-digit-vectors.json: every story's paper, as the
    /// phone works it out — the job's digits from the job alone, the invoice
    /// split at them, and each credit note issued through the engine in the
    /// invoice's tax — printed as the vectors' `paper` strings.
    func testTheSharedStoriesPrintAsTheVectorsSay() async throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/three-digit-vectors.json")
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let stories)? = root["vectors"] else { return XCTFail("no vectors") }
        XCTAssertGreaterThanOrEqual(stories.count, 11)
        let engine = try Self.sharedEngine.get()
        func n(_ v: JSONValue?) -> Double { if case .number(let x)? = v { return x }; return .nan }
        func s(_ v: JSONValue?) -> String? { if case .string(let x)? = v { return x }; return nil }
        for case .object(let c) in stories {
            let name = s(c["name"]) ?? "?"
            var order: [String: JSONValue] = ["id": .string("J1"), "price": c["price"] ?? .null,
                                              "currency": c["currency"] ?? .null, "status": .string("completed"),
                                              "date": .string("2026-11-28")]
            if let md = c["moneyDigits"], md != .null { order["moneyDigits"] = md }
            if let st = c["stamp"], st != .null { order["invoiceTax"] = st }
            let digits = BookReader.orderDigits(order)
            XCTAssertEqual(Double(digits), n(c["digits"]), "\(name): the job's digits")
            // The tax the invoice is in: its stamp, else the shop's, at the job's digits.
            let source = (c["stamp"].flatMap { $0 == .null ? nil : $0 }) ?? c["tax"] ?? .null
            let decoded = try JSONDecoder().decode(TaxProfile.self, from: JSONEncoder().encode(source))
            let profile = TaxProfile(name: decoded.name, mode: decoded.mode, registration: decoded.registration,
                                     rates: decoded.rates, digits: decoded.digits ?? (digits == 3 ? 3 : nil))
            let split = try await engine.computeTax(n(c["price"]), profile: profile)
            guard case .object(let paper)? = c["paper"] else { return XCTFail(name) }
            XCTAssertEqual(BookReader.amount(split.subtotal, digits: digits), s(paper["net"]), "\(name): net")
            XCTAssertEqual(BookReader.amount(split.taxTotal, digits: digits), s(paper["vat"]), "\(name): VAT")
            XCTAssertEqual(BookReader.amount(split.subtotal + split.taxTotal, digits: digits), s(paper["total"]), "\(name): total")

            var job: JSONValue = .object(order)
            var printed: [String] = []
            if case .array(let notes)? = c["notes"] {
                for (i, item) in notes.enumerated() {
                    guard case .object(let note) = item else { continue }
                    let amount = n(note["amount"])
                    if note["stamped"] != .bool(true) {
                        guard case .object(var o) = job else { break }
                        var list: [JSONValue] = []
                        if case .array(let had)? = o["creditNotes"] { list = had }
                        list.append(.object(["id": .string("old\(i)"), "amount": .number(amount)]))
                        o["creditNotes"] = .array(list)
                        job = .object(o)
                        printed.append(BookReader.amount(amount, digits: digits))
                        continue
                    }
                    let out = try await engine.creditNote(job, amount: amount, reason: "", now: Date(), id: "n\(i)",
                                                          tax: profile, digits: digits)
                    XCTAssertTrue(out.ok, "\(name): note \(i)")
                    job = out.order
                    guard case .object(let made)? = out.note, case .object(let vat)? = made["vat"] else {
                        XCTFail("\(name): note \(i) not stamped"); continue
                    }
                    XCTAssertEqual(vat["net"], note["net"], "\(name): note \(i) net")
                    XCTAssertEqual(vat["vat"], note["vat"], "\(name): note \(i) VAT")
                    printed.append(BookReader.amount(n(vat["total"]), digits: digits))
                }
            }
            if case .array(let want)? = paper["notes"] {
                XCTAssertEqual(printed, want.compactMap(s), "\(name): the notes printed")
            }
        }
    }
    /// The phone issues a BHD credit note at the job's digits: 12.345 in
    /// full, nothing left, the paper to the fils.
    func testThePhoneCreditsAThreeDigitJobInFull() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "bhdcn-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        try book.replace(with: ["settings": .object(["bizEn": .string("Ward"), "currency": .string("BHD")]),
                                "printLog": .array([.object(bhdJob())]), "clients": .array([]), "wasteLog": .array([])], scope: nil)
        let engine = try Self.sharedEngine.get()
        let reader = BookReader(book: book)
        let before = try await reader.reversalState(orderId: "B-1")
        XCTAssertEqual(before?.room, 12.345)
        let out = try await BookWriter(book: book).issueCreditNote(orderId: "B-1", amount: 12.345, reason: "", engine: engine,
                                                                   nothingLeft: "nothing", seenRoom: 12.345)
        guard case .object(let n)? = out.note, case .string(let id)? = n["id"] else { return XCTFail("no note") }
        XCTAssertEqual(n["amount"], .number(12.345))
        let after = try await reader.reversalState(orderId: "B-1")
        XCTAssertEqual(after?.room, 0)
        guard case .paper(let doc, _) = try await reader.creditNotePaper(orderId: "B-1", noteId: id, language: "en") else {
            return XCTFail("no paper")
        }
        XCTAssertTrue(doc.html.contains("12.345"), "the note's paper at the fils")
        XCTAssertFalse(doc.html.contains("12.35"), "never rounded to two")
    }
    /// A note issued before stamps (no snapshot, no VAT) on a BHD job reprints
    /// at the job's digits: the paper is the total alone, to the fils.
    func testAnUnstampedBHDNoteReprintsAtTheFils() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "bhdold-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        var job = bhdJob()
        job["creditNotes"] = .array([.object(["id": .string("CN-old"), "amount": .number(12.345), "reason": .string("x"),
                                              "issuedAt": .string("2026-12-01T10:00:00.000Z")])])
        let book = CompanionBook(directory: dir)
        try book.replace(with: ["settings": .object(["bizEn": .string("Ward"), "currency": .string("BHD")]),
                                "printLog": .array([.object(job)]), "clients": .array([]), "wasteLog": .array([])], scope: nil)
        guard case .paper(let doc, _) = try await BookReader(book: book).creditNotePaper(orderId: "B-1", noteId: "CN-old", language: "en") else {
            return XCTFail("refused")
        }
        XCTAssertTrue(doc.html.contains("12.345"), "the old note at the fils")
        XCTAssertFalse(doc.html.contains("12.35<") || doc.html.contains("12.35 "), "never at two")
    }
    /// A proforma's digits are the job's own, never its stamp's: a job frozen
    /// at moneyDigits 3 with a pre-#3122 stamp is invoiced at two but its
    /// proforma is at three, as the desktop and the Mac draw them.
    func testAProformaIsAtTheJobsOwnDigits() async throws {
        let stamp: JSONValue = .object(["name": .string("VAT"), "mode": .string("inclusive"), "registration": .string("VAT No."),
                                        "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"), "percent": .number(10)])]),
                                        "vatNumber": .string(""), "seller": .object(["bizEn": .string("Ward")])])
        let job = bhdJob(["invoiceTax": stamp])
        XCTAssertEqual(BookReader.orderDigits(job), 2)
        XCTAssertEqual(InvoiceTaxStamp.liveDigits(.object(job)), 3)
        let dir = FileManager.default.temporaryDirectory.appending(path: "bhdpf-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        // In work, stamped before #3122: its invoice reads two, its proforma three.
        var quote = job
        quote["status"] = .string("printing")
        try book.replace(with: ["settings": .object(["bizEn": .string("Ward"), "currency": .string("BHD")]),
                                "printLog": .array([.object(quote)]), "clients": .array([])], scope: nil)
        if case .paper(let doc, _) = try await BookReader(book: book).invoice(orderId: "B-1", language: "en", proforma: true) {
            XCTAssertTrue(doc.html.contains("12.345"), "the proforma at the fils")
        } else {
            XCTFail("no proforma")
        }
    }
}
