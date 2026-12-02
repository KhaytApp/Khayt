import XCTest
@testable import KhaytCompanion

/// A phone with no book creates over the wire (`POST /api/orders`,
/// `/api/inventory`, `/api/waste`, `/api/expense`). Each form sends one
/// `Idempotency-Key` for what it creates, the same on every retry, so Save
/// again after a timeout is replayed by the Mac or desktop, not created twice
/// (docs/LAN_API.md). The server side is the Mac and desktop lanes'.
@MainActor
final class IdempotencyKeyTests: XCTestCase {
    override func setUp() { KeyedMac.reset() }

    private func client() -> (KhaytAPIClient, () -> Void) {
        let s = ConnectionSettings()
        let saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop)
        s.host = "khayt-keyed.invalid"; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        let api = KhaytAPIClient(settings: s, protocols: [KeyedMac.self], withBook: false)
        return (api, { (s.host, s.port, s.pin, s.isPaired, s.isSampleShop) = saved })
    }

    private func draft(_ project: String) -> NewOrderDraft {
        var d = NewOrderDraft()
        d.project = project; d.client = "Noura"; d.material = "PLA"; d.price = "120"
        return d
    }

    func testSaveAgainAfterATimeoutSendsTheSameKey() async throws {
        let (api, restore) = client()
        defer { restore() }
        KeyedMac.timeOutFirst = true
        do { try await api.createOrder(draft("Bracket"), form: "F-1"); XCTFail("the first one timed out") } catch {}
        try await api.createOrder(draft("Bracket"), form: "F-1")
        XCTAssertEqual(KeyedMac.keys.count, 2)
        XCTAssertNotNil(KeyedMac.keys[0])
        XCTAssertEqual(KeyedMac.keys[0], KeyedMac.keys[1], "a retry is the same request")
        XCTAssertEqual(KeyedMac.bodies[0], KeyedMac.bodies[1], "the same bytes, so the server does not answer 422")
    }

    /// Release review Dec 2, M7: the receipt was encoded again on every Save,
    /// so a retry's bytes (and key) could differ. One photo is encoded once.
    func testARetriedReceiptSendsTheSameBytesAndSoTheSameKey() throws {
        let photo = UIGraphicsImageRenderer(size: CGSize(width: 400, height: 600)).image { ctx in
            UIColor.white.setFill(); ctx.fill(CGRect(x: 0, y: 0, width: 400, height: 600))
            UIColor.black.setFill(); ctx.fill(CGRect(x: 40, y: 40, width: 200, height: 30))
        }
        let first = try XCTUnwrap(ExpenseSheet.upload(photo, kept: nil))
        let again = try XCTUnwrap(ExpenseSheet.upload(photo, kept: first))
        XCTAssertTrue(again.photo === first.photo)
        XCTAssertEqual(again.jpeg, first.jpeg, "the same photo: the bytes already sent")
        let retaken = UIImage(cgImage: try XCTUnwrap(photo.cgImage))
        XCTAssertFalse(try XCTUnwrap(ExpenseSheet.upload(retaken, kept: first)).photo === photo, "a new photo is encoded afresh")
        // And the client keys on the bytes: the same bytes, the same key.
        let (api, restore) = client()
        defer { restore() }
        let body = Data(first.jpeg.base64EncodedString().utf8)
        XCTAssertEqual(api.idempotency(form: "E-1", body: body), api.idempotency(form: "E-1", body: Data(again.jpeg.base64EncodedString().utf8)))
    }

    func testAFormEditedSinceGetsANewKeyAndAnotherFormItsOwn() async throws {
        let (api, restore) = client()
        defer { restore() }
        try await api.createOrder(draft("Bracket"), form: "F-1")
        try await api.createOrder(draft("Bracket v2"), form: "F-1")
        try await api.createOrder(draft("Bracket v2"), form: "F-2")
        XCTAssertEqual(Set(KeyedMac.keys.compactMap { $0 }).count, 3)
    }

    func testEachRollHasItsOwnKeyAndKeepsItOnARetry() async throws {
        let (api, restore) = client()
        defer { restore() }
        var spools = SpoolDraft()
        spools.material = "PETG"; spools.weightGrams = 1000; spools.quantity = 2
        _ = try await api.addSpools(draft: spools, form: "S-1")
        _ = try await api.addSpools(draft: spools, form: "S-1")
        XCTAssertEqual(KeyedMac.keys.count, 4)
        XCTAssertNotEqual(KeyedMac.keys[0], KeyedMac.keys[1], "two rolls are two spools")
        XCTAssertEqual(Array(KeyedMac.keys[0...1]), Array(KeyedMac.keys[2...3]), "the retry replays both")
    }

    func testWasteSendsAKeyAndNoFormSendsNone() async throws {
        let (api, restore) = client()
        defer { restore() }
        let entry = WasteEntry(material: "PLA", failureType: "spaghetti", weight: 12, cost: 0, reason: "", notes: "",
                               machineId: nil, deduct: false)
        try await api.logWaste(entry, form: "W-1")
        try await api.logWaste(entry)
        XCTAssertNotNil(KeyedMac.keys[0])
        XCTAssertNil(KeyedMac.keys[1], "a caller with no form sends no key, as before")
    }

    func testAKeyStillInFlightIsAskedAgainWithTheSameKey() async throws {
        let (api, restore) = client()
        defer { restore() }
        KeyedMac.inFlightFirst = true
        try await api.createOrder(draft("Bracket"), form: "F-9")
        XCTAssertEqual(KeyedMac.keys.count, 2, "the 409 is waited out, then answered")
        XCTAssertEqual(KeyedMac.keys[0], KeyedMac.keys[1])
    }

    func testOnlyA409WithRetryAfterIsWaitedOn() {
        func answer(_ status: Int, _ headers: [String: String]) -> URLResponse {
            HTTPURLResponse(url: URL(string: "http://x.invalid")!, statusCode: status, httpVersion: nil, headerFields: headers)!
        }
        XCTAssertEqual(KhaytAPIClient.inFlightWait(answer(409, ["Retry-After": "1"])), 1)
        XCTAssertEqual(KhaytAPIClient.inFlightWait(answer(409, ["Retry-After": "600"])), 5, "never longer than 5 s")
        XCTAssertNil(KhaytAPIClient.inFlightWait(answer(409, [:])), "another conflict is the server's answer")
        XCTAssertNil(KhaytAPIClient.inFlightWait(answer(422, ["Retry-After": "1"])))
        XCTAssertNil(KhaytAPIClient.inFlightWait(answer(201, [:])))
    }

    func testTheKeyIsInTheAgreedShape() {
        let (api, restore) = client()
        defer { restore() }
        let key = api.idempotency(form: "F", body: Data("{}".utf8))[KhaytAPIClient.idempotencyHeader] ?? ""
        XCTAssertTrue((1...64).contains(key.count))
        XCTAssertNil(key.range(of: "[^A-Za-z0-9-]", options: .regularExpression))
    }

    func testEveryCreateSheetHasItsForm() throws {
        let root = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views")
        for (file, call) in ["NewOrderSheet.swift": "createOrder(draft, form: form)",
                             "LogWasteSheet.swift": "logWaste(entry, form: form)",
                             "ExpenseSheet.swift": "addExpense(payload, form: form)",
                             "AddSpoolSheet.swift": "addSpools(draft: draft, form: form)"] {
            let src = try String(contentsOf: root.appending(path: file), encoding: .utf8)
            XCTAssertTrue(src.contains(call), file)
        }
    }
}

/// A Mac that keeps each create's key and body; it can time out the first.
final class KeyedMac: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var keys: [String?] = []
    nonisolated(unsafe) static var bodies: [Data] = []
    nonisolated(unsafe) static var timeOutFirst = false
    nonisolated(unsafe) static var inFlightFirst = false
    static func reset() { keys = []; bodies = []; timeOutFirst = false; inFlightFirst = false }
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "khayt-keyed.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        Self.keys.append(request.value(forHTTPHeaderField: "Idempotency-Key"))
        Self.bodies.append(Self.body(of: request))
        if Self.timeOutFirst {
            Self.timeOutFirst = false
            client?.urlProtocol(self, didFailWithError: URLError(.timedOut))
            return
        }
        if Self.inFlightFirst {
            Self.inFlightFirst = false
            let busy = HTTPURLResponse(url: request.url!, statusCode: 409, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json", "Retry-After": "1"])!
            client?.urlProtocol(self, didReceive: busy, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(#"{"error":"in-flight"}"#.utf8))
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        let path = request.url?.path ?? ""
        let reply = path == "/api/inventory"
            ? #"{"spool":{"id":"SP-\#(Self.keys.count)","material":"PETG","weight":1000}}"#
            : #"{"ok":true,"id":"X-\#(Self.keys.count)"}"#
        let response = HTTPURLResponse(url: request.url!, statusCode: 201, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(reply.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    /// URLSession hands a protocol the body as a stream.
    private static func body(of request: URLRequest) -> Data {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open(); defer { stream.close() }
        var data = Data(); var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let n = stream.read(&buffer, maxLength: buffer.count)
            if n <= 0 { break }
            data.append(buffer, count: n)
        }
        return data
    }
}
