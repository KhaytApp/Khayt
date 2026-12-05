import Foundation

/// `lib/portal-owner.js portalPaymentQuestion`, native (payments design rev 3,
/// R1): BEFORE a portal payment is recorded, would it be skipped as `matched`
/// — the same figure the shop already typed in by hand, within three days?
/// Then a person is asked "Same payment, or another one?" and Another records
/// it with `another: true`. Pure: reads, never changes the job.
///
/// Held to `test/fixtures/portal-payment-vectors.json` (`expect.question`).
/// Amounts within ONE halala are the same, compared as whole halalas
/// (`Math.round(x * 100)`), never as floats.
public enum PortalPaymentQuestion {

    public static let matchDays = 3

    public struct Answer: Equatable, Sendable {
        /// Ask the person: the payment would otherwise be noted as `matched`.
        public let ask: Bool
        /// When not asking: what `recordPortalPayment` would do — `none`,
        /// `already`, `no_amount` or `record`.
        public let outcome: String?
        public let amount: Double?
        public let day: String?
        /// The job's `paidAt`, as recorded.
        public let recordedOn: String?

        public init(ask: Bool, outcome: String?, amount: Double?, day: String?, recordedOn: String?) {
            self.ask = ask; self.outcome = outcome; self.amount = amount; self.day = day; self.recordedOn = recordedOn
        }

        public static func not(_ outcome: String) -> Answer {
            Answer(ask: false, outcome: outcome, amount: nil, day: nil, recordedOn: nil)
        }
    }

    /// `items` and `pubToken` as the portal's response lists them; `today`
    /// the shop's `YYYY-MM-DD` for a payment with no time of its own; `zone`
    /// the zone a payment's moment is read as a day in (the app's own; UTC in
    /// the vectors).
    public static func ask(items: JSONValue, pubToken: String, order: JSONValue, today: String,
                           zone: TimeZone = .current) -> Answer {
        guard case .object(let o) = order else { return .not("none") }
        var item: [String: JSONValue]?
        if case .array(let list) = items {
            for case .object(let x) in list where jsString(x["token"]) == pubToken { item = x; break }
        }
        guard case .object(let payment)? = item?["payment"], payment["status"] == .string("paid") else {
            return .not("none")
        }
        let key = paymentKey(pubToken, payment)
        if case .array(let seen)? = o["portalPayments"],
           seen.contains(where: { if case .object(let p) = $0 { return p["key"] == .string(key) }; return false }) {
            return .not("already")
        }
        let amount = paymentAmount(payment, o)
        guard amount > 0 else { return .not("no_amount") }
        let day = localDay(payment["at"], zone: zone) ?? today
        if sameAsTypedByHand(o, amount: amount, day: day) {
            let recorded: String? = {
                switch o["paidAt"] {
                case .none, .null?: return nil
                case .string(let s)?: return s
                case .number(let n)?: return jsNumberString(n)
                case .bool(let b)?: return b ? "true" : "false"
                default: return nil
                }
            }()
            return Answer(ask: true, outcome: nil, amount: amount, day: day, recordedOn: recorded)
        }
        return .not("record")
    }

    // MARK: - The lib's helpers, as JavaScript reads them

    /// The provider's reference, else the moment the cloud took it, else the link.
    public static func paymentKey(_ pubToken: String, _ p: [String: JSONValue]) -> String {
        let ref = jsString(p["ref"]).trimmingCharacters(in: .whitespacesAndNewlines)
        if !ref.isEmpty { return "ref:" + ref }
        if let at = jsNumber(p["at"]), at > 0 { return "at:" + pubToken + ":" + jsNumberString(at) }
        return "tok:" + pubToken
    }

    /// The provider's figure when it gave one, else the deposit the link asked for; 0 when neither.
    static func paymentAmount(_ p: [String: JSONValue], _ order: [String: JSONValue]) -> Double {
        let said = jsString(p["amount"]).trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: ",", with: "")
        if said.range(of: #"^[0-9]+(\.[0-9]+)?$"#, options: .regularExpression) != nil, let n = Double(said), n > 0 {
            return cents(n)
        }
        if let asked = jsNumber(order["cloudDeposit"]), asked > 0 { return cents(asked) }
        return 0
    }

    /// The 3-day same-amount rule: the job's paid figure or its deposit within
    /// one halala of `amount`, and its `paidAt` within three days of `day`.
    static func sameAsTypedByHand(_ order: [String: JSONValue], amount: Double, day: String) -> Bool {
        let paid = jsNumber(order["paidAmount"]) ?? 0
        let halalas = jsRound(amount * 100)
        let byHand = [order["paidAmount"], order["depositAmount"]].contains { v in
            guard let n = jsNumber(v), n > 0 else { return false }
            return abs(jsRound(n * 100) - halalas) <= 1
        }
        guard paid > 0, byHand, let apart = daysApart(order["paidAt"], day) else { return false }
        return apart <= matchDays
    }

    /// `YYYY-MM-DD` of a moment in ms, in `zone`; nil for none.
    static func localDay(_ ms: JSONValue?, zone: TimeZone) -> String? {
        guard let n = jsNumber(ms), n > 0, n.isFinite else { return nil }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = zone
        let c = cal.dateComponents([.year, .month, .day], from: Date(timeIntervalSince1970: n / 1000))
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// Whole days between two `YYYY-MM-DD` days (their first ten characters), or nil.
    static func daysApart(_ a: JSONValue?, _ b: String) -> Int? {
        func day(_ s: String) -> Date? {
            let d = String(s.prefix(10))
            // ASCII digits only: `\d` also matches Arabic-Indic digits, which
            // `Int()` does not read, and indexing what was not parsed trapped
            // on every look (#3058 review 7). `Date.parse` reads ASCII only too.
            guard d.range(of: #"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"#, options: .regularExpression) != nil else { return nil }
            var cal = Calendar(identifier: .gregorian)
            cal.timeZone = TimeZone(identifier: "UTC")!
            let p = d.split(separator: "-").compactMap { Int($0) }
            guard p.count == 3 else { return nil }
            var c = DateComponents(); c.year = p[0]; c.month = p[1]; c.day = p[2]
            guard let date = cal.date(from: c) else { return nil }
            // `Date.parse` rolls an impossible day over (2026-02-30 is March 2); so does this.
            return date
        }
        guard case .string(let sa)? = a, let da = day(sa), let db = day(b) else { return nil }
        return abs(Int((da.timeIntervalSince(db) / 86_400).rounded()))
    }

    // MARK: - JavaScript's readings

    static func jsString(_ v: JSONValue?) -> String {
        switch v {
        case .string(let s)?: return s
        case .number(let n)?: return jsNumberString(n)
        case .bool(let b)?: return b ? "true" : "false"
        default: return ""
        }
    }

    static func jsNumber(_ v: JSONValue?) -> Double? {
        switch v {
        case .number(let n)?: return n.isFinite ? n : nil
        case .string(let s)?:
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            if t.isEmpty { return 0 }
            return Double(t).flatMap { $0.isFinite ? $0 : nil }
        case .bool(let b)?: return b ? 1 : 0
        case .null?: return 0
        default: return nil
        }
    }

    /// `String(n)` for the numbers a key can hold.
    static func jsNumberString(_ n: Double) -> String {
        n == n.rounded() && abs(n) < 1e15 ? String(Int64(n)) : String(n)
    }

    /// `Math.round`: half rounds up, also below zero.
    static func jsRound(_ n: Double) -> Double { (n + 0.5).rounded(.down) }
    static func cents(_ n: Double) -> Double { jsRound(n * 100) / 100 }
}
