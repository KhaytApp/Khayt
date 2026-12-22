import Foundation
import Testing
@testable import KhaytCore

/// `BetaThanks` against Khayt Cloud's beta thank-you contract (Dec 17, final):
/// `POST /v1/beta-thanks/report`, `GET` / `PATCH /v1/beta-thanks/me`, and
/// the answers that send a helper to khaytapp.com instead.
struct BetaThanksTests {

    static let base = "https://cloud.example.com"

    static func answering(_ code: Int, _ body: String, headers: [String: String]? = nil,
                          log: CloudPlansTests.Log = .init()) -> S3.Fetch {
        { r in
            log.requests.append(r)
            return (Data(body.utf8), HTTPURLResponse(url: r.url!, statusCode: code, httpVersion: nil, headerFields: headers)!)
        }
    }

    static func report(screenshot: Data? = nil) -> BetaThanks.Report {
        .init(shopId: "shop_ab", version: "4.0.0-beta.46 (132)", kind: .idea,
              text: "  A copy-last-job button would help.  ", handle: "Reem P.", github: "reem-prints",
              showGithub: true, screenshot: screenshot, lang: "en")
    }

    // MARK: - Every answer the contract names

    @Test("every status the contract names reads as its own outcome")
    func outcomes() {
        func o(_ s: Int, _ b: String, _ retry: String? = nil, me: Bool = false) -> BetaThanks.Outcome {
            BetaThanks.outcome(status: s, body: Data(b.utf8), retryAfter: retry, asMe: me)
        }
        #expect(o(201, #"{"ok":true,"id":"KR-2F81","handle":"Reem P.","scores":{},"closesAt":null}"#)
                == .filed(.init(id: "KR-2F81", handle: "Reem P.")))
        #expect(o(201, #"{"ok":true,"id":42}"#) == .filed(.init(id: "42")), "a numeric id is still the id")
        #expect(o(201, #"{"ok":true}"#) == .failed(status: 201), "a 201 with no id is not a filed report")
        #expect(o(400, #"{"reason":"invalid","field":"text"}"#) == .invalid(field: "text"))
        #expect(o(400, #"{"reason":"handle-required","field":"handle"}"#) == .handleRequired)
        #expect(o(401, #"{"reason":"signed-out"}"#) == .web(.signedOut))
        #expect(o(401, "") == .web(.signedOut))
        #expect(o(403, #"{"reason":"unverified"}"#) == .unverified)
        #expect(o(403, #"{"reason":"no-account"}"#) == .web(.noAccount), "a paired device's token")
        #expect(o(403, #"{"reason":"something-new"}"#) == .web(.noAccount), "an unknown 403 is no dead end")
        #expect(o(404, "Not Found") == .web(.notYet), "the route not deployed yet")
        #expect(o(409, #"{"reason":"handle-taken","field":"handle"}"#) == .taken(field: "handle"))
        #expect(o(409, #"{"reason":"github-taken","field":"github"}"#) == .taken(field: "github"))
        #expect(o(409, #"{"reason":"github-taken"}"#) == .taken(field: "github"))
        #expect(o(409, #"{"reason":"handle-required"}"#) == .handleRequired, "PATCH /me before the first report")
        #expect(o(413, #"{"error":"screenshot_too_large"}"#) == .screenshotTooLarge)
        #expect(o(422, #"{"error":"screenshot_type"}"#) == .screenshotType)
        #expect(o(429, #"{"error":"rate_limited"}"#, "120") == .rateLimited(retryAfter: 120))
        #expect(o(429, "", nil) == .rateLimited(retryAfter: nil))
        #expect(o(429, "", "soon") == .rateLimited(retryAfter: nil), "a Retry-After that is not seconds")
        #expect(o(503, #"{"reason":"closed"}"#) == .web(.closed))
        #expect(o(500, "") == .failed(status: 500))
        #expect(o(502, "<html>") == .failed(status: 502))
    }

    @Test("/me reads leniently; a pending GitHub link shows its code; a proven one does not")
    func me() throws {
        let pending = BetaThanks.outcome(status: 200, body: Data(#"""
            {"ok":true,"handle":"Reem P.","github":null,"githubPending":"reem-prints","githubCode":"7KQ2M9XD",
             "githubVerified":false,"showGithub":true,"points":14,"rank":3,"closesAt":null,"frozen":false}
            """#.utf8), asMe: true)
        guard case .me(let m) = pending else { Issue.record("not read as /me: \(pending)"); return }
        #expect(m.handle == "Reem P." && m.points == 14 && m.rank == 3 && m.showGithub)
        #expect(m.github == nil, "github stays null until it is proven")
        #expect(m.githubShown == "reem-prints")
        #expect(m.codeToPost == "7KQ2M9XD")
        #expect(m.closes == nil, "no date: Open until Khayt Cloud leaves beta")

        let proven = BetaThanks.Me(handle: "Reem P.", github: "reem-prints", githubCode: "7KQ2M9XD", githubVerified: true)
        #expect(proven.codeToPost == nil, "a proven link has nothing to post")
        #expect(BetaThanks.Me(handle: "x", githubCode: "7KQ2M9XD").codeToPost == nil, "a code with no pending login")

        let bare = BetaThanks.outcome(status: 200, body: Data(#"{"ok":true,"handle":null,"points":"lots","rank":null}"#.utf8), asMe: true)
        #expect(bare == .me(.init()), "a first-timer, and an odd field read as nothing")

        let dated = BetaThanks.Me(closesAt: "2027-01-31T21:00:00Z")
        #expect(dated.closes == Calendar.instant("2027-01-31T21:00:00Z"))
    }

    // MARK: - The requests

    @Test("a report with no screenshot is JSON, with the token, the trimmed text and every field")
    func jsonReport() throws {
        let r = try BetaThanks.reportRequest(Self.report(), base: Self.base + "/", token: "tok")
        #expect(r.url?.absoluteString == "https://cloud.example.com/v1/beta-thanks/report")
        #expect(r.httpMethod == "POST")
        #expect(r.value(forHTTPHeaderField: "Authorization") == "Bearer tok")
        #expect(r.value(forHTTPHeaderField: "Content-Type") == "application/json")
        let o = try #require(try JSONSerialization.jsonObject(with: r.httpBody ?? Data()) as? [String: Any])
        #expect(o["shopId"] as? String == "shop_ab")
        #expect(o["app"] as? String == "mac")
        #expect(o["version"] as? String == "4.0.0-beta.46 (132)")
        #expect(o["kind"] as? String == "idea")
        #expect(o["text"] as? String == "A copy-last-job button would help.")
        #expect(o["handle"] as? String == "Reem P.")
        #expect(o["github"] as? String == "reem-prints")
        #expect(o["showGithub"] as? Bool == true, "a JSON boolean, not the string")
        #expect(o["lang"] as? String == "en")
        #expect(o["screenshot"] == nil)

        var plain = Self.report(); plain.handle = "  "; plain.github = nil
        let p = try #require(try JSONSerialization.jsonObject(
            with: try BetaThanks.reportRequest(plain, base: Self.base, token: "t").httpBody ?? Data()) as? [String: Any])
        #expect(p["handle"] == nil && p["github"] == nil, "nothing sent for a name or a GitHub left blank")
    }

    @Test("with a screenshot it is multipart: every field, then the picture with its own type")
    func multipartReport() throws {
        let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3])
        let r = try BetaThanks.reportRequest(Self.report(screenshot: png), base: Self.base, token: "tok", boundary: "B0")
        #expect(r.value(forHTTPHeaderField: "Content-Type") == "multipart/form-data; boundary=B0")
        let body = try #require(r.httpBody)
        let text = String(decoding: body, as: UTF8.self)
        for field in ["shopId", "app", "version", "kind", "text", "lang", "handle", "github", "showGithub"] {
            #expect(text.contains("name=\"\(field)\"\r\n\r\n"), "\(field)")
        }
        #expect(text.contains("name=\"showGithub\"\r\n\r\ntrue\r\n"))
        #expect(text.contains("name=\"screenshot\"; filename=\"screenshot.png\"\r\nContent-Type: image/png\r\n\r\n"))
        #expect(body.range(of: png) != nil, "the picture's bytes go as they are")
        #expect(text.hasSuffix("--B0--\r\n"))

        let jpeg = Data([0xFF, 0xD8, 0xFF, 0xE0, 9])
        let j = String(decoding: try BetaThanks.reportRequest(Self.report(screenshot: jpeg), base: Self.base,
                                                               token: "t", boundary: "B1").httpBody ?? Data(), as: UTF8.self)
        #expect(j.contains("filename=\"screenshot.jpg\"\r\nContent-Type: image/jpeg"))
    }

    @Test("/me is asked for this shop; PATCH sends only what changes, and null unlinks")
    func meRequests() throws {
        let g = try BetaThanks.meRequest(base: Self.base, shopId: "shop a&b", token: "tok")
        #expect(g.url?.absoluteString == "https://cloud.example.com/v1/beta-thanks/me?shopId=shop%20a%26b")
        #expect(g.value(forHTTPHeaderField: "Authorization") == "Bearer tok")

        func body(_ r: URLRequest) throws -> [String: Any] {
            try #require(try JSONSerialization.jsonObject(with: r.httpBody ?? Data()) as? [String: Any])
        }
        let link = try BetaThanks.patchMeRequest(base: Self.base, shopId: "s", token: "t", github: .some("reem"), showGithub: nil)
        #expect(link.httpMethod == "PATCH")
        let l = try body(link)
        #expect(l["github"] as? String == "reem" && l["showGithub"] == nil && l["shopId"] as? String == "s")
        let unlink = try body(try BetaThanks.patchMeRequest(base: Self.base, shopId: "s", token: "t", github: .some(nil), showGithub: false))
        #expect(unlink["github"] is NSNull && unlink["showGithub"] as? Bool == false)
        let show = try body(try BetaThanks.patchMeRequest(base: Self.base, shopId: "s", token: "t", github: nil, showGithub: true))
        #expect(show.keys.contains("github") == false, "a GitHub not mentioned is left as it is")
    }

    @Test("send reads Retry-After off the answer, and a 404 is the web page")
    func sendReads() async throws {
        let log = CloudPlansTests.Log()
        let r = try BetaThanks.reportRequest(Self.report(), base: Self.base, token: "t")
        #expect(try await BetaThanks.send(r, fetch: Self.answering(429, "", headers: ["Retry-After": "90"], log: log))
                == .rateLimited(retryAfter: 90))
        #expect(log.requests.count == 1)
        #expect(try await BetaThanks.send(r, fetch: Self.answering(404, "")) == .web(.notYet))
        #expect(try await BetaThanks.send(r, asMe: true, fetch: Self.answering(200, #"{"handle":"R"}"#))
                == .me(.init(handle: "R")))
    }

    @Test("a plain http cloud is refused before the token goes anywhere")
    func httpsOnly() {
        #expect(throws: (any Error).self) { try BetaThanks.reportRequest(Self.report(), base: "http://cloud.example.com", token: "t") }
        #expect(throws: (any Error).self) { try BetaThanks.meRequest(base: "http://cloud.example.com", shopId: "s", token: "t") }
    }

    // MARK: - The web page and the rules

    @Test("the web page carries the app and the version and nothing else")
    func webPage() throws {
        let u = BetaThanks.webURL(version: "4.0.0-beta.46 (132)")
        let c = try #require(URLComponents(url: u, resolvingAgainstBaseURL: false))
        #expect(c.scheme == "https" && c.host == "khaytapp.com" && c.path == "/beta-thanks/")
        #expect(c.queryItems == [URLQueryItem(name: "app", value: "mac"), URLQueryItem(name: "version", value: "4.0.0-beta.46 (132)")])
        #expect(BetaThanks.webURL(app: "iphone", version: "1.2").absoluteString == "https://khaytapp.com/beta-thanks/?app=iphone&version=1.2")
    }

    @Test("text, name, GitHub and version are checked as the cloud checks them")
    func rules() {
        #expect(!BetaThanks.textReady("short one"))
        #expect(!BetaThanks.textReady("          123456789  "), "spaces do not count")
        #expect(BetaThanks.textReady("ten chars!"))
        #expect(BetaThanks.textReady(String(repeating: "a", count: 4000)))
        #expect(!BetaThanks.textReady(String(repeating: "a", count: 4001)))

        for ok in ["Re", "Reem P.", "ريم", "reem_prints-3", "名前テスト", String(repeating: "x", count: 24)] {
            #expect(BetaThanks.validHandle(ok), "\(ok)")
        }
        for bad in ["R", "", "reem@prints", "<b>", "a/b", String(repeating: "x", count: 25)] {
            #expect(!BetaThanks.validHandle(bad), "\(bad)")
        }
        #expect(BetaThanks.validGithub("reem-prints") && BetaThanks.validGithub(String(repeating: "a", count: 39)))
        #expect(!BetaThanks.validGithub("reem prints") && !BetaThanks.validGithub("") && !BetaThanks.validGithub(String(repeating: "a", count: 40)))

        #expect(BetaThanks.cleanVersion("4.0.0-beta.46 (132)") == "4.0.0-beta.46 (132)")
        #expect(BetaThanks.cleanVersion("4.0\u{2009}ü\n") == "4.0", "printable ASCII only")
        #expect(BetaThanks.cleanVersion(String(repeating: "9", count: 40)).count == 32)
        #expect(BetaThanks.lang("ar") == "ar" && BetaThanks.lang("de") == "en" && BetaThanks.lang("en") == "en")
    }
}

extension BetaThanksTests {
    @Test("the GitHub proof line is the cloud's exact words, never translated")
    func proofLine() {
        #expect(BetaThanks.proofLine("7KQ2M9XD") == "khayt-helper: 7KQ2M9XD")
    }
}
