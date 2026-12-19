import XCTest
import Synchronization
import KhaytCore
@testable import KhaytCompanion

/// Dec 3 review, item 4: the outbox goes out without the app open — on
/// leaving it, in a background refresh, and when the network comes back —
/// always through the one sender, one round at a time.
@MainActor
final class OutboxDeliveryTests: XCTestCase {
    private var sent = 0
    private var left = 0
    private var asked: [Date] = []
    private var defaults: UserDefaults!

    override func setUp() {
        sent = 0; left = 0; asked = []
        OutboxDelivery.settle = .milliseconds(50)
        defaults = UserDefaults(suiteName: "outbox-\(UUID().uuidString)")
    }

    override func tearDown() { OutboxDelivery.settle = .seconds(2) }

    private func delivery() -> OutboxDelivery {
        let d = OutboxDelivery()
        d.deliver = { [weak self] in self?.sent += 1 }
        d.waiting = { [weak self] in self?.left ?? 0 }
        d.submit = { [weak self] in self?.asked.append($0) }
        d.cancel = {}
        d.recount = {}
        d.defaults = defaults
        return d
    }

    private func settle() async throws { try await Task.sleep(for: .milliseconds(200)) }

    func testTheNetworkComingBackSendsWhatWaitsOnce() async throws {
        let d = delivery()
        left = 2
        d.pathChanged(.unsatisfied)
        d.pathChanged(.satisfied)
        d.pathChanged(.satisfied)
        try await settle()
        XCTAssertEqual(sent, 1)
    }

    func testTheFirstReadingIsNotAReturn() async throws {
        let d = delivery()
        left = 2
        d.pathChanged(.satisfied)
        try await settle()
        XCTAssertEqual(sent, 0, "the app opening on Wi-Fi is not the network coming back")
    }

    func testAWobbleSendsNothing() async throws {
        let d = delivery()
        left = 2
        d.pathChanged(.unsatisfied)
        d.pathChanged(.satisfied)
        d.pathChanged(.unsatisfied)
        try await settle()
        XCTAssertEqual(sent, 0, "gone again before it settled")
    }

    func testNothingWaitingSendsNothing() async throws {
        let d = delivery()
        d.pathChanged(.unsatisfied)
        d.pathChanged(.satisfied)
        try await settle()
        XCTAssertEqual(sent, 0)
    }

    /// #2942 read, D1: the refresh is asked for BEFORE the send, so a round
    /// iOS suspends half-way has one already.
    func testTheRefreshIsAskedForBeforeTheSend() async {
        let d = delivery()
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        var askedFirst = false
        d.deliver = { [weak self] in askedFirst = !(self?.asked.isEmpty ?? true); self?.sent += 1 }
        left = 1
        await d.backgroundRefresh(now: now)
        XCTAssertTrue(askedFirst, "asked only after the send returned")
    }

    /// Drained: the ask already made is withdrawn, and the backoff resets.
    func testADrainedOutboxWithdrawsTheRefresh() async {
        let d = delivery()
        var withdrawn = 0
        d.cancel = { withdrawn += 1 }
        d.deliver = { [weak self] in self?.left = 0 }
        left = 1
        await d.backgroundRefresh(now: Date())
        XCTAssertEqual(withdrawn, 1)
        XCTAssertEqual(defaults.integer(forKey: OutboxDelivery.stepKey), 0)
    }

    /// D6: edits that will not go are asked about further apart each time.
    func testEditsThatDoNotGoWaitLongerEachTime() async {
        let d = delivery()
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        left = 2
        for _ in 0..<5 { await d.backgroundRefresh(now: now) }
        let gaps = asked.map { $0.timeIntervalSince(now) }
        // Each refresh asks before (the step it is on) and after (the next).
        let expected: [TimeInterval] = [300, 1_800, 1_800, 7_200]
        XCTAssertEqual(gaps.last, 21_600)
        XCTAssertEqual(Array(gaps.prefix(4)), expected)
        // Some went: back to the first step.
        d.deliver = { [weak self] in self?.left = 1 }
        await d.backgroundRefresh(now: now)
        XCTAssertEqual(asked.last?.timeIntervalSince(now), 300)
    }

    /// Leaving the app: asked for first, sent inside the background time, and
    /// that time handed back when the send ends.
    func testLeavingTheAppAsksSendsAndEnds() async throws {
        let d = delivery()
        var ended: [UIBackgroundTaskIdentifier] = []
        var askedFirst = false
        d.beginBackgroundTime = { _ in UIBackgroundTaskIdentifier(rawValue: 7) }
        d.endBackgroundTime = { ended.append($0) }
        d.deliver = { [weak self] in askedFirst = !(self?.asked.isEmpty ?? true); self?.left = 0 }
        left = 1
        d.enteredBackground()
        try await settle()
        XCTAssertTrue(askedFirst)
        XCTAssertEqual(ended, [UIBackgroundTaskIdentifier(rawValue: 7)])
    }

    /// D2: the time running out cancels the round at once.
    func testTheTimeRunningOutCancelsTheRound() async throws {
        let d = delivery()
        var expire: (@MainActor () -> Void)?
        var ended = 0
        var cancelled = false
        d.beginBackgroundTime = { handler in expire = handler; return UIBackgroundTaskIdentifier(rawValue: 9) }
        d.endBackgroundTime = { _ in ended += 1 }
        d.deliver = {
            try? await Task.sleep(for: .seconds(30))
            cancelled = Task.isCancelled
        }
        left = 1
        d.enteredBackground()
        try await Task.sleep(for: .milliseconds(50))
        expire?()
        try await settle()
        XCTAssertTrue(cancelled, "the round ran on after iOS's time")
        XCTAssertEqual(ended, 1, "the background time ended twice, or never")
    }

    /// #2942 read, N2: the backoff starts again when the outbox drains from
    /// any path, and when a new edit is made.
    func testTheBackoffStartsAgainOnADrainOrANewEdit() async {
        let d = delivery()
        left = 1
        await d.seed()
        defaults.set(3, forKey: OutboxDelivery.stepKey)
        d.countChanged(2)
        XCTAssertEqual(defaults.integer(forKey: OutboxDelivery.stepKey), 0, "a new edit")
        defaults.set(3, forKey: OutboxDelivery.stepKey)
        var withdrawn = 0
        d.cancel = { withdrawn += 1 }
        d.countChanged(0)
        XCTAssertEqual(defaults.integer(forKey: OutboxDelivery.stepKey), 0, "drained in the foreground")
        XCTAssertEqual(withdrawn, 1)
    }

    /// #2942 read, N4: a cold launch's first count is where growth is
    /// measured from, not a new edit — the backoff keeps its step.
    func testTheLaunchCountIsNotANewEdit() async {
        let d = delivery()
        defaults.set(3, forKey: OutboxDelivery.stepKey)
        d.countChanged(0)   // the published 0 before anything was counted
        left = 4
        await d.seed()
        d.countChanged(4)
        XCTAssertEqual(defaults.integer(forKey: OutboxDelivery.stepKey), 3)
    }

    /// N2: an edit made while a round runs is not "nothing went".
    func testAnEditMadeMidRoundDoesNotMoveTheBackoffOn() async {
        let d = delivery()
        left = 1
        d.countChanged(1)
        d.deliver = { [weak self] in
            guard let self else { return }
            self.left = 2
            d.countChanged(2)
        }
        await d.backgroundRefresh(now: Date())
        XCTAssertEqual(defaults.integer(forKey: OutboxDelivery.stepKey), 0)
    }

    /// D4: arriving at the shop, cellular → Wi-Fi never stops being
    /// "satisfied"; joining Wi-Fi is a return too.
    func testJoiningWifiAfterCellularSends() async throws {
        let d = delivery()
        left = 1
        d.pathChanged(.satisfied, wifi: false)
        d.pathChanged(.satisfied, wifi: true)
        try await settle()
        XCTAssertEqual(sent, 1)
        d.pathChanged(.satisfied, wifi: true)
        try await settle()
        XCTAssertEqual(sent, 1, "staying on Wi-Fi is not a return")
    }

    func testTheRefreshIsPermittedByTheApp() throws {
        let ids = Bundle.main.object(forInfoDictionaryKey: "BGTaskSchedulerPermittedIdentifiers") as? [String]
        XCTAssertTrue(ids?.contains(OutboxDelivery.refreshTask) == true,
                      "iOS refuses a background task the Info.plist does not name")
    }
}

/// `deliverPending` is one round at a time: the network coming back, a
/// refresh and an edit's own delivery asking together send the outbox once.
@MainActor
final class DeliverOnceTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "deliver-once-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        OnceMac.reset()
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        try? FileManager.default.removeItem(at: dir)
    }

    private func client(oneEdit: Bool = true) throws -> KhaytAPIClient {
        try book.replace(with: ["settings": .object(["currency": .string("SAR")]), "wasteLog": .array([])], scope: nil)
        if oneEdit { try edit("W-1") }
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        s.host = OnceMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = false; s.deviceRole = nil
        let api = KhaytAPIClient(settings: s, protocols: [OnceMac.self], book: book)
        api.setCloudForTesting(nil)
        return api
    }

    private func edit(_ id: String) throws {
        try book.appendRecord(.test, collection: "wasteLog",
                              record: ["id": .string(id), "grams": .number(12), "date": .string("2026-12-01")])
    }

    func testThreeAtOnceSendTheOutboxOnce() async throws {
        let api = try client()
        async let a: Void = api.deliverPending()
        async let b: Void = api.deliverPending()
        async let c: Void = api.deliverPending()
        _ = await (a, b, c)
        XCTAssertEqual(OnceMac.sends, 1)
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// #2942 read: an edit made while a round is sending goes in the round
    /// the next caller runs — it waits for the one in flight, then its own.
    ///
    /// Deterministic (merge group 47229748370 failed it 1 ≠ 2): the first
    /// round's POST is HELD at the stub until the edit is made and the next
    /// caller is waiting, so the edit is certainly after its snapshot. It used
    /// to sleep 60 ms and hope the first round had sent by then; on a slow
    /// runner it had not, and W-2 went in the first round (one send, nothing
    /// lost: the pending count was 0 there too).
    func testAnEditMadeMidRoundGoesInTheNextRound() async throws {
        let api = try client()
        let inFlight = expectation(description: "the first round's POST is in flight")
        OnceMac.hold { inFlight.fulfill() }
        let first = Task { await api.deliverPending() }
        await fulfillment(of: [inFlight], timeout: 10)
        try edit("W-2")
        let second = Task { await api.deliverPending() }
        OnceMac.release()
        await first.value
        await second.value
        XCTAssertEqual(OnceMac.sends, 2)
        XCTAssertEqual(api.pendingCount, 0)
        // Which edit went in which round: W-1 alone, then W-2.
        let rounds = OnceMac.bodies.map { String(decoding: $0, as: UTF8.self) }
        XCTAssertEqual(rounds.count, 2)
        XCTAssertTrue(rounds.first?.contains("W-1") == true && rounds.first?.contains("W-2") == false, "the first round")
        XCTAssertTrue(rounds.last?.contains("W-2") == true, "the edit made mid-round was not in the next round")
    }

    func testAFailedRoundIsRunAgainByTheNextCaller() async throws {
        let api = try client()
        OnceMac.failNext = 1
        await api.deliverPending()
        XCTAssertEqual(api.pendingCount, 1, "a failed send marked delivered")
        await api.deliverPending()
        XCTAssertEqual(OnceMac.failNext, 0, "the first round was not tried")
        XCTAssertEqual(OnceMac.sends, 1, "the rerun delivered it")
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// #2942 read, D3: a screen's refresh sends through the same sender.
    func testARefreshAndADeliveryAtOnceSendOnce() async throws {
        let api = try client()
        async let a: Void = api.refreshEverywhere(book)
        async let b: Void = api.deliverPending()
        _ = await (a, b)
        XCTAssertEqual(OnceMac.sends, 1)
    }

    /// #2942 read, N1: a cold launch. The client has never counted its
    /// outbox; the refresh counts it, and sends — the real count, not a fake.
    func testARefreshAfterAColdLaunchSendsWhatWaits() async throws {
        let api = try client()
        XCTAssertEqual(api.pendingCount, 0, "a cold client has not counted yet")
        let d = OutboxDelivery()
        d.start(api: api)
        d.submit = { _ in }
        d.cancel = {}
        d.defaults = UserDefaults(suiteName: "cold-\(UUID().uuidString)")!
        await d.backgroundRefresh(now: Date())
        XCTAssertEqual(OnceMac.sends, 1)
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// #2942 read, (a): three quick edits with the Mac slow to answer wait
    /// out the round in flight and ONE follow-up — not a round each.
    func testCallersDuringARoundShareOneFollowUp() async throws {
        let api = try client()
        OnceMac.failNext = 10
        OnceMac.delay = 0.3
        let first = Task { await api.deliverPending() }
        try await Task.sleep(for: .milliseconds(50))
        async let b: Void = api.deliverPending()
        async let c: Void = api.deliverPending()
        _ = await (b, c)
        await first.value
        XCTAssertEqual(OnceMac.attempts, 2, "a round each instead of one follow-up")
    }

    /// #2942 read, N4: a failed read of the outbox is not an empty one.
    func testAFailedCountKeepsTheLastCount() async throws {
        let api = try client()
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 1)
        try Data("not json".utf8).write(to: dir.appending(path: "khayt-store.json"))
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 1, "a failed read published 0")
    }

    /// #2942 read, N5: one caller giving up (a screen's task torn down)
    /// does not cancel the round another is waiting on.
    ///
    /// Deterministic (merge queue, #3024: 2 ≠ 1): the first round's POST is
    /// HELD at the stub, and the screen is cancelled only once it and the
    /// save are both waiting on the follow-up. It used to sleep 50 + 20 + 20
    /// ms; on a slow runner the first round had ended by then, so the save
    /// queued a round of its own and the screen was the follow-up's only
    /// caller — cancelling it then rightly cut that round mid-send, and the
    /// save's round sent again. The design held; the timing did not.
    func testOneCallerCancelledLeavesTheRoundForTheOthers() async throws {
        let api = try client()
        OnceMac.failNext = 1
        let inFlight = expectation(description: "the first round's POST is in flight")
        OnceMac.hold { inFlight.fulfill() }
        // A round in flight (it will fail); the screen and the save both join
        // the one follow-up queued behind it.
        let first = Task { await api.deliverPending() }
        await fulfillment(of: [inFlight], timeout: 10)
        let screen = Task { await api.deliverPending() }
        let save = Task { await api.deliverPending() }
        var spins = 0
        while api.followUpWaitingForTesting < 2 {
            spins += 1
            guard spins < 100_000 else { return XCTFail("the screen and the save never both joined the follow-up") }
            await Task.yield()
        }
        screen.cancel()
        OnceMac.release()
        await save.value
        await screen.value
        await first.value
        XCTAssertEqual(OnceMac.attempts, 2, "the failed round, then the one follow-up")
        XCTAssertEqual(OnceMac.sends, 1, "the follow-up the save waited on was cancelled with the screen")
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// D2: cancelling the caller cancels the request and ends the round.
    ///
    /// By order, not by the clock: the Mac holds the send until the test lets
    /// it go, so the round can only end because the cancel reached the
    /// request. It used to cancel 100 ms in and allow 3 s, and a loaded
    /// runner took 3.3 s and 13.5 s (Dec 17, runs 50014394973 and
    /// 50151146448).
    func testCancellingTheCallerEndsTheRoundAtOnce() async throws {
        let api = try client()
        let arrived = Hold("the send reaching the Mac")
        let stopped = Hold("URLSession stopping the send")
        OnceMac.hold(posted: { Task { await arrived.once() } })
        OnceMac.onStop = { Task { await stopped.once() } }
        defer { arrived.release(); stopped.release(); OnceMac.release(); OnceMac.onStop = nil }
        let t = Task { await api.deliverPending() }
        await arrived.reached(within: 60)               // the send is out, held at the Mac
        t.cancel()
        // Only a guard against hanging: the Mac never answers, so nothing but
        // the cancel can end the round.
        let ended: Bool? = await TimedWait.value("the cancelled round ending", within: 60) { done in
            Task { await t.value; done(true) }
        }
        XCTAssertEqual(ended, true, "the round ran on")
        // URLSession stops the request on its own thread, possibly after the
        // round has returned: waited for, not read at once.
        await stopped.reached(within: 60)
        XCTAssertEqual(OnceMac.stops, 1, "the request was stopped, not answered")
        XCTAssertEqual(OnceMac.answered, 0, "the Mac never answered")
        XCTAssertEqual(api.pendingCount, 1, "not delivered")
    }
}

/// Takes every delta send, slowly enough for callers to overlap.
final class OnceMac: URLProtocol, @unchecked Sendable {
    static let host = "khayt-once.invalid"
    nonisolated(unsafe) static var sends = 0
    nonisolated(unsafe) static var failNext = 0
    nonisolated(unsafe) static var attempts = 0
    nonisolated(unsafe) static var delay: TimeInterval = 0.2
    /// Requests URLSession stopped (cancelled), and requests answered.
    nonisolated(unsafe) static var stops = 0
    nonisolated(unsafe) static var answered = 0
    nonisolated(unsafe) static var onStop: (@Sendable () -> Void)?
    static func reset() {
        sends = 0; failNext = 0; attempts = 0; delay = 0.2; stops = 0; answered = 0; onStop = nil
        gate.withLock { $0 = Gate() }
    }
    private var work: DispatchWorkItem?

    /// A deterministic "round in flight" (no sleeps): while `holding`, a
    /// deltas POST is not answered until `release()`, and `posted` is called
    /// as it arrives — so a test knows the round has taken its snapshot.
    struct Gate {
        var holding = false
        var held: [DispatchWorkItem] = []
        var posted: (@Sendable () -> Void)?
        var bodies: [Data] = []
    }
    static let gate = Mutex(Gate())
    static func hold(posted: @escaping @Sendable () -> Void) {
        gate.withLock { $0.holding = true; $0.posted = posted }
    }
    static func release() {
        let items = gate.withLock { g -> [DispatchWorkItem] in
            g.holding = false; g.posted = nil
            defer { g.held = [] }
            return g.held
        }
        items.forEach { DispatchQueue.global().async(execute: $0) }
    }
    /// The deltas bodies, in the order they came.
    static var bodies: [Data] { gate.withLock { $0.bodies } }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == host }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {
        if let work, !work.isCancelled, !finished { Self.stops += 1; Self.onStop?() }
        work?.cancel()
    }
    private var finished = false
    override func startLoading() {
        var status = 404, body = #"{"error":"Not found"}"#
        if request.httpMethod == "POST", request.url?.path == "/api/store/deltas" {
            Self.attempts += 1
            if Self.failNext > 0 {
                Self.failNext -= 1
                status = 500; body = #"{"error":"busy"}"#
            } else {
                Self.sends += 1
                status = 200; body = #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#
            }
        }
        let item = DispatchWorkItem { [self] in
            finished = true
            Self.answered += 1
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                           headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        work = item
        let isDeltas = request.httpMethod == "POST" && request.url?.path == "/api/store/deltas"
        var payload = request.httpBody
        if payload == nil, let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var data = Data(); var buf = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable { let n = stream.read(&buf, maxLength: buf.count); if n <= 0 { break }; data.append(buf, count: n) }
            payload = data
        }
        let (held, posted) = Self.gate.withLock { g -> (Bool, (@Sendable () -> Void)?) in
            if isDeltas { g.bodies.append(payload ?? Data()) }
            guard isDeltas, g.holding else { return (false, nil) }
            g.held.append(item)
            return (true, g.posted)
        }
        if held { posted?(); return }
        DispatchQueue.global().asyncAfter(deadline: .now() + Self.delay, execute: item)
    }
}
