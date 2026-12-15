import XCTest
import KhaytCore
@testable import KhaytCompanion

/// B2 part b: the edits waiting to send, one by one, and Undo
/// (~/Khayt-proposals/ios-b2-undo-waiting-edit.md; frame 491:3).
final class EditJournalTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "journal-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        try book.replace(with: shop(), scope: nil)
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private func shop() -> [String: JSONValue] {
        func job(_ id: String, _ status: String, _ project: String) -> JSONValue {
            .object(["id": .string(id), "status": .string(status), "project": .string(project),
                     "date": .string("2026-12-14"), "price": .number(80), "rev": .number(3)])
        }
        return [
            "settings": .object(["shopName": .string("Ward"), "currency": .string("SAR"), "nextInvoice": .number(1044)]),
            "printLog": .array([job("J-1", "pending", "Cable clips"), job("J-2", "qc", "Terrain tiles")]),
            "inventory": .array([.object(["id": .string("S-1"), "material": .string("PLA"), "remaining": .number(800), "rev": .number(2)])]),
            "clients": .array([.object(["id": .string("C-1"), "name": .string("Acme"), "rev": .number(1)])]),
        ]
    }

    private func listing() -> EditJournal.Listing { book.waitingEdits() }
    private func waiting() throws -> Bool { try book.read() != book.baseline() }

    // ── Each undoable kind ends where it started ─────────────────────────

    func testAMovedJobGoesBackExactly() throws {
        let start = try book.read()
        try book.updateRecord(BookEdit(.moveJob, "J-1"), collection: "printLog", id: "J-1") { $0["status"] = .string("printing") }
        let rows = listing().rows
        XCTAssertEqual(rows.count, 1)
        XCTAssertEqual(rows.first?.state, .undoable)
        XCTAssertEqual(rows.first?.entry.name, "Cable clips")
        XCTAssertEqual(rows.first?.entry.detail, "printing")
        XCTAssertEqual(WaitingEditsSection.title(rows[0].entry).hasSuffix("→ " + L10n.tr("status.printing")), true)
        try book.undo(rows[0].entry)
        XCTAssertEqual(try book.read(), start, "record for record, rev and updatedAt too")
        XCTAssertFalse(try waiting(), "nothing waits: the record is the baseline's again")
        XCTAssertEqual(EditJournal.read(book), [], "an undone edit leaves the journal")
    }

    func testANewRecordLeavesWithNoTombstone() throws {
        let start = try book.read()
        try book.appendRecord(BookEdit(.newJob), collection: "printLog",
                              record: ["id": .string("J-9"), "status": .string("pending"), "project": .string("Gear housing")])
        let row = try XCTUnwrap(listing().rows.first)
        XCTAssertEqual(row.entry.created, ["printLog/J-9"])
        try book.undo(row.entry)
        let after = try book.read()
        XCTAssertEqual(after, start)
        XCTAssertNil(after["tombstones"], "the Mac never had it: nothing to tell it was deleted")
    }

    func testADeletedRecordComesBackInItsPlaceAndItsTombstoneGoes() throws {
        try book.appendRecord(.test, collection: "inventory",
                              record: ["id": .string("S-2"), "material": .string("PETG"), "remaining": .number(1000)])
        try book.markSynced(try book.read())
        let start = try book.read()
        try book.edit(BookEdit(.deleteSpool, "S-1")) { root in
            guard case .array(var rows)? = root["inventory"] else { return }
            rows.removeFirst()
            root["inventory"] = .array(rows)
        }
        XCTAssertNotNil(try book.read()["tombstones"], "a delete is tombstoned")
        let row = try XCTUnwrap(listing().rows.first)
        try book.undo(row.entry)
        XCTAssertEqual(try book.read(), start, "S-1 first again, and no tombstone")
    }

    func testAListTheEditMadeGoesWithIt() throws {
        let start = try book.read()
        XCTAssertNil(start["wasteLog"])
        try book.appendRecord(BookEdit(.logWaste), collection: "wasteLog",
                              record: ["id": .string("W-1"), "grams": .number(42)])
        try book.undo(try XCTUnwrap(listing().rows.first).entry)
        XCTAssertEqual(try book.read(), start)
    }

    // ── One edit, several records: one step ──────────────────────────────

    func testAnEditOverSeveralRecordsUndoesInOneStep() throws {
        let start = try book.read()
        try book.edit(BookEdit(.logWaste)) { root in
            root["wasteLog"] = .array([.object(["id": .string("W-1"), "grams": .number(42), "spoolId": .string("S-1")])])
            guard case .array(var spools)? = root["inventory"], case .object(var s) = spools[0] else { return }
            s["remaining"] = .number(758)
            spools[0] = .object(s)
            root["inventory"] = .array(spools)
            guard case .object(var settings)? = root["settings"] else { return }
            settings["nextInvoice"] = .number(1045)
            root["settings"] = .object(settings)
        }
        let rows = listing().rows
        XCTAssertEqual(rows.count, 1, "one edit, one row")
        XCTAssertEqual(rows[0].entry.keys, ["wasteLog/W-1", "inventory/S-1", "@settings"])
        try book.undo(rows[0].entry)
        XCTAssertEqual(try book.read(), start, "the grams back on the roll and the counter back, together")
    }

    // ── Two edits on one job ─────────────────────────────────────────────

    func testTheOlderOfTwoEditsOnOneJobWaitsForTheNewer() throws {
        let start = try book.read()
        try book.updateRecord(BookEdit(.moveJob, "J-2"), collection: "printLog", id: "J-2") { $0["status"] = .string("completed") }
        try book.updateRecord(BookEdit(.editJob, "J-2"), collection: "printLog", id: "J-2") { $0["dueDate"] = .string("2026-12-16") }
        var rows = listing().rows
        XCTAssertEqual(rows.map(\.entry.kind), ["editJob", "moveJob"], "newest first")
        XCTAssertEqual(rows[0].state, .undoable)
        guard case .laterFirst(let when) = rows[1].state else { return XCTFail("older: \(rows[1].state)") }
        XCTAssertEqual(when, rows[0].entry.at)
        XCTAssertThrowsError(try book.undo(rows[1].entry)) {
            XCTAssertEqual($0 as? CompanionBook.UndoRefused, .changed, "re-checked inside the write")
        }
        try book.undo(rows[0].entry)
        rows = listing().rows
        XCTAssertEqual(rows.map(\.state), [.undoable])
        try book.undo(rows[0].entry)
        XCTAssertEqual(try book.read(), start)
    }

    // ── Not waiting any more ─────────────────────────────────────────────

    func testASentEditLeavesTheList() throws {
        try book.updateRecord(BookEdit(.moveJob, "J-1"), collection: "printLog", id: "J-1") { $0["status"] = .string("printing") }
        let row = try XCTUnwrap(listing().rows.first)
        try book.markSynced(try book.read())
        XCTAssertThrowsError(try book.undo(row.entry)) {
            XCTAssertEqual($0 as? CompanionBook.UndoRefused, .sent, "a send that landed first: Already sent, nothing changed")
        }
        XCTAssertEqual(listing().rows, [])
        XCTAssertEqual(EditJournal.read(book), [], "delivered entries are dropped")
    }

    func testAPullThatTookTheRecordMakesItNotUndoable() throws {
        try book.updateRecord(BookEdit(.moveJob, "J-1"), collection: "printLog", id: "J-1") { $0["status"] = .string("printing") }
        try book.updateRecord(BookEdit(.customerNote, "C-1"), collection: "clients", id: "C-1") { $0["notes"] = .string("calls first") }
        // The Mac moved J-1 too; the pull folds its copy in, the note still waits.
        var local = try book.read()
        guard case .array(var jobs)? = local["printLog"], case .object(var j) = jobs[0] else { return XCTFail() }
        j["status"] = .string("qc"); j["rev"] = .number(9)
        jobs[0] = .object(j)
        local["printLog"] = .array(jobs)
        XCTAssertTrue(try book.swap(from: try book.read(), to: local))
        let rows = listing().rows
        let move = try XCTUnwrap(rows.first { $0.entry.kind == "moveJob" })
        XCTAssertEqual(move.state, .changed, "can't undo: changed on the Mac")
        XCTAssertEqual(rows.first { $0.entry.kind == "customerNote" }?.state, .undoable)
    }

    func testAnEditChangedUnderTheConfirmationIsRefused() throws {
        try book.updateRecord(BookEdit(.moveJob, "J-1"), collection: "printLog", id: "J-1") { $0["status"] = .string("printing") }
        let row = try XCTUnwrap(listing().rows.first)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("meanwhile") }
        XCTAssertThrowsError(try book.undo(row.entry)) { XCTAssertEqual($0 as? CompanionBook.UndoRefused, .changed) }
        guard case .array(let jobs)? = try book.read()["printLog"], case .object(let j) = jobs[0] else { return XCTFail() }
        XCTAssertEqual(j["notes"], .string("meanwhile"), "nothing was put back")
    }

    // ── Never undone here ────────────────────────────────────────────────

    func testMoneyIsListedWithNoUndo() throws {
        try book.updateRecord(BookEdit(.payment, "J-1"), collection: "printLog", id: "J-1") { $0["paidAmount"] = .number(80) }
        let row = try XCTUnwrap(listing().rows.first)
        XCTAssertEqual(row.state, .money)
        XCTAssertTrue(WaitingEditsSection.opens(row), "it opens its job, where Void or Refund lives")
        XCTAssertEqual(WaitingEditsSection.job(row.entry), "J-1")
    }

    func testANewJobTheDeleteRuleKeepsIsVoidedNotUndone() throws {
        try book.appendRecord(BookEdit(.newJob), collection: "printLog",
                              record: ["id": .string("J-9"), "status": .string("pending"), "invoiceNumber": .string("INV-1044")])
        let row = try XCTUnwrap(book.waitingEdits(keeps: { _ in "invoiced" }).rows.first)
        XCTAssertEqual(row.state, .keeps("invoiced"))
        XCTAssertTrue(WaitingEditsSection.opens(row))
    }

    func testTheVoidsOwnUndoAndTheSyncWritesAreNotListed() throws {
        let start = try book.read()
        var next = start
        next["note"] = .string("x")
        XCTAssertTrue(try book.swap(from: start, to: next, as: BookEdit(.voidUndone, "J-1")))
        try book.updateRecord(BookEdit(.settle, "J-1"), collection: "printLog", id: "J-1") { $0["settled"] = .bool(true) }
        try book.updateRecord(.test, collection: "printLog", id: "J-2") { $0["notes"] = .string("t") }
        XCTAssertEqual(EditJournal.read(book), [])
    }

    // ── Kills and what came before ───────────────────────────────────────

    func testAnEditWithNoEntryIsAnEarlierChangeAndNeverUndone() throws {
        try book.updateRecord(BookEdit(.moveJob, "J-1"), collection: "printLog", id: "J-1") { $0["status"] = .string("printing") }
        // As if killed between the book's swap and the journal's write.
        try FileManager.default.removeItem(at: EditJournal.url(book))
        try book.updateRecord(BookEdit(.customerNote, "C-1"), collection: "clients", id: "C-1") { $0["notes"] = .string("n") }
        let l = listing()
        XCTAssertEqual(l.rows.map(\.entry.kind), ["customerNote"])
        XCTAssertEqual(l.earlier, 1, "Earlier changes · 1")
    }

    func testAnUnreadableJournalListsEverythingAsEarlier() throws {
        try book.updateRecord(BookEdit(.moveJob, "J-1"), collection: "printLog", id: "J-1") { $0["status"] = .string("printing") }
        try Data("not json".utf8).write(to: EditJournal.url(book))
        let l = listing()
        XCTAssertEqual(l.rows, [])
        XCTAssertEqual(l.earlier, 1)
    }

    /// A book taken whole (a first pull, a re-pair, the sample shop) has no
    /// edit of this phone's in it: the journal of the book before goes, or its
    /// entries are listed, and undone, against the new book's records.
    func testABookTakenWholeEmptiesTheJournal() throws {
        try book.updateRecord(BookEdit(.moveJob, "J-1"), collection: "printLog", id: "J-1") { $0["status"] = .string("printing") }
        try book.replace(with: shop(), scope: nil)
        try book.updateRecord(BookEdit(.editJob, "J-1"), collection: "printLog", id: "J-1") { $0["dueDate"] = .string("2026-12-20") }
        XCTAssertEqual(listing().rows.map(\.entry.kind), ["editJob"], "only this book's edit")
        XCTAssertEqual(listing().rows.first?.state, .undoable)
    }

    func testForgetRemovesTheJournal() throws {
        try book.updateRecord(BookEdit(.moveJob, "J-1"), collection: "printLog", id: "J-1") { $0["status"] = .string("printing") }
        XCTAssertTrue(FileManager.default.fileExists(atPath: EditJournal.url(book).path))
        book.forget()
        XCTAssertFalse(FileManager.default.fileExists(atPath: EditJournal.url(book).path))
    }

    func testTheJournalIsCapped() throws {
        for i in 0..<(EditJournal.maxEntries + 5) {
            try book.updateRecord(BookEdit(.customerNote, "C-1"), collection: "clients", id: "C-1") { $0["notes"] = .string("n\(i)") }
        }
        let all = EditJournal.read(book)
        XCTAssertEqual(all.count, EditJournal.maxEntries)
        XCTAssertEqual(all.map(\.seq), all.map(\.seq).sorted())
    }

    // ── The send race ────────────────────────────────────────────────────

    /// Undo holds the book's traffic: while a send, pull or cloud round is
    /// out it waits, and gives up rather than write under one.
    @MainActor
    func testUndoWaitsForASendInFlight() async throws {
        let api = KhaytAPIClient(settings: ConnectionSettings(), book: book)
        try book.updateRecord(BookEdit(.moveJob, "J-1"), collection: "printLog", id: "J-1") { $0["status"] = .string("printing") }
        let row = try XCTUnwrap(book.waitingEdits().rows.first)
        api.bookTraffic += 1
        XCTAssertTrue(api.bookBusy, "the sheet shows Sending… and Undo waits")
        let busy = await api.undoWaitingEdit(row, wait: .milliseconds(150))
        XCTAssertEqual(busy, .busy)
        XCTAssertTrue(try waiting(), "nothing was put back under the send")
        api.bookTraffic -= 1
        XCTAssertFalse(api.bookBusy)
        let done = await api.undoWaitingEdit(row, wait: .milliseconds(150))
        XCTAssertNil(done)
        XCTAssertFalse(try waiting())
    }
}
