import XCTest
@testable import KhaytCompanion

/// A stage move from a phone with no book is the Mac's `PATCH`. When that
/// times out the Mac may well have saved it (since #2803 it answers before
/// sending the shop's messages, but Wi-Fi still loses replies). The phone
/// asks the Mac what the job says now, and never calls a saved move a failure.
@MainActor
final class MoveTimeoutTests: XCTestCase {
    override func setUp() {
        SlowMac.reset()
        KhaytAPIClient.moveRecheckPause = .milliseconds(10)
    }

    override func tearDown() { KhaytAPIClient.moveRecheckPause = .milliseconds(1500) }

    private func client() -> (KhaytAPIClient, () -> Void) {
        let s = ConnectionSettings()
        let saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop)
        s.host = "khayt-slow.invalid"; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        let api = KhaytAPIClient(settings: s, protocols: [SlowMac.self], withBook: false)
        return (api, { (s.host, s.port, s.pin, s.isPaired, s.isSampleShop) = saved })
    }

    func testAMoveThatLandedIsSavedThoughItsAnswerWasLost() async throws {
        let (api, restore) = client()
        defer { restore() }
        SlowMac.queue = #"[{"id":"J-1","status":"post"}]"#
        let notes = try await api.updateOrderStatus(orderId: "J-1", status: "post")
        XCTAssertEqual(notes, [])
        XCTAssertEqual(SlowMac.paths, ["PATCH /api/orders/J-1", "GET /api/queue"], "one PATCH, never sent twice")
    }

    func testAJobDoneLeavesTheQueueAndIsFoundInTheLog() async throws {
        let (api, restore) = client()
        defer { restore() }
        SlowMac.queue = "[]"
        SlowMac.log = #"[{"id":"J-1","status":"completed"}]"#
        try await api.updateOrderStatus(orderId: "J-1", status: "completed")
        XCTAssertEqual(SlowMac.paths.last, "GET /api/orders")
    }

    /// Review Dec 2, L18: the re-read answered before the slow write saved.
    /// Asked again a moment later, the move is found.
    func testAMoveSavedJustAfterTheFirstReadIsFound() async throws {
        let (api, restore) = client()
        defer { restore() }
        SlowMac.queue = #"[{"id":"J-1","status":"printing"}]"#
        SlowMac.queueLater = #"[{"id":"J-1","status":"post"}]"#
        let notes = try await api.updateOrderStatus(orderId: "J-1", status: "post")
        XCTAssertEqual(notes, [])
        XCTAssertEqual(SlowMac.paths.filter { $0 == "GET /api/queue" }.count, 2)
        XCTAssertEqual(SlowMac.paths.filter { $0.hasPrefix("PATCH") }.count, 1, "never sent twice")
    }

    func testAMoveThatDidNotLandSaysSo() async throws {
        let (api, restore) = client()
        defer { restore() }
        SlowMac.queue = #"[{"id":"J-1","status":"printing"}]"#
        do {
            try await api.updateOrderStatus(orderId: "J-1", status: "post")
            XCTFail("the job is still printing")
        } catch {
            XCTAssertEqual(error as? MoveUnconfirmed, .notMoved)
        }
    }

    func testNoAnswerToTheReReadMayHaveSaved() async throws {
        let (api, restore) = client()
        defer { restore() }
        SlowMac.queue = nil
        do {
            try await api.updateOrderStatus(orderId: "J-1", status: "post")
            XCTFail("unknown is not saved")
        } catch {
            XCTAssertEqual(error as? MoveUnconfirmed, .unknown)
            XCTAssertEqual(error.localizedDescription, L10n.tr("move.unconfirmed.unknown"))
        }
    }

    func testOnlyAnAnswerLostOnTheWayIsAsked() {
        XCTAssertTrue(KhaytAPIClient.mayHaveLanded(KhaytAPIError.transport(URLError(.timedOut))))
        XCTAssertTrue(KhaytAPIClient.mayHaveLanded(KhaytAPIError.transport(URLError(.networkConnectionLost))))
        // Never reached the Mac: nothing to ask.
        XCTAssertFalse(KhaytAPIClient.mayHaveLanded(KhaytAPIError.transport(URLError(.cannotConnectToHost))))
        XCTAssertFalse(KhaytAPIClient.mayHaveLanded(KhaytAPIError.transport(URLError(.notConnectedToInternet))))
        XCTAssertFalse(KhaytAPIClient.mayHaveLanded(KhaytAPIError.unauthorized))
    }

    func testTheWordsAreInEveryLanguage() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let url = root.appending(path: "KhaytCompanion/Resources/\(lang).lproj/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], lang)
            for key in ["move.unconfirmed.not_moved", "move.unconfirmed.unknown"] {
                XCTAssertFalse((table[key] ?? "").isEmpty, "\(lang): \(key)")
            }
        }
    }
}

/// A Mac whose answer to a PATCH never arrives. The re-reads answer with
/// `queue` and `log`, or fail too when nil.
final class SlowMac: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var paths: [String] = []
    nonisolated(unsafe) static var queue: String?
    nonisolated(unsafe) static var log: String?
    /// The queue from the second read on, when set.
    nonisolated(unsafe) static var queueLater: String?
    static func reset() { paths = []; queue = nil; log = nil; queueLater = nil }
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "khayt-slow.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let path = request.url?.path ?? ""
        Self.paths.append("\(request.httpMethod ?? "GET") \(path)")
        let body: String? = request.httpMethod == "PATCH" ? nil
            : path == "/api/queue" ? ((Self.paths.filter { $0 == "GET /api/queue" }.count > 1 ? Self.queueLater : nil) ?? Self.queue)
            : path == "/api/orders" ? Self.log : nil
        guard let body else {
            client?.urlProtocol(self, didFailWithError: URLError(request.httpMethod == "PATCH" ? .timedOut : .networkConnectionLost))
            return
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}
