import Foundation

/// A connector's outbox and its grant fingerprint: `lib/plugin-host.js`
/// (withQueued, withoutQueued, withFailed, withRetried, failedQueued,
/// dueQueued, withHeld) and `lib/plugin-manifest.js grantCanonical`, in Swift
/// (Turki, Dec 4: "No JavaScript"). Held to
/// `test/fixtures/connector-outbox-vectors.json`, which
/// `scripts/connector-outbox-vectors.js` writes from the lib.
///
/// The outbox is the `pluginOutbox` list in the book's settings: one entry per
/// event delivery, keyed by `delivery`, at most `cap` kept (the newest).
public enum ConnectorOutbox {

    /// `OUTBOX_CAP`
    public static let cap = 200
    /// `HOLD_MS`: how long an event for an unconfirmed connector waits before
    /// it becomes failed with `not_confirmed`.
    public static let holdMs: Double = 48 * 3600 * 1000

    static func object(_ v: JSONValue) -> [String: JSONValue]? {
        if case .object(let o) = v { return o }
        return nil
    }
    static func items(_ list: JSONValue) -> [JSONValue] {
        if case .array(let a) = list { return a }
        return []
    }
    static func delivery(_ v: JSONValue) -> JSONValue? { object(v)?["delivery"] }
    static func capped(_ a: [JSONValue]) -> JSONValue { .array(Array(a.suffix(cap))) }

    /// `withQueued(list, item, nextAttemptAt)`: the item, once, at the end.
    public static func withQueued(_ list: JSONValue, item: JSONValue, nextAttemptAt: String) -> JSONValue {
        let key = delivery(item)
        var out = items(list).filter { object($0) != nil && delivery($0) != key }
        var o = object(item) ?? [:]
        o["nextAttemptAt"] = .string(nextAttemptAt)
        out.append(.object(o))
        return capped(out)
    }

    /// `withoutQueued(list, delivery)`
    public static func withoutQueued(_ list: JSONValue, delivery key: String) -> JSONValue {
        .array(items(list).filter { object($0) != nil && delivery($0) != .string(key) })
    }

    /// `withFailed(list, item, at, message)`: kept, with `failed`, no next attempt.
    public static func withFailed(_ list: JSONValue, item: JSONValue, at: String, message: String) -> JSONValue {
        let key = delivery(item)
        var out = items(list).filter { object($0) != nil && delivery($0) != key }
        var o = object(item) ?? [:]
        o["failed"] = .object(["at": .string(at), "message": .string(message)])
        o["nextAttemptAt"] = nil
        out.append(.object(o))
        return capped(out)
    }

    /// `withRetried(list, delivery, nowIso)`: a failed item, due again now.
    public static func withRetried(_ list: JSONValue, delivery key: String, nowIso: String) -> JSONValue {
        .array(items(list).map { p in
            guard var o = object(p), o["delivery"] == .string(key), case .object? = o["failed"] else { return p }
            o["nextAttemptAt"] = .string(nowIso)
            o["failed"] = nil
            return .object(o)
        })
    }

    /// `failedQueued(list)`: the items the service turned down, newest last.
    public static func failedQueued(_ list: JSONValue) -> [JSONValue] {
        items(list).filter { p in
            guard let o = object(p), case .string? = o["delivery"], case .object? = o["failed"] else { return false }
            return true
        }
    }

    /// `dueQueued(list, nowMs)`: whose time has come; an unreadable time is due,
    /// a failed one never is.
    public static func dueQueued(_ list: JSONValue, nowMs: Double) -> [JSONValue] {
        items(list).filter { p in
            guard let o = object(p), case .string(let d)? = o["delivery"], !d.isEmpty else { return false }
            if case .object? = o["failed"] { return false }
            guard let at = parseMs(o["nextAttemptAt"]) else { return true }
            return at <= nowMs
        }
    }

    /// `withHeld(list, item, nowMs)` → `(list, expired)`: an event this computer
    /// may not send yet waits WITHOUT spending a try, `held.since` kept from the
    /// outbox's own copy; after `holdMs` it becomes failed `not_confirmed`.
    public static func withHeld(_ list: JSONValue, item: JSONValue, nowMs: Double) -> (list: JSONValue, expired: Bool) {
        let key = delivery(item)
        let prev = items(list).first { object($0) != nil && delivery($0) == key }
        var since: String? = nil
        if let prev, case .object(let held)? = object(prev)?["held"], case .string(let s)? = held["since"], parseMs(.string(s)) != nil {
            since = s
        }
        let start = since ?? iso(nowMs)
        var bare = object(item) ?? [:]
        bare["held"] = nil
        bare["failed"] = nil
        if nowMs - (parseMs(.string(start)) ?? nowMs) >= holdMs {
            return (withFailed(list, item: .object(bare), at: iso(nowMs), message: "not_confirmed"), true)
        }
        bare["held"] = .object(["since": .string(start)])
        // Looked at again only when the hold runs out: one write of the book.
        return (withQueued(list, item: .object(bare), nextAttemptAt: iso((parseMs(.string(start)) ?? nowMs) + holdMs)), false)
    }

    /// `withHeldDue(list, id, nowIso)`: this computer confirmed connector `id`,
    /// so every event held for it (and not failed) is due now, `held.since`
    /// kept, no try spent. Anything else untouched.
    public static func withHeldDue(_ list: JSONValue, id: String, nowIso: String) -> JSONValue {
        .array(items(list).map { p in
            guard var o = object(p), o["id"] == .string(id), object(o["held"] ?? .null) != nil,
                  object(o["failed"] ?? .null) == nil else { return p }
            o["nextAttemptAt"] = .string(nowIso)
            return .object(o)
        })
    }

    /// `grantRouteList(g)`: a grant's routes as it means them, strings only —
    /// its `routes` list when it has one, else each string field to each
    /// string domain and 'host secret:*' per domain, without repeats, in that
    /// order.
    public static func grantRouteList(_ granted: JSONValue) -> [String] {
        guard case .object(let g) = granted else { return [] }
        func strings(_ v: JSONValue?) -> [String] {
            guard case .array(let a)? = v else { return [] }
            return a.compactMap { if case .string(let s) = $0 { return s }; return nil }
        }
        if case .array? = g["routes"] { return strings(g["routes"]) }
        var out: [String] = [], seen = Set<String>()
        for h in strings(g["domains"]) {
            for r in strings(g["fields"]).map({ h + " " + $0 }) + [h + " secret:*"] where seen.insert(r).inserted { out.append(r) }
        }
        return out
    }

    /// `connectorShopKey(settings)`: which SHOP a device's yes belongs to —
    /// 'cloud:<origin>|<shopId>' for a book signed in to Khayt Cloud, else
    /// 'book:<bookId>', else '' (none yet). The origin is an ASCII http(s)
    /// URL's scheme and host, lowercased, with a port that is not the
    /// scheme's default; an IPv6 literal, a URL with spaces or anything else
    /// falls to the book.
    public static func connectorShopKey(_ settings: JSONValue) -> String {
        let s = object(settings) ?? [:]
        let c = object(s["cloud"] ?? .null) ?? [:]
        if case .string(let shopId)? = c["shopId"], !shopId.isEmpty, case .string(let url)? = c["url"],
           url.range(of: "^[Hh][Tt][Tt][Pp][Ss]?://[\\x21-\\x7e]+$", options: .regularExpression) != nil,
           let origin = httpOrigin(url) {
            return "cloud:" + origin + "|" + shopId
        }
        // A UUID only (8-4-4-4-12 hex, read lowercase), as the desktop keeps it.
        if case .string(let id)? = s["bookId"],
           id.range(of: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$", options: .regularExpression) != nil {
            return "book:" + id.lowercased()
        }
        return ""
    }

    static func httpOrigin(_ url: String) -> String? {
        guard let u = URLComponents(string: url), let scheme = u.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = u.host, !host.isEmpty, !host.hasPrefix("["), !host.contains(":") else { return nil }
        let port = u.port.flatMap { p in (scheme == "http" && p == 80) || (scheme == "https" && p == 443) ? nil : p }
        return scheme + "://" + host.lowercased() + (port.map { ":\($0)" } ?? "")
    }

    /// `grantWithin(next, confirmed)`: `next` asks for no more than
    /// `confirmed` — every field, domain, scope and route in it, and no more
    /// frequent refresh (none, or every as many minutes or more). The version
    /// is not compared. False when either is not an object.
    public static func grantWithin(_ next: JSONValue, _ confirmed: JSONValue) -> Bool {
        guard case .object(let n) = next, case .object(let c) = confirmed else { return false }
        func list(_ g: [String: JSONValue], _ k: String) -> [String] {
            guard case .array(let a)? = g[k] else { return [] }
            return a.compactMap { if case .string(let s) = $0 { return s }; return nil }
        }
        for k in ["fields", "domains", "scopes"] {
            let have = Set(list(c, k))
            if !list(n, k).allSatisfy(have.contains) { return false }
        }
        // Routes as each grant MEANS them: none listed is every field and
        // 'secret:*' to every domain (lib grantedRoutes). Whole pairs.
        let haveRoutes = Set(grantRouteList(confirmed))
        if !grantRouteList(next).allSatisfy(haveRoutes.contains) { return false }
        func every(_ g: [String: JSONValue]) -> Double {
            guard case .number(let r)? = g["refresh"], r.isFinite, r == r.rounded(.towardZero),
                  abs(r) <= 9_007_199_254_740_991, r > 0 else { return 0 }
            return r
        }
        if every(n) > 0 && (every(c) == 0 || every(n) < every(c)) { return false }
        return true
    }

    /// `grantCanonical(granted)`, form 'g2': the netstring list of ['g2',
    /// version, n, ...fields, n, ...domains, n, ...scopes, n, ...routes,
    /// refresh], each part as its UTF-16 length, ':', the part — what a device
    /// confirms before its own first send. Lists sorted by UTF-16 code unit,
    /// non-strings dropped; refresh only as a safe whole number, else 0.
    /// '' for no grant.
    public static func grantCanonical(_ granted: JSONValue) -> String {
        guard case .object(let g) = granted else { return "" }
        func list(_ k: String) -> [String] {
            guard case .array(let a)? = g[k] else { return [] }
            return a.compactMap { if case .string(let s) = $0 { return s }; return nil }
                .sorted { $0.utf16.lexicographicallyPrecedes($1.utf16) }   // JS sort(): UTF-16 order
        }
        var parts: [String] = ["g2", { if case .string(let s)? = g["version"] { return s }; return "" }()]
        for k in ["fields", "domains", "scopes"] {
            let l = list(k)
            parts.append(String(l.count))
            parts += l
        }
        let r = grantRouteList(granted).sorted { $0.utf16.lexicographicallyPrecedes($1.utf16) }
        parts.append(String(r.count))
        parts += r
        // Number.isSafeInteger: finite, whole, |n| ≤ 2^53 − 1. String(-0) is "0".
        let refresh: String = {
            guard case .number(let n)? = g["refresh"], n.isFinite, n == n.rounded(.towardZero),
                  abs(n) <= 9_007_199_254_740_991 else { return "0" }
            return String(Int64(n))
        }()
        parts.append(refresh)
        return parts.map { String($0.utf16.count) + ":" + $0 }.joined()
    }

    // MARK: - JavaScript dates, spelt out

    /// `new Date(ms).toISOString()`: UTC, milliseconds, `Z`.
    public static func iso(_ ms: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        f.timeZone = TimeZone(identifier: "UTC")
        return f.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

    /// `Date.parse(s)` for the ISO instants an outbox holds; nil when unreadable.
    /// `Date.parse(s)` for the forms an outbox can hold, as the vectors pin
    /// them (one pass under UTC, one under Asia/Riyadh):
    /// - ISO dates — `2026`, `2026-12`, `2026-12-02`, `+002026-12-02` — read
    ///   as UTC, as JS reads them;
    /// - ISO date-times (a fraction keeps its first three digits) with `Z`,
    ///   `z`, `±HH:MM` or `±HHMM`, or with NO offset — then in `timeZone`, as
    ///   JS reads them in local time;
    /// - RFC 1123 (`Wed, 02 Dec 2026 10:00:00 GMT`);
    /// - the other forms JS reads in local time: `2026-12-02 10:00(:00)`,
    ///   `2026/12/02` and `Dec 2 2026` (local midnight).
    /// ASCII digits only, nothing around it: Arabic-Indic digits, a bare
    /// number, padding or a non-string are unreadable (nil, JS's NaN). Nil
    /// also for a day or time out of range.
    public static func parseMs(_ v: JSONValue?, timeZone: TimeZone = .current) -> Double? {
        guard case .string(let s)? = v, !s.isEmpty, s.allSatisfy(\.isASCII) else { return nil }
        return isoMs(s, timeZone) ?? rfc1123Ms(s) ?? legacyMs(s, timeZone)
    }

    /// A wall-clock time in `tz` as UTC ms (two passes, for a change of
    /// offset near the moment).
    static func local(_ wallMs: Double, _ tz: TimeZone) -> Double {
        let first = wallMs - Double(tz.secondsFromGMT(for: Date(timeIntervalSince1970: wallMs / 1000))) * 1000
        return wallMs - Double(tz.secondsFromGMT(for: Date(timeIntervalSince1970: first / 1000))) * 1000
    }

    static func match(_ pattern: String, _ s: String) -> [String?]? {
        guard let re = try? NSRegularExpression(pattern: pattern),
              let m = re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) else { return nil }
        return (0..<m.numberOfRanges).map { i in Range(m.range(at: i), in: s).map { String(s[$0]) } }
    }

    /// Days since 1970-01-01 for a proleptic Gregorian date (H. Hinnant).
    static func days(_ y: Int, _ m: Int, _ d: Int) -> Int {
        let y2 = m <= 2 ? y - 1 : y
        let era = (y2 >= 0 ? y2 : y2 - 399) / 400
        let yoe = y2 - era * 400
        let doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146097 + doe - 719468
    }

    static func ms(_ y: Int, _ mo: Int, _ d: Int, _ h: Int, _ mi: Int, _ sec: Int, _ frac: Int, offsetMin: Int) -> Double? {
        let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
        let inMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
        guard (1...12).contains(mo), (1...inMonth[mo - 1]).contains(d),
              (0...24).contains(h), (0...59).contains(mi), (0...59).contains(sec),
              h < 24 || (mi == 0 && sec == 0 && frac == 0) else { return nil }
        let t = ((days(y, mo, d) * 24 + h) * 60 + mi - offsetMin) * 60 + sec
        return Double(t) * 1000 + Double(frac)
    }

    static func offset(_ z: String?) -> Int? {
        guard let z, !z.isEmpty, z != "Z", z != "z" else { return 0 }
        guard let p = match("^([+-])([0-9]{2}):?([0-9]{2})$", z), let hh = p[2].flatMap({ Int($0) }),
              let mm = p[3].flatMap({ Int($0) }), hh <= 23, mm <= 59 else { return nil }
        return (p[1] == "-" ? -1 : 1) * (hh * 60 + mm)
    }

    static func isoMs(_ s: String, _ tz: TimeZone) -> Double? {
        guard let p = match("^([0-9]{4}|\\+[0-9]{6})(?:-([0-9]{2})(?:-([0-9]{2}))?)?"
                            + "(?:T([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\\.([0-9]+))?)?([Zz]|[+-][0-9]{2}:?[0-9]{2})?)?$", s),
              let y = p[1].flatMap({ Int($0) }) else { return nil }
        let mo = p[2].flatMap { Int($0) } ?? 1, d = p[3].flatMap { Int($0) } ?? 1
        let h = p[4].flatMap { Int($0) } ?? 0, mi = p[5].flatMap { Int($0) } ?? 0, sec = p[6].flatMap { Int($0) } ?? 0
        let frac = p[7].map { Int(($0 + "00").prefix(3)) ?? 0 } ?? 0
        // A date-time with no offset is local time; a date alone is UTC.
        if p[4] != nil, p[8] == nil {
            return ms(y, mo, d, h, mi, sec, frac, offsetMin: 0).map { local($0, tz) }
        }
        guard let off = offset(p[8]) else { return nil }
        return ms(y, mo, d, h, mi, sec, frac, offsetMin: off)
    }

    /// The forms only JS's fallback reader takes, all in local time.
    static func legacyMs(_ s: String, _ tz: TimeZone) -> Double? {
        let months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
        if let p = match("^([0-9]{4})-([0-9]{2})-([0-9]{2}) ([0-9]{2}):([0-9]{2})(?::([0-9]{2}))?$", s),
           let y = p[1].flatMap({ Int($0) }), let mo = p[2].flatMap({ Int($0) }), let d = p[3].flatMap({ Int($0) }),
           let h = p[4].flatMap({ Int($0) }), let mi = p[5].flatMap({ Int($0) }) {
            return ms(y, mo, d, h, mi, p[6].flatMap { Int($0) } ?? 0, 0, offsetMin: 0).map { local($0, tz) }
        }
        if let p = match("^([0-9]{4})/([0-9]{1,2})/([0-9]{1,2})$", s),
           let y = p[1].flatMap({ Int($0) }), let mo = p[2].flatMap({ Int($0) }), let d = p[3].flatMap({ Int($0) }) {
            return ms(y, mo, d, 0, 0, 0, 0, offsetMin: 0).map { local($0, tz) }
        }
        if let p = match("^([A-Za-z]{3}) ([0-9]{1,2}) ([0-9]{4})$", s),
           let mon = p[1].flatMap({ months.firstIndex(of: $0.lowercased()) }),
           let d = p[2].flatMap({ Int($0) }), let y = p[3].flatMap({ Int($0) }) {
            return ms(y, mon + 1, d, 0, 0, 0, 0, offsetMin: 0).map { local($0, tz) }
        }
        return nil
    }

    static func rfc1123Ms(_ s: String) -> Double? {
        let months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
        guard let p = match("^(?:[A-Za-z]{3}, )?([0-9]{1,2}) ([A-Za-z]{3}) ([0-9]{4}) ([0-9]{2}):([0-9]{2})(?::([0-9]{2}))? (GMT|UTC|Z|[+-][0-9]{4})$", s),
              let d = p[1].flatMap({ Int($0) }), let mon = p[2].flatMap({ months.firstIndex(of: $0.lowercased()) }),
              let y = p[3].flatMap({ Int($0) }), let h = p[4].flatMap({ Int($0) }), let mi = p[5].flatMap({ Int($0) }) else { return nil }
        let zone = p[7] ?? ""
        guard let off = (zone == "GMT" || zone == "UTC") ? 0 : offset(zone) else { return nil }
        return ms(y, mon + 1, d, h, mi, p[6].flatMap { Int($0) } ?? 0, 0, offsetMin: off)
    }
}
