import Foundation

/// WHAT A CAMERA SHOWS, AND HOW: the Swift twin of `lib/webcam.js cameraFeed`,
/// `mjpegStreamUrlFor`, `frameTag` and `frameIsNew`, held case for case to
/// `test/fixtures/camera-feed-vectors.json` (`CameraFeedVectorTests`), which
/// the desktop reads too (`test/camera-feed.test.js`). In KhaytCore so the
/// iPhone can run the same rule.
///
/// Every app asks at the printer's rate: a card every 2 s, the live view every
/// 1 s, each timed from the last answer. An MJPEG stream plays in the live view
/// only, or on a card when there is no still, and only when its address:
///
///   - is plain http(s), its streamType mjpeg (or unset);
///   - carries no user:password and no token, key or password parameter;
///   - passes the host pin the still passes (the printer's host, or a private
///     LAN address);
///   - is not on the printer's own host when that printer needs a key
///     (OctoPrint, PrusaLink, Bambu): a camera behind a key stays on the
///     still, whose key travels in a header and never in an address.
///
/// A player MUST refuse redirects (fail closed). Where Foundation's URL parser
/// and the browser's could disagree, this answers "no stream" and the camera
/// stays on its still: the safe side.
public enum CameraFeed {

    public static let cardEveryMs = 2000
    public static let liveEveryMs = 1000

    /// Where a camera is drawn (`CAMERA_PLACES`).
    public enum Place: String, Sendable { case card, live }

    /// What to show.
    public enum Feed: Equatable, Sendable {
        /// Play the MJPEG stream at this address.
        case stream(String)
        /// Ask for a still, then again `everyMs` after the answer.
        case poll(everyMs: Int)
    }

    /// `cameraFeed(machine, place, opts)`; nil is nothing to show. `place` is
    /// the vectors' string, so an unknown one is nothing too.
    public static func feed(machine: JSONValue?, place: String, canStream: Bool = true) -> Feed? {
        guard let where_ = Place(rawValue: place) else { return nil }
        return feed(machine: machine, place: where_, canStream: canStream)
    }

    public static func feed(machine: JSONValue?, place: Place, canStream: Bool = true) -> Feed? {
        guard hasCamera(machine) else { return nil }
        let still = snapshotUrl(machine)
        let stream = canStream ? mjpegStreamUrl(machine) : ""
        if !stream.isEmpty, place == .live || still.isEmpty { return .stream(stream) }
        if !still.isEmpty { return .poll(everyMs: place == .live ? liveEveryMs : cardEveryMs) }
        return nil
    }

    /// `mjpegStreamUrlFor`: the stream's address when an app may play it directly; "" otherwise.
    public static func mjpegStreamUrl(_ machine: JSONValue?) -> String {
        let m = object(machine)
        let w = object(m["webcam"])
        guard JSSemantics.truthy(w["enabled"]) else { return "" }
        let type = (JSSemantics.truthy(w["streamType"]) ? JSSemantics.text(w["streamType"]) : "mjpeg").lowercased()
        guard type == "mjpeg" else { return "" }
        let u = (JSSemantics.truthy(w["streamUrl"]) ? JSSemantics.text(w["streamUrl"]) : "")
            .trimmingCharacters(in: JSSemantics.jsWhitespace)
        guard u.range(of: "^https?://", options: [.regularExpression, .caseInsensitive]) != nil else { return "" }
        if hasUserinfo(u) || hasCredentialParam(u) { return "" }
        let api = m["printerApi"]
        guard hostAllowed(u, printerApi: api) else { return "" }
        if needsKey(api), hostOf(u) == printerHost(api) { return "" }
        return u
    }

    /// `frameTag`: a frame's SHA-256 as `sha256:<lowercase hex>`; "" for anything else.
    public static func frameTag(_ sha256Hex: String?) -> String {
        let h = (sha256Hex ?? "").trimmingCharacters(in: JSSemantics.jsWhitespace).lowercased()
        guard h.utf8.count == 64, h.utf8.allSatisfy({ (0x30...0x39).contains($0) || (0x61...0x66).contains($0) }) else { return "" }
        return "sha256:" + h
    }

    /// `frameIsNew`: draw this frame? Only the same non-empty tag again is skipped.
    public static func frameIsNew(lastTag: String?, tag: String?) -> Bool {
        let a = lastTag ?? "", b = tag ?? ""
        return !(!a.isEmpty && !b.isEmpty && a == b)
    }

    // MARK: - The shared module's helpers, as the rule reads them

    static func object(_ v: JSONValue?) -> [String: JSONValue] {
        if case .object(let o)? = v { return o }
        return [:]
    }

    /// `hasCamera`: on, with a still or a stream.
    static func hasCamera(_ machine: JSONValue?) -> Bool {
        let w = object(object(machine)["webcam"])
        return JSSemantics.truthy(w["enabled"]) && (JSSemantics.truthy(w["snapshotUrl"]) || JSSemantics.truthy(w["streamUrl"]))
    }

    /// `snapshotUrlFor`.
    static func snapshotUrl(_ machine: JSONValue?) -> String {
        let w = object(object(machine)["webcam"])
        guard JSSemantics.truthy(w["enabled"]), JSSemantics.truthy(w["snapshotUrl"]) else { return "" }
        return JSSemantics.text(w["snapshotUrl"])
    }

    /// `authHeadersFor(printerApi)` is not empty: the printer needs a key.
    static func needsKey(_ printerApi: JSONValue?) -> Bool {
        let p = object(printerApi)
        let type = JSSemantics.text(p["type"] ?? .string("")).lowercased()
        if type == "octoprint" || type == "prusalink" { return JSSemantics.truthy(p["apiKey"]) }
        if type == "bambu" { return JSSemantics.truthy(p["accessCode"]) }
        return false
    }

    /// The URL's host as `new URL(u).hostname` gives it, lowercased; "" when
    /// Foundation cannot read the address (which refuses it: fail closed).
    static func hostOf(_ url: String) -> String {
        guard let c = URLComponents(string: url), let host = c.host else { return "" }
        return host.lowercased()
    }

    /// `printerHost`: the printer's host, a scheme added when it has none.
    static func printerHost(_ printerApi: JSONValue?) -> String {
        let p = object(printerApi)
        let raw = (JSSemantics.truthy(p["host"]) ? JSSemantics.text(p["host"]) : "")
            .trimmingCharacters(in: JSSemantics.jsWhitespace)
        guard !raw.isEmpty else { return "" }
        let withScheme = raw.range(of: "^https?://", options: [.regularExpression, .caseInsensitive]) != nil
            ? raw : "http://" + raw
        return hostOf(withScheme)
    }

    /// `assertWebcamHostAllowed(...).ok`: http(s) or rtsp, to the printer's
    /// own host or a private LAN literal.
    static func hostAllowed(_ url: String, printerApi: JSONValue?) -> Bool {
        guard let c = URLComponents(string: url), let scheme = c.scheme?.lowercased(),
              ["http", "https", "rtsp"].contains(scheme) else { return false }
        let target = (c.host ?? "").lowercased()
        guard !target.isEmpty else { return false }
        let expected = printerHost(printerApi)
        guard !expected.isEmpty else { return false }
        if target == expected { return true }
        return isLanLiteral(target)
    }

    /// `isLanLiteral`: 10/8, 172.16/12, 192.168/16, or an fc00::/7 address.
    static func isLanLiteral(_ host: String) -> Bool {
        var h = host.lowercased()
        if h.hasPrefix("[") { h.removeFirst() }
        if h.hasSuffix("]") { h.removeLast() }
        let parts = h.split(separator: ".", omittingEmptySubsequences: false)
        if parts.count == 4, parts.allSatisfy({ (1...3).contains($0.count) && $0.allSatisfy(\.isASCII) && $0.allSatisfy(\.isNumber) }) {
            if parts.contains(where: { $0.count > 1 && $0.first == "0" }) { return false }
            let o = parts.compactMap { Int($0) }
            guard o.count == 4, o.allSatisfy({ (0...255).contains($0) }) else { return false }
            if o[0] == 10 { return true }
            if o[0] == 172, (16...31).contains(o[1]) { return true }
            return o[0] == 192 && o[1] == 168
        }
        let hex = Set("0123456789abcdef:")
        if !h.isEmpty, h.contains(":"), h.allSatisfy({ hex.contains($0) }) {
            return h.range(of: "^f[cd][0-9a-f]{0,2}:", options: .regularExpression) != nil
        }
        return false
    }

    /// `hasUserinfo`: `user[:pass]@` before the host, asked the three ways the
    /// shared module asks (tabs and line breaks stripped first).
    static func hasUserinfo(_ url: String) -> Bool {
        let s = url.replacingOccurrences(of: "[\t\n\r]", with: "", options: .regularExpression)
        if s.range(of: "^[a-z][a-z0-9+.-]*://[^/?#]*@", options: [.regularExpression, .caseInsensitive]) != nil { return true }
        if let c = URLComponents(string: s), (c.user?.isEmpty == false || c.password?.isEmpty == false) { return true }
        return s.range(of: #"^(https?|rtsp):[\\/]*[^\\/?#]*@"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    static let credentialParam = try! NSRegularExpression(
        pattern: "^(token|access_token|auth|authorization|api_?key|key|password|passwd|pass|pwd|secret|sig|signature|code|access_?code)$",
        options: [.caseInsensitive])

    /// `hasCredentialParam`: any query key that names a secret. An address
    /// Foundation cannot read counts as one (the module's `catch → true`).
    static func hasCredentialParam(_ url: String) -> Bool {
        guard let c = URLComponents(string: url) else { return true }
        // The keys as `URLSearchParams` reads them: `+` is a space, then percent-decoded.
        let query = c.percentEncodedQuery ?? ""
        for pair in query.split(separator: "&", omittingEmptySubsequences: true) {
            let rawKey = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? ""
            let key = (rawKey.replacingOccurrences(of: "+", with: " ").removingPercentEncoding) ?? rawKey
            let range = NSRange(key.startIndex..., in: key)
            if credentialParam.firstMatch(in: key, range: range) != nil { return true }
        }
        return false
    }
}
