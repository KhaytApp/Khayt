import Foundation

/// A customer page that did not go up, kept owed until it does: the rules of
/// `lib/portal-refresh.js` `republishFailed`, `republishSettled`,
/// `republishDue`, `republishAfterSignIn`, `pagesNotUpdated` and
/// `expiredQuotesToRepublish`, native, held to
/// `test/fixtures/portal-republish-vectors.json`.
///
/// Before this the Mac kept nothing: a republish that failed was said once and
/// lost, so the page, and the `due` the cloud matches payments against, could
/// stay on an old figure for good (#85).
///
/// A failed republish waits 1 min, doubling to a 1 h cap. A REFUSAL (an HTTP
/// 4xx other than 408 and 429) five times running stops it: nothing owed, the
/// job marked given up, which the owner is told. Any non-refusal restarts that
/// count. Given up stays given up until a success (a later refusal keeps it; a
/// later non-refusal is retried with the mark kept). A success settles all.
public enum PortalRepublish {

    public static let firstWaitMs: Double = 60 * 1000
    public static let maxWaitMs: Double = 60 * 60 * 1000
    public static let giveUpAfter = 5

    public static let keys = ["portalRepublishOwed", "portalRepublishTries", "portalRepublishNextAt",
                              "portalRepublishRefusals", "portalRepublishGaveUp"]

    /// What to leave on the job: each key set to a value, or removed (nil).
    public struct Fields: Equatable, Sendable {
        public var owed: Bool?
        public var tries: Int?
        public var nextAt: Double?
        public var refusals: Int?
        public var gaveUp: Bool?

        public init(owed: Bool? = nil, tries: Int? = nil, nextAt: Double? = nil,
                    refusals: Int? = nil, gaveUp: Bool? = nil) {
            self.owed = owed; self.tries = tries; self.nextAt = nextAt
            self.refusals = refusals; self.gaveUp = gaveUp
        }

        /// Assigned onto a record: every retry key written or removed.
        public func apply(to r: inout [String: JSONValue]) {
            func put(_ k: String, _ v: JSONValue?) { if let v { r[k] = v } else { r.removeValue(forKey: k) } }
            put("portalRepublishOwed", owed.map(JSONValue.bool))
            put("portalRepublishTries", tries.map { .number(Double($0)) })
            put("portalRepublishNextAt", nextAt.map(JSONValue.number))
            put("portalRepublishRefusals", refusals.map { .number(Double($0)) })
            put("portalRepublishGaveUp", gaveUp.map(JSONValue.bool))
        }

        /// Would assigning these change the record?
        public func changes(_ r: [String: JSONValue]) -> Bool {
            var copy = r
            apply(to: &copy)
            return copy != r
        }
    }

    /// A positive whole number the book holds, as `Number.isInteger(x) && x > 0`.
    static func count(_ v: JSONValue?) -> Int {
        guard case .number(let n)? = v, n.isFinite, n == n.rounded(), n > 0, n < 1e15 else { return 0 }
        return Int(n)
    }

    /// A 4xx other than 408 and 429: the same page would be refused again.
    public static func isRefusal(_ status: Int?) -> Bool {
        guard let s = status else { return false }
        return s >= 400 && s < 500 && s != 408 && s != 429
    }

    /// `republishFailed`: what a FAILED republish leaves on the job. `status`:
    /// the HTTP status, when the cloud answered one (nil: no answer).
    public static func failed(_ order: [String: JSONValue], status: Int?, nowMs: Double) -> Fields {
        let refused = isRefusal(status)
        let gaveUp = order["portalRepublishGaveUp"] == .bool(true)
        if gaveUp && refused { return Fields(gaveUp: true) }
        let tries = count(order["portalRepublishTries"]) + 1
        let refusals = refused ? count(order["portalRepublishRefusals"]) + 1 : 0
        if refusals >= giveUpAfter { return Fields(gaveUp: true) }
        let wait = min(firstWaitMs * pow(2, Double(tries - 1)), maxWaitMs)
        let now = nowMs.isFinite ? nowMs : 0
        return Fields(owed: true, tries: tries, nextAt: now + wait,
                      refusals: refusals > 0 ? refusals : nil, gaveUp: gaveUp ? true : nil)
    }

    /// `republishSettled`: a republish that went through, or has nothing left
    /// to publish, clears every retry key.
    public static let settled = Fields()

    /// `republishDue`: is a failed republish due another try at `nowMs`?
    public static func due(_ order: [String: JSONValue], nowMs: Double) -> Bool {
        guard order["portalRepublishOwed"] == .bool(true) else { return false }
        guard case .number(let at)? = order["portalRepublishNextAt"], at.isFinite else { return true }
        return !(at > (nowMs.isFinite ? nowMs : 0))
    }

    /// `republishAfterSignIn`: a refusal may have been an expired sign-in, so a
    /// give-up is cleared and owed ONE fresh try. Nil when the job was not given up.
    public static func afterSignIn(_ order: [String: JSONValue]) -> Fields? {
        guard order["portalRepublishGaveUp"] == .bool(true) else { return nil }
        return Fields(owed: true)
    }

    /// `pagesNotUpdated`: the jobs whose page the cloud refused to take.
    public static func pagesNotUpdated(_ orders: [JSONValue]) -> [JSONValue] {
        orders.filter { if case .object(let o) = $0 { return o["portalRepublishGaveUp"] == .bool(true) }; return false }
    }

    static func plainDay(_ v: JSONValue?) -> String? {
        guard case .string(let s)? = v, s.utf8.count == 10,
              s.range(of: "^[0-9]{4}-[0-9]{2}-[0-9]{2}\\z", options: .regularExpression) != nil else { return nil }
        return s
    }

    /// `expiredQuotesToRepublish`: published quotes whose last day has passed
    /// since their page was last published, so the deposit `due` must come
    /// off. Owed once per expiry date (`portalExpiryPublished`). `today`: the
    /// shop's local YYYY-MM-DD.
    public static func expiredQuotes(_ orders: [JSONValue], today: String) -> [JSONValue] {
        guard plainDay(.string(today)) != nil else { return [] }
        return orders.filter {
            guard case .object(let o) = $0, o["status"] == .string("quote"), o["cloudPublished"] == .bool(true),
                  o["portalTakedownPending"] != .bool(true),
                  case .string(let tok)? = o["trackingToken"], !tok.isEmpty,
                  let expires = plainDay(o["quoteExpiresAt"]), expires < today else { return false }
            return o["portalExpiryPublished"] != .string(expires)
        }
    }
}
