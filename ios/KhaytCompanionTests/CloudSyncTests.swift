import XCTest
import KhaytCore
@testable import KhaytCompanion

/**
 * The phone's cloud sync, against a fake Khayt Cloud that holds real
 * ciphertext. Nothing here touches the network, and the fake answers the way
 * `docs/api-contract.md` in khayt-cloud says the real one does.
 */
@MainActor
final class CloudSyncTests: XCTestCase {

    /// A cloud with a base and a delta chain, answering GET /store and POST /deltas.
    final class FakeCloud: @unchecked Sendable {
        let dek: Data
        var base: SyncCrypto.Blob?
        var baseRev = 0
        var chain: [(rev: Int, blob: SyncCrypto.Blob)] = []
        var chainFull = false
        /// Answers a POST /deltas as a cloud that cannot take its size.
        var bodyTooLarge = false
        var requests: [URLRequest] = []

        init(dek: Data) { self.dek = dek }
        var head: Int { chain.last?.rev ?? baseRev }

        func setBase(_ store: [String: JSONValue], rev: Int) throws {
            base = try SyncCrypto.seal(store, dek: dek); baseRev = rev; chain = []
        }
        func append(_ payload: [String: JSONValue]) throws {
            chain.append((rev: head + 1, blob: try SyncCrypto.seal(payload, dek: dek)))
        }

        func answer(_ request: URLRequest) throws -> (Data, URLResponse) {
            requests.append(request)
            let url = request.url!
            func reply(_ code: Int, _ body: Any) throws -> (Data, URLResponse) {
                (try JSONSerialization.data(withJSONObject: body),
                 HTTPURLResponse(url: url, statusCode: code, httpVersion: nil, headerFields: nil)!)
            }
            func blob(_ b: SyncCrypto.Blob) throws -> Any {
                try JSONSerialization.jsonObject(with: JSONEncoder().encode(b))
            }
            switch (request.httpMethod, url.path.hasSuffix("/store"), url.path.hasSuffix("/deltas")) {
            case ("GET", true, _):
                guard let base else { return (Data(), HTTPURLResponse(url: url, statusCode: 204, httpVersion: nil, headerFields: nil)!) }
                let since = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                    .queryItems?.first { $0.name == "since" }.flatMap { Int($0.value ?? "") }
                var body: [String: Any] = ["rev": head,
                                           "deltas": try chain.filter { $0.rev > (since ?? -1) }
                                               .map { ["rev": $0.rev, "ciphertext": try blob($0.blob)] }]
                if since == nil || since! < baseRev { body["ciphertext"] = try blob(base) }
                return try reply(200, body)
            case ("POST", _, true):
                if bodyTooLarge { return try reply(413, ["error": "Body too large"]) }
                if chainFull { return try reply(409, ["rev": head, "compact": true]) }
                let sent = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any] ?? [:]
                guard (sent["baseRev"] as? Int) == head else { return try reply(409, ["rev": head]) }
                let b = try JSONDecoder().decode(SyncCrypto.Blob.self,
                                                 from: JSONSerialization.data(withJSONObject: sent["ciphertext"] as Any))
                chain.append((rev: head + 1, blob: b))
                return try reply(200, ["rev": head, "deltaCount": chain.count])
            default:
                return try reply(404, ["error": "Not found"])
            }
        }
    }

    private var dir: URL!
    private var book: CompanionBook!
    private var engine: KhaytEngine!
    private var cloud: FakeCloud!
    private var session: CloudSession!

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "cloud-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        engine = try KhaytEngine()
        var key = Data(count: 32)
        _ = key.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        cloud = FakeCloud(dek: key)
        session = CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok",
                               dek: key, role: "owner", seenRev: nil)
    }

    override func tearDown() async throws { try? FileManager.default.removeItem(at: dir) }

    private func sync() -> CloudSync {
        var s = CloudSync(book: book, engine: engine)
        let fake = cloud!
        s.fetch = { try fake.answer($0) }
        return s
    }

    private func shop(orders: Int, finished: Int) -> [String: JSONValue] {
        var log: [JSONValue] = []
        for i in 0..<orders {
            log.append(.object(["id": .string("O-\(i)"), "status": .string("printing"),
                                "project": .string("Job \(i)"), "date": .string("2026-09-20"), "rev": .number(1)]))
        }
        for i in 0..<finished {
            log.append(.object(["id": .string("F-\(i)"), "status": .string("completed"),
                                "date": .string("2024-01-01"), "rev": .number(1)]))
        }
        return ["settings": .object(["shopName": .string("Ward")]), "printLog": .array(log),
                "inventory": .array([]), "clients": .array([])]
    }

    private func order(_ id: String) throws -> [String: JSONValue]? {
        guard case .array(let rows)? = try book.read()["printLog"] else { return nil }
        for case .object(let o) in rows where o["id"] == .string(id) { return o }
        return nil
    }

    private func pending() async throws -> Int {
        try await BookReader(book: book).pendingChanges()?.count ?? 0
    }

    // MARK: -

    func testEveryRequestSaysThisPhoneCanReadDeltas() async throws {
        // One device without it closes the delta gate for the whole shop.
        try cloud.setBase(shop(orders: 2, finished: 0), rev: 1)
        var (s, _) = try await sync().pull(session)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "post", engine: engine)
        (s, _) = try await sync().push(s, holdsAGrant: true)
        XCTAssertFalse(cloud.requests.isEmpty)
        for r in cloud.requests {
            XCTAssertEqual(r.value(forHTTPHeaderField: "x-delta-capable"), "1", r.url?.absoluteString ?? "")
            XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer tok")
        }
    }

    func testAFirstPullIsTheCloudsBookSlicedToWhatAPhoneCarries() async throws {
        try cloud.setBase(shop(orders: 3, finished: 450), rev: 7)
        let (s, pulled) = try await sync().pull(session)
        XCTAssertEqual(s.seenRev, 7)
        guard case .whole = pulled else { return XCTFail("\(pulled)") }
        XCTAssertNotNil(try order("O-2"), "every open job comes down")
        guard case .array(let log)? = try book.read()["printLog"] else { return XCTFail() }
        XCTAssertLessThan(log.count, 453, "and not the whole history")
        XCTAssertNotNil(book.scope(), "the book says it is a slice")
        let waiting = try await pending()
        XCTAssertEqual(waiting, 0, "nothing the cloud sent is pending")
    }

    /// #2934 read: the staff time log (hours and pay) is kept only on an
    /// OWNER's phone. A manager's sign-in opens the whole book too, but its
    /// phone keeps none — neither from a whole pull nor folded from a change.
    func testOnlyAnOwnersPhoneKeepsTheTimeLog() async throws {
        var base = shop(orders: 1, finished: 0)
        base["timeEntries"] = .array([.object(["id": .string("T-1"), "date": .string("2026-11-20"),
                                               "hours": .number(2), "hourlyRate": .number(25), "rev": .number(1)])])
        try cloud.setBase(base, rev: 3)
        var manager = session!
        manager.role = "manager"
        let (warm, _) = try await sync().pull(manager)
        XCTAssertNil(try book.read()["timeEntries"], "a manager's phone kept staff pay")
        try cloud.append(["deltas": .array([.object(["collection": .string("timeEntries"),
                                                      "record": .object(["id": .string("T-2"), "date": .string("2026-11-21"),
                                                                         "hours": .number(1), "rev": .number(1)])])]),
                          "tombstones": .array([])])
        _ = try await sync().pull(warm)
        XCTAssertNil(try book.read()["timeEntries"], "folded in from a change")
        XCTAssertFalse(CloudSync.foldable(owner: false).contains("timeEntries"))
        XCTAssertTrue(CloudSync.foldable(owner: true).contains("timeEntries"))

        try FileManager.default.removeItem(at: dir)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        _ = try await sync().pull(session)
        guard case .array(let kept)? = try book.read()["timeEntries"] else { return XCTFail("the owner's phone has none") }
        XCTAssertFalse(kept.isEmpty)
    }

    func testAFirstPullKeepsWhatWasChangedHereAndNotSent() async throws {
        // A phone that worked offline against the Mac, then signs in to the cloud.
        try book.replace(with: shop(orders: 2, finished: 0), scope: nil)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-1", to: "qc", engine: engine)
        try cloud.setBase(shop(orders: 2, finished: 0), rev: 3)

        _ = try await sync().pull(session)
        XCTAssertEqual(try order("O-1")?["status"], .string("qc"), "the edit survived the pull")
        let waiting = try await pending()
        XCTAssertEqual(waiting, 1, "and is still on its way")
    }

    func testChangesFromTheCloudAreNotSentStraightBack() async throws {
        try cloud.setBase(shop(orders: 2, finished: 0), rev: 1)
        var (s, _) = try await sync().pull(session)
        // The Mac moves a job and adds one, through the cloud.
        try cloud.append(["deltas": .array([
            .object(["collection": .string("printLog"), "record": .object([
                "id": .string("O-0"), "status": .string("qc"), "rev": .number(2)])]),
            .object(["collection": .string("printLog"), "record": .object([
                "id": .string("O-9"), "status": .string("pending"), "project": .string("New"), "rev": .number(1)])]),
        ]), "tombstones": .array([]), "cursor": .object(["rev": .number(0), "ts": .string("")])])

        let pulled: CloudSync.Pulled
        (s, pulled) = try await sync().pull(s)
        XCTAssertEqual(pulled, .changes(2))
        XCTAssertEqual(s.seenRev, 2)
        XCTAssertEqual(try order("O-0")?["status"], .string("qc"))
        XCTAssertNotNil(try order("O-9"))
        let waiting = try await pending()
        XCTAssertEqual(waiting, 0, "what came from the cloud is not an edit made here")
    }

    // MARK: Edits the cloud's copy replaced (#2914 follow-up)

    private final class Lost { var counts: [Int] = [] }

    private func sync(_ lost: Lost) -> CloudSync {
        var s = sync()
        s.notKept = { lost.counts.append($0.count) }
        return s
    }

    private func change(_ record: [String: JSONValue]) throws {
        try cloud.append(["deltas": .array([.object(["collection": .string("printLog"), "record": .object(record)])]),
                          "tombstones": .array([]), "cursor": .object(["rev": .number(0), "ts": .string("")])])
    }

    /// The Mac moved the same job first, through the cloud, at a newer rev:
    /// the fold keeps the cloud's, and the phone is told one edit is gone.
    func testAWarmPullSaysAnEditTheCloudsCopyReplaced() async throws {
        try cloud.setBase(shop(orders: 2, finished: 0), rev: 1)
        var (s, _) = try await sync().pull(session)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "post", engine: engine)
        try change(["id": .string("O-0"), "status": .string("qc"), "rev": .number(9)])
        let lost = Lost()
        (s, _) = try await sync(lost).pull(s)
        XCTAssertEqual(try order("O-0")?["status"], .string("qc"))
        XCTAssertEqual(lost.counts, [1])
    }

    /// The cloud hands back this phone's own edit (it went up another way):
    /// the same content is not "replaced", and nothing is said.
    func testAWarmPullOfThePhonesOwnEditSaysNothing() async throws {
        try cloud.setBase(shop(orders: 2, finished: 0), rev: 1)
        var (s, _) = try await sync().pull(session)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "post", engine: engine)
        try change(try XCTUnwrap(order("O-0")))
        let lost = Lost()
        (s, _) = try await sync(lost).pull(s)
        XCTAssertEqual(lost.counts, [])
        let waiting = try await pending()
        XCTAssertEqual(waiting, 0)
    }

    /// A change to another job leaves this phone's edit alone: nothing said.
    func testAWarmPullOfAnotherRecordSaysNothing() async throws {
        try cloud.setBase(shop(orders: 2, finished: 0), rev: 1)
        var (s, _) = try await sync().pull(session)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "post", engine: engine)
        try change(["id": .string("O-1"), "status": .string("qc"), "rev": .number(9)])
        let lost = Lost()
        (s, _) = try await sync(lost).pull(s)
        XCTAssertEqual(lost.counts, [])
        XCTAssertEqual(try order("O-0")?["status"], .string("post"))
    }

    /// A cold phone's first cloud pull adopts the cloud's book: an offline
    /// edit the cloud's newer copy outranks is counted, not discarded.
    func testAFirstPullSaysAnEditTheCloudsCopyReplaced() async throws {
        try book.replace(with: shop(orders: 2, finished: 0), scope: nil)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-1", to: "qc", engine: engine)
        var newer = shop(orders: 2, finished: 0)
        if case .array(var rows)? = newer["printLog"], case .object(var o) = rows[1] {
            o["status"] = .string("post"); o["rev"] = .number(9); rows[1] = .object(o); newer["printLog"] = .array(rows)
        }
        try cloud.setBase(newer, rev: 3)
        let lost = Lost()
        _ = try await sync(lost).pull(session)
        XCTAssertEqual(try order("O-1")?["status"], .string("post"))
        XCTAssertEqual(lost.counts, [1])
    }

    /// The phone holds a working set. A change to anything else — an audit
    /// line, a staff record — grew the cut book by whatever the shop touched;
    /// a change to a log the phone writes itself still comes in.
    func testAWarmPullFoldsOnlyTheWorkingSetAndWhatThePhoneWrites() async throws {
        try cloud.setBase(shop(orders: 2, finished: 0), rev: 1)
        var (s, _) = try await sync().pull(session)
        let stamp = JSONValue.object(["rev": .number(0), "ts": .string("")])
        try cloud.append(["deltas": .array([
            .object(["collection": .string("auditLog"), "record": .object(["id": .string("A-1"), "rev": .number(1)])]),
            .object(["collection": .string("operators"), "record": .object(["id": .string("OP-1"), "rev": .number(1)])]),
            .object(["collection": .string("wasteLog"), "record": .object(["id": .string("W-1"), "grams": .number(5),
                                                                            "rev": .number(1)])]),
            .object(["collection": .string("printLog"), "record": .object(["id": .string("O-0"), "status": .string("qc"),
                                                                            "rev": .number(2)])]),
        ]), "tombstones": .array([
            .object(["collection": .string("auditLog"), "id": .string("A-0"), "deletedAt": .string("2026-11-01T00:00:00.000Z")]),
        ]), "cursor": stamp])
        (s, _) = try await sync().pull(s)
        let held = try book.read()
        XCTAssertNil(held["auditLog"], "a collection the phone neither carries nor writes was folded in")
        XCTAssertNil(held["operators"])
        if case .array(let waste)? = held["wasteLog"] { XCTAssertEqual(waste.count, 1) } else { XCTFail("the waste log is the phone's own") }
        XCTAssertEqual(try order("O-0")?["status"], .string("qc"))
        if case .array(let stones)? = held["tombstones"] {
            XCTAssertFalse(stones.contains { if case .object(let t) = $0 { return t["collection"] == .string("auditLog") }; return false })
        }
        let waiting = try await pending()
        XCTAssertEqual(waiting, 0)
    }

    /// A scope from before the cut recorded its day and meter snapshot is
    /// replaced by one whole pull — a warm pull never rewrites the scope.
    func testAnOldScopeIsReplacedByOneWholePull() async throws {
        try cloud.setBase(shop(orders: 3, finished: 450), rev: 7)
        var (s, _) = try await sync().pull(session)
        XCTAssertNotNil(book.scope()?.collections["printLog"]?.keptAfter, "the cut says where it was made")
        XCTAssertNotNil(book.scope()?.metersHeld)
        var pulled: CloudSync.Pulled
        (s, pulled) = try await sync().pull(s)
        XCTAssertEqual(pulled, .changes(0), "a current scope pulls warm")

        book.writeScope(BookScope.Taken(collections: ["printLog": .init(whole: false, sent: 203, available: 453)],
                                        omitted: [], takenAt: "2026-10-01T00:00:00.000Z", meters: [:]))
        (s, pulled) = try await sync().pull(s)
        guard case .whole = pulled else { return XCTFail("an old scope pulled warm: \(pulled)") }
        XCTAssertNotNil(book.scope()?.collections["printLog"]?.keptAfter)
    }

    /// An update that keeps more of each model (`CompanionBook.libraryURL`)
    /// takes the whole book once, though no model has changed: a print of
    /// several files already on the phone is priced wrong until then.
    func testALastVersionsLibraryIsReplacedByOneWholePull() async throws {
        var store = shop(orders: 1, finished: 0)
        store["printFiles"] = .array([.object([
            "id": .string("PF-kit"), "rev": .number(1), "name": .string("Kit"), "createdAt": .number(1767323045123),
            "files": .array(["a.stl", "b.stl"].map { .object(["filename": .string($0)]) })])])
        try cloud.setBase(store, rev: 7)
        var (s, _) = try await sync().pull(session)
        let old = dir.appending(path: "library-2.json")
        try FileManager.default.removeItem(at: book.libraryURL)
        try Data(#"[{"id":"PF-kit","rev":1,"name":"Kit"}]"#.utf8).write(to: old)

        var pulled: CloudSync.Pulled
        (s, pulled) = try await sync().pull(s)
        guard case .whole = pulled else { return XCTFail("the last copy pulled warm: \(pulled)") }
        let row = try XCTUnwrap(book.library()?.first)
        XCTAssertEqual(SeveralFiles.count(row), 2)
        XCTAssertFalse(FileManager.default.fileExists(atPath: old.path))
        (_, pulled) = try await sync().pull(s)
        XCTAssertEqual(pulled, .changes(0), "once")
    }

    private func asksForAll(_ r: URLRequest) -> Bool { !(r.url?.query ?? "").contains("since=") }

    /// The whole book did not arrive: the next round asks for it again,
    /// though nothing changed in the shop meanwhile.
    func testAWholePullThatFailedIsAskedForAgainNextRound() async throws {
        try cloud.setBase(shop(orders: 1, finished: 0), rev: 7)
        var (s, _) = try await sync().pull(session)
        try FileManager.default.removeItem(at: book.libraryURL)

        var offline = sync()
        offline.fetch = { _ in throw URLError(.networkConnectionLost) }
        do { _ = try await offline.pull(s); XCTFail("no network") } catch {}
        XCTAssertFalse(book.hasLibrary)
        let pulled: CloudSync.Pulled
        (s, pulled) = try await sync().pull(s)
        guard case .whole = pulled else { return XCTFail("waited for a change: \(pulled)") }
        XCTAssertTrue(book.hasLibrary)
    }

    /// A phone too full for the copy: the shop's changes still come, but the
    /// whole book only an hour later, not on every round.
    func testACopyThatCouldNotBeWrittenWaitsBeforeTheNextWholePull() async throws {
        try cloud.setBase(shop(orders: 1, finished: 0), rev: 7)
        var (s, _) = try await sync().pull(session)
        try FileManager.default.removeItem(at: book.libraryURL)
        CompanionBook.libraryWriteFailureForTesting = CocoaError(.fileWriteOutOfSpace)
        defer { CompanionBook.libraryWriteFailureForTesting = nil }
        let start = Date()
        var pulled: CloudSync.Pulled
        (s, pulled) = try await sync().pull(s, now: start)
        guard case .whole = pulled else { return XCTFail("\(pulled)") }
        XCTAssertFalse(book.hasLibrary)
        CompanionBook.libraryWriteFailureForTesting = nil

        cloud.requests = []
        try cloud.append(["deltas": .array([.object(["collection": .string("printLog"), "record": .object([
            "id": .string("O-NEW"), "rev": .number(1), "status": .string("pending"), "date": .string("2026-12-23")])])]),
                          "tombstones": .array([])])
        (s, pulled) = try await sync().pull(s, now: start.addingTimeInterval(60))
        XCTAssertEqual(pulled, .changes(1), "changes still come")
        XCTAssertFalse(cloud.requests.contains(where: asksForAll))

        (s, pulled) = try await sync().pull(s, now: start.addingTimeInterval(CompanionBook.libraryRetryAfter + 1))
        guard case .whole = pulled else { return XCTFail("never asked again: \(pulled)") }
        XCTAssertTrue(book.hasLibrary)
        XCTAssertFalse(book.libraryWaits(at: start.addingTimeInterval(61)), "written, so nothing waits")
    }

    /// A write cut short, not a full disk: asked for again at the next round.
    func testACopyWhoseWriteWasCutShortDoesNotWait() async throws {
        try cloud.setBase(shop(orders: 1, finished: 0), rev: 7)
        var (s, _) = try await sync().pull(session)
        try FileManager.default.removeItem(at: book.libraryURL)
        CompanionBook.libraryWriteFailureForTesting = CancellationError()
        defer { CompanionBook.libraryWriteFailureForTesting = nil }
        let start = Date()
        (s, _) = try await sync().pull(s, now: start)
        XCTAssertFalse(book.hasLibrary)
        XCTAssertFalse(book.libraryWaits(at: start.addingTimeInterval(1)))
        CompanionBook.libraryWriteFailureForTesting = nil
        let pulled: CloudSync.Pulled
        (s, pulled) = try await sync().pull(s, now: start.addingTimeInterval(1))
        guard case .whole = pulled else { return XCTFail("waited: \(pulled)") }
        XCTAssertTrue(book.hasLibrary)
    }

    func testAFullDiskIsKnownFromTheErrorUnderneathToo() {
        XCTAssertTrue(CompanionBook.isDiskFull(CocoaError(.fileWriteOutOfSpace)))
        XCTAssertTrue(CompanionBook.isDiskFull(NSError(domain: NSCocoaErrorDomain, code: NSFileWriteUnknownError,
                                                       userInfo: [NSUnderlyingErrorKey: POSIXError(.ENOSPC)])))
        XCTAssertFalse(CompanionBook.isDiskFull(CocoaError(.fileWriteNoPermission)))
    }

    func testAnEditGoesUpAsOneAppendedChange() async throws {
        try cloud.setBase(shop(orders: 2, finished: 0), rev: 1)
        var (s, _) = try await sync().pull(session)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "post", engine: engine)

        let pushed: CloudSync.Pushed
        (s, pushed) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(pushed, .sent(count: 1, rev: 2))
        XCTAssertEqual(s.seenRev, 2)
        XCTAssertEqual(cloud.chain.count, 1)
        let waiting = try await pending()
        XCTAssertEqual(waiting, 0)
        XCTAssertFalse(cloud.requests.contains { $0.httpMethod == "PUT" }, "never a whole store")

        // And another device reads it: decrypt what arrived.
        let arrived = try SyncCrypto.store(cloud.chain[0].blob, dek: cloud.dek)
        guard case .array(let deltas)? = arrived["deltas"], case .object(let d)? = deltas.first,
              case .object(let rec)? = d["record"] else { return XCTFail("\(arrived)") }
        XCTAssertEqual(rec["status"], .string("post"))
    }

    /// The cloud chain carries `baseRev` on each delta too, as the Mac's own
    /// route does: the rev the edit started from (`DeltaBaseRevTests`).
    func testTheCloudDeltaSaysTheRevTheEditStartedFrom() async throws {
        try cloud.setBase(shop(orders: 2, finished: 0), rev: 1)
        var (s, _) = try await sync().pull(session)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "post", engine: engine)
        (s, _) = try await sync().push(s, holdsAGrant: true)
        let arrived = try SyncCrypto.store(cloud.chain[0].blob, dek: cloud.dek)
        guard case .array(let deltas)? = arrived["deltas"], case .object(let d)? = deltas.first,
              case .object(let rec)? = d["record"] else { return XCTFail("\(arrived)") }
        XCTAssertEqual(d["baseRev"], .number(1))
        XCTAssertNil(rec["baseRev"], "on the delta, not in the record")
        XCTAssertEqual(try book.baseRevs(), [:], "taken upstream, so nothing is left noted")
    }

    /// Two different `baseRev`s, never mixed: the record's rides INSIDE the
    /// sealed blob, and the HTTP body's is the chain head the cloud checks for
    /// its 409. A record baseRev leaking into the body would give false 409s,
    /// or an append onto the wrong head.
    func testTheRecordBaseRevIsSealedAndTheBodyBaseRevIsTheChainHead() async throws {
        try cloud.setBase(shop(orders: 2, finished: 0), rev: 9)   // records are at rev 1
        var (s, _) = try await sync().pull(session)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "post", engine: engine)
        let pushed: CloudSync.Pushed
        (s, pushed) = try await sync().push(s, holdsAGrant: true)
        guard case .sent = pushed else { return XCTFail("\(pushed)") }

        let post = try XCTUnwrap(cloud.requests.last { $0.httpMethod == "POST" })
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: post.httpBody ?? Data()) as? [String: Any])
        XCTAssertEqual(Set(body.keys), ["ciphertext", "baseRev"], "nothing of the outbox outside the seal")
        XCTAssertEqual(body["baseRev"] as? Int, 9, "the chain head, not the record's 1")

        let arrived = try SyncCrypto.store(cloud.chain[0].blob, dek: cloud.dek)
        guard case .array(let deltas)? = arrived["deltas"], case .object(let d)? = deltas.first else {
            return XCTFail("\(arrived)")
        }
        XCTAssertEqual(d["baseRev"], .number(1), "the record's own, sealed")
    }

    func testAFullChainLeavesTheEditsHereAndNeverUploadsTheSlice() async throws {
        try cloud.setBase(shop(orders: 2, finished: 0), rev: 1)
        var (s, _) = try await sync().pull(session)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "post", engine: engine)
        cloud.chainFull = true

        let pushed: CloudSync.Pushed
        (s, pushed) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(pushed, .needsTheMac)
        let waiting = try await pending()
        XCTAssertEqual(waiting, 1, "kept, not dropped")
        XCTAssertFalse(cloud.requests.contains { $0.httpMethod == "PUT" },
                       "a PUT from a phone would replace the shop with the phone's slice")
    }

    /// More than the cloud takes as one change comes back as a full chain (409
    /// `compact`) or as a 413. A computer's sync makes neither smaller, so it
    /// is not said as "open Khayt on a computer"; the edit stays, unsent.
    func testMoreThanTheCloudTakesAtOnceIsToldFromAFullChain() async throws {
        try cloud.setBase(shop(orders: 2, finished: 0), rev: 1)
        var (s, _) = try await sync().pull(session)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "post", engine: engine)
        var small = sync()
        small.oneChangeLimit = 10
        cloud.chainFull = true
        var pushed: CloudSync.Pushed
        (s, pushed) = try await small.push(s, holdsAGrant: true)
        XCTAssertEqual(pushed, .tooLarge)
        cloud.chainFull = false
        cloud.bodyTooLarge = true
        (s, pushed) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(pushed, .tooLarge)
        let waiting = try await pending()
        XCTAssertEqual(waiting, 1, "kept, not dropped")
        XCTAssertFalse(cloud.requests.contains { $0.httpMethod == "PUT" })
    }

    /// A payment recorded while the send is on the wire was counted as sent
    /// with it, and never left the phone.
    func testAnEditMadeDuringTheSendStaysPending() async throws {
        try cloud.setBase(shop(orders: 2, finished: 0), rev: 1)
        var (s, _) = try await sync().pull(session)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "post", engine: engine)

        var during = sync()
        let fake = cloud!, book = book!, engine = engine!
        during.fetch = { request in
            if request.httpMethod == "POST" {
                try await BookWriter(book: book).setOrderStatus(orderId: "O-1", to: "qc", engine: engine)
            }
            return try fake.answer(request)
        }
        let pushed: CloudSync.Pushed
        (s, pushed) = try await during.push(s, holdsAGrant: true)
        XCTAssertEqual(pushed, .sent(count: 1, rev: 2))
        XCTAssertEqual(try order("O-1")?["status"], .string("qc"))
        let waiting = try await pending()
        XCTAssertEqual(waiting, 1, "the edit made during the send was marked as sent")
    }

    func testARaceIsPulledAgainAndRetried() async throws {
        try cloud.setBase(shop(orders: 2, finished: 0), rev: 1)
        let (s, _) = try await sync().pull(session)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "post", engine: engine)
        // Somebody else writes after this phone's pull, before its send.
        try cloud.append(["deltas": .array([.object(["collection": .string("printLog"), "record": .object([
            "id": .string("O-1"), "status": .string("qc"), "rev": .number(2)])])]),
            "tombstones": .array([]), "cursor": .object(["rev": .number(0), "ts": .string("")])])

        let (after, pushed) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(pushed, .sent(count: 1, rev: 3))
        XCTAssertEqual(after.seenRev, 3)
        XCTAssertEqual(try order("O-1")?["status"], .string("qc"), "the other device's change came down too")
    }

    func testAViewerNeverSends() async throws {
        try cloud.setBase(shop(orders: 1, finished: 0), rev: 1)
        var viewer = session!
        viewer.role = "viewer"
        let (_, pushed) = try await sync().push(viewer, holdsAGrant: true)
        XCTAssertEqual(pushed, .readOnly)
        XCTAssertTrue(cloud.requests.isEmpty)
    }

    // MARK: - Live printers

    /// The snapshot opens with the shop's DEK in the store's own envelope, and
    /// its age is the SERVER's `receivedAt`.
    func testLivePrintersOpenWithTheShopsKey() async throws {
        let plain: [String: JSONValue] = [
            "v": .number(1), "at": .string("2026-09-25T10:15:02Z"),
            "printers": .array([.object(["id": .string("m1"), "name": .string("X1C"),
                                         "hasPrinterApi": .bool(true), "state": .string("Printing"),
                                         "progress": .number(42), "lastUpdated": .number(1790331302000)])]),
        ]
        let blob = try SyncCrypto.seal(plain, dek: session.dek)
        let body = try JSONEncoder().encode(["at": "2026-09-25T10:15:02Z", "receivedAt": "2026-09-25T10:15:03Z"])
        var object = try JSONSerialization.jsonObject(with: body) as! [String: Any]
        object["ciphertext"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(blob))
        let reply = try JSONSerialization.data(withJSONObject: object)

        var s = CloudSync(book: book, engine: engine)
        s.fetch = { request in
            XCTAssertTrue(request.url!.path.hasSuffix("/live/printers"))
            return (reply, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let fetched = try await s.livePrinters(session)
        let snap = try XCTUnwrap(fetched)
        XCTAssertEqual(snap.source, .cloud)
        XCTAssertEqual(snap.printers.first?.progress, 42)
        XCTAssertEqual(snap.reportedAt, ISO8601DateFormatter().date(from: "2026-09-25T10:15:03Z"))
    }

    /// Never published is a 404, and the phone says "not published" rather
    /// than showing a shop with no printers.
    func testLivePrintersNeverPublishedIsNil() async throws {
        var s = CloudSync(book: book, engine: engine)
        s.fetch = { request in
            (Data(#"{"error":"No printer status published"}"#.utf8),
             HTTPURLResponse(url: request.url!, statusCode: 404, httpVersion: nil, headerFields: nil)!)
        }
        let snap = try await s.livePrinters(session)
        XCTAssertNil(snap)
    }
}

/// A cloud failure is said with its reason, not as "error 4".
final class CloudErrorWordingTests: XCTestCase {
    func testACloudFailureSaysItsStatusCode() {
        let said = KhaytAPIClient.say(CloudReader.Failure.http(409, "compact"))
        XCTAssertTrue(said.contains("409"), said)
        XCTAssertFalse(said.contains("error 4"), said)
    }
}

/// A `print-finished` event from the Mac, as it arrives on the stream or in a
/// push: sealed with the shop's key.
final class ShopEventTests: XCTestCase {
    func testAPrintFinishedEventOpensWithTheShopsKeyAndOtherKindsAreIgnored() throws {
        var key = Data(count: 32)
        _ = key.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        let payload: [String: JSONValue] = [
            "v": .number(1), "kind": .string("print-finished"), "at": .string("2026-09-26T10:00:00Z"),
            "machineId": .string("M1"), "machineName": .string("X1C"), "orderId": .string("INV-1"),
            "outcome": .string("finished"), "photo": .bool(false), "advancedTo": .null,
        ]
        let sealed = try JSONEncoder().encode(SyncCrypto.seal(payload, dek: key))
        let event = PrintAlertCenter.open(kind: "print-finished", ciphertext: sealed, dek: key)
        XCTAssertEqual(event?.orderId, "INV-1")
        XCTAssertEqual(event?.outcome, .finished)
        XCTAssertNil(PrintAlertCenter.open(kind: "intake", ciphertext: sealed, dek: key), "a kind not yet read is ignored")
        var other = Data(count: 32); other[0] = 1
        XCTAssertNil(PrintAlertCenter.open(kind: "print-finished", ciphertext: sealed, dek: other))
    }
}

/// `GET /events`: sealed details when the Mac raised it, `null` when the cloud did.
final class ShopEventsFetchTests: XCTestCase {
    @MainActor
    func testEventsParseWithAndWithoutSealedDetails() async throws {
        let session = CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok",
                                   dek: Data(count: 32), role: "owner", seenRev: nil)
        // The server's real reply: `id` is an INTEGER (khayt-cloud's events
        // table). A phone that read only string ids dropped every event.
        let body = #"{"events":[{"id":7,"kind":"intake","at":"2026-09-26T10:00:00Z","ciphertext":null},{"id":8,"kind":"print-finished","at":"2026-09-26T10:05:00Z","ciphertext":{"v":1,"iv":"a","ct":"b","tag":"c"}}]}"#
        let events = try await CloudSync.events(session, since: "2026-09-25T10:00:00Z") { request in
            XCTAssertTrue(request.url!.absoluteString.contains("/events?since="))
            return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        XCTAssertEqual(events.map(\.kind), ["intake", "print-finished"])
        XCTAssertEqual(events.map(\.id), ["7", "8"], "an integer id is kept as its digits")
        XCTAssertEqual(events.count, 2)
        XCTAssertNil(events.first?.ciphertext)
        XCTAssertNotNil(events.last?.ciphertext)
    }

    /// A string id still reads, and one that is neither a string nor a whole
    /// number is the only row set aside.
    @MainActor
    func testEventIdsAsStringsOrIntegers() async throws {
        let session = CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok",
                                   dek: Data(count: 32), role: "owner", seenRev: nil)
        let body = #"{"events":[{"id":"evt-9","kind":"intake","at":"2026-09-26T10:00:00Z","ciphertext":null},{"id":9007199254740991,"kind":"intake","at":"2026-09-26T10:01:00Z","ciphertext":null},{"id":1.5,"kind":"intake","at":"2026-09-26T10:02:00Z","ciphertext":null},{"id":true,"kind":"intake","at":"2026-09-26T10:03:00Z","ciphertext":null}]}"#
        let events = try await CloudSync.events(session, since: "2026-09-25T10:00:00Z") { request in
            (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        XCTAssertEqual(events.map(\.id), ["evt-9", "9007199254740991"])
    }
}
