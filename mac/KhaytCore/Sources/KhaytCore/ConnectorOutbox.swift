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
    /// `HOLD_RECHECK_MS`: how often a held event is looked at again.
    public static let holdRecheckMs: Double = 15 * 60 * 1000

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
        return (withQueued(list, item: .object(bare), nextAttemptAt: iso(nowMs + holdRecheckMs)), false)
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
        for k in ["fields", "domains", "scopes", "routes"] {
            let l = list(k)
            parts.append(String(l.count))
            parts += l
        }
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
    static func parseMs(_ v: JSONValue?) -> Double? {
        guard case .string(let s)? = v, !s.isEmpty else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return (d.timeIntervalSince1970 * 1000).rounded() }
        f.formatOptions = [.withInternetDateTime]
        if let d = f.date(from: s) { return (d.timeIntervalSince1970 * 1000).rounded() }
        return nil
    }
}
