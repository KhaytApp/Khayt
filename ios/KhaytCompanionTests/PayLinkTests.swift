import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Settings › Payment link (iPhone parity phase 2, signed frame 276:3 · A, B).
final class PayLinkTests: XCTestCase {

    func testThePaymentLinkPageAndTheCloudsWords() {
        XCTAssertEqual(SettingsRoute.payLink.group, .shop)
        XCTAssertEqual(SettingsRoute.payLink.destination, .page)
        XCTAssertEqual(L10n.tr(SettingsRoute.payLink.titleKey), "Payment link")
        XCTAssertEqual(KhaytAPIClient.payLinkWords(status: 400, reason: "bad-pay-link", error: "Use https."), "Use https.",
                       "the cloud's own sentence, as it says it")
        XCTAssertEqual(KhaytAPIClient.payLinkWords(status: 403, reason: "role", error: ""), L10n.tr("paylink.role"))
        XCTAssertEqual(KhaytAPIClient.payLinkWords(status: 500, reason: "", error: "boom"), L10n.tr("paylink.failed"))
    }

    func testTheWordsAreInEveryLanguage() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let en = try XCTUnwrap(NSDictionary(contentsOf: root.appending(path: "KhaytCompanion/Resources/en.lproj/Localizable.strings")) as? [String: String])
        let keys = en.keys.filter { $0.hasPrefix("paylink.") }
        XCTAssertEqual(keys.count, 14)
        for lang in ["ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let url = root.appending(path: "KhaytCompanion/Resources/\(lang).lproj/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], lang)
            for key in keys {
                XCTAssertFalse((table[key] ?? "").isEmpty, "\(lang) \(key)")
                XCTAssertEqual(table[key]?.components(separatedBy: "%").count, en[key]?.components(separatedBy: "%").count,
                               "\(lang) \(key): placeholders")
            }
        }
    }
}
