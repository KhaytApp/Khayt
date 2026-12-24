import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A payment or refund recorded here whose job had changed on the shop's
/// computer: the computer's copy stands, and the money is said with its
/// figure until it is dismissed or recorded again. Never put back by itself.
@MainActor
final class MoneyNotKeptTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?)?
    private let keys = [KhaytAPIClient.notKeptKey, KhaytAPIClient.notKeptNamesKey, KhaytAPIClient.notKeptNamesShopKey,
                        KhaytAPIClient.notSavedKey]
    private static let stale = #"{"error":"stale","stale":[{"collection":"printLog","id":"J-1","baseRev":1,"rev":2}]}"#

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "moneylost-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        StaleMac.reset()
        SyncGuardDefaults.reset()
        for key in keys { UserDefaults.standard.removeObject(forKey: key) }
        L10n.setLanguage(.en)
        try open(job())
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        for key in keys { UserDefaults.standard.removeObject(forKey: key) }
        L10n.setLanguage(.system)
        StaleMac.reset()
        try? FileManager.default.removeItem(at: dir)
    }

    private func client() -> KhaytAPIClient {
        let s = settings ?? ConnectionSettings()
        if saved == nil { saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) }
        settings = s
        s.host = StaleMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = false; s.deviceRole = nil
        let api = KhaytAPIClient(settings: s, protocols: [StaleMac.self], book: book)
        api.setCloudForTesting(nil)
        return api
    }

    private func job(rev: Double = 1, _ more: [String: JSONValue] = [:]) -> [String: JSONValue] {
        ["id": .string("J-1"), "status": .string("completed"), "project": .string("Signage"), "jobNumber": .string("1042"),
         "client": .string("Sara"), "date": .string("2026-12-01"), "price": .number(500),
         "parts": .array([.object(["qty": .number(1)])]), "rev": .number(rev)].merging(more) { _, b in b }
    }

    private func store(_ job: [String: JSONValue]) -> [String: JSONValue] {
        ["settings": .object(["currency": .string("SAR")]), "clients": .array([]), "printLog": .array([.object(job)])]
    }

    private func open(_ job: [String: JSONValue]) throws {
        try book.replace(with: store(job), scope: BookScope.take(from: store(job)).taken)
        try book.markSynced(try book.read())
    }

    private func macHolds(_ job: [String: JSONValue]) throws {
        struct Pull: Encodable { let whole: Bool; let scope: BookScope.Taken; let store: [String: JSONValue] }
        let taken = BookScope.take(from: store(job))
        StaleMac.store = try JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))
    }

    private func local() throws -> [String: JSONValue] {
        try XCTUnwrap(ImportHold.row(try book.read(), "printLog/J-1"))
    }

    private func pay(_ amount: Double) async throws {
        let reader = BookReader(book: book), api = client()
        let found = await api.paymentState(orderId: "J-1")
        let shown = try XCTUnwrap(found)
        _ = try await BookWriter(book: book).recordThisPayment(orderId: "J-1", thisPayment: amount, shown: shown, method: "cash",
                                                               engine: try await reader.sharedEngine(),
                                                               sheetKey: "manual:test", answer: nil)
    }

    private func send(_ api: KhaytAPIClient) async {
        do { _ = try await api.sendPendingChanges() } catch {}
    }

    private func moneyLines(_ api: KhaytAPIClient) -> [MoneyMade] { api.notSaved.compactMap(\.money) }

    /// Refused as changed: said with amount, method and job, once; the
    /// computer's copy stands; it is there after a restart; dismissed, gone.
    func testARefusedPaymentIsSaidWithItsFigureUntilDismissed() async throws {
        try await pay(65)
        XCTAssertEqual(try local()["paidAmount"], .number(65))
        try macHolds(job(rev: 2, ["notes": .string("on the computer")]))
        StaleMac.replies = [(409, Self.stale)]
        let api = client()
        await send(api)
        XCTAssertEqual(try local()["notes"], .string("on the computer"))
        XCTAssertNil(try local()["paidAmount"], "never put back by itself")
        XCTAssertEqual(moneyLines(api).count, 1)
        let line = try XCTUnwrap(api.moneyNotKept)
        for part in [Money.text(65, "SAR"), L10n.tr("pay.method.cash"), "Signage", "1042"] {
            XCTAssertTrue(line.contains(part), "\(part) in \(line)")
        }
        let again = client()
        XCTAssertEqual(again.moneyNotKept, line, "after a restart too")
        await send(again)
        XCTAssertEqual(moneyLines(again).count, 1, "said once")
        again.dismissMoneyNotKept()
        XCTAssertNil(client().moneyNotKept)
    }

    /// Two payments waiting on one job are two lines.
    func testAPullThatReplacesTheJobSaysEachPayment() async throws {
        try await pay(65)
        try await pay(30)
        try macHolds(job(rev: 9, ["notes": .string("on the computer")]))
        let api = client()
        _ = try await api.pullBook(into: book)
        XCTAssertNil(try local()["paidAmount"])
        XCTAssertEqual(moneyLines(api).map(\.amount).sorted(), [30, 65])
    }

    /// Recorded again: its own line goes, another amount's stays.
    func testRecordingItAgainClearsItsLine() async throws {
        try await pay(65)
        try await pay(30)
        try macHolds(job(rev: 9, ["notes": .string("on the computer")]))
        let api = client()
        _ = try await api.pullBook(into: book)
        XCTAssertEqual(moneyLines(api).count, 2)
        let found = await api.paymentState(orderId: "J-1")
        let shown = try XCTUnwrap(found)
        _ = try? await api.recordThisPayment(orderId: "J-1", thisPayment: 65, shown: shown, method: "cash",
                                             sheetKey: "manual:again", answer: nil)
        XCTAssertEqual(moneyLines(api).map(\.amount), [30])
    }

    func testARefundIsSaidAsARefund() async throws {
        let kept: [String: JSONValue] = ["paidAmount": .number(500), "overpaid": .object(["receipts": .array([
            .object(["key": .string("manual:1"), "amount": .number(40), "at": .string("2026-12-02"), "method": .string("cash")])])])]
        try open(job(rev: 1, kept))
        try await BookWriter(book: book).recordRefund(orderId: "J-1", amount: 40, method: "transfer",
                                                      engine: try await BookReader(book: book).sharedEngine())
        try macHolds(job(rev: 2, kept.merging(["notes": .string("on the computer")]) { a, _ in a }))
        StaleMac.replies = [(409, Self.stale)]
        let api = client()
        await send(api)
        let lost = moneyLines(api)
        XCTAssertEqual(lost.map(\.refund), [true])
        XCTAssertEqual(lost.map(\.amount), [40])
        XCTAssertEqual(api.moneyNotKept, lost.first?.line)
    }

    /// The payment landed and only the reply was lost: nothing is said.
    func testAPaymentTheComputerHoldsIsNotSaidLost() async throws {
        try await pay(65)
        var there = try local()
        there["rev"] = .number(9)
        there["notes"] = .string("on the computer")
        StaleMac.replies = [(500, "{}"), (409, Self.stale)]
        let api = client()
        await send(api)
        try macHolds(there)
        await send(api)
        XCTAssertEqual(StaleMac.posted.count, 2)
        XCTAssertEqual(try local()["paidAmount"], .number(65))
        XCTAssertEqual(moneyLines(api), [])
    }

    /// Recorded while the computer's copy comes down: said all the same.
    func testAPaymentDuringThePullIsSaid() async throws {
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("call first") }
        try macHolds(job(rev: 2, ["notes": .string("on the computer")]))
        StaleMac.replies = [(409, Self.stale)]
        let here = book!
        StaleMac.whilePulling = {
            try? here.updateRecord(BookEdit(.payment, "J-1"), collection: "printLog", id: "J-1") {
                $0["paidAmount"] = .number(65)
                $0["paymentLog"] = .array([.object(["at": .string("2026-12-24"), "amount": .number(65), "method": .string("cash")])])
            }
        }
        let api = client()
        await send(api)
        XCTAssertNil(StaleMac.whilePulling, "it was recorded during the pull")
        XCTAssertEqual(moneyLines(api).map(\.amount), [65])
    }

    /// Save waits for the computer's copy, and gives up in words.
    func testSaveWaitsThenGivesUpWithNothingWritten() async throws {
        let api = client()
        let found = await api.paymentState(orderId: "J-1")
        let shown = try XCTUnwrap(found), before = try local()
        api.takingTheComputersCopy = 1
        api.moneyWait = .milliseconds(200)
        do {
            _ = try await api.recordThisPayment(orderId: "J-1", thisPayment: 65, shown: shown, method: "cash",
                                                sheetKey: "manual:w", answer: nil)
            XCTFail("it must give up")
        } catch { XCTAssertEqual(error.localizedDescription, L10n.tr("pay.checking_slow")) }
        XCTAssertFalse(api.checkingTheJob)
        XCTAssertEqual(try local(), before)
    }

    /// The copy came with another figure while Save waited: refused as
    /// changed, also for the total paid, which has no figure shown to it.
    func testAJobThatChangedWhileSaveWaitedIsRefused() async throws {
        let api = client()
        api.takingTheComputersCopy = 1
        let here = book!
        Task {
            try? await Task.sleep(for: .milliseconds(150))
            XCTAssertTrue(api.checkingTheJob, "Save says that it is checking")
            try? here.updateRecord(.test, collection: "printLog", id: "J-1") { $0["paidAmount"] = .number(100) }
            api.takingTheComputersCopy = 0
        }
        do {
            try await api.recordPayment(orderId: "J-1", totalPaid: 65, method: "cash")
            XCTFail("the job changed")
        } catch BookWriter.Refusal.paymentRefused(let code, _) { XCTAssertEqual(code, "changed") }
        XCTAssertEqual(try local()["paidAmount"], .number(100))
    }

    /// Unchanged: it is saved once the copy is in place.
    func testSaveGoesOnOnceTheCopyIsInPlace() async throws {
        let api = client()
        api.takingTheComputersCopy = 1
        Task {
            try? await Task.sleep(for: .milliseconds(150))
            api.takingTheComputersCopy = 0
        }
        _ = try? await api.recordPayment(orderId: "J-1", totalPaid: 65, method: "cash")
        XCTAssertEqual(try local()["paidAmount"], .number(65))
        XCTAssertEqual(api.moneyBeingRecorded, 0)
    }

    /// A total corrected down is no payment taken; a strip kept by an earlier
    /// build still reads.
    func testACorrectionIsNoPaymentAndOldLinesStillRead() throws {
        func row(_ n: Double) -> JSONValue { .object(["at": .string("2026-12-24"), "amount": .number(n), "method": .string("cash")]) }
        let before = job(rev: 1, ["paymentLog": .array([row(65)])]), after = job(rev: 1, ["paymentLog": .array([row(65), row(-15)])])
        XCTAssertEqual(MoneyMade.added("printLog/J-1", from: before, to: after, in: store(after)), [])
        let old = Data(#"[{"line":"65","shop":"s"}]"#.utf8)
        XCTAssertNil(try JSONDecoder().decode([KhaytAPIClient.NotSaved].self, from: old).first?.money)
    }

    /// The cloud's newer copy, on a phone with no computer paired: the same.
    func testTheCloudsCopySaysThePaymentToo() async throws {
        let dek = Data(repeating: 7, count: 32)
        let cloud = CloudSyncTests.FakeCloud(dek: dek)
        try cloud.setBase(store(job()), rev: 1)
        var sync = CloudSync(book: book, engine: try KhaytEngine())
        sync.fetch = { try cloud.answer($0) }
        var said: Set<String> = []
        var rows: [Double] = []
        sync.moneyNotKept = { said.formUnion($0); rows += $1.rows.map(\.made.amount) }
        let session = CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok", dek: dek, role: "owner", seenRev: nil)
        let (s, _) = try await sync.pull(session)
        try await pay(65)
        try cloud.append(["deltas": .array([.object(["collection": .string("printLog"),
                                                     "record": .object(job(rev: 9, ["notes": .string("elsewhere")]))])]),
                          "tombstones": .array([]), "cursor": .object(["rev": .number(0), "ts": .string("")])])
        _ = try await sync.pull(s)
        XCTAssertNil(try local()["paidAmount"])
        XCTAssertEqual(said, ["printLog/J-1"])
        XCTAssertEqual(rows, [65], "read before the swap prunes the journal (F1)")
    }

    /// Recorded DURING the cloud round, the other copy two revs ahead: the
    /// swap prunes its journal entry, and it is named all the same (F1).
    func testAPaymentDuringACloudRoundIsSaid() async throws {
        let dek = Data(repeating: 7, count: 32)
        let cloud = CloudSyncTests.FakeCloud(dek: dek)
        try cloud.setBase(store(job()), rev: 1)
        var sync = CloudSync(book: book, engine: try KhaytEngine())
        sync.fetch = { try cloud.answer($0) }
        let session = CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok", dek: dek, role: "owner", seenRev: nil)
        let (s, _) = try await sync.pull(session)
        try cloud.append(["deltas": .array([.object(["collection": .string("printLog"),
                                                     "record": .object(job(rev: 9, ["notes": .string("elsewhere")]))])]),
                          "tombstones": .array([]), "cursor": .object(["rev": .number(0), "ts": .string("")])])
        let api = client(), here = book!, before = api.moneyWaiting()
        XCTAssertTrue(before.rows.isEmpty)
        let once = Once()
        sync.fetch = { request in
            if once.first() {
                try here.updateRecord(BookEdit(.payment, "J-1"), collection: "printLog", id: "J-1") {
                    $0["paidAmount"] = .number(65)
                    $0["paymentLog"] = .array([.object(["at": .string("2026-12-24"), "amount": .number(65), "method": .string("cash")])])
                }
            }
            return try cloud.answer(request)
        }
        sync.moneyNotKept = { api.sayMoneyNotKept($0, before: before.with($1)) }
        _ = try await sync.pull(s)
        XCTAssertNil(try local()["paidAmount"])
        XCTAssertTrue(EditJournal.read(book).isEmpty, "pruned by the swap")
        XCTAssertEqual(moneyLines(api).map(\.amount), [65])
    }

    private final class Once: @unchecked Sendable {
        private let lock = NSLock()
        private var done = false
        func first() -> Bool { lock.lock(); defer { lock.unlock() }; if done { return false }; done = true; return true }
    }

    /// The same, with nothing else on the job changed: the job is not named, the money still is.
    func testAnEqualPaymentIsSaidSoftlyWhenNothingElseChanged() async throws {
        try await pay(65)
        var there = try local()
        there["rev"] = .number(9)
        there["updatedAt"] = .string("2027-01-01T00:00:00.000Z")
        try macHolds(there)
        StaleMac.replies = [(409, Self.stale)]
        let api = client()
        await send(api)
        let made = try XCTUnwrap(moneyLines(api).first)
        XCTAssertEqual(api.moneyNotKept, made.softLine)
        XCTAssertEqual(api.notKeptNames, [])
    }

    /// Never sent before, and an equal row stands: somebody else's, perhaps a
    /// second payment. Said softly, never silent (F2).
    func testAnEqualPaymentFromAnotherDeviceIsSaidSoftly() async throws {
        try await pay(65)
        var there = try local()
        there["rev"] = .number(9)
        there["notes"] = .string("on the computer")
        try macHolds(there)
        StaleMac.replies = [(409, Self.stale)]
        let api = client()
        await send(api)
        let made = try XCTUnwrap(moneyLines(api).first)
        XCTAssertEqual(api.moneyNotKept, made.softLine)
        XCTAssertNotEqual(made.softLine, made.line)
    }

    /// Saved onto the copy that stands, just before the loss of an older edit
    /// is said: it is not lost, and nobody is asked to enter it again (D2).
    func testAPaymentSavedOntoTheNewCopySaysNothing() async throws {
        let api = client(), before = api.moneyWaiting()
        try await pay(65)
        api.sayMoneyNotKept(["printLog/J-1"], before: before)
        XCTAssertNil(api.moneyNotKept)
        // The same row known before the copy came: somebody else's stands.
        api.sayMoneyNotKept(["printLog/J-1"], before: api.moneyWaiting())
        XCTAssertEqual(moneyLines(api).map(\.softLine), [try XCTUnwrap(api.moneyNotKept)])
    }

    /// The next equal instalment is not the lost one entered again (F3).
    func testAnotherEqualPaymentLeavesTheLine() async throws {
        try await pay(65)
        let taken: [String: JSONValue] = ["paidAmount": .number(20), "paymentLog": .array([
            .object(["at": .string("2026-12-20"), "amount": .number(20), "method": .string("cash")])])]
        try macHolds(job(rev: 9, taken))
        let api = client()
        _ = try await api.pullBook(into: book)
        XCTAssertEqual(moneyLines(api).count, 1)
        let found = await api.paymentState(orderId: "J-1")
        let shown = try XCTUnwrap(found)
        _ = try? await api.recordThisPayment(orderId: "J-1", thisPayment: 65, shown: shown, method: "cash",
                                             sheetKey: "manual:next", answer: nil)
        XCTAssertEqual(try local()["paidAmount"], .number(85))
        XCTAssertEqual(moneyLines(api).count, 1, "one place further in the log: it stays until dismissed")
    }

    /// Said, dismissed, the app started again, another edit of the job lost:
    /// the old payment is not said a second time (F4).
    func testALostPaymentIsNotSaidAgainAfterARestart() async throws {
        try await pay(65)
        try macHolds(job(rev: 2, ["notes": .string("one")]))
        StaleMac.replies = [(409, Self.stale)]
        let api = client()
        await send(api)
        XCTAssertEqual(moneyLines(api).count, 1)
        api.dismissMoneyNotKept()
        let again = client()
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("call first") }
        try macHolds(job(rev: 4, ["notes": .string("two")]))
        StaleMac.replies = [(409, Self.stale)]
        await send(again)
        XCTAssertEqual(try local()["notes"], .string("two"))
        XCTAssertNil(again.moneyNotKept)
    }

    /// Two Dones: a refused expense's does not take the payment with it. And
    /// leaving the shop names how many are listed (F5).
    func testTheMoneyHasItsOwnDoneAndIsNamedBeforeLeaving() async throws {
        try await pay(65)
        try macHolds(job(rev: 9, ["notes": .string("on the computer")]))
        let api = client()
        _ = try await api.pullBook(into: book)
        api.addNotSaved([.init(line: "Expense", record: nil, shop: settings?.macIdentityKey ?? "")])
        XCTAssertEqual(api.notSavedOnMac, "Expense")
        api.notSavedOnMac = nil
        XCTAssertNotNil(api.moneyNotKept)
        XCTAssertEqual(api.moneyListed, 1)
        XCTAssertTrue(api.moneyListedLine.contains(L10n.format("pay.not_kept_listed", 1)))
        let left = LeftShop(name: "Ward 3D", unsent: 0, signedOutByMac: false, money: 1)
        XCTAssertTrue(left.warning.contains(L10n.format("pay.not_kept_listed", 1)))
        XCTAssertEqual(left.body, L10n.format("pay.not_kept_count", 1), "nothing goes on there: no word of removing (D6)")
        do { try await api.openSampleShopIfNothingUnsent(); XCTFail("it would wipe the line") } catch {}
        XCTAssertEqual(api.moneyListed, 1)
        api.dismissMoneyNotKept()
        XCTAssertEqual(api.moneyListedLine, "")
    }

    /// A lost instalment has its money line: recording one writes a log row.
    func testALostInstalmentIsSaid() async throws {
        let engine = try await BookReader(book: book).sharedEngine(), w = BookWriter(book: book)
        let start = try await w.planSheet(orderId: "J-1", rows: [PlanRow(id: "a", amount: 200, dueDate: "2026-12-24"),
                                                                 PlanRow(id: "b", amount: 300, dueDate: "2027-01-24")], engine: engine)
        try await w.savePlan(orderId: "J-1", rows: start.rows, engine: engine)
        try book.markSynced(try book.read())
        let rows = try await w.planSheet(orderId: "J-1", engine: engine).rows
        try await w.recordPlanRow(orderId: "J-1", rows: rows, rowId: rows[0].id, method: "mada", paidAt: "2026-12-24", engine: engine)
        try macHolds(job(rev: 99, ["notes": .string("on the computer")]))
        let api = client()
        _ = try await api.pullBook(into: book)
        XCTAssertEqual(moneyLines(api).map(\.amount), [200])
        XCTAssertEqual(moneyLines(api).map(\.method), ["mada"])
    }
}
