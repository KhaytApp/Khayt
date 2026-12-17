import Foundation
import KhaytCore

/// "Report a problem or idea…": a beta helper's report, sent to Khayt Cloud
/// (`POST /v1/beta-thanks/report`, the Cloud contract of Dec 17), or, when
/// Cloud cannot take it here, the same report on khaytapp.com/beta-thanks in
/// Safari.
///
/// The iPhone says "Thank you" and links to the page. It never names a plan,
/// a price or an upgrade: that is the page's to say.
enum BetaThanks {
    /// What a report is about. Cloud's words are `bug`, `idea` and `wording`;
    /// the person reads Problem, Idea and Wording.
    enum Kind: String, CaseIterable, Identifiable {
        case bug, idea, wording
        var id: String { rawValue }
        var titleKey: String { "beta.kind.\(rawValue)" }
    }

    /// The person's row on the helpers list (`GET /v1/beta-thanks/me`).
    struct Me: Decodable, Equatable {
        var handle: String?
        var github: String?
        var showGithub: Bool?
        var closesAt: String?
        var frozen: Bool?
        var githubCode: String?
        var githubVerified: Bool?
        /// The GitHub name given but not yet proven. `github` stays null until
        /// it is (Cloud contract, final additions).
        var githubPending: String?

        /// The name on the helpers list is asked once: on the first report.
        var asksHandle: Bool { (handle ?? "").trimmingCharacters(in: .whitespaces).isEmpty }
        /// A GitHub name given but not proven yet: the sheet shows the code to post.
        var githubToProve: String? {
            guard githubVerified != true, let pending = githubPending, !pending.isEmpty,
                  let code = githubCode, !code.isEmpty else { return nil }
            return code
        }
    }

    /// The report as the sheet holds it.
    struct Report: Equatable {
        var kind: Kind = .bug
        var text = ""
        var handle = ""
        var github = ""
        var showGithub = false
        var screenshot: Data?
    }

    /// What Cloud said no to, as the sheet can act on it.
    enum Failure: Error, Equatable {
        /// Signed out (401), no account (403 no-account), the route not live
        /// yet (404) or the thank-you closed (503): the web page takes it.
        case useWebPage
        /// 403 unverified: verify the email, or use the web page.
        case unverified
        case invalid(field: String)
        case handleRequired
        case handleTaken
        case githubTaken
        case screenshotTooLarge
        case screenshotType
        case rateLimited
        case other(Int)
    }

    // MARK: - The page

    static let pageURL = URL(string: "https://khaytapp.com/beta-thanks/")!

    /// The version as About shows it, "1.0 (202612171630)": the same string
    /// the Mac and the desktop send. Cloud takes at most 32 printable ASCII.
    static func versionLabel(version: String = DiagnosticsSheet.version, build: String = DiagnosticsSheet.build) -> String {
        let label = "\(version) (\(build))"
        let ascii = String(label.unicodeScalars.filter { $0.value >= 0x20 && $0.value < 0x7F }.map(Character.init))
        return String(ascii.prefix(32))
    }

    /// khaytapp.com/beta-thanks/?app=iphone&version=1.0%20(202612171630)
    static func webURL(version: String = versionLabel()) -> URL {
        var c = URLComponents(url: pageURL, resolvingAgainstBaseURL: false)!
        c.queryItems = [URLQueryItem(name: "app", value: "iphone"), URLQueryItem(name: "version", value: version)]
        return c.url ?? pageURL
    }

    /// Cloud takes `ar` or `en`: the language the app is showing.
    static func lang(_ app: AppLanguage = L10n.currentLanguage,
                     preferred: [String] = Locale.preferredLanguages) -> String {
        switch app {
        case .ar: return "ar"
        case .system: return (preferred.first ?? "").hasPrefix("ar") ? "ar" : "en"
        default: return "en"
        }
    }

    // MARK: - Rules the sheet checks before sending (Cloud's, from the contract)

    static func textOK(_ text: String) -> Bool {
        let n = text.trimmingCharacters(in: .whitespacesAndNewlines).count
        return n >= 10 && n <= 4000
    }

    /// 2 to 24: letters of any script, digits, space, `_`, `-`, `.`.
    static func handleOK(_ handle: String) -> Bool {
        let h = handle.trimmingCharacters(in: .whitespaces)
        guard (2...24).contains(h.count) else { return false }
        return h.unicodeScalars.allSatisfy { s in
            CharacterSet.letters.contains(s) || CharacterSet.decimalDigits.contains(s) || " _-.".unicodeScalars.contains(s)
        }
    }

    /// A GitHub login: `^[A-Za-z0-9-]{1,39}$`. Empty is no GitHub name.
    static func githubOK(_ login: String) -> Bool {
        let g = login.trimmingCharacters(in: .whitespaces)
        if g.isEmpty { return true }
        guard g.count <= 39 else { return false }
        return g.unicodeScalars.allSatisfy { ("a"..."z").contains($0) || ("A"..."Z").contains($0) || ("0"..."9").contains($0) || $0 == "-" }
    }

    /// The closes line: a date, or "Open until Khayt Cloud leaves beta".
    static func closesLine(_ closesAt: String?, locale: Locale = .current) -> String {
        guard let closesAt, let date = parseDate(closesAt) else { return L10n.tr("beta.closes.open") }
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = locale
        f.dateStyle = .long
        f.timeStyle = .none
        return L10n.format("beta.closes.on", f.string(from: date))
    }

    static func parseDate(_ s: String) -> Date? {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = iso.date(from: s) { return d }
        iso.formatOptions = [.withInternetDateTime]
        if let d = iso.date(from: s) { return d }
        iso.formatOptions = [.withFullDate]
        return iso.date(from: s)
    }

    // MARK: - Cloud's answers

    /// Cloud's refusal, from its status and body. Pure, for the tests.
    static func failure(status: Int, body: Data) -> Failure {
        let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
        let reason = json?["reason"] as? String ?? json?["error"] as? String
        let field = json?["field"] as? String ?? ""
        switch status {
        case 401, 404, 503: return .useWebPage
        case 403: return reason == "unverified" ? .unverified : .useWebPage
        case 400: return reason == "handle-required" ? .handleRequired : .invalid(field: field)
        case 409: return reason == "github-taken" ? .githubTaken : .handleTaken
        case 413: return .screenshotTooLarge
        case 422: return .screenshotType
        case 429: return .rateLimited
        default: return .other(status)
        }
    }

    /// The words the sheet shows for a refusal it keeps the person on.
    static func words(_ failure: Failure) -> String {
        switch failure {
        case .useWebPage: return L10n.tr("beta.err.web")
        case .unverified: return L10n.tr("beta.unverified.body")
        case .invalid(let field):
            switch field {
            case "text": return L10n.tr("beta.err.text")
            case "handle": return L10n.tr("beta.err.handle")
            case "github": return L10n.tr("beta.err.github")
            default: return L10n.tr("beta.err.invalid")
            }
        case .handleRequired: return L10n.tr("beta.err.handle")
        case .handleTaken: return L10n.tr("beta.err.handle_taken")
        case .githubTaken: return L10n.tr("beta.err.github_taken")
        case .screenshotTooLarge: return L10n.tr("beta.err.shot_large")
        case .screenshotType: return L10n.tr("beta.err.shot_type")
        case .rateLimited: return L10n.tr("beta.err.rate")
        case .other(let status): return L10n.format("beta.err.http", status)
        }
    }

    // MARK: - Requests

    /// A Khayt Cloud address plus a `/v1/` path, https only: the token goes
    /// in a header and is never sent in the clear.
    static func url(base: String, path: String) -> URL? {
        guard let b = URL(string: base), b.scheme == "https", b.host != nil else { return nil }
        var root = b.absoluteString
        while root.hasSuffix("/") { root.removeLast() }
        return URL(string: root + path)
    }

    static func request(base: String, token: String, method: String, path: String) throws -> URLRequest {
        guard let url = url(base: base, path: path) else { throw CloudReader.Failure.badAddress(base) }
        // The shop's internet switch is asked here, where the request is built.
        try OutboundGate.shared.require(.cloud)
        var r = URLRequest(url: url)
        r.httpMethod = method
        r.timeoutInterval = 30
        r.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        return r
    }

    /// The report's body: JSON, or multipart when a screenshot goes with it.
    static func body(_ report: Report, shopId: String, asksHandle: Bool, lang: String,
                     version: String = versionLabel(), boundary: String = "khayt-" + UUID().uuidString) -> (contentType: String, data: Data) {
        var fields: [(String, String)] = [("shopId", shopId), ("app", "iphone"), ("version", version),
                                          ("kind", report.kind.rawValue),
                                          ("text", report.text.trimmingCharacters(in: .whitespacesAndNewlines)),
                                          ("lang", lang == "ar" ? "ar" : "en")]
        let handle = report.handle.trimmingCharacters(in: .whitespaces)
        if asksHandle, !handle.isEmpty { fields.append(("handle", handle)) }
        let github = report.github.trimmingCharacters(in: .whitespaces)
        if asksHandle, !github.isEmpty {
            fields.append(("github", github))
            fields.append(("showGithub", report.showGithub ? "true" : "false"))
        }
        guard let shot = report.screenshot else {
            var object: [String: Any] = [:]
            for (k, v) in fields { object[k] = k == "showGithub" ? (v == "true") : v }
            let data = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data()
            return ("application/json", data)
        }
        var data = Data()
        func line(_ s: String) { data.append(Data((s + "\r\n").utf8)) }
        for (k, v) in fields {
            line("--\(boundary)")
            line("Content-Disposition: form-data; name=\"\(k)\"")
            line("")
            line(v)
        }
        let png = OrderPhotoPrep.isPNG(shot)
        line("--\(boundary)")
        line("Content-Disposition: form-data; name=\"screenshot\"; filename=\"screenshot.\(png ? "png" : "jpg")\"")
        line("Content-Type: \(png ? "image/png" : "image/jpeg")")
        line("")
        data.append(shot)
        line("")
        line("--\(boundary)--")
        return ("multipart/form-data; boundary=\(boundary)", data)
    }

    /// One request's answer: a refusal is thrown as `Failure`.
    static func send(_ request: URLRequest, session: URLSession) async throws -> Data {
        let (data, response) = try await session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else { throw failure(status: status, body: data) }
        return data
    }

    static func me(cloud: CloudSession, session: URLSession = CloudReader.session) async throws -> Me {
        let path = "/v1/beta-thanks/me?shopId=" + (cloud.shopId.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_.~"))) ?? "")
        let data = try await send(try request(base: cloud.url, token: cloud.token, method: "GET", path: path), session: session)
        return try JSONDecoder().decode(Me.self, from: data)
    }

    static func report(_ report: Report, asksHandle: Bool, lang: String, cloud: CloudSession,
                       session: URLSession = CloudReader.session) async throws {
        var r = try request(base: cloud.url, token: cloud.token, method: "POST", path: "/v1/beta-thanks/report")
        let body = body(report, shopId: cloud.shopId, asksHandle: asksHandle, lang: lang)
        r.setValue(body.contentType, forHTTPHeaderField: "Content-Type")
        r.httpBody = body.data
        r.timeoutInterval = report.screenshot == nil ? 30 : 90
        _ = try await send(r, session: session)
    }

    /// Send the email-verification code again, to the address this phone signed in with.
    static func requestVerify(email: String, base: String, session: URLSession = CloudReader.session) async throws {
        guard let url = url(base: base, path: "/v1/request-verify") else { throw CloudReader.Failure.badAddress(base) }
        try OutboundGate.shared.require(.cloud)
        var r = URLRequest(url: url)
        r.httpMethod = "POST"
        r.timeoutInterval = 30
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = try JSONSerialization.data(withJSONObject: ["email": email])
        _ = try await send(r, session: session)
    }
}
