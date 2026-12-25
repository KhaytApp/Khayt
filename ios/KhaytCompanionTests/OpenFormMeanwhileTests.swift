import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A form is open while a sync brings a newer copy of its record, or takes the
/// record away: what is typed is written on the record as it is now, or refused
/// with a sentence. Never "saved" for a record that is gone, and never the old
/// figure over a newer one.
@MainActor
final class OpenFormMeanwhileTests: XCTestCase {

    private static let sharedEngine = Result { try KhaytEngine() }
    private var dir: URL!
    private var book: CompanionBook!
    private var engine: KhaytEngine!
    private var saved: (String, String, Bool, Bool, Bool, String?)?
    private var settings: ConnectionSettings!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "open-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        engine = try Self.sharedEngine.get()
        try book.replace(with: [
            "settings": .object(["shopName": .string("Ward"), "currency": .string("USD")]),
            "printLog": .array([.object([
                "id": .string("J-1"), "status": .string("printing"), "project": .string("Sign"),
                "date": .string("2026-12-01"), "price": .number(180), "paidAmount": .number(90), "rev": .number(3),
            ])]),
            "inventory": .array([.object([
                "id": .string("S-1"), "material": .string("PLA"), "weight": .number(500),
                "spoolWeight": .number(1000), "rev": .number(1),
            ])]),
            "waitingList": .array([.object(["id": .string("W-1"), "status": .string("new"), "rev": .number(1)])]),
            "clients": .array([]),
        ], scope: nil)
        try book.markSynced(try book.read())
        let s = ConnectionSettings()
        saved = (s.host, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        s.host = ""; s.pin = ""; s.isPaired = true; s.isSampleShop = true; s.pairedByCode = false; s.deviceRole = nil
        settings = s
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        try? FileManager.default.removeItem(at: dir)
    }

    private var writer: BookWriter { BookWriter(book: book) }
    private func client() -> KhaytAPIClient { KhaytAPIClient(settings: settings, book: book) }

    private func record(_ collection: String, _ id: String) throws -> [String: JSONValue]? {
        guard case .array(let rows)? = try book.read()[collection] else { return nil }
        for case .object(let o) in rows where o["id"] == .string(id) { return o }
        return nil
    }

    /// Another device's change, landing as a sync does.
    private func elsewhere(_ change: (inout [String: JSONValue]) -> Void) throws {
        try book.edit(.test, change)
    }
    private func remove(_ collection: String) throws { try elsewhere { $0[collection] = .array([]) } }

    private func setPlan(_ change: (inout [[String: JSONValue]]) -> Void) throws {
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { job in
            guard case .array(let rows)? = job["instalments"] else { return }
            var plain = rows.compactMap { row -> [String: JSONValue]? in if case .object(let o) = row { return o }; return nil }
            change(&plain)
            job["instalments"] = .array(plain.map(JSONValue.object))
        }
    }

    // MARK: - Gone

    func testEveryWriterSaysARecordThatIsGone() throws {
        for collection in ["inventory", "printLog", "waitingList"] { try remove(collection) }
        let before = try book.read()
        let writes: [(String, String, () throws -> Void)] = [
            ("weight", "inventory", { try self.writer.setSpoolRemaining(spoolId: "S-1", grams: 410) }),
            ("±", "inventory", { _ = try self.writer.adjustSpool(spoolId: "S-1", by: -50) }),
            ("milestone", "printLog", { try self.writer.changeMilestones(orderId: "J-1") { $0 } }),
            ("reminder", "waitingList", { try self.writer.setWaitingStatus(id: "W-1", to: "reminded", reminderDate: "2026-12-28") }),
            ("printer", "printLog", { try self.writer.assignMachine(orderId: "J-1", machineId: nil, machines: []) }),
        ]
        for (name, collection, write) in writes {
            XCTAssertThrowsError(try write(), name) { error in
                XCTAssertEqual(error as? CompanionBook.RecordGone, .init(collection: collection), name)
                // Not on to the desktop, whose "no connection" is not what happened.
                XCTAssertFalse(error is BookWriter.Refusal, name)
            }
        }
        XCTAssertEqual(try book.read(), before, "nothing written")
    }

    func testTheSentencesNameWhatIsGone() {
        let said = ["printLog", "inventory", "waitingList", "clients"].map { CompanionBook.RecordGone(collection: $0).localizedDescription }
        XCTAssertEqual(said, ["alert.print.no_order", "error.no_such_spool", "intake.remind.gone", "connectors.error.no_record"].map { L10n.tr($0) })
    }

    func testTheClientPassesItOnInsteadOfSaved() async throws {
        let api = client()
        for collection in ["inventory", "printLog", "waitingList"] { try remove(collection) }
        do { try await api.updateSpoolRemaining(id: "S-1", grams: 410); XCTFail("weight said saved") }
        catch { XCTAssertTrue(error is CompanionBook.RecordGone, "\(error)") }
        do { _ = try await api.adjustSpool(id: "S-1", by: 50); XCTFail("± said saved") }
        catch { XCTAssertTrue(error is CompanionBook.RecordGone, "\(error)") }
        do { try await api.updateWaitingStatus(id: "W-1", status: "reminded", reminderDate: "2026-12-28"); XCTFail("reminder said saved") }
        catch { XCTAssertTrue(error is CompanionBook.RecordGone, "\(error)") }
        let added = await api.addMilestone(orderId: "J-1", label: "Deposit", percentage: 30, amount: 54)
        XCTAssertFalse(added, "the sheet stays open and says it wasn't saved")
    }

    func testAMilestoneRemovedElsewhereTakesNoDueDate() async throws {
        let api = client()
        let added = await api.addMilestone(orderId: "J-1", label: "Deposit", percentage: 30, amount: 54)
        XCTAssertTrue(added)
        let id = try XCTUnwrap(api.milestones(orderId: "J-1").rows.first?.id)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["milestoneInvoices"] = .array([]) }
        let dated = await api.setMilestoneDue(orderId: "J-1", milestone: id, day: Date())
        XCTAssertFalse(dated)
    }

    /// Nobody's edit: a rule that finds its job gone has nothing to do.
    func testARulesOwnWriteOverAGoneJobIsNoError() throws {
        let job = try XCTUnwrap(try record("printLog", "J-1"))
        try remove("printLog")
        XCTAssertTrue(try CloudSync.writeSettle(from: job, to: job, id: "J-1", book: book))
        XCTAssertEqual(try BookWriter.writeChanges(from: job, to: job, orderId: "J-1", book: book, as: .test), .gone)
    }

    // MARK: - ± counts from now

    func testPlusAndMinusCountFromWhatTheSpoolHoldsNow() async throws {
        // Opened at 500; a finished job takes 120 meanwhile.
        try elsewhere { root in
            guard case .array(var rows)? = root["inventory"], case .object(var s) = rows[0] else { return }
            for k in ["weight", "remaining", "weightRemaining"] { s[k] = .number(380) }
            rows[0] = .object(s); root["inventory"] = .array(rows)
        }
        let left = try await client().adjustSpool(id: "S-1", by: -50)
        XCTAssertEqual(left, 330)
        let spool = try XCTUnwrap(try record("inventory", "S-1"))
        for k in ["weight", "remaining", "weightRemaining"] { XCTAssertEqual(spool[k], .number(330), k) }
    }

    /// A finished job takes from `weight`, the name all the shop's arithmetic
    /// uses. A spool booked in or corrected on a phone also carries `remaining`
    /// and `weightRemaining`, which nothing on a computer lowers: they are the
    /// old figure, and neither the page nor ± may read them first.
    func testWhatAJobTookIsSeenOnASpoolThePhoneWeighed() async throws {
        try writer.setSpoolRemaining(spoolId: "S-1", grams: 500)
        try elsewhere { root in
            guard case .array(var rows)? = root["inventory"], case .object(var s) = rows[0] else { return }
            s["weight"] = .number(380)
            rows[0] = .object(s); root["inventory"] = .array(rows)
        }
        let shown = try await BookReader(book: book).inventory()
        XCTAssertEqual(shown.first?.remainingGrams, 380)
        XCTAssertEqual(try writer.adjustSpool(spoolId: "S-1", by: -50), 330)
    }

    func testPlusAndMinusStayOnTheSpool() throws {
        XCTAssertEqual(try writer.adjustSpool(spoolId: "S-1", by: -900), 0)
        XCTAssertEqual(try writer.adjustSpool(spoolId: "S-1", by: 5000), 1000, "never more than the full spool")
    }

    /// 400 g left of 1,000, and 1,000 g delivered into the same roll.
    func testARollThatHoldsMoreThanItsSizeLosesOnlyWhatIsTapped() throws {
        try elsewhere { root in
            guard case .array(var rows)? = root["inventory"], case .object(var s) = rows[0] else { return }
            s["weight"] = .number(1400)
            rows[0] = .object(s); root["inventory"] = .array(rows)
        }
        XCTAssertEqual(try writer.adjustSpool(spoolId: "S-1", by: -50), 1350)
        XCTAssertEqual(try record("inventory", "S-1")?["weight"], .number(1350))
        XCTAssertEqual(try writer.adjustSpool(spoolId: "S-1", by: 50, held: 1400), 1400, "+ takes back a −")

        // The page's own limit is the same.
        let spool = try XCTUnwrap(JSONDecoder().decode(InventorySpool.self, from: Data(#"{"id":"S-1","weight":1400,"spoolWeight":1000}"#.utf8)))
        XCTAssertEqual(SpoolWeightEdit.clamped(1350, on: spool, held: 1400), 1350)
        XCTAssertEqual(SpoolWeightEdit.clamped(1450, on: spool, held: 1400), 1400)
        XCTAssertEqual(SpoolWeightEdit.clamped(1050, on: spool, held: 380), 1000)
    }

    /// Opened at 500 with 380 on the computer: − 50 is 330, and isn't sent.
    func testAfterAFailedSendTheNextTapGoesOnFromTheTotal() {
        var sent = SpoolWeightEdit()
        sent.type(330)
        var unwritten = SpoolWeightEdit()
        unwritten.putBack(sent)
        let shown = unwritten.total ?? 450      // as the page does
        unwritten.nudge(from: shown, to: shown - 50)
        XCTAssertEqual(unwritten.total, 280)
    }

    func testASpoolWhoseWeightCannotBeReadIsNotWritten() throws {
        try elsewhere { $0["inventory"] = .array([.object(["id": .string("S-1"), "weight": .string("about half")])]) }
        XCTAssertThrowsError(try writer.adjustSpool(spoolId: "S-1", by: 50))
        XCTAssertEqual(try record("inventory", "S-1")?["weight"], .string("about half"))
    }

    func testWhatWasTappedIsKeptAsAChange() {
        var e = SpoolWeightEdit()
        XCTAssertTrue(e.isEmpty)
        e.nudge(from: 30, to: 0)       // −50 on 30 g
        e.nudge(from: 0, to: 50)
        XCTAssertNil(e.total)
        XCTAssertEqual(e.delta, 20, "what the page moved, not what the buttons say")

        // Not written, and tapped again meanwhile.
        var later = SpoolWeightEdit()
        later.nudge(from: 50, to: 100)
        later.putBack(e)
        XCTAssertEqual(later.delta, 70)

        // A typed figure is a total, and ± after it moves that total.
        later.type(640)
        XCTAssertEqual(later.delta, 0)
        later.nudge(from: 640, to: 690)
        XCTAssertEqual(later.total, 690)
        var newest = SpoolWeightEdit()
        newest.nudge(from: 690, to: 740)
        newest.putBack(later)
        XCTAssertEqual(newest.total, 740)
        XCTAssertEqual(newest.delta, 0)
        newest.putBack(e)
        XCTAssertEqual(newest.total, 740, "a newer typed total stands")
    }

    // MARK: - Payment plan

    private func openPlan() async throws -> [PlanRow] {
        let rows = try await writer.monthlyRows(orderId: "J-1", rows: [], engine: engine)
        try await writer.savePlan(orderId: "J-1", rows: rows, engine: engine)
        return try await writer.planSheet(orderId: "J-1", engine: engine).rows
    }

    private func refusal(_ work: () async throws -> Void) async -> BookWriter.PlanRefused? {
        do { try await work(); return nil } catch { return error as? BookWriter.PlanRefused }
    }

    func testAPlanChangedElsewhereIsNotWrittenOver() async throws {
        let opened = try await openPlan()
        var draft = opened
        draft[0].note = "typed here"
        let changes: [(String, (inout [[String: JSONValue]]) -> Void)] = [
            ("a date", { $0[1]["dueDate"] = .string("2027-06-01") }),
            ("a row fewer", { $0.removeLast() }),
            ("the order", { $0.swapAt(1, 2) }),
        ]
        let stored = try XCTUnwrap(try record("printLog", "J-1"))
        for (name, change) in changes {
            try setPlan(change)
            let before = try book.read()
            let save = await refusal { try await self.writer.savePlan(orderId: "J-1", rows: draft, opened: opened, engine: self.engine) }
            XCTAssertEqual(save?.code, "list_changed", name)
            XCTAssertTrue(save?.sentence.contains(L10n.tr("mac.list_plan")) == true && save?.sentence.contains("{") == false, "\(save?.sentence ?? "")")
            let record = await refusal {
                try await self.writer.recordPlanRow(orderId: "J-1", rows: draft, opened: opened, rowId: opened[0].id,
                                                    method: "cash", paidAt: "2026-12-25", engine: self.engine)
            }
            XCTAssertEqual(record?.code, "list_changed", name)
            XCTAssertEqual(try book.read(), before, "nothing written: \(name)")
            try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["instalments"] = stored["instalments"] }
        }
    }

    /// Something else on the job moved: the plan is the sheet's to save.
    func testAnotherChangeOnTheJobDoesNotStopThePlan() async throws {
        let opened = try await openPlan()
        var draft = opened
        draft[0].note = "typed here"
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("from the Mac") }
        try await writer.savePlan(orderId: "J-1", rows: draft, opened: opened, engine: engine)
        let job = try XCTUnwrap(try record("printLog", "J-1"))
        XCTAssertEqual(job["notes"], .string("from the Mac"))
        guard case .array(let rows)? = job["instalments"], case .object(let first) = rows[0] else { return XCTFail("no plan") }
        XCTAssertEqual(first["note"], .string("typed here"))
    }

    /// Save with nothing typed never puts the old plan back.
    func testAnUntouchedPlanLeavesTheOtherDevicesAsItIs() async throws {
        let opened = try await openPlan()
        try setPlan { $0[1]["dueDate"] = .string("2027-06-01") }
        let before = try book.read()
        try await writer.savePlan(orderId: "J-1", rows: opened, opened: opened, engine: engine)
        XCTAssertEqual(try book.read(), before)
        // Taking money on a row is refused all the same: it may not be the row that was shown.
        let record = await refusal {
            try await self.writer.recordPlanRow(orderId: "J-1", rows: opened, opened: opened, rowId: opened[1].id,
                                                method: "cash", paidAt: "2026-12-25", engine: self.engine)
        }
        XCTAssertEqual(record?.code, "list_changed")
        XCTAssertEqual(try book.read(), before)
    }

    /// The first plan made on both devices at once: the other one stands.
    func testAPlanMadeElsewhereMeanwhileStands() async throws {
        let mine = try await writer.monthlyRows(orderId: "J-1", rows: [], engine: engine)
        _ = try await openPlan()
        let before = try book.read()
        let save = await refusal { try await self.writer.savePlan(orderId: "J-1", rows: mine, opened: [], engine: self.engine) }
        XCTAssertEqual(save?.code, "list_changed")
        XCTAssertEqual(try book.read(), before)
    }

    // MARK: - The reminder

    func testTheAlertIsTakenBackByTheIdItWasSetWith() throws {
        XCTAssertEqual(IntakeReminder.alertId("W-1"), "intake.remind.W-1")
        let view = try String(contentsOf: URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views/IntakeView.swift"), encoding: .utf8)
        let gone = try XCTUnwrap(view.range(of: "catch let gone as CompanionBook.RecordGone"))
        XCTAssertTrue(view[gone.upperBound...].prefix(300).contains("IntakeReminder.cancel(item.id)"))
    }
}
