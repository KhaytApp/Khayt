import XCTest
@testable import KhaytCompanion

/// "Report a problem or idea…" (Figma 536:2): the Cloud contract of Dec 17,
/// as the phone reads it.
final class BetaThanksTests: XCTestCase {

    // MARK: - Cloud's answers

    func testWhatCloudCannotTakeGoesToTheWebPage() {
        let none = Data()
        XCTAssertEqual(BetaThanks.failure(status: 401, body: Data(#"{"reason":"signed-out"}"#.utf8)), .useWebPage)
        XCTAssertEqual(BetaThanks.failure(status: 403, body: Data(#"{"reason":"no-account"}"#.utf8)), .useWebPage)
        XCTAssertEqual(BetaThanks.failure(status: 404, body: none), .useWebPage, "the route before it is live")
        XCTAssertEqual(BetaThanks.failure(status: 503, body: Data(#"{"reason":"closed"}"#.utf8)), .useWebPage)
    }

    func testRefusalsTheSheetKeepsThePersonOn() {
        XCTAssertEqual(BetaThanks.failure(status: 403, body: Data(#"{"reason":"unverified"}"#.utf8)), .unverified)
        XCTAssertEqual(BetaThanks.failure(status: 400, body: Data(#"{"reason":"handle-required","field":"handle"}"#.utf8)), .handleRequired)
        XCTAssertEqual(BetaThanks.failure(status: 400, body: Data(#"{"reason":"invalid","field":"text"}"#.utf8)), .invalid(field: "text"))
        XCTAssertEqual(BetaThanks.failure(status: 409, body: Data(#"{"reason":"handle-taken","field":"handle"}"#.utf8)), .handleTaken)
        XCTAssertEqual(BetaThanks.failure(status: 409, body: Data(#"{"reason":"github-taken","field":"github"}"#.utf8)), .githubTaken)
        XCTAssertEqual(BetaThanks.failure(status: 413, body: Data()), .screenshotTooLarge)
        XCTAssertEqual(BetaThanks.failure(status: 422, body: Data()), .screenshotType)
        XCTAssertEqual(BetaThanks.failure(status: 429, body: Data()), .rateLimited)
        XCTAssertEqual(BetaThanks.failure(status: 500, body: Data()), .other(500))
    }

    // MARK: - The page

    func testTheWebPageCarriesAppAndVersion() throws {
        XCTAssertEqual(BetaThanks.versionLabel(version: "1.0", build: "202612171630"), "1.0 (202612171630)")
        let url = BetaThanks.webURL(version: "1.0 (202612171630)")
        let c = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
        XCTAssertEqual(c.host, "khaytapp.com")
        XCTAssertEqual(c.path, "/beta-thanks/")
        XCTAssertEqual(c.queryItems?.first { $0.name == "app" }?.value, "iphone")
        XCTAssertEqual(c.queryItems?.first { $0.name == "version" }?.value, "1.0 (202612171630)")
    }

    func testTheVersionStaysWithinCloudsLimit() {
        let long = BetaThanks.versionLabel(version: "1.0.0-beta.123456789", build: "2026121716301234567")
        XCTAssertLessThanOrEqual(long.count, 32)
        XCTAssertTrue(long.unicodeScalars.allSatisfy { $0.value >= 0x20 && $0.value < 0x7F })
    }

    // MARK: - Cloud's rules, checked before Send

    func testTextHandleAndGithubRules() {
        XCTAssertFalse(BetaThanks.textOK("too short"))
        XCTAssertTrue(BetaThanks.textOK("The total is wrong"))
        XCTAssertFalse(BetaThanks.textOK(String(repeating: "x", count: 4001)))
        XCTAssertTrue(BetaThanks.handleOK("Sara Al-Otaibi"))
        XCTAssertTrue(BetaThanks.handleOK("سارة العتيبي"), "letters of any script")
        XCTAssertFalse(BetaThanks.handleOK("S"))
        XCTAssertFalse(BetaThanks.handleOK("sara@shop"))
        XCTAssertTrue(BetaThanks.githubOK(""), "optional")
        XCTAssertTrue(BetaThanks.githubOK("sara-o"))
        XCTAssertFalse(BetaThanks.githubOK("sara_o"))
        XCTAssertFalse(BetaThanks.githubOK(String(repeating: "a", count: 40)))
    }

    // MARK: - What goes to Cloud

    func testTheFirstReportCarriesTheNameAndGithub() throws {
        var r = BetaThanks.Report()
        r.kind = .wording; r.text = "  The Arabic label is cut off  "; r.handle = " Sara "; r.github = "sara-o"; r.showGithub = true
        let body = BetaThanks.body(r, shopId: "shop_1", asksHandle: true, lang: "ar", version: "1.0 (1)")
        XCTAssertEqual(body.contentType, "application/json")
        let json = try XCTUnwrap(try JSONSerialization.jsonObject(with: body.data) as? [String: Any])
        XCTAssertEqual(json["shopId"] as? String, "shop_1")
        XCTAssertEqual(json["app"] as? String, "iphone")
        XCTAssertEqual(json["version"] as? String, "1.0 (1)")
        XCTAssertEqual(json["kind"] as? String, "wording")
        XCTAssertEqual(json["text"] as? String, "The Arabic label is cut off")
        XCTAssertEqual(json["lang"] as? String, "ar")
        XCTAssertEqual(json["handle"] as? String, "Sara")
        XCTAssertEqual(json["github"] as? String, "sara-o")
        XCTAssertEqual(json["showGithub"] as? Bool, true)
    }

    func testALaterReportAsksNothingAgain() throws {
        var r = BetaThanks.Report()
        r.text = "Another problem with the total"; r.handle = "Sara"; r.github = "sara-o"
        let body = BetaThanks.body(r, shopId: "shop_1", asksHandle: false, lang: "en", version: "1.0 (1)")
        let json = try XCTUnwrap(try JSONSerialization.jsonObject(with: body.data) as? [String: Any])
        XCTAssertNil(json["handle"])
        XCTAssertNil(json["github"])
        XCTAssertEqual(json["kind"] as? String, "bug")
    }

    func testAScreenshotGoesAsMultipart() throws {
        var r = BetaThanks.Report()
        r.text = "The screen froze on Save"
        r.screenshot = Data([0x89, 0x50, 0x4E, 0x47, 1, 2, 3])
        let body = BetaThanks.body(r, shopId: "shop_1", asksHandle: false, lang: "en", version: "1.0 (1)", boundary: "B")
        XCTAssertEqual(body.contentType, "multipart/form-data; boundary=B")
        let text = String(decoding: body.data, as: UTF8.self)
        XCTAssertTrue(text.contains("name=\"screenshot\"; filename=\"screenshot.png\""))
        XCTAssertTrue(text.contains("Content-Type: image/png"))
        XCTAssertTrue(text.contains("name=\"text\"\r\n\r\nThe screen froze on Save\r\n"))
        XCTAssertTrue(text.hasSuffix("--B--\r\n"))
    }

    // MARK: - The helpers list

    func testTheNameIsAskedOnlyOnTheFirstReport() throws {
        let first = try JSONDecoder().decode(BetaThanks.Me.self, from: Data(#"{"ok":true,"handle":null,"github":null,"showGithub":false,"closesAt":null}"#.utf8))
        XCTAssertTrue(first.asksHandle)
        let later = try JSONDecoder().decode(BetaThanks.Me.self, from: Data(#"{"ok":true,"handle":"Sara","github":null}"#.utf8))
        XCTAssertFalse(later.asksHandle)
    }

    func testAPendingGithubNameShowsItsCodeUntilVerified() throws {
        let pending = try JSONDecoder().decode(BetaThanks.Me.self, from: Data(
            #"{"handle":"Sara","github":null,"githubPending":"sara-o","githubCode":"7QK4M2PD","githubVerified":false}"#.utf8))
        XCTAssertEqual(pending.githubToProve, "7QK4M2PD")
        let verified = try JSONDecoder().decode(BetaThanks.Me.self, from: Data(
            #"{"handle":"Sara","github":"sara-o","githubPending":null,"githubCode":null,"githubVerified":true}"#.utf8))
        XCTAssertNil(verified.githubToProve)
        let none = try JSONDecoder().decode(BetaThanks.Me.self, from: Data(#"{"handle":"Sara"}"#.utf8))
        XCTAssertNil(none.githubToProve)
    }

    func testTheClosesLine() {
        XCTAssertEqual(BetaThanks.closesLine(nil), L10n.tr("beta.closes.open"))
        XCTAssertNotEqual(BetaThanks.closesLine("2027-03-31T00:00:00.000Z"), L10n.tr("beta.closes.open"))
        XCTAssertEqual(BetaThanks.closesLine("not a date"), L10n.tr("beta.closes.open"))
    }

    func testTheReportLanguage() {
        XCTAssertEqual(BetaThanks.lang(.ar, preferred: ["en"]), "ar")
        XCTAssertEqual(BetaThanks.lang(.de, preferred: ["ar"]), "en")
        XCTAssertEqual(BetaThanks.lang(.system, preferred: ["ar-SA"]), "ar")
        XCTAssertEqual(BetaThanks.lang(.system, preferred: ["fr-FR"]), "en")
    }

    // MARK: - No plan, price or upgrade words on the iPhone

    func testNoPlanOrPriceWordsInAnyLanguage() throws {
        let banned = ["creator", "plan", "price", "upgrade", "free", "lifetime", "for life", "subscription",
                      "خطة", "سعر", "ترقية", "مجان", "مدى الحياة", "اشتراك"]
        for lang in ["en", "ar"] {
            let path = try XCTUnwrap(Bundle(for: Self.self).path(forResource: "Localizable", ofType: "strings", inDirectory: nil, forLocalization: lang)
                                     ?? Bundle.main.path(forResource: "Localizable", ofType: "strings", inDirectory: nil, forLocalization: lang))
            let table = try XCTUnwrap(NSDictionary(contentsOfFile: path) as? [String: String])
            for (key, value) in table where key.hasPrefix("beta.") {
                let v = value.lowercased()
                for word in banned where key != "beta.shot.check" {
                    XCTAssertFalse(v.contains(word), "\(lang) \(key): \(value)")
                }
            }
        }
    }
}
