import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A failed print that takes filament, from the phone that keeps the book
/// (Fable on #3433, M3; Dev Hub, Dec 17). While the Mac answers it is the
/// Mac's `POST /api/waste`: the Mac takes the grams off its own figure and the
/// phone pulls, so two phones never send whole-spool weights over each other.
/// Only with no Mac does it go into this book. A send whose answer was lost is
/// never ALSO written here: its retry goes to the Mac with the same key.
@MainActor
final class WasteOnMacTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "waste-mac-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        WasteMac.reset()
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR")]),
            "printLog": .array([]),
            "inventory": .array([.object(["id": .string("S-1"), "material": .string("PLA"), "weight": .number(1000),
                                          "rev": .number(1)])]),
            "wasteLog": .array([]),
        ], scope: nil)
    }

    override func tearDownWithError() throws {
        WasteMac.reset()
        if let saved, let s = settings { (s.host, s.port, s.pin, s.isPaired, s.isSampleShop) = saved }
        try? FileManager.default.removeItem(at: dir)
    }

    private func client() -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        if saved == nil { saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop) }
        s.host = WasteMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        let api = KhaytAPIClient(settings: s, protocols: [WasteMac.self], book: book)
        api.setCloudForTesting(nil)
        return api
    }

    private func entry(deduct: Bool = true) -> WasteEntry {
        WasteEntry(material: "PLA", failureType: "spaghetti", weight: 38, cost: 3.4, reason: "Lifted",
                   notes: "", machineId: nil, deduct: deduct)
    }

    private func spool() throws -> JSONValue? {
        guard case .array(let rows)? = try book.read()["inventory"], case .object(let o)? = rows.first else { return nil }
        return o["weight"]
    }

    private func wasteRows() throws -> Int {
        guard case .array(let rows)? = try book.read()["wasteLog"] else { return 0 }
        return rows.count
    }

    func testWhileTheMacAnswersItLogsAndDeductsAndThisBookDoesNot() async throws {
        WasteMac.waste = .ok
        try await client().logWaste(entry(), form: "F-1")
        XCTAssertEqual(WasteMac.posts.count, 1)
        XCTAssertNotNil(WasteMac.posts.first?.key, "sent with an Idempotency-Key")
        XCTAssertEqual(try spool(), .number(1000), "no whole-spool weight written here: the Mac's figure arrives by pull")
        XCTAssertEqual(try wasteRows(), 0)
    }

    func testWithNoMacItGoesIntoThisBook() async throws {
        WasteMac.status = false
        try await client().logWaste(entry(), form: "F-1")
        XCTAssertTrue(WasteMac.posts.isEmpty)
        XCTAssertEqual(try spool(), .number(962))
        XCTAssertEqual(try wasteRows(), 1)
    }

    func testASendThatNeverLeftGoesIntoThisBook() async throws {
        WasteMac.waste = .refused
        try await client().logWaste(entry(), form: "F-1")
        XCTAssertEqual(try spool(), .number(962))
        XCTAssertEqual(try wasteRows(), 1)
    }

    func testNoDeductionStaysTheBooksEdit() async throws {
        WasteMac.waste = .ok
        try await client().logWaste(entry(deduct: false), form: "F-1")
        XCTAssertTrue(WasteMac.posts.isEmpty, "nothing taken off a spool: no race to avoid")
        XCTAssertEqual(try wasteRows(), 1)
    }

    /// The answer lost twice: it may be logged on the Mac. Nothing here, not
    /// even when the Mac then goes quiet; the retry sends the SAME key.
    func testALostAnswerIsNeverAlsoWrittenHere() async throws {
        let api = client()
        WasteMac.waste = .timeout
        do {
            try await api.logWaste(entry(), form: "F-1")
            XCTFail("a lost answer was called logged")
        } catch {
            XCTAssertEqual(error as? WasteUnconfirmed, WasteUnconfirmed())
            XCTAssertEqual(error.localizedDescription, L10n.tr("waste.unconfirmed"))
        }
        XCTAssertEqual(WasteMac.posts.count, 2, "asked once more")
        XCTAssertEqual(Set(WasteMac.posts.map(\.key)).count, 1, "with the same key")
        XCTAssertEqual(try spool(), .number(1000))
        XCTAssertEqual(try wasteRows(), 0)

        WasteMac.status = false
        do { try await api.logWaste(entry(), form: "F-1"); XCTFail("written here after a lost answer") } catch {}
        XCTAssertEqual(try spool(), .number(1000), "never a second deduction")
        XCTAssertEqual(try wasteRows(), 0)

        WasteMac.status = true
        WasteMac.waste = .ok
        try await api.logWaste(entry(), form: "F-1")
        XCTAssertEqual(Set(WasteMac.posts.map(\.key)).count, 1, "the Mac replays the first answer")
        XCTAssertTrue(api.unconfirmedWaste.isEmpty)
    }
}

/// A Mac at `/api/status`, and its `/api/waste`. Everything else answers 500,
/// so the pull after a send fails and the book shows what THIS phone wrote.
final class WasteMac: URLProtocol, @unchecked Sendable {
    static let host = "khayt-waste.invalid"
    enum Waste { case ok, timeout, refused }
    nonisolated(unsafe) static var status = true
    nonisolated(unsafe) static var waste: Waste = .ok
    nonisolated(unsafe) static var posts: [(path: String, key: String?)] = []
    static func reset() { status = true; waste = .ok; posts = [] }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == host }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let path = request.url?.path ?? ""
        func answer(_ code: Int, _ body: String) {
            let r = HTTPURLResponse(url: request.url!, statusCode: code, httpVersion: "HTTP/1.1",
                                    headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: r, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        if path == "/api/status" {
            if Self.status { answer(200, #"{"ok":true}"#) }
            else { client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost)) }
            return
        }
        if path == "/api/waste", request.httpMethod == "POST" {
            Self.posts.append((path, request.value(forHTTPHeaderField: "Idempotency-Key")))
            switch Self.waste {
            case .ok: answer(201, #"{"ok":true,"entry":{},"deducted":{"id":"S-1","weight":962}}"#)
            case .timeout: client?.urlProtocol(self, didFailWithError: URLError(.timedOut))
            case .refused: client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            }
            return
        }
        answer(500, "{}")
    }
}
