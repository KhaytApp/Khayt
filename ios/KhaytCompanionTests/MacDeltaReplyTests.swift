import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A send the Mac answered 200 is delivered only if the Mac says it took it
/// all. The Mac's `POST /api/store/deltas` counts a change to a collection it
/// does not take from a phone as skipped, with a 200 — and the phone marked it
/// synced, so the edit was lost without a word.
@MainActor
final class MacDeltaReplyTests: XCTestCase {

    private var dir: URL!
    private var book: CompanionBook!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "delta-reply-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        DeltaMac.reply = #"{"applied":1,"skipped":0,"removed":0}"#
        DeltaMac.store = nil
        DeltaMac.asked = []; DeltaMac.duringDeltas = nil
        for key in [KhaytAPIClient.notKeptKey, KhaytAPIClient.notKeptNamesKey, KhaytAPIClient.notKeptNamesShopKey] { UserDefaults.standard.removeObject(forKey: key) }
    }

    override func tearDownWithError() throws {
        for key in [KhaytAPIClient.notKeptKey, KhaytAPIClient.notKeptNamesKey, KhaytAPIClient.notKeptNamesShopKey] { UserDefaults.standard.removeObject(forKey: key) }
        try? FileManager.default.removeItem(at: dir)
    }

    func testTheReplyIsReadForWhatTheMacDidNotTake() {
        XCTAssertEqual(KhaytAPIClient.refusedByMac(Data(#"{"applied":2,"skipped":0,"removed":0}"#.utf8)), 0)
        XCTAssertEqual(KhaytAPIClient.refusedByMac(Data(#"{"applied":0,"skipped":3,"removed":0}"#.utf8)), 3)
        XCTAssertEqual(KhaytAPIClient.refusedByMac(Data(#"{"applied":1,"skipped":2,"dropped":1}"#.utf8)), 1,
                       "a Mac that names what it dropped is taken at its word")
        XCTAssertEqual(KhaytAPIClient.refusedByMac(Data("not json".utf8)), 0)
    }

    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?)?

    private func client() -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        s.host = "khayt-deltas.invalid"; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = false; s.deviceRole = nil
        let api = KhaytAPIClient(settings: s, protocols: [DeltaMac.self], book: book)
        // Never the simulator's own cloud sign-in: a stale skip would go to
        // the cloud (#2914 N2) and these tests would test something else.
        api.setCloudForTesting(nil)
        return api
    }

    private func restore() {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
    }

    private func bookWithOneEdit() throws {
        let shop: [String: JSONValue] = [
            "settings": .object(["currency": .string("SAR"), "bookId": .string("bk-1")]),
            "wasteLog": .array([]),
        ]
        try book.replace(with: shop, scope: nil)
        try book.appendRecord(.test, collection: "wasteLog",
                              record: ["id": .string("W-1"), "grams": .number(12), "date": .string("2026-11-07")])
    }

    func testChangesTheMacSkippedStayPending() async throws {
        try bookWithOneEdit()
        DeltaMac.reply = #"{"applied":0,"skipped":1,"removed":0}"#
        let api = client()
        defer { restore() }
        do {
            try await api.sendPendingChanges()
            XCTFail("a send the Mac did not take must not read as delivered")
        } catch {}
        XCTAssertEqual(api.pendingCount, 1, "the edit was marked synced although the Mac dropped it")
        XCTAssertNotNil(api.macRefused, "the phone must say the Mac did not take it")
        guard case .array(let rows)? = book.baseline()?["wasteLog"] else { return XCTFail("no baseline") }
        XCTAssertTrue(rows.isEmpty, "the baseline moved past an edit the Mac never took")
    }

    /// Audit Dec 2, sync H3 and #2914 D2. A record the Mac's copy holds at an
    /// equal or newer rev is skipped, and the reply cannot say which: the
    /// phone pulls the Mac's book there and then and compares what it changed.
    private func bookWithOneClientEdit() throws -> [String: JSONValue] {
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR"), "bookId": .string("bk-1")]),
            "clients": .array([.object(["id": .string("C-1"), "name": .string("Sara"), "notes": .string("blue"),
                                        "rev": .number(1)])]),
        ], scope: nil)
        try book.updateRecord(.test, collection: "clients", id: "C-1") { $0["notes"] = .string("red") }
        guard case .array(let rows)? = try book.read()["clients"], case .object(let mine)? = rows.first else {
            throw XCTSkip("no record")
        }
        return mine
    }

    private func macHolds(_ record: [String: JSONValue]) throws {
        let store: [String: JSONValue] = ["settings": .object(["currency": .string("SAR"), "bookId": .string("bk-1")]),
                                          "clients": .array([.object(record)])]
        let taken = BookScope.take(from: store)
        DeltaMac.store = try JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))
    }

    /// A resend after a lost reply: the Mac already has the edit, at the same
    /// rev, and skips it. Not "made on the Mac first": it landed.
    func testAnEqualRevResendTheMacAlreadyHoldsIsDelivered() async throws {
        let mine = try bookWithOneClientEdit()
        try macHolds(mine)
        DeltaMac.reply = #"{"applied":0,"skipped":1,"removed":0,"dropped":0}"#
        let api = client()
        defer { restore() }
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertNil(api.notKeptOnMac, "a resend the Mac already holds is not a change made there first")
        XCTAssertNil(api.macRefused)
    }

    /// The Mac changed the same record first (same rev, other notes): the
    /// pull keeps the Mac's, and that is said, and stays said after the
    /// pending count drops to nothing (#2914 D3).
    func testAnEditTheMacOutrankedIsSaidAndStaysSaid() async throws {
        var theirs = try bookWithOneClientEdit()
        theirs["notes"] = .string("green")
        // Edited on the Mac later: the shared rule (lib/sync.js, a tie on rev
        // goes to the later updatedAt) keeps the Mac's on both sides.
        theirs["updatedAt"] = .string("2099-01-01T00:00:00.000Z")
        try macHolds(theirs)
        DeltaMac.reply = #"{"applied":0,"skipped":1,"removed":0,"dropped":0}"#
        let api = client()
        defer { restore() }
        do {
            try await api.sendPendingChanges()
            XCTFail("an edit the Mac outranked read as delivered")
        } catch {}
        XCTAssertEqual(api.notKeptOnMac, L10n.format("sync.mac_newer", 1))
        XCTAssertEqual(api.pendingCount, 0, "the Mac's copy is the book now")
        await api.refreshPendingCount()
        XCTAssertNotNil(api.notKeptOnMac, "not gone on the same refresh")
        // Kept across a relaunch, and a later loss adds to it (#2914 N4).
        let relaunched = client()
        XCTAssertEqual(relaunched.notKeptCount, 1)
        relaunched.noteNotKept(2)
        XCTAssertEqual(relaunched.notKeptOnMac, L10n.format("sync.mac_newer", 3))
        relaunched.dismissNotKept()
        XCTAssertNil(relaunched.notKeptOnMac)
        XCTAssertEqual(UserDefaults.standard.integer(forKey: KhaytAPIClient.notKeptKey), 0)
    }

    // MARK: Signed in to the cloud (#2914 N2)

    /// A client signed in to a fake cloud holding `clients` as its book.
    private func cloudClient(holding record: [String: JSONValue], role: String = "owner") throws -> KhaytAPIClient {
        var key = Data(count: 32)
        _ = key.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        let fake = CloudSyncTests.FakeCloud(dek: key)
        try fake.setBase(["settings": .object(["currency": .string("SAR"), "bookId": .string("bk-1")]), "clients": .array([.object(record)])], rev: 1)
        let api = client()
        api.setCloudForTesting(CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok",
                                            dek: key, role: role, seenRev: nil))
        api.cloudFetchForTesting = { try fake.answer($0) }
        return api
    }

    /// The Mac skips the edit; the cloud and the Mac already have it. The
    /// cloud round runs first, then the Mac's book is pulled too (#2933 D1):
    /// nothing is said, nothing stays pending.
    func testSignedInAStaleSkipTheMacHoldsIsDelivered() async throws {
        let mine = try bookWithOneClientEdit()
        try macHolds(mine)
        DeltaMac.reply = #"{"applied":0,"skipped":1,"removed":0,"dropped":0}"#
        let api = try cloudClient(holding: mine)
        defer { api.setCloudForTesting(nil); restore() }
        _ = try await api.sendPendingChanges()
        XCTAssertTrue(DeltaMac.asked.contains("GET /api/store"), "the skip was settled without the Mac's copy")
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertNil(api.notKeptOnMac)
    }

    /// The cloud's copy is newer: said by the cloud round, ONCE — the Mac's
    /// pull after it does not count the same edit again.
    func testSignedInAnEditTheCloudsCopyOutrankedIsSaidOnce() async throws {
        var theirs = try bookWithOneClientEdit()
        theirs["notes"] = .string("green"); theirs["rev"] = .number(9)
        try macHolds(theirs)
        DeltaMac.reply = #"{"applied":0,"skipped":1,"removed":0,"dropped":0}"#
        let api = try cloudClient(holding: theirs)
        defer { api.setCloudForTesting(nil); restore() }
        do {
            try await api.sendPendingChanges()
            XCTFail("an edit the cloud's copy outranked read as delivered")
        } catch {}
        XCTAssertEqual(api.notKeptCount, 1, "counted twice, or not at all")
        XCTAssertEqual(api.notKeptOnMac, L10n.format("sync.mac_newer", 1))
    }

    /// #2933 follow-up: per record. Two edits: the cloud's copy outranks the
    /// first (said by the round), and only the Mac's copy outranks the
    /// second (the cloud took it). A loss said for one does not hide the
    /// other: both are said, neither twice.
    func testSignedInALossTheCloudSaidDoesNotHideAnother() async throws {
        func row(_ id: String, _ notes: String, rev: Double, at: String? = nil) -> [String: JSONValue] {
            var r: [String: JSONValue] = ["id": .string(id), "name": .string("Sara"), "notes": .string(notes),
                                          "rev": .number(rev)]
            if let at { r["updatedAt"] = .string(at) }
            return r
        }
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR"), "bookId": .string("bk-1")]),
            "clients": .array([.object(row("C-1", "blue", rev: 1)), .object(row("C-2", "blue", rev: 1))]),
        ], scope: nil)
        for id in ["C-1", "C-2"] { try book.updateRecord(.test, collection: "clients", id: id) { $0["notes"] = .string("red") } }
        let firstNewer = row("C-1", "green", rev: 9)
        let secondOnMac = row("C-2", "green", rev: 1, at: "2099-01-01T00:00:00.000Z")
        let taken = BookScope.take(from: ["settings": .object(["currency": .string("SAR"), "bookId": .string("bk-1")]),
                                          "clients": .array([.object(firstNewer), .object(secondOnMac)])])
        DeltaMac.store = try JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))
        DeltaMac.reply = #"{"applied":0,"skipped":2,"removed":0,"dropped":0}"#
        var key = Data(count: 32)
        _ = key.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        let fake = CloudSyncTests.FakeCloud(dek: key)
        try fake.setBase(["settings": .object(["currency": .string("SAR"), "bookId": .string("bk-1")]),
                          "clients": .array([.object(firstNewer), .object(row("C-2", "blue", rev: 1))])], rev: 1)
        let api = client()
        api.setCloudForTesting(CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok",
                                            dek: key, role: "owner", seenRev: nil))
        api.cloudFetchForTesting = { try fake.answer($0) }
        defer { api.setCloudForTesting(nil); restore() }
        do {
            try await api.sendPendingChanges()
            XCTFail("two edits the Mac outranked read as delivered")
        } catch {}
        XCTAssertTrue(DeltaMac.asked.contains("GET /api/store"))
        XCTAssertEqual(api.notKeptCount, 2, "the cloud's loss hid the Mac's, or one was counted twice")
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// #2933 D1: the Mac's newer copy has not reached the cloud yet (the Mac
    /// merges about every 15 minutes). The cloud round takes the edit and
    /// marks it delivered; the Mac's pull then shows it was outranked: said,
    /// and the book shows the Mac's copy.
    func testSignedInTheCloudBehindTheMacStillSaysTheLoss() async throws {
        var theirs = try bookWithOneClientEdit()
        var base = theirs; base["notes"] = .string("blue"); base["rev"] = .number(1)
        theirs["notes"] = .string("green")
        theirs["updatedAt"] = .string("2099-01-01T00:00:00.000Z")
        try macHolds(theirs)
        DeltaMac.reply = #"{"applied":0,"skipped":1,"removed":0,"dropped":0}"#
        let api = try cloudClient(holding: base)
        defer { api.setCloudForTesting(nil); restore() }
        do {
            try await api.sendPendingChanges()
            XCTFail("an edit the Mac outranked read as delivered because the cloud took it")
        } catch {}
        XCTAssertTrue(DeltaMac.asked.contains("GET /api/store"))
        XCTAssertEqual(api.notKeptCount, 1)
        XCTAssertEqual(api.pendingCount, 0)
        guard case .array(let rows)? = try book.read()["clients"], case .object(let shown)? = rows.first else {
            return XCTFail("no client")
        }
        XCTAssertEqual(shown["notes"], .string("green"), "the Mac's copy is the one shown")
    }

    /// #2965 read: a loss said while the deltas are on their way (the live
    /// channel's cloud round) is heard by the send, and the Mac's measure
    /// after does not say the same record again.
    func testALossSaidMidSendIsNotSaidAgain() async throws {
        var theirs = try bookWithOneClientEdit()
        var base = theirs; base["notes"] = .string("blue"); base["rev"] = .number(1)
        theirs["notes"] = .string("green")
        theirs["updatedAt"] = .string("2099-01-01T00:00:00.000Z")
        try macHolds(theirs)
        DeltaMac.reply = #"{"applied":0,"skipped":1,"removed":0,"dropped":0}"#
        let api = try cloudClient(holding: base)
        DeltaMac.duringDeltas = { [weak api] in api?.noteNotKept(["clients/C-1"]) }
        defer { DeltaMac.duringDeltas = nil; api.setCloudForTesting(nil); restore() }
        do { try await api.sendPendingChanges() } catch {}
        XCTAssertEqual(api.notKeptCount, 1, "the loss said mid-send was counted again by the Mac's measure")
    }

    /// #2933 D1: a round that sends nothing (a viewer's sign-in reads only)
    /// does not settle the skip: the Mac's book is pulled, the loss said,
    /// and the edit does not skip again at every send.
    func testSignedInAReadOnlyRoundStillPullsTheMac() async throws {
        var theirs = try bookWithOneClientEdit()
        var base = theirs; base["notes"] = .string("blue"); base["rev"] = .number(1)
        theirs["notes"] = .string("green")
        theirs["updatedAt"] = .string("2099-01-01T00:00:00.000Z")
        try macHolds(theirs)
        DeltaMac.reply = #"{"applied":0,"skipped":1,"removed":0,"dropped":0}"#
        let api = try cloudClient(holding: base, role: "viewer")
        defer { api.setCloudForTesting(nil); restore() }
        do {
            try await api.sendPendingChanges()
            XCTFail("an edit the Mac outranked read as delivered")
        } catch {}
        XCTAssertTrue(DeltaMac.asked.contains("GET /api/store"))
        XCTAssertEqual(api.notKeptCount, 1)
        XCTAssertEqual(api.pendingCount, 0, "left to skip again at the next send")
    }

    // MARK: The count belongs to one book (#2933 D3)

    func testTheCountIsClampedAndGoesWithTheBook() throws {
        UserDefaults.standard.set(-5, forKey: KhaytAPIClient.notKeptKey)
        XCTAssertEqual(KhaytAPIClient.storedNotKept(), 0)
        UserDefaults.standard.set(Int.max, forKey: KhaytAPIClient.notKeptKey)
        XCTAssertEqual(KhaytAPIClient.storedNotKept(), KhaytAPIClient.notKeptCeiling)
        UserDefaults.standard.removeObject(forKey: KhaytAPIClient.notKeptKey)
        let api = client()
        let label = settings?.shopLabel, service = settings?.serviceName
        defer { restore(); settings?.shopLabel = label ?? ""; settings?.serviceName = service ?? "" }
        api.noteNotKept(KhaytAPIClient.notKeptCeiling)
        api.noteNotKept(5)
        XCTAssertEqual(api.notKeptCount, KhaytAPIClient.notKeptCeiling, "no overflow past the ceiling")
        try api.openSampleShop()
        XCTAssertEqual(api.notKeptCount, 0, "the sample shop inherited another book's losses")
    }

    // MARK: What the fold did not keep (#2914 N1)

    private func clientRow(_ notes: String, rev: Double) -> JSONValue {
        .object(["id": .string("C-1"), "name": .string("Sara"), "notes": .string(notes), "rev": .number(rev)])
    }
    private func outbox(deltas: [JSONValue] = [], tombstones: [JSONValue] = []) -> KhaytEngine.Outbox {
        KhaytEngine.Outbox(deltas: deltas, tombstones: tombstones, cursor: .null, settingsDiffer: false)
    }
    private func delta(_ record: JSONValue) -> JSONValue { .object(["collection": .string("clients"), "record": record]) }

    func testAnEditToARecordDeletedUpstreamIsNotKept() {
        let base: [String: JSONValue] = ["clients": .array([clientRow("blue", rev: 1)])]
        let lost = BookReader.notKept(outbox(deltas: [delta(clientRow("red", rev: 2))]), baseline: base,
                                      result: ["clients": .array([])])
        XCTAssertEqual(lost, 1)
    }

    func testADeleteHereThatCameBackIsNotKept() {
        let base: [String: JSONValue] = ["clients": .array([clientRow("blue", rev: 1)])]
        let stone: JSONValue = .object(["collection": .string("clients"), "id": .string("C-1"), "rev": .number(2)])
        XCTAssertEqual(BookReader.notKept(outbox(tombstones: [stone]), baseline: base,
                                          result: ["clients": .array([clientRow("green", rev: 5)])]), 1)
        XCTAssertEqual(BookReader.notKept(outbox(tombstones: [stone]), baseline: base,
                                          result: ["clients": .array([])]), 0, "the delete held")
    }

    func testAnEditThatWonOrLandedIsKept() {
        let base: [String: JSONValue] = ["clients": .array([clientRow("blue", rev: 1)])]
        let sent = clientRow("red", rev: 2)
        XCTAssertEqual(BookReader.notKept(outbox(deltas: [delta(sent)]), baseline: base,
                                          result: ["clients": .array([sent])]), 0)
        XCTAssertEqual(BookReader.notKept(outbox(deltas: [delta(sent)]), baseline: base,
                                          result: ["clients": .array([clientRow("red", rev: 7)])]), 0,
                       "the same fields at another rev: it landed")
    }

    /// With no baseline only records noted as edited count, so a stale copy
    /// that was never edited here is not reported.
    func testWithNoBaselineOnlyNotedEditsCount() {
        let sent = clientRow("red", rev: 2)
        let result: [String: JSONValue] = ["clients": .array([clientRow("green", rev: 5)])]
        XCTAssertEqual(BookReader.countable(baseline: [:], held: [:]), [])
        XCTAssertNil(BookReader.countable(baseline: ["clients": .array([])], held: [:]))
        XCTAssertEqual(BookReader.notKept(outbox(deltas: [delta(sent)]), baseline: [:], result: result,
                                          only: ["clients/C-1"]), 1)
        XCTAssertEqual(BookReader.notKept(outbox(deltas: [delta(sent)]), baseline: [:], result: result,
                                          only: ["clients/C-2"]), 0)
    }

    /// The pull that would tell them apart fails: nothing is marked
    /// delivered and nothing is claimed.
    func testAStaleSkipWithNoPullStaysPending() async throws {
        _ = try bookWithOneClientEdit()
        DeltaMac.store = nil
        DeltaMac.reply = #"{"applied":0,"skipped":1,"removed":0,"dropped":0}"#
        let api = client()
        defer { restore() }
        do {
            try await api.sendPendingChanges()
            XCTFail("delivered without knowing")
        } catch {}
        XCTAssertEqual(api.pendingCount, 1)
        XCTAssertNil(api.notKeptOnMac)
    }

    /// #2914 D4 and the reply shapes: an older Mac (no `dropped`), a reply
    /// whose `dropped` exceeds `skipped`, and absurd numbers.
    func testOddRepliesAreReadSafely() {
        XCTAssertEqual(KhaytAPIClient.staleOnMac(Data(#"{"applied":0,"skipped":2,"removed":0}"#.utf8)), 0,
                       "an older Mac: skipped is already read as refused")
        XCTAssertEqual(KhaytAPIClient.refusedByMac(Data(#"{"applied":0,"skipped":2,"removed":0}"#.utf8)), 2)
        XCTAssertEqual(KhaytAPIClient.staleOnMac(Data(#"{"skipped":1,"dropped":3}"#.utf8)), 0)
        XCTAssertEqual(KhaytAPIClient.staleOnMac(Data(#"{"skipped":1e300,"dropped":0}"#.utf8)), 1_000_000_000)
        XCTAssertEqual(KhaytAPIClient.refusedByMac(Data(#"{"skipped":1e300}"#.utf8)), 1_000_000_000)
        XCTAssertEqual(KhaytAPIClient.refusedByMac(Data(#"{"dropped":-1e300}"#.utf8)), 0)
    }

    private struct Pull: Encodable {
        let whole: Bool
        let scope: BookScope.Taken
        let store: [String: JSONValue]
    }

    func testChangesTheMacTookAreMarkedSynced() async throws {
        try bookWithOneEdit()
        let api = client()
        defer { restore() }
        let sent = try await api.sendPendingChanges()
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertNil(api.macRefused)
    }
}

final class DeltaMac: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var reply = ""
    /// `GET /api/store`'s envelope; nil answers 404.
    nonisolated(unsafe) static var store: Data?
    nonisolated(unsafe) static var asked: [String] = []
    /// Run on the main actor while `POST /api/store/deltas` is in flight,
    /// before it is answered: something else saying a loss mid-send.
    nonisolated(unsafe) static var duringDeltas: (@MainActor () -> Void)?
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "khayt-deltas.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        Self.asked.append("\(request.httpMethod ?? "GET") \(request.url?.path ?? "")")
        if request.url?.path == "/api/store/deltas", let during = Self.duringDeltas {
            DispatchQueue.main.sync { MainActor.assumeIsolated { during() } }
        }
        var status = 200, body = Data(Self.reply.utf8)
        if request.url?.path == "/api/store" {
            if let store = Self.store { body = store } else { status = 404; body = Data(#"{"error":"Not found"}"#.utf8) }
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }
}
