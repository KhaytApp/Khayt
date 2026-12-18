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

    /// What the sheet does with Cloud's answer: `outcome` in lib/beta-thanks.js,
    /// held to the same vectors (test/fixtures/beta-thanks-vectors.json).
    enum Outcome: Error, Equatable {
        case sent(handle: String?, closesAt: String?)
        /// A field to fix; the sheet stays open.
        case field(String, code: String)
        /// The web page takes it (`signed_out`, `no_account`, `not_yet`, `closed`).
        case web(why: String)
        /// 403 unverified: verify the email, or the web page.
        case unverified
        /// 429: try again in this many minutes.
        case wait(minutes: Int)
        case error
    }

    /// What the sheet may send: `check` in lib/beta-thanks.js.
    struct Form {
        var kind: String?
        var text: String?
        var handle: String?
        var github: String?
        var showGithub: Bool = false
        var shot: (type: String, size: Int)?
    }

    /// The fields to send, trimmed: the name only when it is needed, the
    /// GitHub login only when one was typed (empty means "unchanged" to Cloud).
    struct Fields: Equatable {
        var kind: String
        var text: String
        var handle: String?
        var github: String?
        var showGithub: Bool?
    }

    enum Checked: Equatable {
        case ok(Fields)
        case no(field: String, code: String)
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
    /// May the sheet speak to Khayt Cloud as the account this phone signed in
    /// with? Only when whoever holds the phone is not kept below that account.
    /// A phone the Mac paired with a lower role (an operator's, say) but
    /// signed in to the cloud with the owner's account would otherwise set the
    /// owner's name on the helpers list, link or unlink their GitHub, and send
    /// verify mails to their address. Such a phone takes the web form instead,
    /// as the Mac does when its staff lock is on (Dev Hub, Dec 18).
    /// `acting` is `ConnectionSettings.effectiveRole`; a cloud role this build
    /// does not know is read as the owner's, so only an owner phone uses it.
    static func mayUseCloud(acting: String, cloudRole: String) -> Bool {
        let ladder = DeviceRole.ladder
        guard let held = ladder.firstIndex(of: acting) else { return false }
        let account = ladder.firstIndex(of: cloudRole) ?? 0
        return held <= account
    }

    static func webURL(version: String = versionLabel()) -> URL {
        URL(string: webURLString(app: "iphone", version: version)) ?? pageURL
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

    // MARK: - The shared rules (lib/beta-thanks.js)

    static let kinds = ["bug", "idea", "wording"]
    static let textMin = 10, textMax = 4000, handleMin = 2, handleMax = 24
    static let shotMax = 2 * 1024 * 1024
    static let shotTypes = ["image/png", "image/jpeg"]
    static let versionMax = 32

    /// Counted as JavaScript's `Array.from` counts: code points.
    private static func length(_ s: String) -> Int { s.unicodeScalars.count }

    /// `^[\p{L}\p{M}\p{N} _.\-]+$`
    private static func handleChars(_ s: String) -> Bool {
        !s.isEmpty && s.unicodeScalars.allSatisfy { u in
            switch u.properties.generalCategory {
            case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
                 .nonspacingMark, .spacingMark, .enclosingMark,
                 .decimalNumber, .letterNumber, .otherNumber: return true
            default: return " _.-".unicodeScalars.contains(u)
            }
        }
    }

    /// `^[A-Za-z0-9-]{1,39}$`
    private static func githubLogin(_ s: String) -> Bool {
        (1...39).contains(s.unicodeScalars.count) && s.unicodeScalars.allSatisfy {
            ("a"..."z").contains($0) || ("A"..."Z").contains($0) || ("0"..."9").contains($0) || $0 == "-"
        }
    }

    /// The first problem, on its field, in the sheet's order; or the fields to send.
    static func check(_ form: Form, needHandle: Bool) -> Checked {
        guard let kind = form.kind, kinds.contains(kind) else { return .no(field: "kind", code: "bad_kind") }
        let text = (form.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if length(text) < textMin { return .no(field: "text", code: "text_short") }
        if length(text) > textMax { return .no(field: "text", code: "text_long") }
        let handle = (form.handle ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if needHandle {
            if handle.isEmpty { return .no(field: "handle", code: "handle_required") }
            if length(handle) < handleMin || length(handle) > handleMax || !handleChars(handle) {
                return .no(field: "handle", code: "handle_bad")
            }
        }
        var github = (form.github ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if github.hasPrefix("@") { github.removeFirst() }
        if !github.isEmpty, !githubLogin(github) { return .no(field: "github", code: "github_bad") }
        if let shot = form.shot {
            if !shotTypes.contains(shot.type) { return .no(field: "screenshot", code: "shot_type") }
            if !(shot.size > 0) || shot.size > shotMax { return .no(field: "screenshot", code: "shot_too_large") }
        }
        return .ok(Fields(kind: kind, text: text, handle: needHandle ? handle : nil,
                          github: github.isEmpty ? nil : github, showGithub: github.isEmpty ? nil : form.showGithub))
    }

    /// The sheet's report as the shared rule reads it.
    static func form(_ report: Report) -> Form {
        Form(kind: report.kind.rawValue, text: report.text, handle: report.handle, github: report.github,
             showGithub: report.showGithub,
             shot: report.screenshot.map { (OrderPhotoPrep.isPNG($0) ? "image/png" : "image/jpeg", $0.count) })
    }

    /// Printable ASCII only, at most 32: anything else dropped, then cut.
    static func cleanVersion(_ version: String) -> String {
        String(String.UnicodeScalarView(version.unicodeScalars.filter { $0.value >= 0x20 && $0.value <= 0x7E }).prefix(versionMax))
    }

    /// `encodeURIComponent`.
    static func uriComponent(_ s: String) -> String {
        var allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")
        allowed.insert(charactersIn: "-_.!~*'()")
        return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
    }

    /// The web form for this app and build. Only the app and the version go
    /// in the address, never what was typed.
    static func webURLString(app: String, version: String) -> String {
        let a = ["desktop", "mac", "iphone"].contains(app) ? app : "desktop"
        let v = cleanVersion(version)
        return pageURL.absoluteString + "?app=" + uriComponent(a) + (v.isEmpty ? "" : "&version=" + uriComponent(v))
    }

    /// Cloud's answer, as the sheet acts on it. `status` 0 is no answer at all.
    static func outcome(status: Int, body: [String: Any]?, retryAfter: String?) -> Outcome {
        let b = body ?? [:]
        let reason = b["reason"] as? String ?? ""
        switch status {
        case 200, 201: return .sent(handle: b["handle"] as? String, closesAt: b["closesAt"] as? String)
        case 400:
            if reason == "handle-required" { return .field("handle", code: "handle_required") }
            let f = b["field"] as? String ?? ""
            return .field(["kind", "text", "handle", "github", "screenshot"].contains(f) ? f : "text", code: "invalid")
        case 401: return .web(why: "signed_out")
        case 403: return reason == "unverified" ? .unverified : .web(why: "no_account")
        case 404: return .web(why: "not_yet")
        case 503: return .web(why: "closed")
        case 409:
            switch reason {
            case "handle-required": return .field("handle", code: "handle_required")
            case "handle-taken": return .field("handle", code: "handle_taken")
            case "github-taken": return .field("github", code: "github_taken")
            default: return .error
            }
        case 413: return .field("screenshot", code: "shot_too_large")
        case 422: return .field("screenshot", code: "shot_type")
        case 429:
            // parseInt: the leading digits, if any.
            let digits = (retryAfter ?? "").trimmingCharacters(in: .whitespaces).prefix { $0.isASCII && $0.isNumber }
            let secs = Int(digits) ?? 0
            return .wait(minutes: secs > 0 ? (secs + 59) / 60 : 60)
        default: return .error
        }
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

    // MARK: - Words

    /// The words the sheet shows for a field to fix, a wait or an error.
    static func words(_ outcome: Outcome) -> String {
        switch outcome {
        case .field(let field, let code):
            switch (field, code) {
            case (_, "handle_taken"): return L10n.tr("beta.err.handle_taken")
            case (_, "github_taken"): return L10n.tr("beta.err.github_taken")
            case (_, "shot_too_large"): return L10n.tr("beta.err.shot_large")
            case (_, "shot_type"): return L10n.tr("beta.err.shot_type")
            case ("handle", _): return L10n.tr("beta.err.handle")
            case ("github", _): return L10n.tr("beta.err.github")
            case ("text", "text_short"), ("text", "text_long"): return L10n.tr("beta.err.text")
            default: return L10n.tr("beta.err.invalid")
            }
        case .wait(let minutes): return L10n.format("beta.err.rate", minutes)
        case .web: return L10n.tr("beta.err.web")
        case .unverified: return L10n.tr("beta.unverified.body")
        case .sent, .error: return L10n.tr("beta.err.error")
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
    static func body(_ fields: Fields, screenshot: Data?, shopId: String, lang: String,
                     version: String = versionLabel(), boundary: String = "khayt-" + UUID().uuidString) -> (contentType: String, data: Data) {
        var pairs: [(String, String)] = [("shopId", shopId), ("app", "iphone"), ("version", cleanVersion(version)),
                                         ("kind", fields.kind), ("text", fields.text), ("lang", lang == "ar" ? "ar" : "en")]
        if let h = fields.handle { pairs.append(("handle", h)) }
        if let g = fields.github {
            pairs.append(("github", g))
            pairs.append(("showGithub", fields.showGithub == true ? "true" : "false"))
        }
        guard let shot = screenshot else {
            var object: [String: Any] = [:]
            for (k, v) in pairs { object[k] = k == "showGithub" ? (v == "true") : v }
            let data = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data()
            return ("application/json", data)
        }
        var data = Data()
        func line(_ s: String) { data.append(Data((s + "\r\n").utf8)) }
        for (k, v) in pairs {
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
    /// One request's answer: anything but 200/201 is thrown as its `Outcome`.
    static func send(_ request: URLRequest, session: URLSession) async throws -> Data {
        let (data, response) = try await session.data(for: request)
        let http = response as? HTTPURLResponse
        let status = http?.statusCode ?? 0
        guard status == 200 || status == 201 else {
            let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            throw outcome(status: status, body: body, retryAfter: http?.value(forHTTPHeaderField: "Retry-After"))
        }
        return data
    }

    static func me(cloud: CloudSession, session: URLSession = CloudReader.session) async throws -> Me {
        let path = "/v1/beta-thanks/me?shopId=" + (cloud.shopId.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_.~"))) ?? "")
        let data = try await send(try request(base: cloud.url, token: cloud.token, method: "GET", path: path), session: session)
        return try JSONDecoder().decode(Me.self, from: data)
    }

    /// Send what `check` allowed. A refusal is thrown as its `Outcome`.
    static func report(_ fields: Fields, screenshot: Data?, lang: String, cloud: CloudSession,
                       session: URLSession = CloudReader.session) async throws {
        var r = try request(base: cloud.url, token: cloud.token, method: "POST", path: "/v1/beta-thanks/report")
        let body = body(fields, screenshot: screenshot, shopId: cloud.shopId, lang: lang)
        r.setValue(body.contentType, forHTTPHeaderField: "Content-Type")
        r.httpBody = body.data
        r.timeoutInterval = screenshot == nil ? 30 : 90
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
