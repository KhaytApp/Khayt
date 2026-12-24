import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A job finished on the phone keeps its grams off the shelf when the Mac
/// changed the spool first (review of Dec 22): taken again by the shop's own
/// rule from the spool as it is now, once.
final class DeductAgainRuleTests: XCTestCase {
    private typealias Store = [String: JSONValue]
    private let now = Date(timeIntervalSince1970: 1_797_930_000)

    private func rec(_ id: String, rev: Double, _ more: Store = [:]) -> JSONValue {
        .object(more.merging(["id": .string(id), "rev": .number(rev)]) { a, _ in a })
    }
    private func spool(_ id: String, _ grams: Double, rev: Double = 1, _ more: Store = [:]) -> JSONValue {
        rec(id, rev: rev, more.merging(["name": .string("Roll \(id)"), "material": .string("PLA \(id)"), "weight": .number(grams)]) { a, _ in a })
    }
    private func job(_ id: String, _ parts: [(String, Double)], status: String = "printing") -> JSONValue {
        rec(id, rev: 1, ["project": .string("Job \(id)"), "status": .string(status), "printTime": .number(1), "parts": .array(parts.map {
            .object(["filamentId": .string($0.0), "printWeight": .number($0.1), "qty": .number(1)])
        })])
    }
    private func shop(_ jobs: [JSONValue]) -> Store {
        ["settings": .object(["autoDeduct": .bool(true)]), "machines": .array([]), "wasteLog": .array([]), "printLog": .array(jobs),
         "inventory": .array([spool("S-1", 1000), spool("S-2", 500)]),
         "consumables": .array([rec("BOX", rev: 1, ["name": .string("Box"), "stock": .number(10), "isPackaging": .bool(true)])])]
    }
    private func row(_ s: Store, _ key: String) -> Store { ImportHold.row(s, key) ?? [:] }
    private func num(_ v: JSONValue?) -> Double { if case .number(let n)? = v { n } else { -1 } }
    private func grams(_ s: Store, _ id: String = "S-1") -> Double { num(row(s, "inventory/" + id)["weight"]) }
    private func boxes(_ s: Store) -> Double { num(row(s, "consumables/BOX")["stock"]) }
    private func put(_ s: Store, _ collection: String, _ r: JSONValue) -> Store {
        guard case .object(let o) = r, case .string(let id)? = o["id"] else { return s }
        return ImportHold.overlay(s, from: [collection: .array([r])], keys: [collection + "/" + id])
    }
    /// Upstream's copy of `keys` in the phone's book, as a stale answer leaves it.
    private func taking(_ keys: Set<String>, of mac: Store, in local: Store) -> Store { ImportHold.overlay(local, from: mac, keys: keys) }

    private func finish(_ s: Store, _ id: String, _ seq: Int) async throws -> (Store, EditJournal.Entry) {
        var after = s
        _ = try await BookWriter.move(&after, orderId: id, to: "completed", engine: try KhaytEngine(), now: now)
        return (after, try XCTUnwrap(EditJournal.entry(for: BookEdit(.moveJob, id), before: s, after: after, seq: seq)))
    }
    private func failQc(_ s: Store, _ id: String, _ g: Double, _ seq: Int) async throws -> (Store, EditJournal.Entry) {
        var after = s
        _ = try await QcFailureBook.record(
            &after, jobId: id, failure: .init(failureType: "warping", severity: "minor", reason: "corner", weight: g, inspector: nil),
            then: .toPending({ _ in }), engine: try KhaytEngine(), now: now, today: "2026-12-22", wasteId: "W-1", defaultReason: "",
            tokens: (tracking: [], quoteApproval: []), partIdBase: "p")
        return (after, try XCTUnwrap(EditJournal.entry(for: BookEdit(.qcFailure, id), before: s, after: after, seq: seq)))
    }
    private func logWaste(_ s: Store, _ g: Double, _ seq: Int) throws -> (Store, EditJournal.Entry) {
        var after = put(s, "wasteLog", rec("W-1", rev: 1, ["material": .string("PLA S-1"), "weight": .number(g)]))
        BookWriter.takeOffShelf(&after, material: "PLA S-1", grams: g, stamp: true)
        return (after, try XCTUnwrap(EditJournal.entry(for: BookEdit(.logWaste), before: s, after: after, seq: seq)))
    }
    private func step(_ local: Store, _ mac: Store, _ journal: [EditJournal.Entry], noted: [String: Double] = [:]) async throws -> DeductAgain.Step? {
        try await DeductAgain.step(local: local, baseline: mac, journal: journal, held: [], noted: noted, engine: { try KhaytEngine() }, now: now)
    }
    /// Until nothing more is asked, as `run` does.
    private func settle(_ local: Store, _ mac: Store, _ journal: [EditJournal.Entry], line: UInt = #line) async throws -> (Store, Set<String>, Int) {
        var book = local, journal = journal, check: Set<String> = [], passes = 0
        while let s = try await step(book, mac, journal) {
            passes += 1
            guard passes < 6 else { XCTFail("it never settles", line: line); break }
            book = s.book; check.formUnion(s.check)
            for e in s.entries { journal = journal.map { $0.id == e.id ? e : $0 } }
        }
        return (book, check, passes)
    }

    func testTheGramsComeOffTheSpoolAsItIsNow() async throws {
        let shop = shop([job("J-1", [("S-1", 200)])])
        let (done, entry) = try await finish(shop, "J-1", 1)
        XCTAssertEqual(grams(done), 800)
        let whole = try await step(done, shop, [entry])
        XCTAssertNil(whole, "it still waits whole")
        // The Mac used 100 g of it meanwhile.
        let mac = put(shop, "inventory", spool("S-1", 900, rev: 5))
        let (book, check, passes) = try await settle(taking(["inventory/S-1"], of: mac, in: done), mac, [entry])
        XCTAssertEqual(grams(book), 700)
        XCTAssertEqual(boxes(book), 9, "one box, not two")
        XCTAssertEqual(num(row(book, "inventory/S-1")["rev"]), 6)
        XCTAssertEqual(row(book, "printLog/J-1")["status"], .string("completed"))
        XCTAssertEqual(row(book, "printLog/J-1")["materialDeducted"], .bool(true))
        XCTAssertEqual(check, []); XCTAssertEqual(passes, 1)
    }

    /// The Mac applied all of it and only the answer was lost: the spool reads
    /// stale because of this phone's own deduction.
    func testAnAnswerThatGotLostDeductsNothingAgain() async throws {
        let shop = shop([job("J-1", [("S-1", 200)])])
        let (done, entry) = try await finish(shop, "J-1", 1)
        var used = row(done, "inventory/S-1"); used["weight"] = .number(750); used["rev"] = .number(9)
        let mac = put(done, "inventory", .object(used))
        let same = try await step(mac, mac, [entry])
        XCTAssertNil(same)
        // The job changed there since, too.
        var noted = row(mac, "printLog/J-1"); noted["notes"] = .string("collected"); noted["rev"] = .number(9)
        let later = put(mac, "printLog", .object(noted))
        let none = try await step(later, later, [entry])
        XCTAssertNil(none)
        // Its spool there, its job still waiting here (an older build's batch).
        let half = taking(["inventory/S-1"], of: mac, in: done), theirs = taking(["printLog/J-1", "consumables/BOX"], of: shop, in: mac)
        let drawn = try await step(half, theirs, [entry])
        XCTAssertNil(drawn, "that spool's own history has the draw")
    }

    func testSeveralSpoolsGoAllOrNone() async throws {
        let shop = shop([job("J-1", [("S-1", 200), ("S-2", 50)])])
        let (done, entry) = try await finish(shop, "J-1", 1)
        let mac = put(shop, "inventory", spool("S-1", 100, rev: 5))
        let (book, _, _) = try await settle(taking(["inventory/S-1"], of: mac, in: done), mac, [entry])
        XCTAssertEqual(grams(book), 0, "it had only 100 g left")
        XCTAssertEqual(grams(book, "S-2"), 450, "once, not twice")
        XCTAssertEqual(boxes(book), 9)
    }

    /// Two jobs on one spool, both boxed.
    func testASecondJobOnTheSameShelfKeepsItsOwn() async throws {
        let shop = shop([job("J-1", [("S-1", 200)]), job("J-2", [("S-1", 30), ("S-2", 50)])])
        let (one, first) = try await finish(shop, "J-1", 1)
        let (two, second) = try await finish(one, "J-2", 2)
        for lost in [["inventory/S-1"], ["inventory/S-1", "consumables/BOX"], ["consumables/BOX"], ["inventory/S-2"]] as [Set<String>] {
            var mac = put(shop, "inventory", spool("S-1", 900, rev: 7))
            mac = put(mac, "inventory", spool("S-2", 400, rev: 7))
            mac = put(mac, "consumables", rec("BOX", rev: 7, ["name": .string("Box"), "stock": .number(20), "isPackaging": .bool(true)]))
            let theirs = taking(lost, of: mac, in: shop)
            let (book, check, _) = try await settle(taking(lost, of: mac, in: two), theirs, [first, second])
            XCTAssertEqual(grams(book), grams(theirs) - 230, "\(lost)")
            XCTAssertEqual(grams(book, "S-2"), grams(theirs, "S-2") - 50, "\(lost)")
            XCTAssertEqual(boxes(book), boxes(theirs) - 2, "\(lost)")
            XCTAssertEqual(check, [], "\(lost)")
        }
    }

    /// The job changed on the Mac: its job stands, and what this finish took goes back.
    func testTheMacsJobStandsAndTheGramsGoBack() async throws {
        let shop = shop([job("J-1", [("S-1", 200)]), job("J-2", [("S-1", 30)])])
        let (one, first) = try await finish(shop, "J-1", 1)
        let (two, second) = try await finish(one, "J-2", 2)
        var theirs = row(shop, "printLog/J-1"); theirs["status"] = .string("cancelled"); theirs["rev"] = .number(9)
        let mac = put(shop, "printLog", .object(theirs))
        let (book, check, _) = try await settle(taking(["printLog/J-1"], of: mac, in: two), mac, [first, second])
        XCTAssertEqual(grams(book), 970, "J-2's grams only")
        XCTAssertEqual(boxes(book), 9)
        XCTAssertEqual(row(book, "printLog/J-1"), theirs)
        XCTAssertEqual(check, [])
    }

    /// The Mac overruled one finish, and its spool was weighed after a second:
    /// the stock is named, and the Mac's copy of the job is not written on.
    func testAnOverruledJobIsLeftAsTheMacHasIt() async throws {
        let shop = shop([job("J-1", [("S-1", 200)]), job("J-2", [("S-1", 30)])])
        let (one, first) = try await finish(shop, "J-1", 1)
        let (two, second) = try await finish(one, "J-2", 2)
        var scale = row(two, "inventory/S-1"); scale["weight"] = .number(760); scale["rev"] = .number(4)
        let weighed = put(two, "inventory", .object(scale))
        let third = try XCTUnwrap(EditJournal.entry(for: BookEdit(.spoolRemaining, "S-1"), before: two, after: weighed, seq: 3))
        var theirs = row(shop, "printLog/J-1"); theirs["status"] = .string("cancelled"); theirs["rev"] = .number(9)
        let mac = put(shop, "printLog", .object(theirs))
        let (book, check, _) = try await settle(taking(["printLog/J-1"], of: mac, in: weighed), mac, [first, second, third])
        XCTAssertEqual(row(book, "printLog/J-1"), theirs, "the Mac's copy was written on")
        XCTAssertEqual(check, ["inventory/S-1", "consumables/BOX"], "said, not guessed")
        XCTAssertEqual(grams(book), 760)
        XCTAssertEqual(row(book, "printLog/J-2"), row(weighed, "printLog/J-2"))
    }

    /// The app closed after the book was written and before the journal was:
    /// nothing is given back twice (review of Dec 22, D2).
    func testAClosedAppGivesABoxBackOnce() async throws {
        let shop = shop([job("J-1", [("S-1", 200)]), job("J-2", [("S-1", 30)])])
        let (one, first) = try await finish(shop, "J-1", 1)
        var theirs = row(shop, "printLog/J-1"); theirs["status"] = .string("cancelled"); theirs["rev"] = .number(9)
        let mac = put(shop, "printLog", .object(theirs))
        // Alone, then another job boxed after the restart.
        let gave = try await step(taking(["printLog/J-1"], of: mac, in: one), mac, [first])
        let closed = try XCTUnwrap(gave).book
        XCTAssertEqual(boxes(closed), 10); XCTAssertEqual(grams(closed), 1000)
        let (next, third) = try await finish(closed, "J-2", 3)
        let (book, _, _) = try await settle(next, mac, [first, third])
        XCTAssertEqual(boxes(book), 9); XCTAssertEqual(grams(book), 970)
        // With the other job already waiting when it closed.
        let (two, second) = try await finish(one, "J-2", 2)
        let both = try await step(taking(["printLog/J-1"], of: mac, in: two), mac, [first, second])
        let (again, _, _) = try await settle(try XCTUnwrap(both).book, mac, [first, second])
        XCTAssertEqual(boxes(again), 9); XCTAssertEqual(grams(again), 970)
        XCTAssertEqual(row(again, "printLog/J-1"), theirs)
    }

    /// Weighed here after the finish: the scale had the draw in it already.
    func testASpoolWeighedSinceIsNamedNotGuessed() async throws {
        let shop = shop([job("J-1", [("S-1", 200)])])
        let (done, entry) = try await finish(shop, "J-1", 1)
        let weighed = put(done, "inventory", spool("S-1", 780, rev: 3))
        let scale = try XCTUnwrap(EditJournal.entry(for: BookEdit(.spoolRemaining, "S-1"), before: done, after: weighed, seq: 2))
        let mac = put(shop, "inventory", spool("S-1", 900, rev: 5))
        let (book, check, passes) = try await settle(taking(["inventory/S-1"], of: mac, in: weighed), mac, [entry, scale])
        XCTAssertEqual(grams(book), 900)
        XCTAssertEqual(check, ["inventory/S-1"]); XCTAssertEqual(passes, 1)
        guard case .object(let drawn)? = row(book, "printLog/J-1")["materialDrawn"] else { return XCTFail("no draws") }
        XCTAssertEqual(drawn["spools"], .array([]), "moved back, it would return grams it never took")
    }

    func testAFailedInspectionKeepsItsGramsOff() async throws {
        let shop = shop([job("J-1", [("S-1", 200)], status: "qc")])
        let (failed, entry) = try await failQc(shop, "J-1", 80, 1)
        XCTAssertEqual(grams(failed), 920)
        let mac = put(shop, "inventory", spool("S-1", 900, rev: 5))
        let (book, check, passes) = try await settle(taking(["inventory/S-1"], of: mac, in: failed), mac, [entry])
        XCTAssertEqual(grams(book), 820)
        XCTAssertEqual(row(book, "wasteLog/W-1")["cost"], row(failed, "wasteLog/W-1")["cost"], "the cost it booked stays")
        XCTAssertEqual(row(book, "printLog/J-1"), row(failed, "printLog/J-1"))
        XCTAssertEqual(check, []); XCTAssertEqual(passes, 1)
        // The answer was lost: all of it is there.
        let there = put(failed, "inventory", spool("S-1", 700, rev: 9))
        let landed = try await step(there, there, [entry])
        XCTAssertNil(landed)
    }

    func testALoggedFailedPrintKeepsItsGramsOff() async throws {
        let shop = shop([])
        let (logged, entry) = try logWaste(shop, 60, 1)
        XCTAssertEqual(grams(logged), 940)
        let mac = put(shop, "inventory", spool("S-1", 900, rev: 5))
        let (book, check, passes) = try await settle(taking(["inventory/S-1"], of: mac, in: logged), mac, [entry])
        XCTAssertEqual(grams(book), 840)
        XCTAssertEqual(check, []); XCTAssertEqual(passes, 1)
        let there = put(logged, "inventory", spool("S-1", 700, rev: 9))
        let landed = try await step(there, there, [entry])
        XCTAssertNil(landed)
    }

    /// A job never travels without the stock it drew.
    func testAJobAndItsStockAreOneBatch() async throws {
        let shop = shop([job("J-1", [("S-1", 200)])])
        let (_, entry) = try await finish(shop, "J-1", 1)
        let keys = ["clients/C-1", "printLog/J-1", "inventory/S-1", "consumables/BOX"]
        XCTAssertEqual(PurchaseOrderBook.waitingWhole(["inventory/S-1"], of: keys, journal: [entry]), Set(keys.dropFirst()))
    }
}

/// The same through the phone's own send.
@MainActor
final class FinishedJobStockTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?)?
    private let defaultsKeys = [KhaytAPIClient.notKeptKey, KhaytAPIClient.notKeptNamesKey, KhaytAPIClient.notKeptNamesShopKey]

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "again-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        StaleMac.reset()
        SyncGuardDefaults.reset()
        for key in defaultsKeys { UserDefaults.standard.removeObject(forKey: key) }
        L10n.setLanguage(.en)
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        for key in defaultsKeys { UserDefaults.standard.removeObject(forKey: key) }
        L10n.setLanguage(.system)
        StaleMac.reset()
        try? FileManager.default.removeItem(at: dir)
    }

    private func client() -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        s.host = StaleMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = false; s.deviceRole = nil
        let api = KhaytAPIClient(settings: s, protocols: [StaleMac.self], book: book)
        api.setCloudForTesting(nil)
        return api
    }

    private func shop(_ grams: Double, rev: Double) -> [String: JSONValue] {
        ["settings": .object(["autoDeduct": .bool(true), "currency": .string("SAR")]), "machines": .array([]), "consumables": .array([]),
         "inventory": .array([.object(["id": .string("S-1"), "name": .string("Black"), "material": .string("PLA"),
                                       "weight": .number(grams), "rev": .number(rev)])]),
         "printLog": .array([.object(["id": .string("J-1"), "project": .string("Arm"), "status": .string("printing"), "rev": .number(1),
                                      "parts": .array([.object(["filamentId": .string("S-1"), "printWeight": .number(200), "qty": .number(1)])])])])]
    }
    private func macHolds(_ store: [String: JSONValue]) throws {
        struct Pull: Encodable { let whole: Bool; let scope: BookScope.Taken; let store: [String: JSONValue] }
        let taken = BookScope.take(from: store)
        StaleMac.store = try JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))
    }
    private func stale(_ rev: Int) -> (Int, String) {
        (409, #"{"error":"stale","stale":[{"collection":"inventory","id":"S-1","baseRev":1,"rev":\#(rev)}]}"#)
    }
    private func grams() throws -> JSONValue? { ImportHold.row(try book.read(), "inventory/S-1")?["weight"] }

    func testAStaleSpoolIsDrawnFromAgainAndGoesWithTheJob() async throws {
        try book.replace(with: shop(1000, rev: 1), scope: nil)
        _ = try await BookWriter(book: book).setOrderStatus(orderId: "J-1", to: "completed", engine: try KhaytEngine())
        XCTAssertEqual(try grams(), .number(800))
        try macHolds(shop(900, rev: 5))
        StaleMac.replies = [stale(5), (200, #"{"applied":2,"skipped":0,"removed":0,"dropped":0}"#)]
        let api = client()
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(try grams(), .number(700))
        XCTAssertEqual(StaleMac.posted.count, 2)
        XCTAssertTrue(StaleMac.posted.last?.contains("J-1") == true)
        XCTAssertTrue(StaleMac.posted.last?.contains("usageHistory") == true, "the job went without its spool")
        XCTAssertNil(api.notKeptOnMac, "nothing was lost")
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// The cloud refused what waits for its size (`TooLargeHold`): the shop's
    /// own Wi-Fi takes it in parts, and is never made to wait for that.
    func testWhatTheCloudFoundTooLargeStillGoesOnTheShopsWiFi() async throws {
        try book.replace(with: shop(1000, rev: 1), scope: nil)
        _ = try await BookWriter(book: book).setOrderStatus(orderId: "J-1", to: "completed", engine: try KhaytEngine())
        let api = client()
        let baseline = try XCTUnwrap(book.baseline())
        let waiting = try await BookReader.outbox(try KhaytEngine(), local: try book.read(), server: baseline)
        let batch = TooLargeHold.Batch(shopId: "shop_1", waiting)
        api.tooLargeHold.wasRefused(batch, rev: 1)
        XCTAssertFalse(api.tooLargeHold.mayTry(batch, rev: 1))
        StaleMac.replies = [(200, #"{"applied":2,"skipped":0,"removed":0,"dropped":0}"#)]
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(StaleMac.posted.count, 1)
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// Stale every time: it stops, says so, and has taken the grams once.
    func testItStopsAndSaysSoWhenTheSpoolKeepsChanging() async throws {
        try book.replace(with: shop(1000, rev: 1), scope: nil)
        _ = try await BookWriter(book: book).setOrderStatus(orderId: "J-1", to: "completed", engine: try KhaytEngine())
        try macHolds(shop(900, rev: 5))
        StaleMac.replies = Array(repeating: stale(5), count: 9)
        let api = client()
        do { _ = try await api.sendPendingChanges(); XCTFail("read as sent") } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("sync.mac_stale_cap"))
        }
        XCTAssertEqual(StaleMac.posted.count, KhaytAPIClient.staleRoundsCap + 1)
        XCTAssertEqual(try grams(), .number(700))
        XCTAssertGreaterThan(api.pendingCount, 0, "it still waits")
    }
}

/// The same through Khayt Cloud, whose merge goes by rev and refuses nothing:
/// what the phone sends is what every other device then has.
@MainActor
final class FinishedJobStockCloudTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var engine: KhaytEngine!
    private var cloud: CloudSyncTests.FakeCloud!
    private var session: CloudSession!
    private var lost: Set<String> = []
    private var named: [String] = []

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "again-cloud-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        engine = try KhaytEngine()
        let key = Data((0..<32).map { _ in UInt8.random(in: 0...255) })
        cloud = CloudSyncTests.FakeCloud(dek: key)
        session = CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok", dek: key, role: "owner", seenRev: nil)
        lost = []; named = []
    }

    override func tearDown() async throws { try? FileManager.default.removeItem(at: dir) }

    /// `losingAnswer`: the cloud takes what is sent, and the phone never hears.
    private func sync(macPaired: Bool, losingAnswer: Bool = false) -> CloudSync {
        var s = CloudSync(book: book, engine: engine)
        let fake = cloud!
        s.macPaired = macPaired
        s.notKept = { [weak self] in self?.lost.formUnion($0) }
        s.notKeptNamed = { [weak self] in self?.named += $0.map(\.key) }
        s.fetch = { request in
            let answer = try fake.answer(request)
            if losingAnswer, request.httpMethod == "POST" { throw URLError(.networkConnectionLost) }
            return answer
        }
        return s
    }

    private func spool(_ id: String, _ grams: Double, rev: Double) -> JSONValue {
        .object(["id": .string(id), "name": .string("Roll \(id)"), "material": .string("PLA"), "weight": .number(grams), "rev": .number(rev)])
    }
    private var shop: [String: JSONValue] {
        ["settings": .object(["autoDeduct": .bool(true), "currency": .string("SAR")]), "machines": .array([]), "clients": .array([]),
         "inventory": .array([spool("S-1", 1000, rev: 1), spool("S-2", 500, rev: 1)]),
         "printLog": .array([.object([
            "id": .string("J-1"), "project": .string("Arm"), "status": .string("printing"), "rev": .number(1), "date": .string("2026-12-20"),
            "parts": .array([("S-1", 200.0), ("S-2", 50.0)].map {
                .object(["filamentId": .string($0.0), "printWeight": .number($0.1), "qty": .number(1)])
            })])])]
    }
    /// Another device's change, already in the cloud.
    private func elsewhere(_ collection: String, _ record: JSONValue) throws {
        try cloud.append(["deltas": .array([.object(["collection": .string(collection), "record": record])]), "tombstones": .array([]),
                          "cursor": .object(["rev": .number(0), "ts": .string("")])])
    }
    private func finish() async throws {
        _ = try await BookWriter(book: book).setOrderStatus(orderId: "J-1", to: "completed", engine: engine)
    }
    private func grams(_ id: String) throws -> JSONValue? { ImportHold.row(try book.read(), "inventory/" + id)?["weight"] }
    private func status() throws -> JSONValue? { ImportHold.row(try book.read(), "printLog/J-1")?["status"] }

    /// What one entry of the cloud's chain carries: each record by its key.
    private func carried(_ i: Int) throws -> [String: [String: JSONValue]] {
        let store = try JSONDecoder().decode([String: JSONValue].self, from: try SyncCrypto.openStore(cloud.chain[i].blob, dek: cloud.dek))
        guard case .array(let deltas)? = store["deltas"] else { return [:] }
        var out: [String: [String: JSONValue]] = [:]
        for case .object(let d) in deltas {
            guard case .string(let c)? = d["collection"], case .object(let r)? = d["record"], case .string(let id)? = r["id"] else { continue }
            out[c + "/" + id] = r
        }
        return out
    }

    /// With a Mac paired and without: one spool changed elsewhere first.
    func testAFinishedJobTakesItsGramsFromTheClouds() async throws {
        for macPaired in [true, false] {
            try await tearDown(); try await setUp()
            try cloud.setBase(shop, rev: 1)
            var (s, _) = try await sync(macPaired: macPaired).pull(session)
            try await finish()
            XCTAssertEqual(try grams("S-1"), .number(800))
            try elsewhere("inventory", spool("S-1", 900, rev: 5))
            let pushed: CloudSync.Pushed
            (s, pushed) = try await sync(macPaired: macPaired).push(s, holdsAGrant: true)
            guard case .sent = pushed else { XCTFail("\(macPaired): \(pushed)"); continue }
            XCTAssertEqual(try grams("S-1"), .number(700), "\(macPaired)")
            XCTAssertEqual(try grams("S-2"), .number(450), "\(macPaired): once")
            XCTAssertEqual(cloud.chain.count, 2, "one send, whole")
            let sent = try carried(1)
            XCTAssertEqual(sent["printLog/J-1"]?["status"], .string("completed"))
            XCTAssertEqual(sent["inventory/S-1"]?["weight"], .number(700), "\(macPaired): the job went without its spool")
            XCTAssertEqual(sent["inventory/S-2"]?["weight"], .number(450))
            XCTAssertEqual(sent["inventory/S-1"]?["rev"], .number(6), "above the copy it was drawn from")
            XCTAssertEqual(lost, [], "nothing was lost"); XCTAssertEqual(named, [])

            // Nothing more goes, and nothing more is taken.
            (_, _) = try await sync(macPaired: macPaired).push(s, holdsAGrant: true)
            XCTAssertEqual(cloud.chain.count, 2)
            XCTAssertEqual(try grams("S-1"), .number(700))
        }
    }

    /// The cloud took all of it and only the answer was lost. The Mac then
    /// used some of the spool: that is not a draw to make again.
    func testAnAnswerLostOnTheWayFromTheCloudDeductsOnce() async throws {
        for macPaired in [true, false] {
            try await tearDown(); try await setUp()
            try cloud.setBase(shop, rev: 1)
            let (s, _) = try await sync(macPaired: macPaired).pull(session)
            try await finish()
            do {
                _ = try await sync(macPaired: macPaired, losingAnswer: true).push(s, holdsAGrant: true)
                XCTFail("read as sent")
            } catch {}
            XCTAssertEqual(cloud.chain.count, 1, "it is in the cloud")
            var used = try XCTUnwrap(carried(0)["inventory/S-1"])
            used["weight"] = .number(750); used["rev"] = .number(9)
            try elsewhere("inventory", .object(used))
            let (after, _) = try await sync(macPaired: macPaired).push(s, holdsAGrant: true)
            XCTAssertEqual(try grams("S-1"), .number(750), "\(macPaired): taken twice")
            XCTAssertEqual(try grams("S-2"), .number(450), "\(macPaired)")
            XCTAssertEqual(try status(), .string("completed"))
            let chain = cloud.chain.count
            (_, _) = try await sync(macPaired: macPaired).push(after, holdsAGrant: true)
            XCTAssertEqual(cloud.chain.count, chain, "nothing left to send")
            for i in 1..<cloud.chain.count {
                if let weight = try carried(i)["inventory/S-1"]?["weight"] { XCTAssertEqual(weight, .number(750), "\(macPaired)") }
            }
        }
    }

    /// The job itself was changed elsewhere: that copy stands, and the shelf
    /// gets back what this finish took, on both spools.
    func testAJobChangedElsewhereGivesItsGramsBack() async throws {
        for macPaired in [true, false] {
            try await tearDown(); try await setUp()
            try cloud.setBase(shop, rev: 1)
            let (s, _) = try await sync(macPaired: macPaired).pull(session)
            try await finish()
            var theirs = try XCTUnwrap(ImportHold.row(shop, "printLog/J-1"))
            theirs["status"] = .string("cancelled"); theirs["rev"] = .number(9)
            try elsewhere("printLog", .object(theirs))
            _ = try await sync(macPaired: macPaired).push(s, holdsAGrant: true)
            XCTAssertEqual(try status(), .string("cancelled"))
            XCTAssertEqual(try grams("S-1"), .number(1000), "\(macPaired)")
            XCTAssertEqual(try grams("S-2"), .number(500), "\(macPaired)")
            XCTAssertTrue(lost.union(named).contains("printLog/J-1"), "\(macPaired): the finish is said to be lost")
            for i in 1..<max(1, cloud.chain.count) {
                XCTAssertNil(try carried(i)["inventory/S-1"], "\(macPaired): a shelf nobody drew from went up")
            }
        }
    }
}
