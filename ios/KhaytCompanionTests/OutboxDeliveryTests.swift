import XCTest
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

    override func setUp() {
        sent = 0; left = 0; asked = []
        OutboxDelivery.settle = .milliseconds(50)
    }

    override func tearDown() { OutboxDelivery.settle = .seconds(2) }

    private func delivery() -> OutboxDelivery {
        let d = OutboxDelivery()
        d.deliver = { [weak self] in self?.sent += 1 }
        d.waiting = { [weak self] in self?.left ?? 0 }
        d.submit = { [weak self] in self?.asked.append($0) }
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

    func testABackgroundRefreshAsksAgainOnlyWhileEditsWait() async {
        let d = delivery()
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        left = 1
        await d.backgroundRefresh(now: now)
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(asked, [now.addingTimeInterval(OutboxDelivery.refreshAfter)])
        left = 0
        await d.backgroundRefresh(now: now)
        XCTAssertEqual(asked.count, 1, "asked again with nothing to send")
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
        OnceMac.sends = 0
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        try? FileManager.default.removeItem(at: dir)
    }

    func testThreeAtOnceSendTheOutboxOnce() async throws {
        try book.replace(with: ["settings": .object(["currency": .string("SAR")]), "wasteLog": .array([])], scope: nil)
        try book.appendRecord(collection: "wasteLog",
                              record: ["id": .string("W-1"), "grams": .number(12), "date": .string("2026-12-01")])
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        s.host = OnceMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = false; s.deviceRole = nil
        let api = KhaytAPIClient(settings: s, protocols: [OnceMac.self], book: book)
        api.setCloudForTesting(nil)
        async let a: Void = api.deliverPending()
        async let b: Void = api.deliverPending()
        async let c: Void = api.deliverPending()
        _ = await (a, b, c)
        XCTAssertEqual(OnceMac.sends, 1)
        XCTAssertEqual(api.pendingCount, 0)
    }
}

/// Takes every delta send, slowly enough for the three to overlap.
final class OnceMac: URLProtocol, @unchecked Sendable {
    static let host = "khayt-once.invalid"
    nonisolated(unsafe) static var sends = 0
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == host }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        var status = 404, body = #"{"error":"Not found"}"#
        if request.httpMethod == "POST", request.url?.path == "/api/store/deltas" {
            Self.sends += 1
            status = 200; body = #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.2) { [self] in
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                           headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
    }
}
