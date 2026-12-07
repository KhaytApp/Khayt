import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A credit note issued and printed on the phone (#3119/#3132): what it
/// reverses is worked out in the tax the INVOICE was issued with
/// (`order.invoiceTax`, #3120), stamped on the note with the seller's VAT
/// number and address, and printed with Net / VAT / Total and its ZATCA
/// Phase 1 QR. The figures themselves are the shared vectors'
/// (`CreditNoteVatVectorTests`); this holds the phone's wiring to them.
final class CreditNoteVatOnThePhoneTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var reader: BookReader!
    private static let sharedEngine = Result { try KhaytEngine() }
    private var engine: KhaytEngine!

    /// The shop as it was when J-1 was invoiced: 15% inclusive, its first VAT number.
    private static let then: [String: JSONValue] = [
        "bizEn": .string("Ward Print"), "addrEn": .string("King Fahd Rd, Riyadh"), "currency": .string("SAR"),
        "enableVat": .bool(true), "vatRate": .number(15), "vat": .string("300000000000003"), "enableZatca": .bool(true),
    ]
    /// The shop today: a new rate and a new VAT number since.
    private static let now: [String: JSONValue] = [
        "bizEn": .string("Ward Print"), "addrEn": .string("King Fahd Rd, Riyadh"), "currency": .string("SAR"),
        "enableVat": .bool(true), "vatRate": .number(20), "vat": .string("311111111111113"), "enableZatca": .bool(true),
    ]

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "cnvat-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        reader = BookReader(book: book)
        engine = try Self.sharedEngine.get()
        let job: [String: JSONValue] = ["id": .string("J-1"), "status": .string("completed"), "project": .string("Drone arm set"),
                                        "client": .string("Acme Robotics"), "date": .string("2026-11-28"), "price": .number(115),
                                        "currency": .string("SAR"), "rev": .number(1),
                                        "invoiceNumber": .string("INV-2026-0001")]
        let issued = try await engine.stampInvoiceTax(.object(job), settings: Self.then)
        var old = job
        old["id"] = .string("J-2")
        try book.replace(with: ["settings": .object(Self.now), "printLog": .array([issued, .object(old)]),
                                "clients": .array([]), "wasteLog": .array([])], scope: nil)
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private func job(_ id: String) throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()["printLog"] else { return [:] }
        for case .object(let o) in rows where o["id"] == .string(id) { return o }
        return [:]
    }

    private func issue(_ id: String, _ amount: Double) async throws -> [String: JSONValue] {
        let out = try await BookWriter(book: book).issueCreditNote(orderId: id, amount: amount, reason: "Cracked",
                                                                   engine: engine, nothingLeft: "nothing")
        guard case .object(let n)? = out.note else { XCTFail("no note"); return [:] }
        return n
    }

    func testANoteReversesTheInvoicesTaxAndKeepsItsSeller() async throws {
        let n = try await issue("J-1", 50)
        // 50 of 115 at the invoice's 15%, not today's 20%.
        guard case .object(let vat)? = n["vat"] else { return XCTFail("not stamped") }
        XCTAssertEqual(vat["net"], .number(43.48))
        XCTAssertEqual(vat["vat"], .number(6.52))
        XCTAssertEqual(vat["total"], .number(50))
        XCTAssertEqual(vat["percent"], .number(15))
        guard case .object(let kept)? = n["issued"] else { return XCTFail("no snapshot") }
        XCTAssertEqual(kept["vatNumber"], .string("300000000000003"), "the invoice's VAT number, not today's")
        XCTAssertEqual(kept["shopAddress"], .string("King Fahd Rd, Riyadh"))
        XCTAssertEqual(kept["shopName"], .string("Ward Print"))
        // No linked customer: the job's project, as the desktop and the Mac freeze it.
        XCTAssertEqual(kept["clientName"], .string("Drone arm set"))
    }

    func testAnInvoiceIssuedBeforeStampsIsStampedAtItsFirstNote() async throws {
        XCTAssertNil(try job("J-2")["invoiceTax"])
        let n = try await issue("J-2", 60)
        // Today's 20% for this note, and the job keeps it for every later one.
        guard case .object(let vat)? = n["vat"] else { return XCTFail("not stamped") }
        XCTAssertEqual(vat["percent"], .number(20))
        XCTAssertEqual(vat["vat"], .number(10))
        XCTAssertNotNil(try job("J-2")["invoiceTax"], "stamped once the note is issued")
    }

    func testThePaperPrintsTheVatBlockAndItsQr() async throws {
        let n = try await issue("J-1", 50)
        guard case .string(let id)? = n["id"] else { return XCTFail("no id") }
        switch try await reader.creditNotePaper(orderId: "J-1", noteId: id, language: "en") {
        case .paper(let doc, _):
            XCTAssertTrue(doc.html.contains("VAT 300000000000003"))
            XCTAssertTrue(doc.html.contains("King Fahd Rd, Riyadh"))
            XCTAssertTrue(doc.html.contains("−43.48"), "the net")
            XCTAssertTrue(doc.html.contains("−6.52"), "the VAT reversed")
            XCTAssertTrue(doc.html.contains("alt=\"ZATCA\""), "the Phase 1 QR is drawn")
        case .refused(let why):
            XCTFail("refused: \(why)")
        }
    }

    func testAQrThatCannotBeFilledIsRefusedNotDrawn() async throws {
        // A shop on ZATCA whose invoice named no VAT number: no QR short of a tag.
        var bare = Self.now
        bare["vat"] = .string("")
        try book.update { root in
            root["settings"] = .object(bare)
            guard case .array(var rows)? = root["printLog"] else { return }
            for i in rows.indices { if case .object(var o) = rows[i] { o["invoiceTax"] = nil; rows[i] = .object(o) } }
            root["printLog"] = .array(rows)
        }
        let n = try await issue("J-2", 60)
        guard case .string(let id)? = n["id"] else { return XCTFail("no id") }
        guard case .paper(let doc, _) = try await reader.creditNotePaper(orderId: "J-2", noteId: id, language: "en") else {
            return XCTFail("refused")
        }
        XCTAssertFalse(doc.html.contains("alt=\"ZATCA\""))
        let words = try await engine.translations(language: "en")
        XCTAssertTrue(doc.html.contains(words["inv.qr_not_compliant"] ?? "inv.qr_not_compliant"))
    }
    /// The invoice itself (#3120): reprinted after the rate and VAT number
    /// changed, it says what the customer's copy says.
    func testAnIssuedInvoiceIsDrawnAsIssued() async throws {
        switch try await reader.invoice(orderId: "J-1", language: "en") {
        case .paper(let doc, _):
            XCTAssertTrue(doc.html.contains("300000000000003"), "the VAT number it was issued with")
            XCTAssertFalse(doc.html.contains("311111111111113"), "not today's")
            XCTAssertTrue(doc.html.contains("15.00"), "115 inclusive at 15% is 15.00 of VAT")
            XCTAssertFalse(doc.html.contains("19.17"), "not 115 at today's 20%")
        case .refused(let why):
            XCTFail("refused: \(why)")
        }
    }
    /// The customer frozen on the note is the one the desktop and the Mac
    /// freeze (`creditNoteClientName`): the linked client in the shop's
    /// language, never the job's stale `client` text.
    func testTheFrozenCustomerIsTheLinkedClientInTheShopsLanguage() async throws {
        try book.update { root in
            root["clients"] = .array([.object(["id": .string("C-9"), "nameEn": .string("Acme Robotics"),
                                               "nameAr": .string("أكمي"), "phone": .string("+966500000000")])])
            guard case .array(var rows)? = root["printLog"], case .object(var o) = rows[1] else { return }
            o["clientId"] = .string("C-9")
            rows[1] = .object(o)
            root["printLog"] = .array(rows)
        }
        let en = try await BookWriter(book: book).issueCreditNote(orderId: "J-2", amount: 10, reason: "",
                                                                  engine: engine, nothingLeft: "", language: "en")
        let ar = try await BookWriter(book: book).issueCreditNote(orderId: "J-2", amount: 10, reason: "",
                                                                  engine: engine, nothingLeft: "", language: "ar")
        func kept(_ n: JSONValue?) -> JSONValue? {
            if case .object(let o)? = n, case .object(let k)? = o["issued"] { return k["clientName"] }
            return nil
        }
        XCTAssertEqual(kept(en.note), .string("Acme Robotics"))
        XCTAssertEqual(kept(ar.note), .string("أكمي"))
    }

    /// A note issued before VAT stamps printed as a total alone; reprinted on
    /// the phone it is the same paper (no VAT block, VAT number or QR), as the
    /// Mac prints it.
    func testAnUnstampedNoteReprintsAsItWasGiven() async throws {
        try book.update { root in
            guard case .array(var rows)? = root["printLog"], case .object(var o) = rows[0] else { return }
            o["creditNotes"] = .array([.object(["id": .string("CN-old"), "amount": .number(50), "reason": .string("x"),
                                                "issuedAt": .string("2026-12-01T10:00:00.000Z")])])
            rows[0] = .object(o)
            root["printLog"] = .array(rows)
        }
        guard case .paper(let doc, _) = try await reader.creditNotePaper(orderId: "J-1", noteId: "CN-old", language: "en") else {
            return XCTFail("refused")
        }
        let words = try await engine.translations(language: "en")
        XCTAssertFalse(doc.html.contains(words["cn.net_amount"] ?? "cn.net_amount"), "no VAT block")
        XCTAssertFalse(doc.html.contains("VAT 3"), "no VAT number")
        XCTAssertFalse(doc.html.contains("alt=\"ZATCA\""), "no QR")
        XCTAssertFalse(doc.html.contains(words["inv.qr_not_compliant"] ?? "inv.qr_not_compliant"))
        XCTAssertTrue(doc.html.contains("−50.00"))
    }

    /// Settings that hold only the numbering counters are not the shop's: a
    /// note issued against them is left unstamped, never stamped at 0% for good.
    func testCounterOnlySettingsNeverStampAZeroRate() async throws {
        try book.update { root in root["settings"] = .object(["cnNumNext": .number(3), "cnNumYear": .number(2026)]) }
        let n = try await issue("J-2", 60)
        XCTAssertNil(n["vat"])
        XCTAssertNil(try job("J-2")["invoiceTax"])
    }
    /// Settings the app saw LOST (#3135): a note is issued unstamped and the
    /// invoice HELD (drawn live), never stamped at 0%; the first note once the
    /// settings are real stamps both, and the hold goes.
    func testAHeldInvoiceIsStampedAtItsFirstNoteWithRealSettings() async throws {
        try book.update { root in
            root["settings"] = .object(["settingsLostAt": .string("2026-12-07T09:00:00.000Z"),
                                        "invNumNext": .number(4), "invNumYear": .number(2026)])
        }
        let lost = try await issue("J-2", 20)
        XCTAssertNil(lost["vat"], "no tax from lost settings")
        XCTAssertNil(try job("J-2")["invoiceTax"])
        XCTAssertEqual(try job("J-2")["invoiceTaxHeld"], .bool(true))
        switch try await reader.invoice(orderId: "J-2", language: "en") {
        case .paper, .refused: break   // drawn live, as a job from before the stamp
        }

        try book.update { root in root["settings"] = .object(Self.now) }
        let real = try await issue("J-2", 20)
        guard case .object(let vat)? = real["vat"] else { return XCTFail("not stamped with real settings") }
        XCTAssertEqual(vat["percent"], .number(20))
        XCTAssertNotNil(try job("J-2")["invoiceTax"])
        XCTAssertNil(try job("J-2")["invoiceTaxHeld"], "the hold goes once stamped")
    }
}
