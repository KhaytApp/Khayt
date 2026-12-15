import XCTest
import KhaytCore
@testable import KhaytCompanion

/// H3 step A: a move that takes stock is the Mac's while it answers. Two
/// phones each completing against the same spool and sending its new weight
/// as a delta is how a shop's filament came off twice. With the Mac reachable
/// the phone sends `PATCH /api/orders/:id {status}` with an Idempotency-Key
/// and takes the Mac's book as its baseline; offline it writes the move into
/// its book as before.
@MainActor
final class StepAMoveTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "stepA-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        StepMac.reset()
        try book.replace(with: shop(status: "printing", spool: 640), scope: nil)
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        try? FileManager.default.removeItem(at: dir)
    }

    private func shop(status: String, spool: Double, deducted: Bool = false) -> [String: JSONValue] {
        var job: [String: JSONValue] = [
            "id": .string("J-1"), "status": .string(status), "project": .string("Bracket"),
            "date": .string("2026-12-01"), "rev": .number(3),
            "parts": .array([.object(["filamentId": .string("S-1"), "printWeight": .number(40), "qty": .number(1)])]),
        ]
        if deducted { job["materialDeducted"] = .bool(true) }
        return [
            "settings": .object(["autoDeduct": .bool(true), "currency": .string("SAR")]),
            "printLog": .array([.object(job)]),
            "inventory": .array([.object(["id": .string("S-1"), "material": .string("PLA"), "weight": .number(spool),
                                          "spoolWeight": .number(1000), "rev": .number(1)])]),
            "consumables": .array([]),
            "machines": .array([]),
        ]
    }

    private struct Pull: Encodable {
        let whole: Bool
        let scope: BookScope.Taken
        let store: [String: JSONValue]
    }

    /// The Mac's book after it made the move: the job done, the spool its figure.
    private func macHolds(_ store: [String: JSONValue]) throws {
        let taken = BookScope.take(from: store)
        StepMac.store = try JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))
    }

    private func client(role: String? = nil, sample: Bool = false) -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        s.host = StepMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = sample
        s.pairedByCode = role != nil; s.deviceRole = role
        let api = KhaytAPIClient(settings: s, protocols: [StepMac.self], book: book)
        api.setCloudForTesting(nil)
        return api
    }

    private func row(_ collection: String, _ id: String) throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()[collection] else { return [:] }
        for case .object(let o) in rows where o["id"] == .string(id) { return o }
        return [:]
    }

    func testACompletionThatTakesFilamentIsTheMacsPatch() async throws {
        try macHolds(shop(status: "completed", spool: 600, deducted: true))
        let api = client()
        let notes = try await api.updateOrderStatus(orderId: "J-1", status: "completed")
        XCTAssertEqual(StepMac.asked.filter { $0 == "PATCH /api/orders/J-1" }.count, 1)
        XCTAssertNotNil(StepMac.keys["PATCH /api/orders/J-1"] ?? nil, "sent without an Idempotency-Key")
        XCTAssertFalse(StepMac.asked.contains("POST /api/store/deltas"), "the spool's new weight went as a delta")
        XCTAssertTrue(StepMac.asked.contains("GET /api/store"), "the Mac's result is the baseline")
        XCTAssertEqual(try row("inventory", "S-1")["weight"], .number(600), "the Mac's one figure")
        XCTAssertEqual(try row("printLog", "J-1")["status"], .string("completed"))
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertFalse(notes.isEmpty, "the filament taken is still said")
    }

    func testAMoveThatTakesNothingStaysInTheBook() async throws {
        StepMac.deltaReply = #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#
        let api = client()
        _ = try await api.updateOrderStatus(orderId: "J-1", status: "post")
        XCTAssertFalse(StepMac.asked.contains("PATCH /api/orders/J-1"))
        XCTAssertTrue(StepMac.asked.contains("POST /api/store/deltas"))
        XCTAssertEqual(try row("printLog", "J-1")["status"], .string("post"))
    }

    func testWithTheMacAwayTheMoveIsWrittenHereAsBefore() async throws {
        StepMac.unreachable = true
        let api = client()
        _ = try await api.updateOrderStatus(orderId: "J-1", status: "completed")
        XCTAssertEqual(try row("printLog", "J-1")["status"], .string("completed"))
        XCTAssertEqual(try row("inventory", "S-1")["weight"], .number(600), "taken off here, to be sent later")
        XCTAssertEqual(api.pendingCount, 2)
    }

    /// The PATCH went out and no answer came back: the Mac is asked, and the
    /// move is NEVER also written here — that would be the double deduction.
    func testALostAnswerIsAskedAndNeverWrittenTwice() async throws {
        StepMac.patchFails = .timedOut
        StepMac.log = #"[{"id":"J-1","status":"completed"}]"#
        try macHolds(shop(status: "completed", spool: 600, deducted: true))
        let api = client()
        _ = try await api.updateOrderStatus(orderId: "J-1", status: "completed")
        XCTAssertFalse(StepMac.asked.contains("POST /api/store/deltas"))
        XCTAssertEqual(try row("inventory", "S-1")["weight"], .number(600))
        XCTAssertEqual(api.pendingCount, 0)
    }

    func testALostAnswerTheMacDidNotMakeSaysSo() async throws {
        StepMac.patchFails = .timedOut
        StepMac.queue = #"[{"id":"J-1","status":"printing"}]"#
        let api = client()
        do {
            _ = try await api.updateOrderStatus(orderId: "J-1", status: "completed")
            XCTFail("not moved, said as moved")
        } catch {
            XCTAssertEqual(error as? MoveUnconfirmed, .notMoved)
        }
        XCTAssertEqual(try row("printLog", "J-1")["status"], .string("printing"), "nothing written here")
        XCTAssertEqual(try row("inventory", "S-1")["weight"], .number(640))
    }

    /// The same move again within minutes (a second tap, Siri after the
    /// screen): the job is already there, so nothing is taken twice and the
    /// Mac is asked once.
    func testARepeatSoonAfterTakesNothingTwice() async throws {
        try macHolds(shop(status: "completed", spool: 600, deducted: true))
        StepMac.deltaReply = #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#
        let api = client()
        _ = try await api.updateOrderStatus(orderId: "J-1", status: "completed")
        _ = try await api.updateOrderStatus(orderId: "J-1", status: "completed")
        XCTAssertEqual(StepMac.asked.filter { $0 == "PATCH /api/orders/J-1" }.count, 1)
        XCTAssertEqual(try row("inventory", "S-1")["weight"], .number(600))
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// The Mac answered the short question, took the PATCH, and then nothing
    /// answered: it may have moved, so nothing is written here.
    func testALostAnswerNoOneCanConfirmIsUnknownAndWritesNothing() async throws {
        StepMac.patchFails = .timedOut
        let api = client()
        do {
            _ = try await api.updateOrderStatus(orderId: "J-1", status: "completed")
            XCTFail("unknown said as moved")
        } catch {
            XCTAssertEqual(error as? MoveUnconfirmed, .unknown)
        }
        XCTAssertEqual(try row("inventory", "S-1")["weight"], .number(640))
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// #2940 read: a request that went out and was cancelled, or failed after
    /// connecting, may have landed: asked, never written here too.
    func testACancelledRequestIsAskedNotWrittenHere() async throws {
        StepMac.patchFails = .cancelled
        StepMac.log = #"[{"id":"J-1","status":"completed"}]"#
        try macHolds(shop(status: "completed", spool: 600, deducted: true))
        let api = client()
        _ = try await api.updateOrderStatus(orderId: "J-1", status: "completed")
        XCTAssertTrue(StepMac.asked.contains("GET /api/queue"), "not asked whether it moved")
        XCTAssertFalse(StepMac.asked.contains("POST /api/store/deltas"))
        XCTAssertEqual(try row("inventory", "S-1")["weight"], .number(600))
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// #2940 read: edits waiting that cannot be delivered — here the spool's
    /// own — mean the Mac would move a job on an older shelf: the move is
    /// written here as today, and the PATCH never goes.
    func testAnEditThatCouldNotBeSentKeepsTheMoveHere() async throws {
        try book.updateRecord(.test, collection: "inventory", id: "S-1") { $0["notes"] = .string("opened") }
        StepMac.deltaStatus = 500
        StepMac.deltaReply = #"{"error":"busy"}"#
        let api = client()
        _ = try await api.updateOrderStatus(orderId: "J-1", status: "completed")
        XCTAssertFalse(StepMac.asked.contains("PATCH /api/orders/J-1"), "moved on the Mac over an edit it never got")
        XCTAssertEqual(try row("printLog", "J-1")["status"], .string("completed"))
        XCTAssertEqual(try row("inventory", "S-1")["weight"], .number(600))
    }

    /// #2940 second read: an edit to something ELSE that the Mac would not
    /// take (a refusal, a busy Mac) does not stop this move going to the Mac:
    /// only this job, its spools and consumables still waiting do.
    func testAnUnrelatedEditLeftWaitingDoesNotStopTheMove() async throws {
        try book.appendRecord(.test, collection: "clients", record: ["id": .string("C-1"), "name": .string("Sara")])
        StepMac.deltaStatus = 500
        StepMac.deltaReply = #"{"error":"busy"}"#
        try macHolds(shop(status: "completed", spool: 600, deducted: true))
        let api = client()
        _ = try await api.updateOrderStatus(orderId: "J-1", status: "completed")
        XCTAssertTrue(StepMac.asked.contains("PATCH /api/orders/J-1"))
        XCTAssertEqual(try row("inventory", "S-1")["weight"], .number(600), "the Mac's figure")
    }

    /// #2940 second read (HIGH): off-site, or the Mac asleep, a request only
    /// times out. The short question first finds that out in seconds, and the
    /// move is written here as before — made, and sent later.
    func testOffSiteTheMoveIsWrittenHereNotLeftUnknown() async throws {
        StepMac.statusDown = true
        let api = client()
        _ = try await api.updateOrderStatus(orderId: "J-1", status: "completed")
        // #2940 follow-up: found out by the short question, and only by it —
        // nothing sent ahead of the move, no book pulled, no PATCH tried and
        // left to time out. The one send after is the ordinary one that
        // follows any edit made here (`deliverPending`), with the move in it.
        XCTAssertEqual(StepMac.asked, ["GET /api/status", "POST /api/store/deltas"],
                       "more than the short question was asked before the move was written here")
        XCTAssertFalse(StepMac.asked.contains("PATCH /api/orders/J-1"))
        XCTAssertEqual(try row("printLog", "J-1")["status"], .string("completed"))
        XCTAssertEqual(try row("inventory", "S-1")["weight"], .number(600))
        XCTAssertGreaterThan(api.pendingCount, 0, "to be sent later")
    }

    /// #2940 second read: the Mac already has the job there (another phone):
    /// no PATCH, the Mac's book, and it is said as already moved — not as
    /// filament this phone took.
    func testAJobAlreadyMovedOnTheMacIsSaidSo() async throws {
        StepMac.answersBeforePatch = true
        StepMac.log = #"[{"id":"J-1","status":"completed"}]"#
        try macHolds(shop(status: "completed", spool: 600, deducted: true))
        let api = client()
        let said = try await api.updateOrderStatus(orderId: "J-1", status: "completed")
        XCTAssertFalse(StepMac.asked.contains("PATCH /api/orders/J-1"))
        XCTAssertEqual(said, [L10n.tr("move.already_on_mac")])
        XCTAssertEqual(try row("inventory", "S-1")["weight"], .number(600))
        XCTAssertEqual(api.pendingCount, 0)
    }

    func testTheJobOrItsSpoolStillPendingKeepsTheMoveHere() throws {
        let outbox = KhaytEngine.Outbox(
            deltas: [.object(["collection": .string("inventory"), "record": .object(["id": .string("S-1")])])],
            tombstones: [.object(["collection": .string("printLog"), "id": .string("J-9")])],
            cursor: .null, settingsDiffer: false)
        let keys = KhaytAPIClient.keys(of: outbox)
        XCTAssertEqual(keys, ["inventory/S-1", "printLog/J-9"])
        XCTAssertFalse(keys.isDisjoint(with: ["printLog/J-1", "inventory/S-1"]))
    }

    /// After the short question answered: a timeout now may have landed.
    func testOnlyANoConnectionIsNeverSent() {
        for code: URLError.Code in [.cannotConnectToHost, .cannotFindHost, .notConnectedToInternet, .dnsLookupFailed] {
            XCTAssertTrue(KhaytAPIClient.neverSent(KhaytAPIError.transport(URLError(code))), "\(code)")
        }
        for code: URLError.Code in [.timedOut, .networkConnectionLost, .cancelled, .secureConnectionFailed,
                                    .badServerResponse] {
            XCTAssertFalse(KhaytAPIClient.neverSent(KhaytAPIError.transport(URLError(code))), "\(code)")
        }
    }

    /// A manager's phone writes no book: its move was the Mac's PATCH
    /// already, and still is; the book waits for the Mac's copy.
    func testAManagersMoveIsThePatchAsBefore() async throws {
        let api = client(role: "manager")
        _ = try await api.updateOrderStatus(orderId: "J-1", status: "completed")
        XCTAssertTrue(StepMac.asked.contains("PATCH /api/orders/J-1"))
        XCTAssertEqual(try row("printLog", "J-1")["status"], .string("printing"))
        XCTAssertEqual(try row("inventory", "S-1")["weight"], .number(640))
    }

    /// The sample shop has no Mac: the move is written into its book.
    func testTheSampleShopNeverAsksAMac() async throws {
        let api = client(sample: true)
        _ = try await api.updateOrderStatus(orderId: "J-1", status: "completed")
        XCTAssertFalse(StepMac.asked.contains("PATCH /api/orders/J-1"))
        XCTAssertEqual(try row("printLog", "J-1")["status"], .string("completed"))
        XCTAssertEqual(try row("inventory", "S-1")["weight"], .number(600))
    }

    func testTheMacsRefusalIsSaidAndNothingIsWritten() async throws {
        StepMac.patchStatus = 409
        StepMac.patchBody = #"{"error":"Paused","code":"production_paused"}"#
        let api = client()
        do {
            _ = try await api.updateOrderStatus(orderId: "J-1", status: "completed")
            XCTFail("a refused move read as made")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("move.refused.production_paused"))
        }
        XCTAssertEqual(try row("inventory", "S-1")["weight"], .number(640))
        XCTAssertEqual(api.pendingCount, 0)
    }
}

final class StepMac: URLProtocol, @unchecked Sendable {
    static let host = "khayt-stepa.invalid"
    nonisolated(unsafe) static var asked: [String] = []
    nonisolated(unsafe) static var keys: [String: String?] = [:]
    nonisolated(unsafe) static var store: Data?
    nonisolated(unsafe) static var queue: String?
    nonisolated(unsafe) static var log: String?
    nonisolated(unsafe) static var deltaReply = #"{"applied":0,"skipped":0,"removed":0,"dropped":0}"#
    nonisolated(unsafe) static var patchStatus = 200
    nonisolated(unsafe) static var patchBody = #"{"ok":true}"#
    nonisolated(unsafe) static var patchFails: URLError.Code?
    nonisolated(unsafe) static var deltaStatus = 200
    nonisolated(unsafe) static var unreachable = false
    /// Every request times out: a phone off-site, or a Mac asleep.
    nonisolated(unsafe) static var statusDown = false
    /// The queue and log answer before the PATCH too (a job already moved).
    nonisolated(unsafe) static var answersBeforePatch = false

    static func reset() {
        asked = []; keys = [:]; store = nil; queue = nil; log = nil
        deltaReply = #"{"applied":0,"skipped":0,"removed":0,"dropped":0}"#
        patchStatus = 200; patchBody = #"{"ok":true}"#; patchFails = nil; deltaStatus = 200; unreachable = false
        statusDown = false; answersBeforePatch = false
    }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == host }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let path = request.url?.path ?? "", method = request.httpMethod ?? "GET"
        let name = "\(method) \(path)"
        Self.asked.append(name)
        if Self.unreachable { return fail(.cannotConnectToHost) }
        if Self.statusDown { return fail(.timedOut) }
        var status = 404, body = #"{"error":"Not found"}"#
        let patched = Self.answersBeforePatch || Self.asked.contains("PATCH /api/orders/J-1")
        switch (method, path) {
        case ("GET", "/api/status"):
            status = 200; body = #"{"ok":true}"#
        case ("PATCH", "/api/orders/J-1"):
            Self.keys[name] = request.value(forHTTPHeaderField: "Idempotency-Key")
            if let code = Self.patchFails { return fail(code) }
            status = Self.patchStatus; body = Self.patchBody
        case ("GET", "/api/store"):
            if let s = Self.store { status = 200; body = String(decoding: s, as: UTF8.self) }
        case ("POST", "/api/store/deltas"): status = Self.deltaStatus; body = Self.deltaReply
        case ("GET", "/api/queue"): if patched, let q = Self.queue { status = 200; body = q }
        case ("GET", "/api/orders"): if patched, let l = Self.log { status = 200; body = l }
        default: break
        }
        if patched, (method, path) == ("GET", "/api/queue"), Self.queue == nil, Self.log != nil { status = 200; body = "[]" }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    private func fail(_ code: URLError.Code) {
        client?.urlProtocol(self, didFailWithError: URLError(code))
    }
}
