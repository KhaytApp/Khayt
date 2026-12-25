import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Void an invoice, issue a credit note (iPhone parity phase 1, signed frame
/// 270:3): the same records on the job the Mac writes, by the shared rule
/// (`lib/invoice-reversal.js`), written into the phone's book and sent on.
final class InvoiceReversalTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var reader: BookReader!
    private static let sharedEngine = Result { try KhaytEngine() }
    private var engine: KhaytEngine!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "reversal-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        reader = BookReader(book: book)
        engine = try Self.sharedEngine.get()
        try book.replace(with: shop(), scope: nil)
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private func shop() -> [String: JSONValue] {
        func job(_ id: String, _ status: String, price: Double, _ extra: [String: JSONValue] = [:]) -> JSONValue {
            var o: [String: JSONValue] = ["id": .string(id), "status": .string(status), "project": .string("Drone arm set"),
                                          "client": .string("Acme Robotics"), "clientId": .string("C-1"),
                                          "date": .string("2026-11-28"), "price": .number(price), "rev": .number(1),
                                          "material": .string("PETG"), "weight": .number(212)]
            for (k, v) in extra { o[k] = v }
            return .object(o)
        }
        return [
            "settings": .object(["shopName": .string("Ward"), "currency": .string("USD")]),
            "printLog": .array([
                job("J-1", "completed", price: 180,
                    ["parts": .array([.object(["name": .string("Arm"), "material": .string("PETG"), "weightG": .number(212)])])]),
                job("Q-1", "quote", price: 90),
                job("F-1", "completed", price: 0),
                job("V-1", "completed", price: 50, ["voidedAt": .string("2026-11-30T10:00:00.000Z")]),
                job("P-1", "completed", price: 120, ["paidAmount": .number(120), "paymentStatus": .string("paid"),
                                                     "paidAt": .string("2026-11-29T09:00:00.000Z")]),
                job("G-1", "completed", price: 100, ["giftCardDiscount": .number(40), "paidAmount": .number(60),
                                                     "paymentStatus": .string("paid")]),
            ]),
            "clients": .array([.object(["id": .string("C-1"), "name": .string("Acme Robotics"), "phone": .string("+966500000000"), "rev": .number(1)])]),
            "wasteLog": .array([]),
        ]
    }

    private func job(_ id: String) throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()["printLog"] else { return [:] }
        for case .object(let o) in rows where o["id"] == .string(id) { return o }
        return [:]
    }

    private var writer: BookWriter { BookWriter(book: book) }

    private func state(_ id: String) async throws -> InvoiceReversalState {
        let s = try await reader.reversalState(orderId: id)
        return try XCTUnwrap(s, id)
    }

    private func pending() async throws -> KhaytEngine.Outbox {
        let o = try await reader.pendingChanges()
        return try XCTUnwrap(o)
    }

    func testOnlyAnInvoiceCanBeTakenBack() async throws {
        let j1 = try await state("J-1")
        XCTAssertTrue(j1.hasInvoice); XCTAssertTrue(j1.mayVoid); XCTAssertTrue(j1.mayCredit)
        XCTAssertEqual(j1.room, 180, accuracy: 0.001)
        let q1 = try await state("Q-1"); XCTAssertFalse(q1.hasInvoice, "a quote has no invoice")
        let f1 = try await state("F-1"); XCTAssertFalse(f1.hasInvoice, "nor does free work")
        let v1 = try await state("V-1")
        XCTAssertTrue(v1.voided); XCTAssertFalse(v1.mayVoid); XCTAssertFalse(v1.mayCredit, "a void is not credited again")
    }

    func testVoidingStampsTheJobAndBooksItsFilamentAsWaste() async throws {
        let material = try await reader.voidMaterial(orderId: "J-1")
        XCTAssertEqual(material?.loggable, true, "212 g of PETG to book")
        XCTAssertEqual(material?.weight ?? 0, 212, accuracy: 0.01)
        try await writer.voidInvoice(orderId: "J-1", reason: "Duplicate invoice", logWaste: material?.loggable == true,
                                     engine: engine, wasteNote: "Material from voided order", refused: "already")
        let j = try job("J-1")
        XCTAssertNotNil(j["voidedAt"].flatMap { $0 == .null ? nil : $0 })
        XCTAssertEqual(j["voidedReason"], .string("Duplicate invoice"))
        XCTAssertEqual(j["paymentStatus"], .string("voided"))
        XCTAssertEqual(j["status"], .string("completed"), "a void is about the invoice, not where the work is")
        if case .number(let rev)? = j["rev"] { XCTAssertGreaterThan(rev, 1, "stamped, so it travels") } else { XCTFail("no rev") }
        guard case .array(let waste)? = try book.read()["wasteLog"], case .object(let row)? = waste.first else {
            return XCTFail("the filament was not booked as waste")
        }
        XCTAssertEqual(row["material"], .string("PETG"))
        XCTAssertEqual(row["orderId"], .string("J-1"))
        let now = try await state("J-1")
        XCTAssertTrue(now.voided)
        XCTAssertEqual(now.voidedReason, "Duplicate invoice")
    }

    func testAVoidedInvoiceIsNotVoidedTwice() async throws {
        do {
            try await writer.voidInvoice(orderId: "V-1", reason: "", logWaste: false, engine: engine,
                                         wasteNote: "", refused: "This invoice has already been voided.")
            XCTFail("voided twice")
        } catch {
            XCTAssertEqual(error.localizedDescription, "This invoice has already been voided.")
        }
    }

    /// Interim (Dev Hub, Dec 9, #3211): a job a gift card paid part of is
    /// voided or credited on the Mac, which gives the card's money back. The
    /// phone shows why, and its writer refuses both, writing nothing.
    func testAGiftCardJobIsVoidedOrCreditedOnTheMac() async throws {
        let gift = try await state("G-1"), plain = try await state("P-1")
        XCTAssertTrue(gift.giftCardPaid)
        XCTAssertFalse(plain.giftCardPaid)
        let before = try job("G-1")
        do {
            try await writer.voidInvoice(orderId: "G-1", reason: "", logWaste: false, engine: engine,
                                         wasteNote: "", refused: "x")
            XCTFail("voided on the phone")
        } catch { XCTAssertEqual(error.localizedDescription, L10n.tr("reversal.gift_card_on_mac")) }
        do {
            _ = try await writer.issueCreditNote(orderId: "G-1", amount: 10, reason: "x", engine: engine, nothingLeft: "x")
            XCTFail("credited on the phone")
        } catch { XCTAssertEqual(error.localizedDescription, L10n.tr("reversal.gift_card_on_mac")) }
        XCTAssertEqual(try job("G-1"), before, "nothing written")
    }

    func testACreditNoteIsNoMoreThanWhatIsLeftAndTheLastOneCreditsInFull() async throws {
        let first = try await writer.issueCreditNote(orderId: "J-1", amount: 40, reason: "One arm cracked",
                                                     engine: engine, nothingLeft: "nothing")
        guard case .object(let note)? = first.note, case .string(let id)? = note["id"] else { return XCTFail("no note") }
        XCTAssertTrue(id.hasPrefix("CN-"))
        var now = try await state("J-1")
        XCTAssertEqual(now.credits.map(\.amount), [40])
        XCTAssertEqual(now.credits.first?.reason, "One arm cracked")
        XCTAssertEqual(now.room, 140, accuracy: 0.001)
        XCTAssertFalse(now.fullyCredited)

        try await writer.issueCreditNote(orderId: "J-1", amount: 140, reason: "", engine: engine, nothingLeft: "nothing")
        now = try await state("J-1")
        XCTAssertTrue(now.fullyCredited, "credited in full")
        XCTAssertFalse(now.mayCredit)
        do {
            try await writer.issueCreditNote(orderId: "J-1", amount: 1, reason: "", engine: engine,
                                             nothingLeft: "Nothing is left to credit on this job.")
            XCTFail("credited past the price")
        } catch {
            XCTAssertEqual(error.localizedDescription, "Nothing is left to credit on this job.")
        }
    }

    /// #3292 / item 7: an amount is required. No amount (0, or below a cent)
    /// is refused with the sheet's own sentence and writes nothing; it never
    /// means the whole invoice.
    func testNoAmountIsRefusedAndWritesNothing() async throws {
        let before = try job("J-1")
        for amount in [0, 0.004] {
            do {
                try await writer.issueCreditNote(orderId: "J-1", amount: amount, reason: "", engine: engine,
                                                 nothingLeft: "nothing", noAmount: "no amount")
                XCTFail("issued \(amount)")
            } catch {
                XCTAssertEqual(error.localizedDescription, "no amount")
            }
        }
        XCTAssertEqual(try job("J-1"), before, "nothing written")
    }

    /// Credit in full is asked for by name: what is left, whatever the amount says.
    func testCreditInFullByNameCreditsWhatIsLeft() async throws {
        try await writer.issueCreditNote(orderId: "J-1", amount: 40, reason: "", engine: engine, nothingLeft: "nothing")
        try await writer.issueCreditNote(orderId: "J-1", amount: 0, reason: "", engine: engine,
                                         nothingLeft: "nothing", full: true)
        let now = try await state("J-1")
        XCTAssertEqual(now.credits.map(\.amount), [40, 140])
        XCTAssertTrue(now.fullyCredited)
    }

    // #2981 (Turki, Dec 4): what was paid before a void is OWED BACK, kept on
    // the job as `paidAtVoid` by the shared rule, so a later clear cannot
    // erase it. The phone writes the rule's whole job back: it must arrive.
    private func owedBack(_ id: String) async throws -> Double {
        guard case .array(let rows)? = try book.read()["printLog"] else { return 0 }
        let facts = try await engine.carryFacts(rows, settings: [:], clients: [])
        return facts[id]?.owedBack ?? 0
    }

    func testAPaidJobVoidedOnThePhoneOwesItsPaymentBack() async throws {
        try await writer.voidInvoice(orderId: "P-1", reason: "Cancelled", logWaste: false, engine: engine,
                                     wasteNote: "", refused: "already")
        let j = try job("P-1")
        XCTAssertEqual(j["paidAtVoid"], .number(120), "kept on the job")
        XCTAssertEqual(j["paidAtVoidAt"], .string("2026-11-29T09:00:00.000Z"), "and the day it came in")
        let back = try await owedBack("P-1")
        XCTAssertEqual(back, 120, accuracy: 0.001)
    }

    func testOnlyACreditInFullOwesThePaymentBack() async throws {
        // A part credit on a job paid in full takes the bill BELOW what was paid: the 20 above it is owed
        // back at once (money fuzz r2, #3191, lib/order-payment.js keepAboveBill): paid 100, 20 kept.
        try await writer.issueCreditNote(orderId: "P-1", amount: 20, reason: "", engine: engine, nothingLeft: "nothing")
        XCTAssertNil(try job("P-1")["paidAtVoid"], "a part credit is not a void")
        XCTAssertEqual(try job("P-1")["paidAmount"], .number(100), "paid lowered to the bill")
        var back = try await owedBack("P-1")
        XCTAssertEqual(back, 20, accuracy: 0.001, "the 20 above the bill is owed back")
        // Credited in full: it reads as voided; what stayed paid (100) is held as paid before the void,
        // and with the 20 already kept the whole 120 is owed back, once.
        try await writer.issueCreditNote(orderId: "P-1", amount: 100, reason: "", engine: engine, nothingLeft: "nothing")
        XCTAssertEqual(try job("P-1")["paidAtVoid"], .number(100), "credited in full reads as voided")
        back = try await owedBack("P-1")
        XCTAssertEqual(back, 120, accuracy: 0.001)
    }

    func testTheWritesTravelToTheMac() async throws {
        try book.markSynced(try book.read())
        try await writer.issueCreditNote(orderId: "J-1", amount: 10, reason: "", engine: engine, nothingLeft: "")
        let outbox = try await pending()
        XCTAssertEqual(outbox.count, 1)
        guard case .object(let delta)? = outbox.deltas.first, case .object(let record)? = delta["record"] else {
            return XCTFail("\(outbox.deltas)")
        }
        XCTAssertEqual(record["id"], .string("J-1"))
        XCTAssertEqual(delta["collection"], .string("printLog"), "a collection the Mac takes from a phone")
    }

    func testTheCreditNotePaperIsDrawnFromTheBook() async throws {
        let note = try await writer.issueCreditNote(orderId: "J-1", amount: 40, reason: "One arm cracked",
                                                    engine: engine, nothingLeft: "")
        guard case .object(let n)? = note.note, case .string(let id)? = n["id"] else { return XCTFail("no note") }
        switch try await reader.creditNotePaper(orderId: "J-1", noteId: id, language: "en") {
        case .paper(let doc, let filename):
            XCTAssertTrue(doc.html.contains("Acme Robotics"), "the customer, not the job's name, as the client")
            XCTAssertTrue(doc.html.contains("40"))
            XCTAssertTrue(filename.hasSuffix(".pdf"))
        case .refused(let why):
            XCTFail("refused: \(why)")
        }
    }

    // MARK: - Numbered credit notes (#3075, #3086)

    private func note(_ issued: JSONValue?) -> [String: JSONValue] {
        if case .object(let n)? = issued { return n }
        return [:]
    }

    /// The phone numbers a credit note as the desktop and the Mac do: the
    /// next CN-{year}-{seq4}, moving past every number already in the book,
    /// so two in a row never share one.
    func testCreditNotesTakeTheNextNumber() async throws {
        let now = ISO8601DateFormatter().date(from: "2026-12-06T10:00:00Z")!
        let year = BookWriter.bookYear(now)
        let a = try await writer.issueCreditNote(orderId: "J-1", amount: 10, reason: "", engine: engine, nothingLeft: "", now: now)
        let b = try await writer.issueCreditNote(orderId: "P-1", amount: 10, reason: "", engine: engine, nothingLeft: "",
                                                 now: now.addingTimeInterval(1))
        XCTAssertEqual(note(a.note)["number"], .string("CN-\(year)-0001"))
        XCTAssertEqual(note(b.note)["number"], .string("CN-\(year)-0002"), "past the one already in the book")
        // settings are the Mac's on the phone: not written.
        guard case .object(let st)? = try book.read()["settings"] else { return XCTFail() }
        XCTAssertNil(st["cnNumNext"])
    }

    /// The shop's counter, as the Mac left it in settings, is where it starts.
    func testTheShopsCounterIsWhereItStarts() async throws {
        let now = ISO8601DateFormatter().date(from: "2026-12-06T10:00:00Z")!
        let year = BookWriter.bookYear(now)
        var store = try book.read()
        store["settings"] = .object(["shopName": .string("Ward"), "currency": .string("USD"),
                                     "cnNumNext": .number(7), "cnNumYear": .number(Double(year))])
        try book.replace(with: store, scope: nil)
        let a = try await writer.issueCreditNote(orderId: "J-1", amount: 10, reason: "", engine: engine, nothingLeft: "", now: now)
        XCTAssertEqual(note(a.note)["number"], .string("CN-\(year)-0007"))
    }

    /// The paper's file is named by the note's own number.
    func testThePaperIsNamedByTheNotesNumber() async throws {
        let now = ISO8601DateFormatter().date(from: "2026-12-06T10:00:00Z")!
        let issued = try await writer.issueCreditNote(orderId: "J-1", amount: 40, reason: "", engine: engine, nothingLeft: "", now: now)
        guard case .string(let id)? = note(issued.note)["id"], case .string(let number)? = note(issued.note)["number"] else {
            return XCTFail("no number")
        }
        guard case .paper(let doc, let filename) = try await reader.creditNotePaper(orderId: "J-1", noteId: id, language: "en") else {
            return XCTFail("refused")
        }
        XCTAssertTrue(filename.contains(number), filename)
        XCTAssertTrue(doc.html.contains(number), "the number is printed")
    }

    /// A split's carried note has no number until its first print, then
    /// takes the next one (`CreditNotes.ensure`, native since #3086).
    @MainActor func testACarriedNoteIsNumberedAtItsFirstPrint() async throws {
        var store = try book.read()
        guard case .array(var rows)? = store["printLog"], case .object(var j) = rows[0] else { return XCTFail() }
        j["creditNotes"] = .array([.object(["id": .string("CN-carried"), "amount": .number(20), "carried": .bool(true),
                                            "reason": .string(""), "date": .string("2026-12-06")])])
        j["invoiceNumber"] = .string("INV-2026-0001")
        rows[0] = .object(j)
        store["printLog"] = .array(rows)
        try book.replace(with: store, scope: nil)
        let s = ConnectionSettings()
        let saved = (s.host, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        defer { (s.host, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved }
        s.host = ""; s.pin = ""; s.isPaired = true; s.isSampleShop = true; s.pairedByCode = false; s.deviceRole = nil
        let api = KhaytAPIClient(settings: s, book: book)
        let now = ISO8601DateFormatter().date(from: "2026-12-06T10:00:00Z")!
        try await api.numberCarriedCreditNote(orderId: "J-1", noteId: "CN-carried", now: now)
        guard case .array(let notes)? = try job("J-1")["creditNotes"], case .object(let n) = notes[0] else { return XCTFail() }
        XCTAssertEqual(n["number"], .string("CN-\(BookWriter.bookYear(now))-0001"))
        guard case .object(let kept)? = n["issued"], case .string(let symbol)? = kept["currencySymbol"] else {
            return XCTFail("the currency is kept with the number")
        }
        XCTAssertFalse(symbol.isEmpty)
        XCTAssertEqual(kept["digits"], .string("2"))
        XCTAssertEqual(kept["currency"], .string("USD"))
        // Printed again: the number it has is kept.
        try await api.numberCarriedCreditNote(orderId: "J-1", noteId: "CN-carried", now: now.addingTimeInterval(60))
        guard case .array(let again)? = try job("J-1")["creditNotes"], case .object(let m) = again[0] else { return XCTFail() }
        XCTAssertEqual(m["number"], n["number"])

        // The shop's settings lost: its currency can't be told, so no number
        // is written and nothing is drawn. Back, without one: riyals.
        func carried(settings: [String: JSONValue]) throws {
            var lost = store
            lost["settings"] = .object(settings)
            lost["clients"] = .array([])
            guard case .array(var r)? = lost["printLog"], case .object(var o) = r[0] else { return XCTFail() }
            o["currency"] = nil
            r[0] = .object(o)
            lost["printLog"] = .array(r)
            try book.replace(with: lost, scope: nil)
        }
        func note() throws -> [String: JSONValue] {
            guard case .array(let l)? = try job("J-1")["creditNotes"], case .object(let x) = l[0] else { return [:] }
            return x
        }
        try carried(settings: ["settingsLostAt": .string("2026-12-06T09:00:00.000Z")])
        guard case .refused(let why) = await api.creditNotePaper(orderId: "J-1", noteId: "CN-carried") else {
            return XCTFail("drawn without a number")
        }
        XCTAssertEqual(why, .creditNotNumbered)
        XCTAssertNil(try note()["number"])
        // A phone whose role may not number it: refused too, and nothing written.
        try carried(settings: ["shopName": .string("Ward")])
        s.isSampleShop = false   // no PIN, no role: it holds the book and may only look
        XCTAssertFalse(api.mayReverseInvoices(s))
        guard case .refused(let role) = await api.creditNotePaper(orderId: "J-1", noteId: "CN-carried") else {
            return XCTFail("drawn without a number")
        }
        XCTAssertEqual(role, .creditNotNumbered)
        XCTAssertNil(try note()["number"])
        s.isSampleShop = true
        try carried(settings: ["shopName": .string("Ward")])
        try await api.numberCarriedCreditNote(orderId: "J-1", noteId: "CN-carried", now: now)
        XCTAssertNotNil(try note()["number"])
        guard case .object(let riyals)? = try note()["issued"] else { return XCTFail("no currency kept") }
        XCTAssertEqual(riyals["currency"], .string("SAR"))
    }

    /// Review Dec 2, #2854 MED-2: a change the Mac did not take is put back
    /// on the phone, waste row and all, so nothing is left to land later.
    func testAVoidTheMacDidNotTakeIsPutBack() async throws {
        try book.markSynced(try book.read())
        let before = try book.read()
        let written = try await writer.voidInvoice(orderId: "J-1", reason: "Duplicate invoice", logWaste: true, engine: engine,
                                                   wasteNote: "Voided invoice", refused: "already")
        let w = try XCTUnwrap(written)
        XCTAssertNotEqual(try book.read(), before)
        try writer.undo(w)
        XCTAssertEqual(try book.read()["printLog"], before["printLog"])
        XCTAssertEqual(try book.read()["wasteLog"] ?? .array([]), before["wasteLog"] ?? .array([]))
        let left = try await pending()
        XCTAssertEqual(left.count, 0, "nothing waits to be sent")
    }

    /// The same for a job whose page the customer has: the void owes the page an update, and putting it
    /// back leaves the job as it was, mark and all (Dec 24: the mark made the row look changed since).
    func testAVoidOfAPublishedJobIsPutBackToo() async throws {
        try book.edit(.test) { root in
            guard case .array(var rows)? = root["printLog"], case .object(var o) = rows[0] else { return }
            o["cloudPublished"] = .bool(true); o["trackingToken"] = .string("tok1")
            rows[0] = .object(o); root["printLog"] = .array(rows)
        }
        try book.markSynced(try book.read())
        let before = try book.read()["printLog"]
        let written = try await writer.voidInvoice(orderId: "J-1", reason: "Duplicate invoice", logWaste: false, engine: engine,
                                                   wasteNote: "", refused: "already")
        let w = try XCTUnwrap(written)
        guard case .array(let rows)? = try book.read()["printLog"], case .object(let job)? = rows.first else { return XCTFail("a job") }
        XCTAssertEqual(job["portalRepublishOwed"], .bool(true))
        XCTAssertEqual(w.after, .object(job), "what it says it wrote is what the book holds")
        try writer.undo(w)
        XCTAssertEqual(try book.read()["printLog"], before)
        let left = try await pending()
        XCTAssertEqual(left.count, 0, "nothing waits to be sent")
    }

    /// A pull since the write has its own say: undo leaves a row it did not
    /// write, and SAYS it did not put it back (review Dec 4, #2854 nit): the
    /// caller must not report "nothing was changed".
    func testUndoLeavesARowThatMovedOn() async throws {
        let issued = try await writer.issueCreditNote(orderId: "J-1", amount: 10, reason: "", engine: engine, nothingLeft: "")
        let w = try XCTUnwrap(issued.written)
        try book.edit(.test) { root in
            guard case .array(var rows)? = root["printLog"], case .object(var o) = rows[0] else { return }
            o["notes"] = .string("from the Mac"); rows[0] = .object(o); root["printLog"] = .array(rows)
        }
        let moved = try book.read()["printLog"]
        XCTAssertThrowsError(try writer.undo(w)) { XCTAssertTrue($0 is BookWriter.NotPutBack) }
        XCTAssertEqual(try book.read()["printLog"], moved)
    }

    /// Review Dec 2, #2854 MED-1: a note opened again prints its own day.
    func testACreditNotePrintsTheDayItWasIssued() {
        let later = ISO8601DateFormatter().date(from: "2026-12-20T09:00:00Z")!
        let note: JSONValue = .object(["id": .string("CN-1"), "issuedAt": .string("2026-12-03T09:15:00.000Z")])
        XCTAssertEqual(BookReader.noteDay(note, now: later), "2026-12-03")
        XCTAssertEqual(BookReader.noteDay(.object(["id": .string("CN-2")]), now: later), BookWriter.localDay(later))
    }

    func testTheWordsAreInEveryLanguage() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let en = try XCTUnwrap(NSDictionary(contentsOf: root.appending(path: "KhaytCompanion/Resources/en.lproj/Localizable.strings")) as? [String: String])
        let keys = en.keys.filter { $0.hasPrefix("reversal.") }
        // Every reversal key the app's code names is in English (no count to
        // keep in step: the check follows the code).
        let sources = root.appending(path: "KhaytCompanion")
        var used = Set<String>()
        let files = FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil)
        let pattern = try NSRegularExpression(pattern: #"L10n\.(?:tr|format)\("(reversal\.[A-Za-z0-9_.]+)""#)
        while let url = files?.nextObject() as? URL {
            guard url.pathExtension == "swift", let text = try? String(contentsOf: url, encoding: .utf8) else { continue }
            for m in pattern.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
                if let r = Range(m.range(at: 1), in: text) { used.insert(String(text[r])) }
            }
        }
        XCTAssertTrue(used.contains("reversal.credit.voided_meanwhile"), "the scan finds the code's keys")
        for key in used { XCTAssertNotNil(en[key], "en \(key)") }
        for lang in ["ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let url = root.appending(path: "KhaytCompanion/Resources/\(lang).lproj/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], lang)
            for key in keys {
                XCTAssertFalse((table[key] ?? "").isEmpty, "\(lang) \(key)")
                XCTAssertEqual(table[key]?.components(separatedBy: "%").count, en[key]?.components(separatedBy: "%").count,
                               "\(lang) \(key): placeholders")
            }
        }
    }
}
