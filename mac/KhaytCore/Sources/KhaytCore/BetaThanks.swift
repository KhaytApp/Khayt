import Foundation

/// The beta thank-you: a helper reports a problem or an idea from inside the
/// app, and the top five helpers get Khayt Cloud Creator for life.
///
/// Khayt Cloud's contract (Dec 17, Dev Hub approved; the Mac, desktop and
/// iPhone lanes all build to it):
///
/// - `POST /v1/beta-thanks/report`, with the app's Cloud token. JSON, or
///   multipart when a screenshot goes with it.
/// - `GET /v1/beta-thanks/me?shopId=…` and `PATCH /v1/beta-thanks/me`.
/// - 401, 403 `no-account`, 404 (the route is not deployed yet) and 503
///   (closed) all mean the helper finishes on the web page,
///   `khaytapp.com/beta-thanks/?app=mac&version=…`. Only the app and version
///   go in that address, never anything from the shop.
///
/// In KhaytCore, not KhaytApp, so the iPhone can send through the same rule.
/// Nothing here draws anything or reads the book.
public enum BetaThanks {

    // MARK: - What a report holds

    /// What the helper is reporting. The raw values are the cloud's.
    public enum Kind: String, CaseIterable, Sendable { case bug, idea, wording }

    public static let textMin = 10
    public static let textMax = 4000
    /// The cloud's cap on one screenshot, JPEG or PNG.
    public static let screenshotMax = 2 * 1024 * 1024
    public static let web = "https://khaytapp.com/beta-thanks/"

    public struct Report: Sendable, Equatable {
        public var shopId: String
        public var app: String
        public var version: String
        public var kind: Kind
        public var text: String
        /// Asked once, on the helper's first report; the cloud ignores it after.
        public var handle: String?
        public var github: String?
        public var showGithub: Bool
        /// PNG or JPEG bytes, or nil for none.
        public var screenshot: Data?
        public var lang: String

        public init(shopId: String, app: String = "mac", version: String, kind: Kind, text: String,
                    handle: String? = nil, github: String? = nil, showGithub: Bool = false,
                    screenshot: Data? = nil, lang: String) {
            self.shopId = shopId; self.app = app; self.version = version; self.kind = kind
            self.text = text; self.handle = handle; self.github = github; self.showGithub = showGithub
            self.screenshot = screenshot; self.lang = lang
        }
    }

    // MARK: - Checking it before it goes

    /// The text as it is sent: trimmed.
    public static func cleanText(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// Long enough to send and not past the cap. Counted in characters, as the
    /// cloud counts them.
    public static func textReady(_ s: String) -> Bool {
        let n = cleanText(s).unicodeScalars.count
        return n >= textMin && n <= textMax
    }

    /// 2 to 24 letters (any script), digits, spaces, `_`, `-` and `.` —
    /// counted in code points, as `lib/beta-thanks.js` counts them.
    public static func validHandle(_ s: String) -> Bool {
        let t = s.trimmingCharacters(in: .whitespaces)
        let n = t.unicodeScalars.count
        return n >= 2 && n <= 24 && t.range(of: #"^[\p{L}\p{M}\p{N} _.\-]+$"#, options: .regularExpression) != nil
    }

    /// A GitHub login as typed: trimmed, one leading `@` dropped.
    public static func cleanGithub(_ s: String) -> String {
        let t = s.trimmingCharacters(in: .whitespaces)
        return t.hasPrefix("@") ? String(t.dropFirst()) : t
    }

    /// The line a helper posts on GitHub to prove the login is theirs. Not a
    /// word to translate: the cloud looks for it as it is.
    public static func proofLine(_ code: String) -> String { "khayt-helper: " + code }

    // MARK: - The whole form (`lib/beta-thanks.js check`, its vectors)

    public struct Form: Sendable, Equatable {
        public var kind: String?
        public var text: String?
        public var handle: String?
        public var github: String?
        public var showGithub: Bool
        /// The picture's type and size, when one goes.
        public var shot: Shot?
        public struct Shot: Sendable, Equatable {
            public let type: String
            public let size: Int
            public init(type: String, size: Int) { self.type = type; self.size = size }
        }
        public init(kind: String?, text: String?, handle: String? = nil, github: String? = nil,
                    showGithub: Bool = false, shot: Shot? = nil) {
            self.kind = kind; self.text = text; self.handle = handle; self.github = github
            self.showGithub = showGithub; self.shot = shot
        }
    }

    /// What may be sent: the cleaned fields, or the first field that is wrong.
    public enum Check: Sendable, Equatable {
        case ok(kind: Kind, text: String, handle: String?, github: String?, showGithub: Bool?)
        case no(field: String, code: String)
    }

    /// The order is the desktop's: kind, text, name, GitHub, picture. The
    /// name is sent only while the account needs one; a GitHub field left
    /// empty (or a lone `@`) is not sent at all — empty means "unchanged" to
    /// the cloud; and "show it" goes only with a login.
    public static func check(_ f: Form, needHandle: Bool) -> Check {
        guard let raw = f.kind, let kind = Kind(rawValue: raw) else { return .no(field: "kind", code: "bad_kind") }
        let text = cleanText(f.text ?? "")
        let n = text.unicodeScalars.count
        if n < textMin { return .no(field: "text", code: "text_short") }
        if n > textMax { return .no(field: "text", code: "text_long") }
        let handle = (f.handle ?? "").trimmingCharacters(in: .whitespaces)
        if needHandle {
            if handle.isEmpty { return .no(field: "handle", code: "handle_required") }
            if !validHandle(handle) { return .no(field: "handle", code: "handle_bad") }
        }
        let github = cleanGithub(f.github ?? "")
        if !github.isEmpty, !validGithub(github) { return .no(field: "github", code: "github_bad") }
        if let shot = f.shot {
            if shot.type != "image/png" && shot.type != "image/jpeg" { return .no(field: "screenshot", code: "shot_type") }
            if shot.size <= 0 || shot.size > screenshotMax { return .no(field: "screenshot", code: "shot_too_large") }
        }
        return .ok(kind: kind, text: text, handle: needHandle ? handle : nil,
                   github: github.isEmpty ? nil : github, showGithub: github.isEmpty ? nil : f.showGithub)
    }

    /// Minutes to wait after a 429: the Retry-After seconds rounded up, at
    /// least one; an hour when the cloud gave none (or a date).
    public static func waitMinutes(_ retryAfter: Int?) -> Int {
        guard let s = retryAfter else { return 60 }
        return max(1, (s + 59) / 60)
    }

    /// A GitHub login: letters, digits and hyphens, 1 to 39.
    public static func validGithub(_ s: String) -> Bool {
        s.range(of: "^[A-Za-z0-9-]{1,39}$", options: .regularExpression) != nil
    }

    /// The version the cloud accepts: printable ASCII, at most 32.
    public static func cleanVersion(_ s: String) -> String {
        String(String(s.unicodeScalars.filter { $0.value >= 0x20 && $0.value < 0x7F }).prefix(32))
    }

    /// `ar` for an Arabic app, `en` for everything else — the cloud knows two.
    public static func lang(_ appLanguage: String) -> String { appLanguage.hasPrefix("ar") ? "ar" : "en" }

    // MARK: - The web page

    /// Where a helper finishes when the app cannot send: the app and the
    /// version, and nothing else.
    public static func webURL(app: String = "mac", version: String) -> URL {
        var c = URLComponents(string: web)!
        let v = cleanVersion(version)
        c.queryItems = [URLQueryItem(name: "app", value: ["desktop", "mac", "iphone"].contains(app) ? app : "desktop")]
            + (v.isEmpty ? [] : [URLQueryItem(name: "version", value: v)])
        return c.url!
    }

    // MARK: - The cloud's answers

    /// `GET`/`PATCH /v1/beta-thanks/me`. Every field read leniently.
    public struct Me: Decodable, Sendable, Equatable {
        public let handle: String?
        public let github: String?
        public let showGithub: Bool
        public let points: Int
        public let rank: Int?
        public let closesAt: String?
        public let frozen: Bool
        /// The GitHub login linked but not yet proven; `github` stays nil until it is.
        public let githubPending: String?
        /// The one-time code that proves it: 8 characters, A–Z and 2–9.
        public let githubCode: String?
        public let githubVerified: Bool?

        public init(handle: String? = nil, github: String? = nil, showGithub: Bool = false, points: Int = 0,
                    rank: Int? = nil, closesAt: String? = nil, frozen: Bool = false,
                    githubPending: String? = nil, githubCode: String? = nil, githubVerified: Bool? = nil) {
            self.handle = handle; self.github = github; self.showGithub = showGithub; self.points = points
            self.rank = rank; self.closesAt = closesAt; self.frozen = frozen
            self.githubPending = githubPending; self.githubCode = githubCode; self.githubVerified = githubVerified
        }

        enum CodingKeys: String, CodingKey {
            case handle, github, showGithub, points, rank, closesAt, frozen, githubPending, githubCode, githubVerified
        }
        public init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            handle = (try? c.decodeIfPresent(String.self, forKey: .handle)) ?? nil
            github = (try? c.decodeIfPresent(String.self, forKey: .github)) ?? nil
            showGithub = ((try? c.decodeIfPresent(Bool.self, forKey: .showGithub)) ?? nil) ?? false
            points = ((try? c.decodeIfPresent(Int.self, forKey: .points)) ?? nil) ?? 0
            rank = (try? c.decodeIfPresent(Int.self, forKey: .rank)) ?? nil
            closesAt = (try? c.decodeIfPresent(String.self, forKey: .closesAt)) ?? nil
            frozen = ((try? c.decodeIfPresent(Bool.self, forKey: .frozen)) ?? nil) ?? false
            githubPending = (try? c.decodeIfPresent(String.self, forKey: .githubPending)) ?? nil
            githubCode = (try? c.decodeIfPresent(String.self, forKey: .githubCode)) ?? nil
            githubVerified = (try? c.decodeIfPresent(Bool.self, forKey: .githubVerified)) ?? nil
        }

        /// The code to post on GitHub, while a link waits for its proof.
        public var codeToPost: String? {
            guard githubVerified != true, let pending = githubPending, !pending.isEmpty,
                  let code = githubCode, !code.isEmpty else { return nil }
            return code
        }

        /// The GitHub login to show in the field: the proven one, else the one waiting.
        public var githubShown: String? { github ?? githubPending }

        /// When the thank-you closes, or nil: "Open until Khayt Cloud leaves beta".
        public var closes: Date? { closesAt.flatMap(Calendar.instant) }
    }

    /// The 201: what was filed.
    public struct Filed: Decodable, Sendable, Equatable {
        public let id: String
        public let handle: String?
        public let closesAt: String?
        public init(id: String, handle: String? = nil, closesAt: String? = nil) {
            self.id = id; self.handle = handle; self.closesAt = closesAt
        }
        enum CodingKeys: String, CodingKey { case id, handle, closesAt }
        public init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            if let s = try? c.decode(String.self, forKey: .id) { id = s }
            else if let n = try? c.decode(Int.self, forKey: .id) { id = String(n) }
            else { id = "" }
            handle = (try? c.decodeIfPresent(String.self, forKey: .handle)) ?? nil
            closesAt = (try? c.decodeIfPresent(String.self, forKey: .closesAt)) ?? nil
        }
    }

    /// Why the helper is sent to the web page.
    public enum WebReason: String, Sendable, Equatable {
        /// 401 (`signed-out`), or no Cloud sign-in on this Mac.
        case signedOut
        /// 403 `no-account` — also a paired device's token.
        case noAccount
        /// 404: the route is not deployed yet.
        case notYet
        /// 503: closed.
        case closed
    }

    /// Every answer the sheet tells apart. Anything the contract does not
    /// name is `failed`, with its status, and the sheet stays open.
    public enum Outcome: Sendable, Equatable {
        case filed(Filed)
        case me(Me)
        case web(WebReason)
        /// 403 `unverified`: the account's email is not verified.
        case unverified
        /// 400 `invalid` on `field`.
        case invalid(field: String)
        /// 400 `handle-required` on the first report, or 409 `handle-required`
        /// on a PATCH before any report: the account needs a name for the list.
        case handleRequired
        /// 409 `handle-taken` / `github-taken`, on `field`.
        case taken(field: String)
        case screenshotTooLarge
        case screenshotType
        /// 429, with the Retry-After seconds when the cloud said.
        case rateLimited(retryAfter: Int?)
        case failed(status: Int)
    }

    /// The cloud's answer, read. `asMe` reads a 2xx as `/me` rather than as a filed report.
    public static func outcome(status: Int, body: Data, retryAfter: String? = nil, asMe: Bool = false) -> Outcome {
        let o = ((try? JSONSerialization.jsonObject(with: body)) as? [String: Any]) ?? [:]
        let reason = (o["reason"] as? String) ?? (o["error"] as? String) ?? ""
        let field = (o["field"] as? String) ?? ""
        switch status {
        case 200..<300:
            if asMe {
                guard let me = try? JSONDecoder().decode(Me.self, from: body) else { return .failed(status: status) }
                return .me(me)
            }
            guard let filed = try? JSONDecoder().decode(Filed.self, from: body), !filed.id.isEmpty else {
                return .failed(status: status)
            }
            return .filed(filed)
        case 400:
            if reason == "handle-required" { return .handleRequired }
            // A field the sheet does not have (the version, say) is said on the text.
            return .invalid(field: ["kind", "text", "handle", "github", "screenshot"].contains(field) ? field : "text")
        case 401: return .web(.signedOut)
        case 403:
            // Only `unverified` keeps the helper here; any other 403, the
            // web page — the contract names `no-account`, and a reason this
            // app has never heard of is no better answered by a dead end.
            return reason == "unverified" ? .unverified : .web(.noAccount)
        case 404: return .web(.notYet)
        case 409:
            if reason == "handle-required" { return .handleRequired }
            if reason == "handle-taken" { return .taken(field: "handle") }
            if reason == "github-taken" { return .taken(field: "github") }
            return .failed(status: status)
        case 413: return .screenshotTooLarge
        case 422: return .screenshotType
        case 429:
            let secs = retryAfter.flatMap { Int($0.trimmingCharacters(in: .whitespaces)) }
            return .rateLimited(retryAfter: secs.map { max(0, $0) })
        case 503: return .web(.closed)
        default: return .failed(status: status)
        }
    }

    // MARK: - Requests

    /// The report, as the request that carries it: JSON with no screenshot,
    /// multipart with one. `boundary` is injectable for a test.
    public static func reportRequest(_ r: Report, base: String, token: String,
                                     boundary: String = "khayt-" + UUID().uuidString) throws -> URLRequest {
        var request = try CloudPlans.plain(base, "/v1/beta-thanks/report")
        request.httpMethod = "POST"
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        var fields: [(String, String)] = [
            ("shopId", r.shopId), ("app", r.app), ("version", cleanVersion(r.version)),
            ("kind", r.kind.rawValue), ("text", cleanText(r.text)), ("lang", r.lang),
        ]
        if let h = r.handle?.trimmingCharacters(in: .whitespaces), !h.isEmpty { fields.append(("handle", h)) }
        let g = cleanGithub(r.github ?? "")
        if !g.isEmpty {
            fields.append(("github", g))
            fields.append(("showGithub", r.showGithub ? "true" : "false"))
        }

        guard let shot = r.screenshot else {
            var json: [String: Any] = [:]
            for (k, v) in fields { json[k] = v }
            if json["showGithub"] != nil { json["showGithub"] = r.showGithub }
            request.httpBody = try JSONSerialization.data(withJSONObject: json, options: [.sortedKeys])
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            return request
        }
        var body = Data()
        func line(_ s: String) { body.append(Data((s + "\r\n").utf8)) }
        for (k, v) in fields {
            line("--" + boundary)
            line("Content-Disposition: form-data; name=\"\(k)\"")
            line("")
            line(v)
        }
        let png = shot.starts(with: [0x89, 0x50, 0x4E, 0x47])
        line("--" + boundary)
        line("Content-Disposition: form-data; name=\"screenshot\"; filename=\"screenshot.\(png ? "png" : "jpg")\"")
        line("Content-Type: " + (png ? "image/png" : "image/jpeg"))
        line("")
        body.append(shot)
        line("")
        line("--" + boundary + "--")
        request.httpBody = body
        request.setValue("multipart/form-data; boundary=" + boundary, forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 60
        return request
    }

    public static func meRequest(base: String, shopId: String, token: String) throws -> URLRequest {
        var request = try CloudPlans.plain(base, "/v1/beta-thanks/me?shopId=" + shopId.uriComponent)
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        return request
    }

    /// `PATCH /me`: link or unlink a GitHub account (nil unlinks), or show it.
    public static func patchMeRequest(base: String, shopId: String, token: String,
                                      github: String??, showGithub: Bool?) throws -> URLRequest {
        var request = try CloudPlans.plain(base, "/v1/beta-thanks/me")
        request.httpMethod = "PATCH"
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        var json: [String: Any] = ["shopId": shopId]
        if let g = github { json["github"] = g ?? NSNull() }
        if let s = showGithub { json["showGithub"] = s }
        request.httpBody = try JSONSerialization.data(withJSONObject: json, options: [.sortedKeys])
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        return request
    }

    /// Send, and read the answer. A request that never reached the cloud
    /// throws; every answer it gave is an `Outcome`.
    public static func send(_ request: URLRequest, asMe: Bool = false, fetch: S3.Fetch) async throws -> Outcome {
        let (data, response) = try await fetch(request)
        let http = response as? HTTPURLResponse
        return outcome(status: S3.status(response), body: data,
                       retryAfter: http?.value(forHTTPHeaderField: "Retry-After"), asMe: asMe)
    }
}
