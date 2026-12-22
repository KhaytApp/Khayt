import Foundation
import Testing
@testable import KhaytCore

/// `BetaThanks` against `test/fixtures/beta-thanks-vectors.json`, the
/// desktop's `lib/beta-thanks.js` (check, webUrl, outcome), so the Mac, the
/// desktop and the iPhone read a report and the cloud's answers the same way.
struct BetaThanksVectorTests {

    static let repo = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()

    nonisolated(unsafe) static let root: [String: Any] = {
        guard let data = try? Data(contentsOf: repo.appending(path: "test/fixtures/beta-thanks-vectors.json")),
              let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
        return o
    }()

    static func cases(_ key: String) -> [[String: Any]] { (root[key] as? [[String: Any]]) ?? [] }

    /// `=== true` in JavaScript: a JSON true, not the string, not 1.
    static func isTrue(_ v: Any?) -> Bool {
        guard let n = v as? NSNumber else { return false }
        return CFGetTypeID(n) == CFBooleanGetTypeID() && n.boolValue
    }

    @Test("the fixture is there and has every section")
    func present() {
        #expect(Self.cases("check").count >= 40)
        #expect(Self.cases("webUrl").count >= 8)
        #expect(Self.cases("outcome").count >= 20)
    }

    @Test("check: the form, as lib/beta-thanks.js checks it", arguments: cases("check").indices)
    func check(_ i: Int) throws {
        let c = Self.cases("check")[i]
        let name = c["name"] as? String ?? "#\(i)"
        let input = c["input"] as? [String: Any] ?? [:]
        let f = input["form"] as? [String: Any] ?? [:]
        let ctx = input["ctx"] as? [String: Any] ?? [:]
        let shot = (f["shot"] as? [String: Any]).map {
            BetaThanks.Form.Shot(type: $0["type"] as? String ?? "", size: ($0["size"] as? NSNumber)?.intValue ?? 0)
        }
        let form = BetaThanks.Form(kind: f["kind"] as? String, text: f["text"] as? String,
                                   handle: f["handle"] as? String, github: f["github"] as? String,
                                   showGithub: Self.isTrue(f["showGithub"]), shot: shot)
        let got = BetaThanks.check(form, needHandle: Self.isTrue(ctx["needHandle"]))
        let want = c["expected"] as? [String: Any] ?? [:]
        if Self.isTrue(want["ok"]) {
            let fields = want["fields"] as? [String: Any] ?? [:]
            let expected = BetaThanks.Check.ok(
                kind: BetaThanks.Kind(rawValue: fields["kind"] as? String ?? "") ?? .bug,
                text: fields["text"] as? String ?? "",
                handle: fields["handle"] as? String, github: fields["github"] as? String,
                showGithub: fields["showGithub"].map { Self.isTrue($0) })
            #expect(got == expected, "\(name)")
        } else {
            #expect(got == .no(field: want["field"] as? String ?? "", code: want["code"] as? String ?? ""), "\(name)")
        }
    }

    @Test("webUrl: the app and the version, and nothing else", arguments: cases("webUrl").indices)
    func webUrl(_ i: Int) {
        let c = Self.cases("webUrl")[i]
        let input = c["input"] as? [String: Any] ?? [:]
        let got = BetaThanks.webURL(app: input["app"] as? String ?? "", version: input["version"] as? String ?? "")
        #expect(got.absoluteString == c["expected"] as? String, "\(c["name"] as? String ?? "")")
    }

    /// The Mac's outcome in the fixture's words.
    static func said(_ o: BetaThanks.Outcome) -> [String: String] {
        switch o {
        case .filed(let f):
            return ["do": "sent", "handle": f.handle ?? "<null>", "closesAt": f.closesAt ?? "<null>"]
        case .invalid(let field): return ["do": "field", "field": field, "code": "invalid"]
        case .handleRequired: return ["do": "field", "field": "handle", "code": "handle_required"]
        case .taken(let field): return ["do": "field", "field": field, "code": field + "_taken"]
        case .screenshotTooLarge: return ["do": "field", "field": "screenshot", "code": "shot_too_large"]
        case .screenshotType: return ["do": "field", "field": "screenshot", "code": "shot_type"]
        case .rateLimited(let s): return ["do": "wait", "minutes": String(BetaThanks.waitMinutes(s))]
        case .unverified: return ["do": "unverified"]
        case .web(let why):
            let snake = ["signedOut": "signed_out", "noAccount": "no_account", "notYet": "not_yet", "closed": "closed"]
            return ["do": "web", "why": snake[why.rawValue] ?? why.rawValue]
        case .me, .failed: return ["do": "error"]
        }
    }

    @Test("outcome: every answer the cloud gives, read the same way", arguments: cases("outcome").indices)
    func outcome(_ i: Int) throws {
        let c = Self.cases("outcome")[i]
        let input = c["input"] as? [String: Any] ?? [:]
        let body = input["body"].flatMap { $0 is NSNull ? nil : $0 }
            .flatMap { try? JSONSerialization.data(withJSONObject: $0) } ?? Data()
        let got = BetaThanks.outcome(status: (input["status"] as? NSNumber)?.intValue ?? 0, body: body,
                                     retryAfter: input["retryAfter"] as? String)
        let want = (c["expected"] as? [String: Any] ?? [:]).mapValues { v -> String in
            if v is NSNull { return "<null>" }
            if let n = v as? NSNumber { return n.stringValue }
            return v as? String ?? "\(v)"
        }
        #expect(Self.said(got) == want, "\(c["name"] as? String ?? "")")
    }
}
