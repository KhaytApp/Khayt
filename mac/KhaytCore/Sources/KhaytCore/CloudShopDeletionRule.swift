import Foundation

/// A Khayt Cloud shop that is WAITING TO BE DELETED, or has been: the native twin of
/// `lib/cloud-shop-deletion.js`, held to test/fixtures/cloud-shop-deletion-vectors.json
/// (`CloudShopDeletionRuleTests`), so the desktop, the Mac and the phone say the same thing at the same
/// moment.
///
/// The memo is device-local and never travels in the book: it describes this device's account, not the
/// shop's records. A 401 never clears anything local.
public enum CloudShopDeletionRule {

    public static let reasonDeleting = "shop-deleting"
    /// While paused, how often to ask GET whether the deletion was cancelled elsewhere; and how long a 423
    /// that came after its own date holds pushes.
    public static let recheck: TimeInterval = 30 * 60

    /// What this device remembers. `heldUntil` only after a 423 at or after its own date.
    public struct Memo: Codable, Equatable, Sendable {
        public var deleteAfter: String?
        public var readOnly: Bool
        public var heldUntil: String?

        public init(deleteAfter: String? = nil, readOnly: Bool = false, heldUntil: String? = nil) {
            self.deleteAfter = deleteAfter; self.readOnly = readOnly; self.heldUntil = heldUntil
        }
        public static let blank = Memo()

        /// The memo as lib writes it: `deleteAfter` always (null when none), `heldUntil` only when set.
        public var json: JSONValue {
            var o: [String: JSONValue] = ["deleteAfter": deleteAfter.map(JSONValue.string) ?? .null, "readOnly": .bool(readOnly)]
            if let heldUntil { o["heldUntil"] = .string(heldUntil) }
            return .object(o)
        }
        /// A stored memo, read leniently (`clean`): an unreadable date is no date.
        public init(json: JSONValue?) {
            guard case .object(let o)? = json else { self = .blank; return }
            let d: String? = { if case .string(let s)? = o["deleteAfter"], CloudShopDeletionRule.time(s) != nil { return s }; return nil }()
            let h: String? = { if case .string(let s)? = o["heldUntil"], CloudShopDeletionRule.time(s) != nil { return s }; return nil }()
            self.init(deleteAfter: d, readOnly: o["readOnly"] == .bool(true), heldUntil: h)
        }
    }

    public enum Kind: String, Sendable {
        /// 423 shop-deleting: read-only until the memo's date.
        case deleting
        /// A 401 at or after a remembered date: ask GET /v1/account/delete-shop once, read by `afterCheck`.
        case check
        /// That GET refused too, and the date has passed (`offerSignIn`: a dead token looks the same).
        case deleted
        /// The delete POST's 401 reason "password".
        case wrongPassword = "wrong-password"
        /// Any other 401: sign in again.
        case signIn = "sign-in"
    }

    public struct Outcome: Equatable, Sendable {
        public let kind: Kind?
        public let memo: Memo
        public var offerSignIn: Bool = false
    }

    /// A cloud answer as the rules read it: its status and its JSON body.
    public struct Answer: Sendable {
        public let status: Int
        public let body: [String: JSONValue]
        public init(status: Int, body: [String: JSONValue] = [:]) { self.status = status; self.body = body }
        public init(status: Int, data: Data) {
            var b: [String: JSONValue] = [:]
            if case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: data) { b = o }
            self.init(status: status, body: b)
        }
    }

    // MARK: - Dates, as JavaScript reads and writes them

    /// `Date.parse` for the forms the cloud sends: a full ISO timestamp (with or without fractional
    /// seconds) or a bare `YYYY-MM-DD` (UTC midnight). Anything else is no date.
    static func time(_ s: String?) -> Date? {
        guard let s, !s.isEmpty else { return nil }
        if let d = Calendar.instant(s) { return d }
        let day = Date.ISO8601FormatStyle().year().month().day()
        if s.count == 10, let d = try? day.parse(s) { return d }
        return nil
    }
    /// `new Date(t).toISOString()`: milliseconds, Z.
    static func iso(_ d: Date) -> String {
        d.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true).year().month().day()
            .time(includingFractionalSeconds: true).timeZone(separator: .omitted).dateTimeSeparator(.standard))
            .replacingOccurrences(of: "+0000", with: "Z")
    }
    static func later(_ a: String?, _ b: String?) -> String? {
        guard let ta = time(a) else { return time(b) == nil ? nil : b }
        guard let tb = time(b) else { return a }
        return tb > ta ? b : a
    }

    // MARK: - The rules

    /// After GET /v1/account/delete-shop: pending:false forgets everything; pending:true takes the GET's
    /// date (the one to show) and does NOT by itself make the device read-only.
    public static func fromStatus(_ memo: Memo, body: [String: JSONValue]?) -> Memo {
        guard let body else { return memo }
        if body["pending"] == .bool(false) { return .blank }
        if body["pending"] == .bool(true), case .string(let d)? = body["deleteAfter"], time(d) != nil {
            return Memo(deleteAfter: d, readOnly: memo.readOnly, heldUntil: memo.heldUntil)
        }
        return memo
    }

    /// What a cloud answer means. `route` "delete-shop" for the POST that asks for the deletion.
    public static func classify(_ memo: Memo, _ answer: Answer, now: Date, route: String? = nil) -> Outcome {
        let reason: String? = { if case .string(let r)? = answer.body["reason"] { return r }; return nil }()
        if answer.status == 423, reason == reasonDeleting {
            let given: String? = { if case .string(let d)? = answer.body["deleteAfter"], time(d) != nil { return d }; return nil }()
            var m = Memo(deleteAfter: later(memo.deleteAfter, given), readOnly: true)
            if let when = time(m.deleteAfter) {
                if now >= when { m.heldUntil = iso(now.addingTimeInterval(recheck)) }
            } else {
                m.heldUntil = iso(now.addingTimeInterval(recheck))
            }
            return Outcome(kind: .deleting, memo: m)
        }
        if answer.status == 401 {
            if route == "delete-shop", reason == "password" { return Outcome(kind: .wrongPassword, memo: memo) }
            if let when = time(memo.deleteAfter), now >= when { return Outcome(kind: .check, memo: memo) }
            return Outcome(kind: .signIn, memo: memo)
        }
        return Outcome(kind: nil, memo: memo)
    }

    /// The GET asked after a `check`. Deleted only when it is refused too AND the date has passed.
    /// `answer` nil: no answer at all (offline, a 5xx), which is not proof.
    public static func afterCheck(_ memo: Memo, _ answer: Answer?, now: Date) -> Outcome {
        if let a = answer, a.status == 401, let when = time(memo.deleteAfter), now >= when {
            return Outcome(kind: .deleted, memo: memo, offerSignIn: true)
        }
        if let a = answer, a.status == 200 { return Outcome(kind: .signIn, memo: fromStatus(memo, body: a.body)) }
        return Outcome(kind: .signIn, memo: memo)
    }

    /// A write or read the cloud accepted (2xx): nothing remembered about a deletion stands.
    public static func accepted(_ memo: Memo) -> Memo { .blank }

    static func pausedUntil(_ m: Memo) -> Date? {
        let a = time(m.deleteAfter), b = time(m.heldUntil)
        guard let a else { return b }
        guard let b else { return a }
        return max(a, b)
    }
    /// Only after a refused write, and only until the later of its date and its hold.
    public static func pushesPaused(_ memo: Memo, now: Date) -> Bool {
        guard memo.readOnly, let until = pausedUntil(memo) else { return false }
        return now < until
    }
    /// Milliseconds until paused pushes may be tried again; 0 when not paused.
    public static func resumeIn(_ memo: Memo, now: Date) -> TimeInterval {
        guard pushesPaused(memo, now: now), let until = pausedUntil(memo) else { return 0 }
        return until.timeIntervalSince(now)
    }

    /// The word for a refused delete request or cancel: name, password, owner, a 409 reason, rate, failed.
    public static func refusalKey(_ answer: Answer) -> String {
        let reason: String = {
            if case .string(let r)? = answer.body["reason"] { return r }
            if case .string(let e)? = answer.body["error"] { return e }
            return ""
        }()
        switch answer.status {
        case 400: return "name"
        case 401 where reason == "password": return "password"
        case 403: return "owner"
        case 409 where ["account-required", "already-pending", "payment-open", "deleting-now"].contains(reason): return reason
        case 429: return "rate"
        default: return "failed"
        }
    }
}
