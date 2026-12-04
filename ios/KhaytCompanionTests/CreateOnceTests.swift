import XCTest
@testable import KhaytCompanion

/// A create runs once (Nov 30: on the Mac, a slow "take a job" and a second
/// tap made two identical jobs). Taking a request writes the job and the
/// conversion together, then delivers; a request no longer waiting is refused.
@MainActor
final class CreateOnceTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "create-once-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR")]),
            "printLog": .array([]),
            "waitingList": .array([.object(["id": .string("WL-1"), "project": .string("Desk tidy"),
                                            "clientName": .string("Noura"), "status": .string("waiting"),
                                            "rev": .number(1)])]),
        ], scope: nil)
        TakeMac.count = 0
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings { (s.host, s.port, s.pin, s.isPaired, s.isSampleShop) = saved }
        try? FileManager.default.removeItem(at: dir)
    }

    private func client() -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop)
        s.host = "khayt-take.invalid"; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        return KhaytAPIClient(settings: s, protocols: [TakeMac.self], book: book)
    }

    private func item() throws -> WaitingListItem {
        try JSONDecoder().decode(WaitingListItem.self,
                                 from: Data(#"{"id":"WL-1","project":"Desk tidy","clientName":"Noura","status":"waiting"}"#.utf8))
    }

    private func jobs() throws -> Int {
        guard case .array(let rows)? = try book.read()["printLog"] else { return 0 }
        return rows.count
    }

    func testTakingARequestMakesOneJobAndConvertsIt() async throws {
        let api = client()
        try await api.takeWaiting(try item())
        XCTAssertEqual(try jobs(), 1)
        XCTAssertFalse(KhaytAPIClient.stillWaiting("WL-1", in: try book.read()), "converted with the job")
    }

    func testASecondTakeIsRefusedAndMakesNoSecondJob() async throws {
        let api = client()
        let request = try item()
        try await api.takeWaiting(request)
        do {
            try await api.takeWaiting(request)
            XCTFail("a taken request is not taken again")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("intake.take.already"))
        }
        XCTAssertEqual(try jobs(), 1)
    }

    func testTwoTakesAtOnceMakeOneJob() async throws {
        let api = client()
        let request = try item()
        async let a: Void = api.takeWaiting(request)
        async let b: Void = api.takeWaiting(request)
        let first: Void? = try? await a
        let second: Void? = try? await b
        XCTAssertEqual([first, second].compactMap { $0 }.count, 1, "one take wins, the other is refused")
        XCTAssertEqual(try jobs(), 1)
    }

    /// Each create sheet refuses to run twice at once, not only its button.
    func testEverySaveGuardsItself() throws {
        let root = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views")
        let guards = [
            "NewOrderSheet.swift": "guard !isSaving else { return }",
            "ExpenseSheet.swift": "guard !isSaving else { return }",
            "LogWasteSheet.swift": "guard !isSaving else { return }",
            "AddSpoolSheet.swift": "guard !isUploading else { return }",
            "IntakeView.swift": "guard workingId == nil else { return }",
            "PortalCard.swift": "guard !sending else { return }",
            "OrderPhotosCard.swift": "guard allowedNow(), !busy else { return }",
        ]
        for (file, line) in guards {
            let src = try String(contentsOf: root.appending(path: file), encoding: .utf8)
            XCTAssertTrue(src.contains(line), "\(file): \(line)")
        }
    }

    func testTheWordsAreInEveryLanguage() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let url = root.appending(path: "KhaytCompanion/Resources/\(lang).lproj/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], lang)
            XCTAssertFalse((table["intake.take.already"] ?? "").isEmpty, lang)
        }
    }

    /// Review Dec 2, L12: the job and the conversion are one write, refused
    /// once the request is no longer waiting.
    func testTakingIsOneWriteAndRefusedOnceTaken() throws {
        var draft = NewOrderDraft()
        draft.project = "Desk tidy"
        let writer = BookWriter(book: book)
        let made = try writer.takeWaiting(id: "WL-1", draft: draft, machines: [])
        XCTAssertEqual(made["project"], .string("Desk tidy"))
        let store = try book.read()
        XCTAssertFalse(KhaytAPIClient.stillWaiting("WL-1", in: store))
        guard case .array(let jobs)? = store["printLog"] else { return XCTFail("no jobs") }
        XCTAssertEqual(jobs.count, 1)
        XCTAssertThrowsError(try writer.takeWaiting(id: "WL-1", draft: draft, machines: [])) {
            XCTAssertEqual($0 as? BookWriter.Refusal, .notWaiting)
        }
        guard case .array(let after)? = try book.read()["printLog"] else { return XCTFail("no jobs") }
        XCTAssertEqual(after.count, 1, "no second job")
    }
}

/// A Mac that takes every delta it is sent.
final class TakeMac: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var count = 0
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "khayt-take.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        Self.count += 1
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}
