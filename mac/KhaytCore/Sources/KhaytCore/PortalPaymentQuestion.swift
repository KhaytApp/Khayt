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
        return abs(Int(saturating: (da.timeIntervalSince(db) / 86_400).rounded()))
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

    /// A stored figure as JavaScript's `+v` reads it, nil when not a number.
    public static func number(_ v: JSONValue?) -> Double? { jsNumber(v) }

    /// `String(n)` for the numbers a key can hold.
    public static func jsNumberString(_ n: Double) -> String {
        n == n.rounded() && abs(n) < 1e15 ? String(Int64(n)) : String(n)
    }

    /// `Math.round`: half rounds up, also below zero.
    static func jsRound(_ n: Double) -> Double { (n + 0.5).rounded(.down) }
    static func cents(_ n: Double) -> Double { jsRound(n * 100) / 100 }

    // MARK: - "Same payment", noted (lib/portal-owner.js notePortalPaymentSame, #3068)

    /// The answer of `noteSame`: the job as written (unchanged when refused).
    public struct NotedSame: Sendable {
        public let ok: Bool
        /// `already` | `not_paid` | `no_amount` | `bad_key`
        public let refused: String?
        public let amount: Double
        public let order: JSONValue
    }

    /// How many portal notes a job keeps (`KEEP_PAYMENTS`).
    static let keepPayments = 50

    /// `lib/currencies.js minorDigits`: 2 unless the table says otherwise.
    public static func minorDigits(_ code: String) -> Int {
        ["KWD": 3, "BHD": 3, "OMR": 3, "TND": 3, "IQD": 3, "JOD": 3, "JPY": 0, "KRW": 0][code.uppercased()] ?? 2
    }

    /// The job's currency by the order-currency rule, for the app to say a
    /// figure in (`orderCurrency`).
    public static func jobCurrency(_ order: JSONValue, settings: [String: JSONValue], clients: [JSONValue]) -> String {
        guard case .object(let o) = order else { return jsString(settings["currency"]).isEmpty ? "SAR" : jsString(settings["currency"]) }
        return orderCurrency(o, settings: settings, clients: clients)
    }

    /// `lib/lan-quote-page.js quoteCurrency`: the same code, for the page a
    /// customer approves a quote on. Empty when no currency is set anywhere:
    /// "SAR" would be a guess there.
    public static func quoteCurrency(_ order: JSONValue, settings: [String: JSONValue], clients: [JSONValue]) -> String {
        guard case .object(let o) = order else { return "" }
        var customer = ""
        if case .string(let clientId)? = o["clientId"], !clientId.isEmpty {
            for case .object(let c) in clients where c["id"] == .string(clientId) { customer = jsString(c["currency"]); break }
        }
        if jsString(o["currency"]).isEmpty, customer.isEmpty, jsString(settings["currency"]).isEmpty { return "" }
        return orderCurrency(o, settings: settings, clients: clients)
    }

    /// A figure as whole minor units of `code` (half away from zero), for
    /// comparing two figures exactly: 600 and 600.0004 SAR are the same, 10.125
    /// and 10.126 KWD are not.
    public static func minorUnits(_ amount: Double, _ code: String) -> Int64 {
        let scale = pow(10.0, Double(minorDigits(code)))
        let n = (abs(amount) * scale).rounded()
        let units = Int64(Int(saturating: n))
        return amount < 0 ? -units : units
    }

    /// `KhaytOrderMoney.orderCurrency`: the job's own code, else its
    /// customer's, else the shop's (SAR when none is said).
    static func orderCurrency(_ o: [String: JSONValue], settings: [String: JSONValue], clients: [JSONValue]) -> String {
        let own = jsString(o["currency"])
        if !own.isEmpty, o["currency"] != nil, case .string = o["currency"] { return own }
        let shop: String = { let s = jsString(settings["currency"]); return s.isEmpty ? "SAR" : s }()
        guard case .string(let clientId)? = o["clientId"], !clientId.isEmpty else { return shop }
        for case .object(let c) in clients where c["id"] == .string(clientId) {
            let code = jsString(c["currency"])
            return code.isEmpty ? shop : code
        }
        return shop
    }

    /// `paymentAmount(payment, order, digits)`: at the job currency's own
    /// minor digits, so a dinar keeps its fils.
    static func paymentAmount(_ p: [String: JSONValue], _ order: [String: JSONValue], digits: Int) -> Double {
        let d = (0...3).contains(digits) ? digits : 2
        let scale = pow(10.0, Double(d))
        let round = { (v: Double) in jsRound(v * scale) / scale }
        let said = jsString(p["amount"]).trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: ",", with: "")
        if said.range(of: #"^[0-9]+(\.[0-9]+)?$"#, options: .regularExpression) != nil, let n = Double(said), n > 0 {
            return round(n)
        }
        if let asked = jsNumber(order["cloudDeposit"]), asked > 0 { return round(asked) }
        return 0
    }

    /// `notePortalPaymentSame`: the owner says this portal payment IS money
    /// already on the job ("Same payment"), even where the live rule would now
    /// record it. Its note is written `matched` and NO money is added; once per
    /// key. Refused when the key is already noted (a currency mismatch's note
    /// does not consume it), when the payment is not paid, when it has no
    /// amount, and when `key` is not this payment's (paymentKey with the page
    /// token: `pubToken`, else the job's `trackingToken`). Undo with
    /// `portalUndoPayment`, which takes a matched note off.
    public static func noteSame(order: JSONValue, key: String, payment: JSONValue,
                                settings: [String: JSONValue], clients: [JSONValue],
                                today: String, now: String?, pubToken: String? = nil,
                                zone: TimeZone = .current) -> NotedSame {
        let refuse = { (why: String) in NotedSame(ok: false, refused: why, amount: 0, order: order) }
        guard case .object(var o) = order, !key.isEmpty else { return refuse("bad_key") }
        guard case .object(let pay) = payment, pay["status"] == .string("paid") else { return refuse("not_paid") }
        let token = (pubToken?.isEmpty == false ? pubToken : nil) ?? jsString(o["trackingToken"])
        guard key == paymentKey(token, pay) else { return refuse("bad_key") }
        let seen: [JSONValue] = { if case .array(let a)? = o["portalPayments"] { return a }; return [] }()
        if seen.contains(where: { if case .object(let p) = $0 { return p["key"] == .string(key) && p["outcome"] != .string("currency_mismatch") }; return false }) {
            return refuse("already")
        }
        let code = orderCurrency(o, settings: settings, clients: clients)
        let amount = paymentAmount(pay, o, digits: minorDigits(code))
        guard amount > 0 else { return refuse("no_amount") }
        let day: String = { let d = localDay(pay["at"], zone: zone) ?? ""; return d.isEmpty ? today : d }()
        var entry: [String: JSONValue] = ["key": .string(key), "outcome": .string("matched"), "amount": .number(amount),
                                          "recorded": .number(0), "day": .string(day), "byOwner": .bool(true)]
        let ref = jsString(pay["ref"])
        if !ref.isEmpty, pay["ref"] != .bool(false) { entry["ref"] = .string(String(ref.utf16.prefix(120)) ?? ref) }
        if let now, !now.isEmpty { entry["at"] = .string(now) }
        o["portalPayments"] = .array(Array((seen + [.object(entry)]).suffix(keepPayments)))
        return NotedSame(ok: true, refused: nil, amount: amount, order: .object(o))
    }
}
