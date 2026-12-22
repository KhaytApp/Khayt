import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A void or credit note is done WITH the Mac (review Dec 2, #2854): the
/// job is read from the Mac, the change sent at once, and only the Mac
/// taking all of it counts. Otherwise the phone puts the job back, so a note
/// whose paper was never offered cannot land later over the Mac's copy.
@MainActor
final class ReversalWithTheMacTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "reversal-mac-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        ReversalMac.reset()
        for key in [KhaytAPIClient.notKeptKey, KhaytAPIClient.notKeptNamesKey, KhaytAPIClient.notKeptNamesShopKey] { UserDefaults.standard.removeObject(forKey: key) }
        ReversalMac.store = Self.shop()
        try book.replace(with: Self.shop(), scope: nil)
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings { (s.host, s.port, s.pin, s.isPaired, s.isSampleShop) = saved }
        ReversalMac.reset()
        for key in [KhaytAPIClient.notKeptKey, KhaytAPIClient.notKeptNamesKey, KhaytAPIClient.notKeptNamesShopKey] { UserDefaults.standard.removeObject(forKey: key) }
        try? FileManager.default.removeItem(at: dir)
    }

    private func client() -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop)
        s.host = ReversalMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        return KhaytAPIClient(settings: s, protocols: [ReversalMac.self], book: book)
    }

    private static func shop() -> [String: JSONValue] {
        [
            "settings": .object(["shopName": .string("Ward"), "currency": .string("USD")]),
            "printLog": .array([.object([
                "id": .string("J-1"), "status": .string("completed"), "project": .string("Drone arm set"),
                "client": .string("Acme Robotics"), "date": .string("2026-11-28"), "price": .number(180),
                "rev": .number(1), "material": .string("PETG"), "weight": .number(212),
            ])]),
            "wasteLog": .array([]),
        ]
    }

    private func credits() throws -> [JSONValue] {
        guard case .array(let rows)? = try book.read()["printLog"], case .object(let job)? = rows.first,
              case .array(let notes)? = job["creditNotes"] else { return [] }
        return notes
    }

    func testAJobTheMacSkippedIsNotTakenAndIsPutBack() async throws {
        // The Mac edited the job after the pull: its copy is newer, so it
        // skips the phone's (lib/sync.js applyDeltas), saying skipped, not dropped.
        ReversalMac.deltaReply = #"{"applied":0,"skipped":1,"removed":0,"dropped":0}"#
        let api = client()
        L10n.setLanguage(.en)
        defer { L10n.setLanguage(.system) }
        do {
            _ = try await api.issueCreditNote(orderId: "J-1", amount: 40, reason: "", seenRoom: 180)
            XCTFail("a job the Mac skipped read as taken")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("reversal.mac_refused"))
        }
        XCTAssertEqual(try credits(), [], "the note is taken back on the phone")
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 0, "nothing left to land later")
        XCTAssertEqual(ReversalMac.posts, 1)
        XCTAssertNil(api.macRefused, "no banner for a change that was undone")
    }

    func testANoteTheMacTookIsKept() async throws {
        ReversalMac.deltaReply = #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#
        let api = client()
        let id = try await api.issueCreditNote(orderId: "J-1", amount: 40, reason: "", seenRoom: 180)
        XCTAssertNotNil(id)
        XCTAssertEqual(try credits().count, 1)
        XCTAssertEqual(api.pendingCount, 0)
        // The signed "store-seal" question (`learnStoreSeal`) may go before it: a read that changes nothing.
        XCTAssertEqual(ReversalMac.asked.first { $0 != "GET /api/devices/self" }, "GET /api/store",
                       "the Mac's copy is read first")
    }

    func testNothingElseSendsOrPullsWhileTheBookIsHeld() async throws {
        let api = client()
        try book.appendRecord(.test, collection: "wasteLog", record: ["id": .string("W-9"), "date": .string("2026-12-01")])
        _ = try await api.holdingTheBook { _ in
            let sent = try await api.sendPendingChanges()
            XCTAssertNil(sent, "a background send passes while the book is held")
            do {
                _ = try await api.pullBook(into: book)
                XCTFail("a background pull ran while the book was held")
            } catch {}
            let round = await api.syncThroughCloud()
            XCTAssertNil(round)
        }
        XCTAssertEqual(ReversalMac.asked, [], "nothing reached the Mac")
        XCTAssertTrue(api.mayUseBook(nil), "the hold is let go")
    }

    /// A hold waiting for traffic stops at once when its task is cancelled,
    /// rather than spinning on the main actor until its wait runs out.
    func testAHoldWaitingIsCancelledNotSpun() async throws {
        let api = client()
        try book.appendRecord(.test, collection: "wasteLog", record: ["id": .string("W-9"), "date": .string("2026-12-01")])
        ReversalMac.hangPosts = true
        // A background send under way that does not finish.
        let send = Task { @MainActor in try await api.sendPendingChanges() }
        let clock = ContinuousClock(), deadline = clock.now.advanced(by: .seconds(5))
        while api.bookTraffic == 0, clock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(api.bookTraffic, 1, "the send is under way")
        let waiting = Task { @MainActor in try await api.holdingTheBook(wait: .seconds(20)) { _ in 1 } }
        try await Task.sleep(for: .milliseconds(100))
        let started = clock.now
        waiting.cancel()
        let got = try await waiting.value
        XCTAssertNil(got, "cancelled is not done")
        XCTAssertLessThan(clock.now - started, .seconds(2))
        XCTAssertTrue(api.mayUseBook(nil), "the hold is let go")
        send.cancel()
        _ = try? await send.value
    }

    /// The Mac's copy of J-1 with `extra` on it, newer than the phone's.
    private static func macJob(_ extra: [String: JSONValue]) -> [String: JSONValue] {
        var store = shop()
        guard case .array(var rows)? = store["printLog"], case .object(var job)? = rows.first else { return store }
        job["rev"] = .number(5)
        for (k, v) in extra { job[k] = v }
        rows[0] = .object(job)
        store["printLog"] = .array(rows)
        return store
    }

    private func note(_ id: String, _ amount: Double) -> JSONValue {
        .object(["id": .string(id), "amount": .number(amount), "reason": .string(""),
                 "issuedAt": .string("2026-12-04T09:00:00.000Z")])
    }

    /// Review Dec 4, #2854 item 1: the Mac folds the note but its reply is
    /// lost. The phone puts its copy back and says the Mac may have it; the
    /// next tap, typed against the room the sheet showed, pulls the Mac's
    /// copy, finds the note there, and issues nothing more (40, never 80).
    func testALostReplyIsNotCreditedTwice() async throws {
        let api = client()
        L10n.setLanguage(.en)
        defer { L10n.setLanguage(.system) }
        ReversalMac.failPosts = true
        ReversalMac.onPost = { ReversalMac.store = Self.macJob(["creditNotes": .array([self.note("CN-mac", 40)])]) }
        do {
            _ = try await api.issueCreditNote(orderId: "J-1", amount: 40, reason: "", seenRoom: 180)
            XCTFail("a lost reply read as taken")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("reversal.mac_no_answer"))
        }
        XCTAssertEqual(try credits(), [], "put back on the phone")
        let sent = ReversalMac.posts
        XCTAssertGreaterThan(sent, 0)
        ReversalMac.failPosts = false
        ReversalMac.onPost = nil
        do {
            _ = try await api.issueCreditNote(orderId: "J-1", amount: 40, reason: "", seenRoom: 180)
            XCTFail("credited twice")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.format("cn.room_changed", Money.text(140, nil)))
        }
        XCTAssertEqual(ReversalMac.posts, sent, "nothing more was sent")
        let ids = try credits().compactMap { n -> String? in
            if case .object(let o) = n, case .string(let id)? = o["id"] { return id }; return nil
        }
        XCTAssertEqual(ids, ["CN-mac"], "the one note, the Mac's")
        let state = await api.reversalState(orderId: "J-1")
        XCTAssertEqual(state?.room ?? 0, 140, accuracy: 0.001, "what the sheet shows next")
    }

    /// Item 3: voided on the Mac after the sheet opened. The rule's
    /// creditNote does not refuse a voided job, so the phone must.
    func testAJobVoidedOnTheMacMeanwhileIsNotCredited() async throws {
        ReversalMac.store = Self.macJob(["voidedAt": .string("2026-12-04T08:00:00.000Z"), "paymentStatus": .string("voided")])
        let api = client()
        L10n.setLanguage(.en)
        defer { L10n.setLanguage(.system) }
        do {
            _ = try await api.issueCreditNote(orderId: "J-1", amount: 40, reason: "", seenRoom: 180)
            XCTFail("a voided invoice was credited")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("reversal.credit.voided_meanwhile"))
        }
        XCTAssertEqual(ReversalMac.posts, 0)
        XCTAssertEqual(try credits(), [])
        let state = await api.reversalState(orderId: "J-1")
        XCTAssertEqual(state?.voided, true, "the sheet shows the void next")
    }

    /// Re-review Dec 4, nit 1: the Mac did not answer and the phone could
    /// not put the job back (it moved meanwhile). The note is still pending:
    /// a typed error, so the sheet closes instead of offering a retry against
    /// a room that already holds the note.
    func testAStuckNoteIsSaidAsStuckNotRetried() async throws {
        let api = client()
        let held = book!
        ReversalMac.failPosts = true
        ReversalMac.onPost = {
            try? held.edit(.test) { root in
                guard case .array(var rows)? = root["printLog"], case .object(var o) = rows[0] else { return }
                o["notes"] = .string("moved"); rows[0] = .object(o); root["printLog"] = .array(rows)
            }
        }
        do {
            _ = try await api.issueCreditNote(orderId: "J-1", amount: 40, reason: "", seenRoom: 180)
            XCTFail("a stuck note read as taken")
        } catch {
            XCTAssertTrue(error is KhaytAPIClient.ReversalStuck, "\(error)")
        }
        XCTAssertEqual(try credits().count, 1, "the note stays: it is pending, and said so")
    }

    /// Re-review Dec 4: turned back into a quote (or cancelled) on the Mac
    /// after the sheet opened. No invoice is left to credit.
    func testAJobNoLongerInvoicedOnTheMacIsNotCredited() async throws {
        for status in ["quote", "cancelled"] {
            ReversalMac.reset()
            ReversalMac.store = Self.macJob(["status": .string(status)])
            try book.replace(with: Self.shop(), scope: nil)
            let api = client()
            L10n.setLanguage(.en)
            defer { L10n.setLanguage(.system) }
            do {
                _ = try await api.issueCreditNote(orderId: "J-1", amount: 40, reason: "", seenRoom: 180)
                XCTFail("\(status): credited with no invoice")
            } catch {
                XCTAssertEqual(error.localizedDescription, L10n.tr("reversal.credit.no_invoice_meanwhile"), status)
            }
            XCTAssertEqual(ReversalMac.posts, 0, status)
            XCTAssertEqual(try credits(), [], status)
            let state = await api.reversalState(orderId: "J-1")
            XCTAssertEqual(state?.hasInvoice, false, "\(status): the sheet shows it next")
        }
    }

    /// Item 3: credited on the Mac after the sheet opened. A typed 40 is
    /// not silently issued as less; it is refused, the room said.
    func testACreditOnTheMacMeanwhileIsNotSilentlyLowered() async throws {
        ReversalMac.store = Self.macJob(["creditNotes": .array([note("CN-mac", 150)])])
        let api = client()
        L10n.setLanguage(.en)
        defer { L10n.setLanguage(.system) }
        do {
            _ = try await api.issueCreditNote(orderId: "J-1", amount: 40, reason: "", seenRoom: 180)
            XCTFail("issued against a room that moved")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.format("cn.room_changed", Money.text(30, nil)))
        }
        XCTAssertEqual(ReversalMac.posts, 0)
        XCTAssertEqual(try credits().count, 1, "only the Mac's note")
    }

    func testAJobTheMacChangedMeanwhileIsPutBackAndSaidPlainly() async throws {
        // The Mac took a payment on the job between the phone's pull and its
        // send: the baseRev check (#3014) refuses the batch whole, 409 stale.
        // A strict send is not rebased and sent again: the note is undone,
        // and the words say what happened, not a generic refusal.
        ReversalMac.deltaStatus = 409
        ReversalMac.deltaReply = #"{"error":"stale","stale":[{"collection":"printLog","id":"J-1","baseRev":1,"rev":2}]}"#
        let api = client()
        L10n.setLanguage(.en)
        defer { L10n.setLanguage(.system) }
        do {
            _ = try await api.issueCreditNote(orderId: "J-1", amount: 40, reason: "", seenRoom: 180)
            XCTFail("a job the Mac changed meanwhile read as credited")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("reversal.mac_changed"))
            XCTAssertEqual(error.localizedDescription, "The Mac changed this job just now. Check it and try again.")
        }
        XCTAssertEqual(try credits(), [], "the note is taken back on the phone")
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 0, "nothing left to land later")
        XCTAssertEqual(ReversalMac.posts, 1, "sent once, not rebased and sent again")
        // The strict send says it takes a 409 stale too (#3017), or the Mac
        // would fold over the job instead of refusing.
        for body in ReversalMac.bodies {
            guard case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: body) else {
                return XCTFail("a body that is not an object")
            }
            XCTAssertEqual(o["handlesStale"], .bool(true))
        }
        XCTAssertEqual(ReversalMac.bodies.count, 1)
        XCTAssertNil(api.notKeptOnMac, "an undone change is not a change the Mac outranked")
        XCTAssertNil(api.macRefused, "no banner for a change that was undone")
    }

    func testAVoidTheMacChangedMeanwhileIsPutBackWithItsWaste() async throws {
        // A void with its waste entry: both are one change, so both go back.
        ReversalMac.deltaStatus = 409
        ReversalMac.deltaReply = #"{"error":"stale","stale":[{"collection":"printLog","id":"J-1","baseRev":1,"rev":2}]}"#
        let api = client()
        L10n.setLanguage(.en)
        defer { L10n.setLanguage(.system) }
        let before = try book.read()
        do {
            try await api.voidInvoice(orderId: "J-1", reason: "Duplicate invoice", logWaste: true)
            XCTFail("a job the Mac changed meanwhile read as voided")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("reversal.mac_changed"))
        }
        let after = try book.read()
        XCTAssertEqual(after["printLog"], before["printLog"], "the job is as it was")
        XCTAssertEqual(after["wasteLog"], before["wasteLog"], "and its waste entry is gone too")
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertEqual(ReversalMac.posts, 1)
        XCTAssertNil(api.notKeptOnMac, "an undone change is not a change the Mac outranked")
        XCTAssertEqual(ReversalMac.asked.filter { $0 == "GET /api/store" }.count, 2,
                       "the Mac's copy is brought down again, so \"check it\" shows it")
    }

    func testTheStrictReadCountsEverySkip() {
        let skipped = Data(#"{"applied":0,"skipped":1,"removed":0,"dropped":0}"#.utf8)
        XCTAssertEqual(KhaytAPIClient.refusedByMac(skipped), 0, "the everyday read: a stale edit goes at the next pull")
        XCTAssertEqual(KhaytAPIClient.refusedByMac(skipped, strict: true), 1)
        XCTAssertEqual(KhaytAPIClient.refusedByMac(Data("?".utf8), strict: true), 1, "an answer it cannot read is not a yes")
    }
}

final class ReversalMac: URLProtocol, @unchecked Sendable {
    static let host = "khayt-reversal.invalid"
    nonisolated(unsafe) static var store: [String: JSONValue] = [:]
    nonisolated(unsafe) static var deltaReply = #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#
    nonisolated(unsafe) static var asked: [String] = []
    nonisolated(unsafe) static var posts = 0
    /// A delta POST that never answers (until the request is cancelled).
    nonisolated(unsafe) static var hangPosts = false
    /// A delta POST the Mac takes, but whose reply is lost (a timeout).
    nonisolated(unsafe) static var failPosts = false
    nonisolated(unsafe) static var onPost: (() -> Void)?
    nonisolated(unsafe) static var deltaStatus = 200
    /// Each delta POST's body, as sent.
    nonisolated(unsafe) static var bodies: [Data] = []
    static func reset() {
        bodies = []
        store = [:]; asked = []; posts = 0; hangPosts = false; failPosts = false; onPost = nil; deltaStatus = 200
        deltaReply = #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#
    }

    private struct Pull: Encodable {
        let whole: Bool
        let scope: BookScope.Taken
        let store: [String: JSONValue]
    }

    private static func body(of request: URLRequest) -> Data {
        if let d = request.httpBody { return d }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open(); defer { stream.close() }
        var data = Data(), buf = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable { let n = stream.read(&buf, maxLength: buf.count); if n <= 0 { break }; data.append(buf, count: n) }
        return data
    }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == host }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let path = request.url?.path ?? ""
        let method = request.httpMethod ?? "GET"
        Self.asked.append("\(method) \(path)")
        var body = Data(#"{"error":"not here"}"#.utf8), status = 404
        if method == "GET", path == "/api/store" {
            let taken = BookScope.take(from: Self.store)
            body = (try? JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))) ?? Data()
            status = 200
        } else if method == "POST", path == "/api/store/deltas" {
            Self.posts += 1
            Self.bodies.append(Self.body(of: request))
            if Self.hangPosts { return }
            Self.onPost?()
            if Self.failPosts {
                client?.urlProtocol(self, didFailWithError: URLError(.timedOut))
                return
            }
            body = Data(Self.deltaReply.utf8); status = Self.deltaStatus
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }
}
