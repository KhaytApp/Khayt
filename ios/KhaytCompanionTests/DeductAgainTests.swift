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
