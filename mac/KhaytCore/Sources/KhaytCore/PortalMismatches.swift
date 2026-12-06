import Foundation

/// Portal payments left UNRECORDED because they said another currency than the
/// job's (#3055): which still wait for the owner, and "Dismiss: I'll handle it
/// in Moyasar". `lib/portal-owner.js unresolvedMismatches` / `dismissMismatch`,
/// in Swift so the Mac and the iPhone run them without the engine. Held to
/// `test/fixtures/overpaid-vectors.json` (stories 21, 25–27) by
/// OverpaidVectorTests, and to the lib directly by PortalMismatchesTests.
public enum PortalMismatches {

    /// One mismatched payment still waiting.
    public struct Mismatch: Sendable, Equatable {
        public let key: String
        public let amount: Double
        public let paidIn: String
        public let currency: String
        public let day: String
    }

    /// JS truthiness of a stored field.
    static func truthy(_ v: JSONValue?) -> Bool {
        switch v {
        case .string(let s)?: return !s.isEmpty
        case .number(let n)?: return n != 0 && !n.isNaN
        case .bool(let b)?: return b
        case .object?, .array?: return true
        default: return false
        }
    }

    static func str(_ v: JSONValue?) -> String { if case .string(let s)? = v { return s }; return "" }

    /// `unresolvedMismatches(order)`: every `currency_mismatch` note not
    /// dismissed and not settled by a LATER note recording the same payment.
    /// A key that names one payment is settled by any later record under it;
    /// a `tok:` key (shared by every payment on the link) only by the same
    /// amount and currency. Empty on a voided, credited or cancelled job.
    public static func unresolved(_ order: JSONValue) -> [Mismatch] {
        guard case .object(let o) = order else { return [] }
        if truthy(o["voidedAt"]) || truthy(o["creditedAt"]) || o["status"] == .string("cancelled") { return [] }
        guard case .array(let seen)? = o["portalPayments"] else { return [] }
        var out: [Mismatch] = []
        for (at, raw) in seen.enumerated() {
            guard case .object(let m) = raw, m["outcome"] == .string("currency_mismatch"),
                  !truthy(m["dismissedAt"]) else { continue }
            let shared = str(m["key"]).hasPrefix("tok:")
            let settled = seen[(at + 1)...].contains { later in
                guard case .object(let p) = later, p["outcome"] != .string("currency_mismatch"),
                      p["key"] == m["key"] else { return false }
                if !shared { return true }
                let paidIn = p["paidIn"]
                return p["amount"] == m["amount"] && (!truthy(paidIn) || paidIn == m["paidIn"])
            }
            if settled { continue }
            let amount: Double = { if case .number(let n)? = m["amount"] { return n }; return 0 }()
            out.append(Mismatch(key: str(m["key"]), amount: amount, paidIn: str(m["paidIn"]),
                                currency: str(m["currency"]), day: str(m["day"])))
        }
        return out
    }

    /// `dismissMismatch(order, {key, amount, paidIn}, {now})`: stamps
    /// `dismissedAt` on the first matching undismissed note. Nothing is
    /// recorded and the key stays unconsumed. → whether one was found, and the
    /// job as written.
    public static func dismiss(_ order: JSONValue, key: String, amount: Double, paidIn: String,
                               now: String) -> (ok: Bool, order: JSONValue) {
        guard case .object(var o) = order, case .array(var seen)? = o["portalPayments"] else { return (false, order) }
        guard let at = seen.firstIndex(where: { raw in
            guard case .object(let p) = raw else { return false }
            return p["outcome"] == .string("currency_mismatch") && !truthy(p["dismissedAt"])
                && p["key"] == .string(key) && p["amount"] == .number(amount) && str(p["paidIn"]) == paidIn
        }), case .object(var note) = seen[at] else { return (false, order) }
        note["dismissedAt"] = .string(now)
        seen[at] = .object(note)
        o["portalPayments"] = .array(seen)
        return (true, .object(o))
    }
}
