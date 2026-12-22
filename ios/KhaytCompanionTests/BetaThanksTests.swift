import XCTest
@testable import KhaytCompanion

/// "Report a problem or idea…" (Figma 536:2): the Cloud contract of Dec 17,
/// as the phone reads it.
final class BetaThanksTests: XCTestCase {

    // MARK: - The shared vectors (lib/beta-thanks.js)

    /// The desktop's test/fixtures/beta-thanks-vectors.json, read from the repo
    /// when it is there. Until desktop PR #3439 lands it is not, and the copy
    /// in Fixtures/ (taken from the Electron lane's beta-thanks-report branch
    /// at 2f3df6988e34) stands in. Delete that copy once #3439 is on main.
    private func vectors() throws -> [String: Any] {
        let tests = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let repo = tests.deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("test/fixtures/beta-thanks-vectors.json")
        let copy = tests.appendingPathComponent("Fixtures/beta-thanks-vectors.json")
        let url = FileManager.default.fileExists(atPath: repo.path) ? repo : copy
        return try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func cases(_ name: String) throws -> [[String: Any]] {
        try XCTUnwrap(try vectors()[name] as? [[String: Any]], name)
    }

    func testTheSharedCheckVectors() throws {
        let all = try cases("check")
        XCTAssertEqual(all.count, 45)
        for c in all {
            let name = c["name"] as? String ?? "?"
            let input = c["input"] as? [String: Any] ?? [:]
            let f = input["form"] as? [String: Any] ?? [:]
            let ctx = input["ctx"] as? [String: Any] ?? [:]
            let shot = (f["shot"] as? [String: Any]).map { (type: $0["type"] as? String ?? "", size: ($0["size"] as? NSNumber)?.intValue ?? 0) }
            // JavaScript's `str()`: anything but a string is "".
            let form = BetaThanks.Form(kind: f["kind"] as? String, text: f["text"] as? String, handle: f["handle"] as? String,
                                       github: f["github"] as? String, showGithub: (f["showGithub"] as? Bool) == true && !(f["showGithub"] is String),
                                       shot: shot)
            let got = BetaThanks.check(form, needHandle: (ctx["needHandle"] as? Bool) == true)
            let expected = try XCTUnwrap(c["expected"] as? [String: Any], name)
            switch got {
            case .no(let field, let code):
                XCTAssertEqual(expected["ok"] as? Bool, false, name)
                XCTAssertEqual(expected["field"] as? String, field, name)
                XCTAssertEqual(expected["code"] as? String, code, name)
            case .ok(let fields):
                XCTAssertEqual(expected["ok"] as? Bool, true, name)
                let e = try XCTUnwrap(expected["fields"] as? [String: Any], name)
                XCTAssertEqual(e["kind"] as? String, fields.kind, name)
                XCTAssertEqual(e["text"] as? String, fields.text, name)
                XCTAssertEqual(e["handle"] as? String, fields.handle, name)
                XCTAssertEqual(e["github"] as? String, fields.github, name)
                XCTAssertEqual(e["showGithub"] as? Bool, fields.showGithub, name)
                XCTAssertEqual(Set(e.keys), Set(["kind", "text"] + (fields.handle == nil ? [] : ["handle"])
                                                 + (fields.github == nil ? [] : ["github", "showGithub"])), name)
            }
        }
    }

    func testTheSharedWebUrlVectors() throws {
        let all = try cases("webUrl")
        XCTAssertEqual(all.count, 8)
        for c in all {
            let input = c["input"] as? [String: Any] ?? [:]
            XCTAssertEqual(BetaThanks.webURLString(app: input["app"] as? String ?? "", version: input["version"] as? String ?? ""),
                           c["expected"] as? String, c["name"] as? String ?? "?")
        }
    }

    func testTheSharedOutcomeVectors() throws {
        let all = try cases("outcome")
        XCTAssertEqual(all.count, 24)
        for c in all {
            let name = c["name"] as? String ?? "?"
            let input = c["input"] as? [String: Any] ?? [:]
            let got = BetaThanks.outcome(status: (input["status"] as? NSNumber)?.intValue ?? 0,
                                         body: input["body"] as? [String: Any], retryAfter: input["retryAfter"] as? String)
            let e = try XCTUnwrap(c["expected"] as? [String: Any], name)
            switch got {
            case .sent(let handle, let closesAt):
                XCTAssertEqual(e["do"] as? String, "sent", name)
                XCTAssertEqual(e["handle"] as? String, handle, name)
                XCTAssertEqual(e["closesAt"] as? String, closesAt, name)
            case .field(let field, let code):
                XCTAssertEqual(e["do"] as? String, "field", name)
                XCTAssertEqual(e["field"] as? String, field, name)
                XCTAssertEqual(e["code"] as? String, code, name)
            case .web(let why):
                XCTAssertEqual(e["do"] as? String, "web", name)
                XCTAssertEqual(e["why"] as? String, why, name)
            case .unverified: XCTAssertEqual(e["do"] as? String, "unverified", name)
            case .wait(let minutes):
                XCTAssertEqual(e["do"] as? String, "wait", name)
                XCTAssertEqual((e["minutes"] as? NSNumber)?.intValue, minutes, name)
            case .error: XCTAssertEqual(e["do"] as? String, "error", name)
            }
        }
    }

    // MARK: - The page

    func testTheWebPageCarriesAppAndVersion() throws {
        XCTAssertEqual(BetaThanks.versionLabel(version: "1.0", build: "202612171630"), "1.0 (202612171630)")
        let url = BetaThanks.webURL(version: "1.0 (202612171630)")
        XCTAssertEqual(url.absoluteString, "https://khaytapp.com/beta-thanks/?app=iphone&version=1.0%20(202612171630)")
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

    // MARK: - What goes to Cloud

    func testTheFirstReportCarriesTheNameAndGithub() throws {
        var r = BetaThanks.Report()
        r.kind = .wording; r.text = "  The Arabic label is cut off  "; r.handle = " Sara "; r.github = "sara-o"; r.showGithub = true
        guard case .ok(let fields) = BetaThanks.check(BetaThanks.form(r), needHandle: true) else { return XCTFail("check") }
        let body = BetaThanks.body(fields, screenshot: nil, shopId: "shop_1", lang: "ar", version: "1.0 (1)")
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
        r.text = "Another problem with the total"; r.handle = "Sara"
        guard case .ok(let fields) = BetaThanks.check(BetaThanks.form(r), needHandle: false) else { return XCTFail("check") }
        let body = BetaThanks.body(fields, screenshot: nil, shopId: "shop_1", lang: "en", version: "1.0 (1)")
        let json = try XCTUnwrap(try JSONSerialization.jsonObject(with: body.data) as? [String: Any])
        XCTAssertNil(json["handle"], "the name is asked once")
        XCTAssertNil(json["github"], "an empty GitHub field is never sent: it means unchanged")
        XCTAssertEqual(json["kind"] as? String, "bug")
    }

    func testAScreenshotGoesAsMultipart() throws {
        let shot = Data([0x89, 0x50, 0x4E, 0x47, 1, 2, 3])
        let fields = BetaThanks.Fields(kind: "bug", text: "The screen froze on Save")
        let body = BetaThanks.body(fields, screenshot: shot, shopId: "shop_1", lang: "en", version: "1.0 (1)", boundary: "B")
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

    /// A phone held below its cloud account takes the web form: a staff phone
    /// signed in with the owner's account never acts as the owner here.
    func testTheCloudIsUsedOnlyByAPhoneNotHeldBelowItsAccount() {
        // Not paired with a Mac: the phone acts on the cloud role itself.
        for role in DeviceRole.ladder {
            XCTAssertTrue(BetaThanks.mayUseCloud(acting: role, cloudRole: role), role)
        }
        // Paired as an operator, signed in as the owner or a manager: web.
        XCTAssertFalse(BetaThanks.mayUseCloud(acting: "operator", cloudRole: "owner"))
        XCTAssertFalse(BetaThanks.mayUseCloud(acting: "operator", cloudRole: "manager"))
        XCTAssertFalse(BetaThanks.mayUseCloud(acting: "viewer", cloudRole: "owner"))
        XCTAssertFalse(BetaThanks.mayUseCloud(acting: "manager", cloudRole: "owner"))
        // Paired higher than the account: that member's own account, kept.
        XCTAssertTrue(BetaThanks.mayUseCloud(acting: "owner", cloudRole: "viewer"))
        XCTAssertTrue(BetaThanks.mayUseCloud(acting: "manager", cloudRole: "operator"))
        // A cloud role this build does not know counts as the owner's.
        XCTAssertTrue(BetaThanks.mayUseCloud(acting: "owner", cloudRole: "auditor"))
        XCTAssertFalse(BetaThanks.mayUseCloud(acting: "manager", cloudRole: "auditor"))
        XCTAssertFalse(BetaThanks.mayUseCloud(acting: "auditor", cloudRole: "viewer"))
    }

    /// The acting role the sheet asks about, from the pairing as the app reads it.
    func testAnOperatorPhoneSignedInAsTheOwnerActsAsAnOperator() {
        let acting = DeviceRole.acting(role: "operator", pairedByCode: true, heldByMac: true,
                                       cloudSignedIn: true, cloudRole: "owner")
        XCTAssertEqual(acting, "operator")
        XCTAssertFalse(BetaThanks.mayUseCloud(acting: acting, cloudRole: "owner"))
        let byCodeNoRole = DeviceRole.acting(role: nil, pairedByCode: true, heldByMac: true,
                                             cloudSignedIn: true, cloudRole: "owner")
        XCTAssertFalse(BetaThanks.mayUseCloud(acting: byCodeNoRole, cloudRole: "owner"))
        let cloudOnly = DeviceRole.acting(role: nil, pairedByCode: false, heldByMac: false,
                                          cloudSignedIn: true, cloudRole: "owner")
        XCTAssertTrue(BetaThanks.mayUseCloud(acting: cloudOnly, cloudRole: "owner"))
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
