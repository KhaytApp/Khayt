import XCTest
@testable import KhaytCompanion

/// The library asks again as a search is typed, and drops the question it
/// asked before. That cancellation reached `fetchLibrary` as a transport
/// error, so it read as "the Mac is away": the page showed "no copy" (or the
/// phone's copy), and for the next minute every search skipped the Mac.
@MainActor
final class LibraryCancelTests: XCTestCase {
    override func setUp() { SlowLibraryMac.reset() }

    private func client() -> (KhaytAPIClient, () -> Void) {
        let s = ConnectionSettings()
        let saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop)
        s.host = "khayt-slow-library.invalid"; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        let api = KhaytAPIClient(settings: s, protocols: [SlowLibraryMac.self], withBook: false)
        return (api, { (s.host, s.port, s.pin, s.isPaired, s.isSampleShop) = saved })
    }

    func testASearchTypedOverIsCancelledNotAwayAndTheNextOneAsksTheMac() async throws {
        let (api, restore) = client()
        defer { restore() }
        let first = Task { try await api.fetchLibrary(query: "be", folder: "") }
        // Wait until the question is with the Mac, then type over it.
        for _ in 0..<200 where SlowLibraryMac.asked.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        first.cancel()
        do {
            _ = try await first.value
            XCTFail("a dropped question has no page")
        } catch {
            XCTAssertTrue(error is CancellationError, "not \(error.localizedDescription)")
            XCTAssertNotEqual(error.localizedDescription, L10n.tr("library.no_copy"))
        }
        let page = try await api.fetchLibrary(query: "bed", folder: "")
        XCTAssertFalse(page.fromCopy)
        XCTAssertEqual(page.items.count, 1)
        XCTAssertEqual(SlowLibraryMac.asked.count, 2, "the second search went to the Mac")
    }

    func testAPictureScrolledAwayIsCancelledNotAwayAndTheNextOneAsksTheMac() async throws {
        let (api, restore) = client()
        defer { restore() }
        await api.thumbShelf.remove("slow-a"); await api.thumbShelf.remove("slow-b")
        let first = Task { await api.libraryThumb(id: "slow-a") }
        for _ in 0..<200 where SlowLibraryMac.asked.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        first.cancel()
        let none = await first.value
        XCTAssertNil(none, "nothing kept, nothing shown")
        // The next row's picture still goes to the Mac: not a minute of "away".
        let second = Task { await api.libraryThumb(id: "slow-b") }
        for _ in 0..<200 where SlowLibraryMac.paths.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
        second.cancel()
        _ = await second.value
        XCTAssertEqual(SlowLibraryMac.paths.filter { $0.hasSuffix("/thumb") }.count, 2, "the second picture was asked of the Mac")
    }

    func testOnlyACancelledQuestionIsACancellation() {
        XCTAssertTrue(KhaytAPIClient.isCancellation(KhaytAPIError.transport(URLError(.cancelled))))
        XCTAssertTrue(KhaytAPIClient.isCancellation(CancellationError()))
        XCTAssertFalse(KhaytAPIClient.isCancellation(KhaytAPIError.transport(URLError(.timedOut))))
        XCTAssertFalse(KhaytAPIClient.isCancellation(KhaytAPIError.transport(URLError(.cannotConnectToHost))))
    }

    func testLoadingMoreKeepsOnlyTheSearchItWasAskedFor() throws {
        let src = try String(contentsOf: URL(filePath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "KhaytCompanion/Views/LibraryView.swift"), encoding: .utf8)
        XCTAssertTrue(src.contains("asked == loadKey"))
    }
}

/// A Mac that sits on a search for "be" and answers "bed" at once.
final class SlowLibraryMac: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var asked: [String] = []
    nonisolated(unsafe) static var paths: [String] = []
    static func reset() { asked = []; paths = [] }
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "khayt-slow-library.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let query = request.url?.query ?? ""
        Self.asked.append(query)
        Self.paths.append(request.url?.path ?? "")
        guard query.contains("q=bed") else { return } // never answers
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        let body = #"{"total":1,"offset":0,"folders":[],"items":[{"id":"m-1","name":"Bed clip"}]}"#
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}
