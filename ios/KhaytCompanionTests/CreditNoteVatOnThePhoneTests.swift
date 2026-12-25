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
        let issued = try await Self.stamp(.object(job), Self.then, engine)
        var old = job
        old["id"] = .string("J-2")
        try book.replace(with: ["settings": .object(Self.now), "printLog": .array([issued, .object(old)]),
                                "clients": .array([]), "wasteLog": .array([])], scope: nil)
    }

    /// An invoice stamped as lib stamps it at numbering (`stampInvoiceTax`).
    static func stamp(_ job: JSONValue, _ settings: [String: JSONValue], _ engine: KhaytEngine) async throws -> JSONValue {
        let enc = JSONEncoder()
        let j = String(decoding: try enc.encode(job), as: UTF8.self)
        let st = String(decoding: try enc.encode(JSONValue.object(settings)), as: UTF8.self)
        return try await engine.raw("KhaytInvoiceDocument.stampInvoiceTax(\(j), \(st))", as: JSONValue.self)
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
        try book.edit(.test) { root in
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
        try book.edit(.test) { root in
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
        try book.edit(.test) { root in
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
        try book.edit(.test) { root in root["settings"] = .object(["cnNumNext": .number(3), "cnNumYear": .number(2026)]) }
        let n = try await issue("J-2", 60)
        XCTAssertNil(n["vat"])
        XCTAssertNil(try job("J-2")["invoiceTax"])
    }
    /// Settings the app saw LOST (#3135): a note is issued unstamped and the
    /// invoice HELD (drawn live), never stamped at 0%; the first note once the
    /// settings are real stamps both, and the hold goes.
    func testAHeldInvoiceIsStampedAtItsFirstNoteWithRealSettings() async throws {
        try book.edit(.test) { root in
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

        try book.edit(.test) { root in root["settings"] = .object(Self.now) }
        let real = try await issue("J-2", 20)
        guard case .object(let vat)? = real["vat"] else { return XCTFail("not stamped with real settings") }
        XCTAssertEqual(vat["percent"], .number(20))
        XCTAssertNotNil(try job("J-2")["invoiceTax"])
        XCTAssertNil(try job("J-2")["invoiceTaxHeld"], "the hold goes once stamped")
    }
    // MARK: - Fable's #3137 review

    /// An invoice STAMPED at 15% on top, credited while today's settings are
    /// lost: the note is in the invoice's own tax (40 → 40 + 6), with the
    /// VAT number it was issued with, as the journal and what is owed book it.
    func testAStampedInvoiceIsCreditedInItsOwnTaxWhileTheSettingsAreLost() async throws {
        var onTop = Self.then
        onTop["tax"] = .object(["name": .string("VAT"), "mode": .string("exclusive"), "registration": .string("VAT No."),
                                "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"), "percent": .number(15)])])])
        let job: [String: JSONValue] = ["id": .string("T-1"), "status": .string("completed"), "project": .string("Box"),
                                        "date": .string("2026-11-28"), "price": .number(100), "currency": .string("SAR"),
                                        "invoiceNumber": .string("INV-2026-0009"), "rev": .number(1)]
        let stamped = try await Self.stamp(.object(job), onTop, engine)
        try book.edit(.test) { root in
            root["settings"] = .object(["settingsLostAt": .string("2026-12-07T09:00:00.000Z"),
                                        "invNumNext": .number(10), "invNumYear": .number(2026)])
            guard case .array(var rows)? = root["printLog"] else { return }
            rows.append(stamped)
            root["printLog"] = .array(rows)
        }
        let n = try await issue("T-1", 40)
        guard case .object(let vat)? = n["vat"] else { return XCTFail("not stamped in the invoice's tax") }
        XCTAssertEqual(vat["net"], .number(40)); XCTAssertEqual(vat["vat"], .number(6)); XCTAssertEqual(vat["total"], .number(46))
        guard case .object(let kept)? = n["issued"] else { return XCTFail("no snapshot") }
        XCTAssertEqual(kept["vatNumber"], .string("300000000000003"))
        guard case .string(let id)? = n["id"],
              case .paper(let doc, _) = try await reader.creditNotePaper(orderId: "T-1", noteId: id, language: "en") else {
            return XCTFail("no paper")
        }
        XCTAssertTrue(doc.html.contains("−6.00"))
        XCTAssertTrue(doc.html.contains("−46.00"))
        XCTAssertFalse(doc.html.contains("VAT (0%)"))
    }

    /// The same note, issued while the settings were lost, is not marked
    /// "issued without a QR": the switch was unknown, not off. Once the
    /// shop's settings (ZATCA on) are back, its reprint carries the QR.
    func testANoteIssuedWhileTheSettingsAreLostIsNotFrozenWithoutItsQr() async throws {
        var onTop = Self.then
        onTop["tax"] = .object(["name": .string("VAT"), "mode": .string("exclusive"), "registration": .string("VAT No."),
                                "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"), "percent": .number(15)])])])
        let job: [String: JSONValue] = ["id": .string("T-2"), "status": .string("completed"), "project": .string("Box"),
                                        "date": .string("2026-11-28"), "price": .number(100), "currency": .string("SAR"),
                                        "invoiceNumber": .string("INV-2026-0010"), "rev": .number(1)]
        let stamped = try await Self.stamp(.object(job), onTop, engine)
        try book.edit(.test) { root in
            root["settings"] = .object(["settingsLostAt": .string("2026-12-07T09:00:00.000Z"),
                                        "invNumNext": .number(11), "invNumYear": .number(2026)])
            guard case .array(var rows)? = root["printLog"] else { return }
            rows.append(stamped)
            root["printLog"] = .array(rows)
        }
        let n = try await issue("T-2", 40)
        guard case .object(let kept)? = n["issued"] else { return XCTFail("no snapshot") }
        XCTAssertNil(kept["zatcaQr"], "the switch was unknown, not off: no mark")
        try book.edit(.test) { root in root["settings"] = .object(Self.now) }   // the shop's settings, ZATCA on, back
        guard case .string(let id)? = n["id"],
              case .paper(let doc, _) = try await reader.creditNotePaper(orderId: "T-2", noteId: id, language: "en") else {
            return XCTFail("no paper")
        }
        XCTAssertTrue(doc.html.contains("alt=\"ZATCA\""), "reprinted with the QR the shop's switch says")
    }

    /// A note issued without a tax keeps no VAT number or address: the
    /// total alone, now and on every reprint.
    func testANoteWithoutATaxKeepsNoSeller() async throws {
        try book.edit(.test) { root in root["settings"] = .object(["cnNumNext": .number(3), "cnNumYear": .number(2026)]) }
        let n = try await issue("J-2", 60)
        guard case .object(let kept)? = n["issued"] else { return XCTFail("no snapshot") }
        XCTAssertNil(kept["vatNumber"]); XCTAssertNil(kept["shopAddress"])
    }

    /// A synced `vat` lib refuses (it does not add up) is no stamp on the
    /// phone either: no VAT block, no QR.
    func testAStampLibRefusesIsReadAsNone() async throws {
        try book.edit(.test) { root in
            guard case .array(var rows)? = root["printLog"], case .object(var o) = rows[0] else { return }
            o["creditNotes"] = .array([.object(["id": .string("CN-bad"), "amount": .number(50),
                                                "issuedAt": .string("2026-12-01T10:00:00.000Z"),
                                                "vat": .object(["net": .number(10), "vat": .number(1), "total": .number(50),
                                                                "percent": .number(15), "mode": .string("inclusive")])])])
            rows[0] = .object(o)
            root["printLog"] = .array(rows)
        }
        guard case .paper(let doc, _) = try await reader.creditNotePaper(orderId: "J-1", noteId: "CN-bad", language: "en") else {
            return XCTFail("refused")
        }
        let words = try await engine.translations(language: "en")
        XCTAssertFalse(doc.html.contains(words["cn.net_amount"] ?? "cn.net_amount"))
        XCTAssertFalse(doc.html.contains("alt=\"ZATCA\""))
    }

    /// A reprint follows the paper given, not today's ZATCA switch.
    func testTheReprintsQrFollowsThePaperGiven() async throws {
        let withQr = try await issue("J-1", 20)
        guard case .object(let k)? = withQr["issued"] else { return XCTFail("no snapshot") }
        XCTAssertEqual(k["zatcaQr"], .string("1"))
        XCTAssertNotNil(k["digits"], "its decimals are kept, so a reprint is this paper")
        XCTAssertNotNil(k["currency"], "and its currency's code, which the tax QR reads")
        var off = Self.now
        off["enableZatca"] = .bool(false)
        try book.edit(.test) { root in root["settings"] = .object(off) }
        let without = try await issue("J-1", 20)
        guard case .object(let k2)? = without["issued"] else { return XCTFail("no snapshot") }
        XCTAssertEqual(k2["zatcaQr"], .string("0"))
        try book.edit(.test) { root in root["settings"] = .object(Self.now) }   // ZATCA back on
        guard case .string(let a)? = withQr["id"], case .string(let b)? = without["id"],
              case .paper(let first, _) = try await reader.creditNotePaper(orderId: "J-1", noteId: a, language: "en"),
              case .paper(let second, _) = try await reader.creditNotePaper(orderId: "J-1", noteId: b, language: "en") else {
            return XCTFail("no paper")
        }
        XCTAssertTrue(first.html.contains("alt=\"ZATCA\""), "issued with its QR: reprinted with it")
        XCTAssertFalse(second.html.contains("alt=\"ZATCA\""), "issued without: reprinted without")
    }

    /// The invoice was given out without the code, before the Mac filled in the
    /// switch: neither a new note on it nor an old unmarked one carries one.
    func testANoteFollowsItsInvoiceWithoutTheCode() async throws {
        try book.edit(.test) { root in
            guard case .array(var rows)? = root["printLog"], case .object(var o) = rows[0] else { return }
            root["settings"] = .object(Self.now.merging([ZatcaPaper.assumed: .bool(true)]) { $1 })
            o["invoiceNumber"] = .string("INV-2025-0009")
            o["invoiceType"] = nil
            o["invoiceTax"] = nil
            rows[0] = .object(o)
            root["printLog"] = .array(rows)
        }
        let note = try await issue("J-1", 20)
        guard case .object(let kept)? = note["issued"], case .string(let id)? = note["id"] else { return XCTFail("no snapshot") }
        XCTAssertEqual(kept["zatcaQr"], .string("0"))
        // As a note from before the mark.
        try book.edit(.test) { root in
            guard case .array(var rows)? = root["printLog"], case .object(var o) = rows[0],
                  case .array(var notes)? = o["creditNotes"], case .object(var n)? = notes.last,
                  case .object(var k)? = n["issued"] else { return }
            k["zatcaQr"] = nil
            n["issued"] = .object(k); notes[notes.count - 1] = .object(n)
            o["creditNotes"] = .array(notes); rows[0] = .object(o); root["printLog"] = .array(rows)
        }
        guard case .paper(let doc, _) = try await reader.creditNotePaper(orderId: "J-1", noteId: id, language: "en") else {
            return XCTFail("refused")
        }
        XCTAssertFalse(doc.html.contains("alt=\"ZATCA\""))
    }

    /// No VAT charged, the switch on: a job without a number is a plain
    /// invoice, and still is after its first credit note stamps it.
    func testAPlainInvoiceStaysPlainAfterItsFirstCreditNote() async throws {
        try book.edit(.test) { root in
            guard case .array(var rows)? = root["printLog"], case .object(var o) = rows[0] else { return }
            root["settings"] = .object(Self.now.merging(["enableVat": .bool(false)]) { $1 })
            for key in ["invoiceNumber", "invoiceType", "invoiceTax"] { o[key] = nil }
            rows[0] = .object(o)
            root["printLog"] = .array(rows)
        }
        let code = "alt=\"ZATCA\""
        guard case .paper(let first, _) = try await reader.invoice(orderId: "J-1", language: "en") else { return XCTFail("refused") }
        XCTAssertFalse(first.html.contains(code))
        let note = try await issue("J-1", 20)
        guard case .object(let stamp)? = try job("J-1")["invoiceTax"], case .string(let id)? = note["id"] else {
            return XCTFail("not stamped")
        }
        XCTAssertEqual(stamp["untaxed"], .bool(true))
        guard case .paper(let again, _) = try await reader.invoice(orderId: "J-1", language: "en"),
              case .paper(let cn, _) = try await reader.creditNotePaper(orderId: "J-1", noteId: id, language: "en") else {
            return XCTFail("refused")
        }
        XCTAssertFalse(again.html.contains(code), "the first credit note put the code on it")
        XCTAssertFalse(cn.html.contains(code))
    }

    /// A note the phone issued before snapshots, on an unlinked job, reprints
    /// the customer it printed then (the job's `client` text), not the project.
    func testANoteWithoutASnapshotReprintsItsOldCustomer() async throws {
        try book.edit(.test) { root in
            guard case .array(var rows)? = root["printLog"], case .object(var o) = rows[1] else { return }
            o["client"] = .string("Ahmed")
            o["creditNotes"] = .array([.object(["id": .string("CN-pre"), "amount": .number(10),
                                                "issuedAt": .string("2026-12-01T10:00:00.000Z")])])
            rows[1] = .object(o)
            root["printLog"] = .array(rows)
        }
        guard case .paper(let doc, _) = try await reader.creditNotePaper(orderId: "J-2", noteId: "CN-pre", language: "en") else {
            return XCTFail("refused")
        }
        XCTAssertTrue(doc.html.contains("Ahmed"))
    }
}
