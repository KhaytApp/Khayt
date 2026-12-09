import XCTest
@testable import KhaytCompanion

/// The computer refuses a phone's expense (409 `expense_refused`, #3006) when
/// today falls in a VAT return it has already filed, or its settings were reset
/// after a load problem. The phone must say which, never a generic failure, and
/// never look saved: the expense sheet closes only when `addExpense` returns.
@MainActor
final class ExpenseRefusedTests: XCTestCase {
    override func tearDown() { RefusingComputer.body = "" }

    private func client() -> (KhaytAPIClient, () -> Void) {
        let s = ConnectionSettings()
        let saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop)
        s.host = "khayt-refusing.invalid"; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        let api = KhaytAPIClient(settings: s, protocols: [RefusingComputer.self], withBook: false)
        return (api, { (s.host, s.port, s.pin, s.isPaired, s.isSampleShop) = saved })
    }

    private func refusal(_ body: String) async -> String? {
        RefusingComputer.body = body
        let (api, restore) = client()
        defer { restore() }
        let draft = ExpenseDraft(amount: 40, category: "materials", note: "", receiptBase64: "aGVsbG8=")
        do {
            try await api.addExpense(draft)
            XCTFail("a 409 must not look saved")
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    func testAFiledPeriodIsNamed() async {
        let said = await refusal(#"{"error":"expense_refused","reason":"filed_period","period":"2026-Q4"}"#)
        XCTAssertEqual(said, L10n.format("expense.refused.filed_period", "2026-Q4"))
        XCTAssertTrue(said?.contains("2026-Q4") == true)
    }

    func testAPeriodThatIsNotOneIsNotShown() async {
        let said = await refusal(#"{"error":"expense_refused","reason":"filed_period","period":"call 0500 now"}"#)
        XCTAssertEqual(said, L10n.tr("expense.refused.filed"))
        let none = await refusal(#"{"error":"expense_refused","reason":"filed_period","period":null}"#)
        XCTAssertEqual(none, L10n.tr("expense.refused.filed"))
    }

    func testLostOrMissingSettingsSayToCheckThem() async {
        let lost = await refusal(#"{"error":"expense_refused","reason":"settings_lost","period":null}"#)
        XCTAssertEqual(lost, L10n.tr("expense.refused.settings"))
        let none = await refusal(#"{"error":"expense_refused","reason":"no_settings","period":null}"#)
        XCTAssertEqual(none, L10n.tr("expense.refused.settings"))
    }

    func testAnUnknownReasonStillSaysItWasRefused() async {
        let said = await refusal(#"{"error":"expense_refused","reason":"something_new"}"#)
        XCTAssertEqual(said, L10n.tr("expense.refused.other"))
    }

    func testOnlyThisRefusalIsMapped() {
        let body = Data(#"{"error":"expense_refused","reason":"filed_period","period":"2026-Q4"}"#.utf8)
        XCTAssertNil(KhaytAPIClient.expenseRefusal(body, status: 400))
        XCTAssertNil(KhaytAPIClient.expenseRefusal(Data(#"{"error":"idempotency_in_flight"}"#.utf8), status: 409))
        XCTAssertNotNil(KhaytAPIClient.expenseRefusal(body, status: 409))
    }

    func testTheWordsAreInEveryLanguage() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let url = root.appending(path: "KhaytCompanion/Resources/\(lang).lproj/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], lang)
            for key in ["expense.refused.filed", "expense.refused.settings", "expense.refused.other"] {
                XCTAssertFalse((table[key] ?? "").isEmpty, "\(lang): \(key)")
            }
            let named = try XCTUnwrap(table["expense.refused.filed_period"], "\(lang): filed_period")
            XCTAssertEqual(named.components(separatedBy: "%@").count, 2, "\(lang): one %@")
        }
    }
}

/// A computer that refuses every expense with the 409 in `body`.
final class RefusingComputer: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var body = ""
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "khayt-refusing.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let response = HTTPURLResponse(url: request.url!, statusCode: 409, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(Self.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}
