import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The last payment, then Hand over: between the two the computer publishes the customer's page and
/// takes `portalRepublishOwed` off the job, which raises its rev. The hand over was then refused as
/// made from an old copy. What a computer notes when it publishes is nobody's edit, so it goes, and
/// a real change by somebody else still stops it (Dev Hub, Dec 24).
@MainActor
final class PagePublishedMeanwhileTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var engine: KhaytEngine!
    private var cloud: CloudSyncTests.FakeCloud!
    private var session: CloudSession!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?)?

    private static let names = [KhaytAPIClient.notKeptKey, KhaytAPIClient.notKeptNamesKey, KhaytAPIClient.notKeptNamesShopKey]

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "page-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        engine = try KhaytEngine()
        var key = Data(count: 32)
        _ = key.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        cloud = CloudSyncTests.FakeCloud(dek: key)
        session = CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok",
                               dek: key, role: "owner", seenRev: nil)
        StaleMac.reset()
        SyncGuardDefaults.reset()
        for k in Self.names { UserDefaults.standard.removeObject(forKey: k) }
    }

    override func tearDown() async throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        for k in Self.names { UserDefaults.standard.removeObject(forKey: k) }
        StaleMac.reset()
        try? FileManager.default.removeItem(at: dir)
    }

    // MARK: - The job

    private static let published: [String: JSONValue] = [
        "id": .string("J-1"), "project": .string("Bracket"), "status": .string("ready"), "date": .string("2026-12-20"),
        "price": .number(100), "paidAmount": .number(0), "cloudPublished": .bool(true), "trackingToken": .string("tok_1"),
        "rev": .number(5), "updatedAt": .string("2026-12-24T09:00:00.000Z"),
    ]

    private static func shop(_ job: [String: JSONValue]) -> [String: JSONValue] {
        ["settings": .object(["shopName": .string("Ward"), "currency": .string("SAR")]),
         "printLog": .array([.object(job)]), "inventory": .array([]), "clients": .array([])]
    }

    private func job() throws -> [String: JSONValue]? { ImportHold.row(try book.read(), "printLog/J-1") }
    private func edit(_ change: @escaping (inout [String: JSONValue]) -> Void) throws {
        try book.updateRecord(.test, collection: "printLog", id: "J-1", change: change)
    }
    private func pay() throws { try edit { $0["paidAmount"] = .number(100); $0["paymentStatus"] = .string("paid") } }
    private func handOver() throws { try edit { $0["status"] = .string("delivered") } }

    /// The computer's copy once it has published: no mark, its own name on the page, one rev up.
    private static func afterPublishing(_ job: [String: JSONValue], _ other: [String: JSONValue] = [:]) -> [String: JSONValue] {
        var o = job.filter { !$0.key.hasPrefix("portalRepublish") }
        if case .number(let r)? = job["rev"] { o["rev"] = .number(r + 1) }
        // Later than the phone's next edit: its clock decides nothing.
        o["updatedAt"] = .string("2027-01-01T00:00:00.000Z")
        o["portalPageBy"] = .object(["id": .string("mac-1"), "at": .string("2026-12-24T10:00:00.000Z")])
        return o.merging(other) { $1 }
    }

    /// Stamped before the phone's edit, so the phone's copy stands in the fold and waits as a conflict.
    private static let earlier: [String: JSONValue] = ["price": .number(120), "updatedAt": .string("2026-12-24T09:30:00.000Z")]

    // MARK: - Through Khayt Cloud

    private func sync() -> CloudSync {
        var s = CloudSync(book: book, engine: engine)
        let fake = cloud!
        s.fetch = { try fake.answer($0) }
        s.macPaired = true
        return s
    }

    private func reachesTheCloud(_ job: [String: JSONValue]) throws {
        try cloud.append(["deltas": .array([.object(["collection": .string("printLog"), "record": .object(job)])]),
                          "tombstones": .array([]), "cursor": .object(["rev": .number(0), "ts": .string("")])])
    }

    private func inTheCloud() async throws -> [String: JSONValue] {
        let base = try SyncCrypto.store(XCTUnwrap(cloud.base), dek: cloud.dek)
        let deltas = try cloud.chain.map { try SyncCrypto.store($0.blob, dek: cloud.dek) }
        let store = try await engine.foldDeltas(base: base, deltas: deltas).store
        return try XCTUnwrap(ImportHold.row(store, "printLog/J-1"))
    }

    private func paidAndSent() async throws -> CloudSession {
        try cloud.setBase(Self.shop(Self.published), rev: 1)
        var (s, _) = try await sync().pull(session)
        try pay()
        let outcome: CloudSync.Pushed
        (s, outcome) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .sent(count: 1, rev: 2))
        let there = try await inTheCloud()
        XCTAssertEqual(there["portalRepublishOwed"], .bool(true), "the computer is asked for the page")
        return s
    }

    func testHandOverAfterThePageWasPublishedGoesUp() async throws {
        let s = try await paidAndSent()
        let paid = try await inTheCloud()
        try handOver()
        try reachesTheCloud(Self.afterPublishing(paid))

        let (after, outcome) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .sent(count: 1, rev: 4))
        let there = try await inTheCloud()
        XCTAssertEqual(there["status"], .string("delivered"))
        XCTAssertEqual(there["paidAmount"], .number(100))
        XCTAssertEqual(there["portalRepublishOwed"], .bool(true), "the page published does not show the hand over")
        XCTAssertEqual(there["portalPageBy"], Self.afterPublishing(paid)["portalPageBy"], "the computer's own field stays")
        XCTAssertEqual(try job(), there)
        // Published again, and nothing is left waiting.
        try reachesTheCloud(Self.afterPublishing(there))
        let (_, last) = try await sync().push(after, holdsAGrant: true)
        XCTAssertEqual(last, .nothingToSend)
        XCTAssertNil(try job()?["portalRepublishOwed"])
    }

    /// The pull that brings it does not lose, or name, the waiting edit.
    func testThePullKeepsTheHandOverWaitingAndSaysNothing() async throws {
        let s = try await paidAndSent()
        let paid = try await inTheCloud()
        try handOver()
        try reachesTheCloud(Self.afterPublishing(paid))
        var lost: Set<String> = []
        var round = sync()
        round.moneyNotKept = { keys, _ in lost.formUnion(keys) }
        round.notKeptNamed = { lost.formUnion($0.map(\.key)) }
        _ = try await round.pull(s)
        XCTAssertEqual(lost, [])
        XCTAssertEqual(try job()?["status"], .string("delivered"))
        XCTAssertEqual(try book.baseRevs()["printLog/J-1"], 7, "made from the published copy now")
        XCTAssertEqual(try job()?["rev"], .number(8))
    }

    /// Somebody changed the price as well: that is a conflict, as before.
    func testARealChangeStillStopsIt() async throws {
        let s = try await paidAndSent()
        let paid = try await inTheCloud()
        try handOver()
        try reachesTheCloud(Self.afterPublishing(paid, Self.earlier))
        let (_, outcome) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .needsTheMac)
        let there = try await inTheCloud()
        XCTAssertEqual(there["price"], .number(120))
        XCTAssertEqual(there["status"], .string("ready"))
    }

    /// A real change first, the page published after it: the edit still started from before the
    /// change, and must not go over it because the last copy moved only the page.
    func testAPagePublishedAfterARealChangeDoesNotLetItThrough() async throws {
        var s = try await paidAndSent()
        let paid = try await inTheCloud()
        try handOver()
        try reachesTheCloud(Self.afterPublishing(paid, Self.earlier.merging(["portalRepublishOwed": .bool(true)]) { $1 }))
        (s, _) = try await sync().pull(s)
        let changed = try await inTheCloud()
        try reachesTheCloud(Self.afterPublishing(changed, ["updatedAt": .string("2026-12-24T09:45:00.000Z")]))
        for _ in 1...2 {
            let outcome: CloudSync.Pushed
            (s, outcome) = try await sync().push(s, holdsAGrant: true)
            XCTAssertEqual(outcome, .needsTheMac)
        }
        let there = try await inTheCloud()
        XCTAssertEqual(there["price"], .number(120), "the other change was replaced")
        XCTAssertEqual(try book.baseRevs()["printLog/J-1"], 6)
    }

    /// Payment and hand over both made with no connection, while the computer published the page an
    /// earlier edit owed.
    func testTwoEditsWaitingOfflineBothGoUp() async throws {
        var owed = Self.published
        owed["portalRepublishOwed"] = .bool(true)
        try cloud.setBase(Self.shop(owed), rev: 1)
        let (s, _) = try await sync().pull(session)
        try pay(); try handOver()
        try reachesTheCloud(Self.afterPublishing(owed))
        let (_, outcome) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .sent(count: 1, rev: 3))
        let there = try await inTheCloud()
        XCTAssertEqual(there["paidAmount"], .number(100))
        XCTAssertEqual(there["status"], .string("delivered"))
        XCTAssertEqual(there["portalRepublishOwed"], .bool(true))
        XCTAssertNotNil(there["portalPageBy"])
    }

    /// A note the page never shows does not ask for it again.
    func testANoteAloneDoesNotOweThePageAgain() async throws {
        let s = try await paidAndSent()
        let paid = try await inTheCloud()
        try edit { $0["notes"] = .string("blue box") }
        try reachesTheCloud(Self.afterPublishing(paid))
        _ = try await sync().push(s, holdsAGrant: true)
        let there = try await inTheCloud()
        XCTAssertEqual(there["notes"], .string("blue box"))
        XCTAssertNil(there["portalRepublishOwed"])
    }

    /// A computer that stamped the job without changing it (a page published by hand).
    private static func revAlone(_ job: [String: JSONValue]) -> [String: JSONValue] {
        var o = job
        if case .number(let r)? = job["rev"] { o["rev"] = .number(r + 1) }
        o["updatedAt"] = .string("2027-01-01T00:00:00.000Z")
        return o
    }

    func testARevAloneIsNoConflict() async throws {
        XCTAssertTrue(PortalMark.same(Self.revAlone(Self.published), Self.published))
        XCTAssertTrue(PortalMark.same(Self.afterPublishing(Self.published), Self.published))
        XCTAssertFalse(PortalMark.same(Self.afterPublishing(Self.published, ["price": .number(1)]), Self.published))

        try cloud.setBase(Self.shop(Self.published), rev: 1)
        let (s, _) = try await sync().pull(session)
        try handOver()
        try reachesTheCloud(Self.revAlone(Self.published))
        let (_, outcome) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .sent(count: 1, rev: 3))
        let there = try await inTheCloud()
        XCTAssertEqual(there["status"], .string("delivered"))
        XCTAssertEqual(there["portalRepublishOwed"], .bool(true))
    }

    /// The cloud took the edits and the reply was lost; the page was published since. They are in
    /// the copy that comes, so nothing is said.
    func testALostReplyThenThePagePublishedSaysNothing() async throws {
        try cloud.setBase(Self.shop(Self.published), rev: 1)
        let (s, _) = try await sync().pull(session)
        try pay(); try handOver()
        let mine = try XCTUnwrap(try job())
        try reachesTheCloud(mine)
        try reachesTheCloud(Self.afterPublishing(mine))
        let lost = try await lostInAPull(s)
        XCTAssertEqual(lost, [])
        XCTAssertEqual(try job()?["paidAmount"], .number(100))
        XCTAssertEqual(try job()?["status"], .string("delivered"))
        XCTAssertNil(try job()?["portalRepublishOwed"])
    }

    /// The other way: the copy that comes does not hold them, and they are named.
    func testEditsThatAreNotInThePublishedCopyAreStillNamed() async throws {
        try cloud.setBase(Self.shop(Self.published), rev: 1)
        let (s, _) = try await sync().pull(session)
        try pay(); try handOver()
        var theirs = Self.afterPublishing(Self.published, ["price": .number(120)])
        theirs["rev"] = .number(9)
        try reachesTheCloud(theirs)
        let lost = try await lostInAPull(s)
        XCTAssertEqual(lost, ["printLog/J-1"])
        XCTAssertEqual(try job()?["price"], .number(120))
    }

    // MARK: the code of the customer's link, made when it is first needed

    /// A job without a page or a code, and the computer's copy once a label or a link made one.
    private static let uncoded = published.filter { $0.key != "trackingToken" && $0.key != "cloudPublished" }
    private static func coded(_ job: [String: JSONValue], _ other: [String: JSONValue] = [:]) -> [String: JSONValue] {
        revAlone(job).merging(["trackingToken": .string("made-on-use")]) { $1 }.merging(other) { $1 }
    }

    func testACodeMadeOnTheComputerDoesNotStopAWaitingPayment() async throws {
        try cloud.setBase(Self.shop(Self.uncoded), rev: 1)
        let (s, _) = try await sync().pull(session)
        try pay()
        try reachesTheCloud(Self.coded(Self.uncoded))
        let (after, outcome) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .sent(count: 1, rev: 3))
        let there = try await inTheCloud()
        XCTAssertEqual(there["paidAmount"], .number(100))
        XCTAssertEqual(there["trackingToken"], .string("made-on-use"), "a label already printed must keep working")
        XCTAssertNil(there["portalRepublishOwed"], "it has no page")
        let (_, last) = try await sync().push(after, holdsAGrant: true)
        XCTAssertEqual(last, .nothingToSend)
    }

    /// The payment arrived and its reply was lost; the code came after it.
    func testALostReplyThenACodeSaysNothing() async throws {
        try cloud.setBase(Self.shop(Self.uncoded), rev: 1)
        let (s, _) = try await sync().pull(session)
        try pay()
        let mine = try XCTUnwrap(try job())
        try reachesTheCloud(mine)
        try reachesTheCloud(Self.coded(mine))
        let lost = try await lostInAPull(s)
        XCTAssertEqual(lost, [])
        XCTAssertEqual(try job()?["paidAmount"], .number(100))
        XCTAssertEqual(try job()?["trackingToken"], .string("made-on-use"))
    }

    /// Beside a price somebody changed, the code excuses nothing.
    func testACodeAndAPriceAreStillAConflict() async throws {
        try cloud.setBase(Self.shop(Self.uncoded), rev: 1)
        let (s, _) = try await sync().pull(session)
        try handOver()
        try reachesTheCloud(Self.coded(Self.uncoded, Self.earlier))
        let (_, outcome) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .needsTheMac)
        let there = try await inTheCloud()
        XCTAssertEqual(there["price"], .number(120))
        XCTAssertEqual(there["status"], .string("ready"))
    }

    /// The phone's own rule: a code on one side alone is nobody's edit; two codes, or a code beside
    /// a price or a page, are a difference.
    func testOnlyACodeOnOneSideIsNobodysEdit() {
        func job(_ more: [String: JSONValue]) -> [String: JSONValue] { ["id": .string("J1")].merging(more) { $1 } }
        let aa = job(["rev": .number(3), "trackingToken": .string("aa")])
        XCTAssertTrue(PortalMark.same(aa, job(["rev": .number(4)])))
        XCTAssertTrue(PortalMark.same(job(["rev": .number(4)]), aa), "either way round")
        XCTAssertTrue(PortalMark.same(aa, job(["rev": .number(4), "trackingToken": .string("")])))
        XCTAssertFalse(PortalMark.same(aa, job(["rev": .number(4), "trackingToken": .string("bb")])), "two codes")
        XCTAssertFalse(PortalMark.same(aa.merging(["price": .number(5)]) { $1 }, job(["price": .number(6)])))
        XCTAssertFalse(PortalMark.same(aa.merging(["cloudPublished": .bool(true)]) { $1 }, job([:])), "a page")
    }

    // MARK: a whole afternoon of one job (Fable's review of Dec 24, 2 and 3)

    /// A job from before revs, and what the computer then does to it: the page published, and a
    /// payment taken there while the phone's own is still waiting.
    private static let old = published.filter { $0.key != "rev" }
    private static let pageOut = afterPublishing(old.merging(["rev": .number(0)]) { $1 })
    private static let paidThere = pageOut.merging(["rev": .number(2), "paidAmount": .number(60), "paymentStatus": .string("partial"),
                                                    "updatedAt": .string("2027-01-02T00:00:00.000Z")]) { $1 }

    func testThePageThenAPaymentOnTheComputerThroughTheCloud() async throws {
        try cloud.setBase(Self.shop(Self.old), rev: 1)
        var (s, _) = try await sync().pull(session)
        try pay()
        try reachesTheCloud(Self.pageOut)
        let moved = try await lostInAPull(s)
        XCTAssertEqual(moved, [], "a page published is nobody's edit")
        XCTAssertEqual(try book.baseRevs()["printLog/J-1"], 1)
        XCTAssertEqual(try job()?["paidAmount"], .number(100))

        try reachesTheCloud(Self.paidThere)
        var said: Set<String> = []
        var round = sync()
        round.moneyNotKept = { keys, _ in said.formUnion(keys) }
        round.notKeptNamed = { said.formUnion($0.map(\.key)) }
        round.withheldForMac = { said.formUnion($0) }
        for _ in 1...2 { (s, _) = try await round.push(s, holdsAGrant: true) }
        XCTAssertEqual(said, ["printLog/J-1"], "the phone's payment is named")
        let there = try await inTheCloud()
        XCTAssertEqual(there["paidAmount"], .number(60), "the computer's payment stands")
        XCTAssertEqual(cloud.chain.count, 2, "nothing went up over it")
    }

    func testThePageThenAPaymentOnTheComputerOverWiFi() async throws {
        try book.replace(with: Self.shop(Self.old), scope: nil)
        try theComputerHolds(Self.pageOut)
        let api = client()
        try pay()
        // The first send meets the page; before the moved one arrives, the payment is taken there.
        func refuse(_ rev: Int) { StaleMac.replies = [(409, #"{"error":"stale","stale":[{"collection":"printLog","id":"J-1","baseRev":0,"rev":\#(rev)}]}"#)] }
        let taken = BookScope.take(from: Self.shop(Self.paidThere))
        let after = try JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))
        StaleMac.whileSending = {
            refuse(1)
            StaleMac.whileSending = { StaleMac.store = after; refuse(2); Self.judge(2) }
        }
        do { _ = try await api.sendPendingChanges(); XCTFail("the lost payment must be said") } catch {}
        XCTAssertEqual(api.notKeptNames, ["Bracket"])
        XCTAssertEqual(try job()?["paidAmount"], .number(60), "the computer's payment stands")
        XCTAssertEqual(try job()?["rev"], .number(2))
        XCTAssertEqual(StaleMac.posted.count, 2, "sent once, moved once, never again")
        _ = try? await api.sendPendingChanges()
        XCTAssertEqual(StaleMac.posted.count, 2)
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// Killed after the edit was moved onto the published copy and before it was sent: the session
    /// that knew of that pull is gone. After the relaunch it waits once, on the new copy, and goes once.
    func testKilledBetweenTheMoveAndTheSend() async throws {
        let s = try await paidAndSent()
        let paid = try await inTheCloud()
        try handOver()
        try reachesTheCloud(Self.afterPublishing(paid))
        _ = try await sync().pull(s)

        book = CompanionBook(directory: dir)
        XCTAssertEqual(try book.baseRevs()["printLog/J-1"], 7)
        XCTAssertEqual(try job()?["status"], .string("delivered"))
        let (after, outcome) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .sent(count: 1, rev: 4))
        let (_, again) = try await sync().push(after, holdsAGrant: true)
        XCTAssertEqual(again, .nothingToSend)
        let there = try await inTheCloud()
        XCTAssertEqual(there["status"], .string("delivered"))
        XCTAssertEqual(there["paidAmount"], .number(100))
        XCTAssertEqual(cloud.chain.count, 3, "the payment, the page, the hand over")
    }

    private func lostInAPull(_ s: CloudSession) async throws -> Set<String> {
        var lost: Set<String> = []
        var round = sync()
        round.moneyNotKept = { keys, _ in lost.formUnion(keys) }
        round.notKeptNamed = { lost.formUnion($0.map(\.key)) }
        _ = try await round.pull(s)
        return lost
    }

    // MARK: - On the shop's Wi-Fi

    private struct Pull: Encodable {
        let whole: Bool
        let scope: BookScope.Taken
        let store: [String: JSONValue]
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

    private func theComputerHolds(_ job: [String: JSONValue]) throws {
        let taken = BookScope.take(from: Self.shop(job))
        StaleMac.store = try JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))
        guard case .number(let rev)? = job["rev"] else { return XCTFail("a rev") }
        Self.judge(Int(rev))
    }

    /// The computer's own check of every send (`lib/sync.js staleDeltas`).
    nonisolated private static func judge(_ rev: Int) {
        StaleMac.whileSending = {
            var base = -1
            if case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: Data((StaleMac.posted.last ?? "").utf8)),
               case .array(let rows)? = o["deltas"], case .object(let d)? = rows.first, case .number(let n)? = d["baseRev"] { base = Int(n) }
            StaleMac.replies = [base == rev
                ? (200, #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#)
                : (409, #"{"error":"stale","stale":[{"collection":"printLog","id":"J-1","baseRev":\#(base),"rev":\#(rev)}]}"#)]
            judge(rev)
        }
    }

    private func sent(_ body: String) throws -> [String: JSONValue] {
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: Data(body.utf8)),
              case .array(let rows)? = o["deltas"], case .object(let d)? = rows.first,
              case .object(let r)? = d["record"] else { throw CocoaError(.coderInvalidValue) }
        return r
    }

    private func paidOverWiFi() async throws -> (KhaytAPIClient, [String: JSONValue]) {
        try book.replace(with: Self.shop(Self.published), scope: nil)
        try theComputerHolds(Self.published)
        let api = client()
        try pay()
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(api.pendingCount, 0)
        return (api, try sent(StaleMac.posted[0]))
    }

    func testHandOverOverWiFiAfterThePageWasPublished() async throws {
        let (api, paid) = try await paidOverWiFi()
        try theComputerHolds(Self.afterPublishing(paid))
        try handOver()
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(StaleMac.posted.count, 3, "refused once, moved onto the published copy, taken")
        let last = try sent(StaleMac.posted.last ?? "")
        XCTAssertEqual(last["status"], .string("delivered"))
        XCTAssertEqual(last["paidAmount"], .number(100))
        XCTAssertNotNil(last["portalPageBy"])
        XCTAssertEqual(api.notKeptNames, [])
        XCTAssertNil(api.notKeptOnMac)
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertEqual(try job()?["status"], .string("delivered"))
    }

    func testARealChangeOverWiFiIsStillRefusedAndNamed() async throws {
        let (api, paid) = try await paidOverWiFi()
        try theComputerHolds(Self.afterPublishing(paid, ["price": .number(120)]))
        try handOver()
        do {
            _ = try await api.sendPendingChanges()
            XCTFail("a dropped edit must be said")
        } catch {}
        XCTAssertEqual(api.notKeptNames, ["Bracket"])
        XCTAssertEqual(try job()?["status"], .string("ready"))
        XCTAssertEqual(try job()?["price"], .number(120))
    }

    func testARevAloneOverWiFiIsNoConflict() async throws {
        let (api, paid) = try await paidOverWiFi()
        try theComputerHolds(Self.revAlone(paid))
        try handOver()
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(StaleMac.posted.count, 3)
        XCTAssertEqual(try sent(StaleMac.posted.last ?? "")["status"], .string("delivered"))
        XCTAssertEqual(api.notKeptNames, [])
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// Payment and hand over taken by the computer, the reply lost, the page published. Sent again
    /// they are refused as stale, and nothing was lost: no job is named, the computer's copy stands.
    func testALostReplyOverWiFiThenThePagePublishedNamesNothing() async throws {
        try book.replace(with: Self.shop(Self.published), scope: nil)
        let api = client()
        try pay(); try handOver()
        StaleMac.replies = [(500, "{}")]
        _ = try? await api.sendPendingChanges()
        let landed = try sent(StaleMac.posted[0])
        try theComputerHolds(Self.afterPublishing(landed))
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(StaleMac.posted.count, 2, "nothing is left to send")
        XCTAssertEqual(api.notKeptNames, [])
        XCTAssertNil(api.notKeptOnMac)
        XCTAssertEqual(api.notSaved.count, 0)
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertEqual(try job()?["status"], .string("delivered"))
        XCTAssertEqual(try job()?["paidAmount"], .number(100))
        XCTAssertNil(try job()?["portalRepublishOwed"])
    }

    /// The same lost reply, and a payment written while the computer's copy comes down: it is kept,
    /// and goes from that copy.
    func testAnEditDuringThatPullIsKept() async throws {
        try book.replace(with: Self.shop(Self.published), scope: nil)
        let api = client()
        try handOver()
        StaleMac.replies = [(500, "{}")]
        _ = try? await api.sendPendingChanges()
        // Published before that edit is written, so the phone's is the later one.
        try theComputerHolds(Self.afterPublishing(try sent(StaleMac.posted[0]), ["updatedAt": .string("2026-12-24T09:30:00.000Z")]))
        let here = book!
        StaleMac.whilePulling = {
            try? here.updateRecord(.test, collection: "printLog", id: "J-1") { $0["paidAmount"] = .number(100) }
        }
        _ = try await api.sendPendingChanges()
        XCTAssertNil(StaleMac.whilePulling, "it was written during the pull")
        let last = try sent(StaleMac.posted.last ?? "")
        XCTAssertEqual(last["paidAmount"], .number(100))
        XCTAssertEqual(last["status"], .string("delivered"))
        XCTAssertEqual(api.notKeptNames, [])
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertEqual(try job()?["paidAmount"], .number(100))
    }
}
