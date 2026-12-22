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
        try book.undo(rows[0].entry, keeps: { _ in nil })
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
        try book.undo(row.entry, keeps: { _ in nil })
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
        try book.undo(row.entry, keeps: { _ in nil })
        XCTAssertEqual(try book.read(), start, "S-1 first again, and no tombstone")
    }

    func testAListTheEditMadeGoesWithIt() throws {
        let start = try book.read()
        XCTAssertNil(start["wasteLog"])
        try book.appendRecord(BookEdit(.logWaste), collection: "wasteLog",
                              record: ["id": .string("W-1"), "grams": .number(42)])
        try book.undo(try XCTUnwrap(listing().rows.first).entry, keeps: { _ in nil })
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
        try book.undo(rows[0].entry, keeps: { _ in nil })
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
        XCTAssertThrowsError(try book.undo(rows[1].entry, keeps: { _ in nil })) {
            XCTAssertEqual($0 as? CompanionBook.UndoRefused, .changed, "re-checked inside the write")
        }
        try book.undo(rows[0].entry, keeps: { _ in nil })
        rows = listing().rows
        XCTAssertEqual(rows.map(\.state), [.undoable])
        try book.undo(rows[0].entry, keeps: { _ in nil })
        XCTAssertEqual(try book.read(), start)
    }

    // ── Not waiting any more ─────────────────────────────────────────────

    func testASentEditLeavesTheList() throws {
        try book.updateRecord(BookEdit(.moveJob, "J-1"), collection: "printLog", id: "J-1") { $0["status"] = .string("printing") }
        let row = try XCTUnwrap(listing().rows.first)
        try book.markSynced(try book.read())
        XCTAssertEqual(EditJournal.read(book), [], "delivered entries are dropped by the send itself, sheet or not")
        XCTAssertThrowsError(try book.undo(row.entry, keeps: { _ in nil })) {
            XCTAssertEqual($0 as? CompanionBook.UndoRefused, .sent, "a send that landed first: Already sent, nothing changed")
        }
        XCTAssertEqual(listing().rows, [])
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
        XCTAssertThrowsError(try book.undo(row.entry, keeps: { _ in nil })) { XCTAssertEqual($0 as? CompanionBook.UndoRefused, .changed) }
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

    // ── Fable review of #3376 ────────────────────────────────────────────

    /// 1 (H): an edit's write (gate, then the journal's lock for its seq) and
    /// the journal's own writes (append, remove, the send's mark) run at once
    /// on many threads. One lock order: nothing hangs.
    func testEditsAndJournalWritesAtOnceDoNotDeadlock() throws {
        let book = self.book!
        let done = expectation(description: "all finished")
        DispatchQueue.global().async {
            DispatchQueue.concurrentPerform(iterations: 60) { i in
                switch i % 3 {
                case 0:
                    try? book.updateRecord(BookEdit(.customerNote, "C-1"), collection: "clients", id: "C-1") {
                        $0["notes"] = .string("note \(i)")
                    }
                case 1:
                    let ids = (try? EditJournal.markAttempted(book, carrying: ["clients/C-1"])) ?? []
                    EditJournal.unmarkAttempted(ids, in: book)
                default:
                    EditJournal.remove(["not-there-\(i)"], from: book)
                    _ = book.waitingEdits()
                }
            }
            done.fulfill()
        }
        // A deadlock here leaves its threads holding ShopGate's (process-wide)
        // lock, and every later test that writes the book then blocks with no
        // result. Said loudly, and nothing more is read (EditJournal.read
        // would block too), so the log names it.
        guard XCTWaiter().wait(for: [done], timeout: 30) == .completed else {
            NSLog("KHAYT: possible ShopGate/EditJournal deadlock in testEditsAndJournalWritesAtOnceDoNotDeadlock")
            return XCTFail("possible ShopGate/EditJournal deadlock: 60 edits and journal writes at once did not finish in 30 s. Later tests that write the book will block.")
        }
        XCTAssertFalse(EditJournal.read(book).isEmpty)
    }

    /// 2a: the phone and the Mac both changed J-1; the fold kept the phone's
    /// copy pending and moved the baseline to the Mac's. The edit no longer
    /// starts from the baseline: putting the old copy back would go out at a
    /// lower rev over the Mac's. No Undo.
    func testAConflictFoldThatMovedTheBaselineRefusesUndo() throws {
        try book.updateRecord(BookEdit(.editJob, "J-1"), collection: "printLog", id: "J-1") { $0["project"] = .string("Clips v2") }
        var mac = try XCTUnwrap(book.baseline())
        guard case .array(var jobs)? = mac["printLog"], case .object(var j) = jobs[0] else { return XCTFail() }
        j["notes"] = .string("from the Mac"); j["rev"] = .number(4)
        jobs[0] = .object(j); mac["printLog"] = .array(jobs)
        try book.replaceBaseline(with: mac)
        let row = try XCTUnwrap(listing().rows.first)
        XCTAssertEqual(row.state, .sent)
        let before = try book.read()
        XCTAssertThrowsError(try book.undo(row.entry, keeps: { _ in nil })) {
            XCTAssertEqual($0 as? CompanionBook.UndoRefused, .sent)
        }
        XCTAssertEqual(try book.read(), before)
    }

    /// 2a, the other way: two edits on one job, both here. The newer started
    /// from the older's copy, not the baseline's, and is still undoable.
    func testASecondEditOnOneJobStartsFromTheFirst() throws {
        try book.updateRecord(BookEdit(.editJob, "J-1"), collection: "printLog", id: "J-1") { $0["project"] = .string("A") }
        let first = try book.read()
        try book.updateRecord(BookEdit(.moveJob, "J-1"), collection: "printLog", id: "J-1") { $0["status"] = .string("printing") }
        let rows = listing().rows
        XCTAssertEqual(rows.first?.state, .undoable)
        try book.undo(rows[0].entry, keeps: { _ in nil })
        XCTAssertEqual(try book.read(), first)
        XCTAssertEqual(listing().rows.first?.state, .undoable)
    }

    /// 2b: no baseline (or one that cannot be read): fail closed.
    func testNoBaselineMeansNoUndo() throws {
        try book.updateRecord(BookEdit(.moveJob, "J-1"), collection: "printLog", id: "J-1") { $0["status"] = .string("printing") }
        let entry = try XCTUnwrap(EditJournal.read(book).first)
        try FileManager.default.removeItem(at: book.baselineURL)
        XCTAssertNotEqual(listing().rows.first?.state, .undoable)
        XCTAssertThrowsError(try book.undo(entry, keeps: { _ in nil })) {
            XCTAssertEqual($0 as? CompanionBook.UndoRefused, .sent)
        }
    }

    /// 3a: a send carried it and its reply was lost (the baseline never
    /// moved). The Mac may hold the job: no Undo, ever. A send that provably
    /// never left (no route to the host) takes the mark back.
    func testAnEditASendCarriedIsNeverUndone() throws {
        try book.appendRecord(BookEdit(.newJob), collection: "printLog",
                              record: ["id": .string("J-9"), "status": .string("pending"), "project": .string("Gear")])
        let entry = try XCTUnwrap(EditJournal.read(book).first)
        let marked = try EditJournal.markAttempted(book, carrying: ["printLog/J-9"])
        XCTAssertEqual(marked, [entry.id])
        XCTAssertEqual(listing().rows.first?.state, .sent)
        XCTAssertThrowsError(try book.undo(entry, keeps: { _ in nil }), "the screen's stale copy is not believed") {
            XCTAssertEqual($0 as? CompanionBook.UndoRefused, .sent)
        }
        XCTAssertNotNil(EditJournal.records(try book.read())["printLog/J-9"], "the job stays")
        XCTAssertTrue(EditJournal.neverLeft(URLError(.cannotConnectToHost)))
        XCTAssertTrue(EditJournal.neverLeft(KhaytAPIError.transport(URLError(.notConnectedToInternet))))
        XCTAssertFalse(EditJournal.neverLeft(URLError(.timedOut)), "a timeout may have arrived")
        EditJournal.unmarkAttempted(marked, in: book)
        XCTAssertEqual(listing().rows.first?.state, .undoable)
    }

    /// An edit the send held back (a purchase order on the cloud road, a stale
    /// one, the next batch) went nowhere: it keeps its Undo (week-52 review).
    func testAnEditTheSendHeldBackKeepsItsUndo() throws {
        try book.updateRecord(BookEdit(.moveJob, "J-1"), collection: "printLog", id: "J-1") { $0["status"] = .string("printing") }
        try book.updateRecord(BookEdit(.customerNote, "C-1"), collection: "clients", id: "C-1") { $0["notes"] = .string("VIP") }
        let entries = EditJournal.read(book)
        let moved = try XCTUnwrap(entries.first { $0.keys == ["printLog/J-1"] })
        let noted = try XCTUnwrap(entries.first { $0.keys == ["clients/C-1"] })
        XCTAssertEqual(try EditJournal.markAttempted(book, carrying: ["printLog/J-1"]), [moved.id])
        XCTAssertEqual(listing().rows.first { $0.entry.id == moved.id }?.state, .sent)
        XCTAssertEqual(listing().rows.first { $0.entry.id == noted.id }?.state, .undoable)
        try book.undo(noted, keeps: { _ in nil })
        XCTAssertEqual(EditJournal.records(try book.read())["clients/C-1"]?.value,
                       EditJournal.records(shop())["clients/C-1"]?.value)
        XCTAssertThrowsError(try book.undo(moved, keeps: { _ in nil })) {
            XCTAssertEqual($0 as? CompanionBook.UndoRefused, .sent)
        }
    }

    /// The keys a real payload names are the journal's own, a delete's too:
    /// a send that carries a deletion marks the edit that made it.
    func testADeletionInThePayloadMarksItsEdit() throws {
        let outbox = KhaytEngine.Outbox(
            deltas: [.object(["collection": .string("clients"), "record": .object(["id": .string("C-1")])])],
            tombstones: [.object(["collection": .string("inventory"), "id": .string("S-1")])],
            cursor: .null, settingsDiffer: false)
        XCTAssertEqual(BookReader.sentKeys(of: outbox), ["clients/C-1", "inventory/S-1"])
        // A second spool, so the list left behind is still one of records.
        try book.appendRecord(.test, collection: "inventory",
                              record: ["id": .string("S-2"), "material": .string("PETG"), "remaining": .number(1000)])
        try book.markSynced(try book.read())
        try book.edit(BookEdit(.deleteSpool, "S-1")) { root in
            guard case .array(var rows)? = root["inventory"] else { return }
            rows.removeFirst()
            root["inventory"] = .array(rows)
        }
        let entry = try XCTUnwrap(EditJournal.read(book).first { $0.keys.contains("inventory/S-1") })
        XCTAssertFalse(entry.keys.contains { $0.hasPrefix("@") }, "marked by its own key, not by the closed rule: \(entry.keys)")
        XCTAssertEqual(try EditJournal.markAttempted(book, carrying: BookReader.sentKeys(of: outbox)), [entry.id])
        XCTAssertEqual(listing().rows.first?.state, .sent)
    }

    /// Dev Hub on 0a6e7f393: a mark that cannot be written refuses, so the
    /// send does not go with its edits unmarked.
    func testAMarkThatCannotBeWrittenRefuses() throws {
        try book.updateRecord(BookEdit(.moveJob, "J-1"), collection: "printLog", id: "J-1") { $0["status"] = .string("printing") }
        EditJournal.failWritesForTesting = true
        defer { EditJournal.failWritesForTesting = false }
        XCTAssertThrowsError(try EditJournal.markAttempted(book, carrying: ["printLog/J-1"]))
        EditJournal.failWritesForTesting = false
        XCTAssertNil(EditJournal.read(book).first?.attempted, "nothing marked")
        // A journal there but unreadable: what it holds is unknown, refused too.
        let file = EditJournal.url(book)
        let kept = try Data(contentsOf: file)
        try FileManager.default.removeItem(at: file)
        try FileManager.default.createDirectory(at: file, withIntermediateDirectories: false)
        XCTAssertThrowsError(try EditJournal.markAttempted(book, carrying: ["printLog/J-1"]))
        try FileManager.default.removeItem(at: file)
        try kept.write(to: file)
        XCTAssertEqual(try EditJournal.markAttempted(book, carrying: ["printLog/J-1"]).count, 1)
    }

    /// 3b: an edit handed to the owner (item 12) is the Mac's to decide.
    func testAnEditHeldForTheOwnerIsNotUndone() throws {
        try book.updateRecord(BookEdit(.moveJob, "J-1"), collection: "printLog", id: "J-1") { $0["status"] = .string("printing") }
        let local = try book.read()
        let listed = EditJournal.listing(EditJournal.read(book), local: local, baseline: book.baseline(),
                                         held: ["printLog/J-1"], keeps: { _ in nil })
        XCTAssertEqual(listed.rows.first?.state, .sent)
    }

    /// 4: the delete rule could not answer: the job is kept, on the screen
    /// and again inside the undo itself.
    @MainActor
    func testADeleteRuleThatCannotAnswerKeepsTheJob() async throws {
        try book.appendRecord(BookEdit(.newJob), collection: "printLog",
                              record: ["id": .string("J-9"), "status": .string("pending"), "project": .string("Gear")])
        let row = try XCTUnwrap(book.waitingEdits(keeps: { _ in KhaytAPIClient.unchecked }).rows.first)
        XCTAssertEqual(row.state, .keeps(KhaytAPIClient.unchecked))
        XCTAssertTrue(WaitingEditsSection.opens(row))
        let undoable = try XCTUnwrap(book.waitingEdits().rows.first)
        XCTAssertEqual(undoable.state, .undoable)
        XCTAssertThrowsError(try book.undo(undoable.entry, keeps: { _ in KhaytAPIClient.unchecked }),
                             "the undo asks again itself; the screen's verdict is not enough") {
            XCTAssertEqual($0 as? CompanionBook.UndoRefused, .keeps)
        }
        XCTAssertNotNil(EditJournal.records(try book.read())["printLog/J-9"])
        // A job never asked about is kept, not let go.
        let api = KhaytAPIClient(settings: ConnectionSettings(), book: book)
        let verdicts = await api.deleteVerdicts([])
        XCTAssertEqual(verdicts(.object(["id": .string("J-9")])), KhaytAPIClient.unchecked)
    }

    /// 5: a job edit that changes a money field is money, whatever its kind;
    /// a kind this build does not know is money.
    func testAPriceEditHasNoUndo() throws {
        try book.updateRecord(BookEdit(.editJob, "J-1"), collection: "printLog", id: "J-1") { $0["price"] = .number(95) }
        let row = try XCTUnwrap(listing().rows.first)
        XCTAssertEqual(row.state, .money)
        XCTAssertThrowsError(try book.undo(row.entry, keeps: { _ in nil })) {
            XCTAssertEqual($0 as? CompanionBook.UndoRefused, .money)
        }
        try book.updateRecord(BookEdit(.editJob, "J-2"), collection: "printLog", id: "J-2") { $0["project"] = .string("Tiles B") }
        XCTAssertEqual(listing().rows.first?.state, .undoable, "a name is not money")

        XCTAssertTrue(EditJournal.moneyChanged(.object(["parts": .array([.object(["unitPrice": .number(3)])])]),
                                               .object(["parts": .array([.object(["unitPrice": .number(4)])])])))
        XCTAssertTrue(EditJournal.moneyChanged(.object(["vatRate": .number(15)]), .object(["vatRate": .number(0)])))
        XCTAssertTrue(EditJournal.moneyChanged(.object(["amountPaid": .number(0)]), .object([:])))
        XCTAssertFalse(EditJournal.moneyChanged(.object(["displayName": .string("a")]), .object(["displayName": .string("b")])))
        XCTAssertFalse(EditJournal.moneyChanged(.object(["dueDate": .string("2026-12-20")]), .object(["dueDate": .string("2026-12-21")])))

        var unknown = try XCTUnwrap(EditJournal.read(book).last)
        unknown = EditJournal.Entry(id: "u", seq: 99, at: Date(), kind: "aKindFromLater", subject: nil, name: nil, detail: nil, before: unknown.before,
                                    after: unknown.after, created: [], money: false)
        XCTAssertTrue(unknown.isMoney)
    }

    /// 6: a pull that adopts another shop's book takes the journal with it.
    func testAdoptingAnotherShopsBookEmptiesTheJournal() throws {
        func owned(_ store: [String: JSONValue], _ id: String) -> [String: JSONValue] {
            var out = store
            guard case .object(var settings)? = out["settings"] else { return out }
            settings["bookId"] = .string(id)
            out["settings"] = .object(settings)
            return out
        }
        let mine = owned(try book.read(), "shop-A")
        try book.replace(with: mine, scope: nil)
        try book.updateRecord(BookEdit(.moveJob, "J-1"), collection: "printLog", id: "J-1") { $0["status"] = .string("printing") }
        XCTAssertFalse(EditJournal.read(book).isEmpty)
        let other = owned(shop(), "shop-B")
        XCTAssertTrue(try book.swapWithBaseline(from: try book.read(), to: other, baseline: other, notes: [:]))
        XCTAssertFalse(FileManager.default.fileExists(atPath: EditJournal.url(book).path))
    }

    /// 7: one id twice in a list: the edit is not journalled (it would be
    /// kept whole, on every edit, with no new-job check). Earlier, no Undo.
    func testAListWithADuplicateIdIsNotJournalled() throws {
        var dup = shop()
        guard case .array(var jobs)? = dup["printLog"] else { return XCTFail() }
        jobs.append(jobs[0])
        dup["printLog"] = .array(jobs)
        try book.replace(with: dup, scope: nil)
        try book.updateRecord(BookEdit(.moveJob, "J-2"), collection: "printLog", id: "J-2") { $0["status"] = .string("packed") }
        XCTAssertEqual(EditJournal.read(book), [])
        let listed = listing()
        XCTAssertEqual(listed.rows, [])
        XCTAssertEqual(listed.earlier, 1)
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

/// A record an edit REMOVED is one of the records it touched. The journal
/// left it out, so an undo of a delete was not checked against it, and the
/// Sync sheet counted it as an earlier change nobody could account for.
final class EditJournalRemovalTests: XCTestCase {
    private typealias Store = [String: JSONValue]

    private func spool(_ id: String, _ grams: Double, rev: Double = 2) -> JSONValue {
        .object(["id": .string(id), "remaining": .number(grams), "rev": .number(rev)])
    }
    private var shop: Store { ["inventory": .array([spool("S-1", 800), spool("S-2", 500)])] }
    private var deleted: Store {
        ["inventory": .array([spool("S-2", 500)]),
         "tombstones": .array([.object(["id": .string("S-1"), "collection": .string("inventory"), "rev": .number(2)])])]
    }
    private func entry(_ kind: BookEdit.Kind, _ before: Store, _ after: Store, _ seq: Int) throws -> EditJournal.Entry {
        try XCTUnwrap(EditJournal.entry(for: BookEdit(kind, "S-1"), before: before, after: after, seq: seq))
    }
    private func states(_ entries: [EditJournal.Entry], _ local: Store, _ baseline: Store) -> EditJournal.Listing {
        EditJournal.listing(entries, local: local, baseline: baseline, keeps: { _ in nil })
    }

    func testARemovedRecordIsNamedAndSurvivesTheFile() throws {
        let made = try entry(.deleteSpool, shop, deleted, 1)
        for e in [made, try JSONDecoder().decode(EditJournal.Entry.self, from: JSONEncoder().encode(made))] {
            XCTAssertEqual(e.keys, ["inventory/S-1", "tombstones/inventory:S-1"])
            XCTAssertEqual(e.after.keys.contains("inventory/S-1"), true)
            XCTAssertEqual(e.wrote("inventory/S-1"), nil)
        }
        let listed = states([made], deleted, shop)
        XCTAssertEqual(listed.rows.map(\.state), [.undoable])
        XCTAssertEqual(listed.earlier, 0, "the deleted spool is this edit's, not an earlier change")
        XCTAssertEqual(EditJournal.restoring(made, in: deleted), shop)
        XCTAssertEqual(states([made], deleted, deleted).gone, [made.id], "sent")
    }

    func testADeleteIsNotUndoneOverTheMacsNewerSpool() throws {
        let made = try entry(.deleteSpool, shop, deleted, 1)
        // The Mac printed 300 g off it since: undoing would put 800 g back.
        let mac: Store = ["inventory": .array([spool("S-1", 500, rev: 3), spool("S-2", 500)])]
        XCTAssertEqual(states([made], deleted, mac).rows.map(\.state), [.sent])
        // And its copy came down into this book.
        var back = deleted
        back["inventory"] = mac["inventory"]
        XCTAssertEqual(EditJournal.untouched(made, in: back), false)
    }

    func testAnEditUnderADeleteWaitsForTheDelete() throws {
        let weighed: Store = ["inventory": .array([spool("S-1", 700, rev: 3), spool("S-2", 500)])]
        let first = try entry(.spoolRemaining, shop, weighed, 1)
        let second = try entry(.deleteSpool, weighed, deleted, 2)
        XCTAssertEqual(states([first, second], deleted, shop).rows.map(\.state), [.undoable, .laterFirst(second.at)])
    }

    /// A journal an earlier build wrote has no `after` for the removed record.
    func testAnEarlierBuildsEntryIsJudgedTheSame() throws {
        let made = try entry(.deleteSpool, shop, deleted, 1)
        let json = String(decoding: try JSONEncoder().encode(made), as: UTF8.self)
        XCTAssertEqual(json.contains(#""inventory\/S-1":null"#), true)
        let old = json.replacingOccurrences(of: #""inventory\/S-1":null,"#, with: "").replacingOccurrences(of: #","inventory\/S-1":null"#, with: "")
        let read = try JSONDecoder().decode(EditJournal.Entry.self, from: Data(old.utf8))
        XCTAssertEqual(read.after.keys.contains("inventory/S-1"), false)
        XCTAssertEqual(read.keys, made.keys)
        XCTAssertEqual(states([read], deleted, shop).rows.map(\.state), [.undoable])
        XCTAssertEqual(states([read], deleted, shop).earlier, 0)
    }
}
