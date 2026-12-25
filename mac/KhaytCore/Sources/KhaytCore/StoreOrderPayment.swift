import Foundation

/// What a web store's order says of its payment, as the job is made from it (`lib/webstore-order.js`
/// `paidState`, `storeState`, `receivedInFull`, `storePayment`, `dayPaid`; `lib/order-payment.js`
/// `applyStorePayment`). Held to `test/fixtures/store-payment-vectors.json` (`cases`) and
/// `store-paid-job-vectors.json` (`days`).
///
/// NEVER THE JOB'S OWN BILL: a price out of the catalogue is not what the customer paid.
public enum StoreOrderPayment {
    public enum Reason: String, Sendable {
        /// Paid, and nothing says how much.
        case noAmount = "no_amount"
        /// Paid in another currency than the job's.
        case currency
        /// Held on the card and not collected.
        case reserved
    }

    public enum Said: Equatable, Sendable {
        /// Not from a store, not paid in full, or the store received 0.
        case nothing
        /// `fromLines`: added up from the order's lines because the store sent no total.
        case record(amount: Double, fromLines: Bool)
        case flag(Reason)
    }

    static let platforms = ["shopify", "woocommerce", "etsy", "salla", "zid", "medusa", "shopware", "prestashop", "base"]
    /// Their order exists only once the customer has paid.
    static let paidWhenPlaced = ["medusa"]
    static let paidWords: Set<String> = ["paid", "captured", "completed", "succeeded", "success"]
    static let unpaidWords: Set<String> = ["unpaid", "not_paid", "awaiting", "pending", "requires_action", "failed"]
    /// The store's status that wins over `paid: true`.
    static let notInFull: [String: String] = [
        "partially_paid": "partly_paid", "partly_paid": "partly_paid", "partial": "partly_paid",
        "partially_captured": "partly_paid", "partially_authorized": "partly_paid", "partially_authorised": "partly_paid",
        "refunded": "refunded", "partially_refunded": "refunded", "partly_refunded": "refunded", "refund": "refunded",
        "restored": "refunded", "restoring": "refunded",
        "canceled": "cancelled", "cancelled": "cancelled", "voided": "cancelled", "void": "cancelled",
        "authorized": "authorized", "authorised": "authorized",
    ]
    /// Khayt Cloud's own word, `storePayment.state`.
    static let states: [String: String] = [
        "paid": "paid", "authorized": "authorized", "partly_paid": "partly_paid", "partly_refunded": "refunded",
        "refunded": "refunded", "cancelled": "cancelled", "unpaid": "unpaid",
    ]

    // MARK: - What the store says

    static func text(_ v: JSONValue?) -> String { JSSemantics.text(v).trimmingCharacters(in: JSSemantics.jsWhitespace) }

    private static func object(_ v: JSONValue?) -> [String: JSONValue] {
        if case .object(let o)? = v { return o }
        return [:]
    }

    /// Which storefront the order came from, or empty.
    public static func platform(_ payload: JSONValue) -> String {
        let p = object(payload)
        let source = text(p["source"]).lowercased()
        if platforms.contains(source) { return source }
        // The cloud scopes a reference by platform (`medusa:#1042`).
        let ref = text(p["ref"])
        guard let colon = ref.firstIndex(of: ":") else { return "" }
        let scope = String(ref[..<colon])
        return platforms.contains(scope) ? scope : ""
    }

    /// The platform's own status word, spelled one way: every run of spaces and hyphens is one `_`.
    static func word(_ p: [String: JSONValue]) -> String {
        let raw = text(JSSemantics.truthy(p["paymentStatus"]) ? p["paymentStatus"] : p["payment_status"]).lowercased()
        var out = "", gap = false
        for ch in raw.unicodeScalars {
            if ch == "-" || JSSemantics.jsWhitespace.contains(ch) { gap = true; continue }
            if gap { out += "_"; gap = false }
            out.unicodeScalars.append(ch)
        }
        return gap ? out + "_" : out
    }

    /// `paid`, `unpaid`, `unknown`, `partly_paid`, `refunded`, `cancelled` or `authorized`.
    public static func paidState(_ payload: JSONValue) -> String {
        let p = object(payload), said = word(p), state = text(object(p["storePayment"])["state"])
        // A state we don't know never falls back to the older words: it is no reason to record money.
        if !state.isEmpty { return states[state] ?? "unknown" }
        if let other = notInFull[said] { return other }
        if case .bool(let paid)? = p["paid"] { return paid ? "paid" : "unpaid" }
        if paidWords.contains(said) { return "paid" }
        if unpaidWords.contains(said) { return "unpaid" }
        return paidWhenPlaced.contains(platform(payload)) ? "paid" : "unknown"
    }

    /// The state a job is marked with when what is still owed only the store knows; else empty.
    public static func storeState(_ payload: JSONValue) -> String {
        let p = object(payload), sent = text(object(p["storePayment"])["state"])
        if !sent.isEmpty, states[sent] == nil { return "unknown" }
        if sent == "partly_refunded" { return sent }
        let state = paidState(payload)
        if sent.isEmpty, state == "refunded" {
            let said = word(p)
            if said.hasPrefix("partially_") || said.hasPrefix("partly_") { return "partly_refunded" }
        }
        return ["partly_paid", "refunded", "cancelled"].contains(state) ? state : ""
    }

    /// Money, from a number or plain decimal text only: `Number()` read a list, `true` and `"0x10"` as amounts.
    static func money(_ v: JSONValue?) -> Double? {
        let n: Double
        switch v {
        case .number(let d)?: n = d
        case .string(let s)?:
            let t = s.trimmingCharacters(in: JSSemantics.jsWhitespace)
            guard !t.isEmpty, t.unicodeScalars.allSatisfy({ ("0"..."9").contains($0) || $0 == "." }),
                  t.filter({ $0 == "." }).count <= 1, t != ".", let d = Double(t) else { return nil }
            n = d
        default: return nil
        }
        return n.isFinite && n >= 0 && n < 1e9 ? n : nil
    }

    /// Was the store paid in another currency than `code`? Only when it says which.
    public static func paidInAnother(_ payload: JSONValue, _ code: String) -> Bool {
        let cur = text(object(object(payload)["storePayment"])["currency"]).uppercased()
        return !cur.isEmpty && cur != code
    }

    /// What the shop received for an order PAID IN FULL, in `code` and at its decimals; else nil. It is
    /// the job's price too: lines of 100 and 80 paid after a store discount is a job of 80.
    static func receivedInFull(_ payload: JSONValue, _ code: String) -> Double? {
        let r = object(object(payload)["storePayment"])
        guard paidState(payload) == "paid", case .string("paid")? = r["state"], !text(r["currency"]).isEmpty,
              !paidInAnother(payload, code), let got = money(r["received"]) else { return nil }
        let unit = pow(10.0, Double(CurrencyDigits.minor(code)))
        return OrderFiguresRule.jsRound((got + Double.ulpOfOne) * unit) / unit
    }

    static func shopCode(_ settings: [String: JSONValue]) -> String {
        let code = text(settings["currency"]).uppercased()
        return code.isEmpty ? "SAR" : code
    }

    // MARK: - The price

    /// The price of a job whose customer paid `total`, tax and shipping in it. A shop that adds tax on top
    /// keeps its price without it: 115 taken as it stood was billed at 132.25. When no price gives exactly
    /// that total, the bill is the nearest below, never one still owed.
    ///
    /// At the places of `code`, the order's currency (the shop's when nil), and never fewer than two: a dinar
    /// price worked to two was billed up to 0.019 under what was paid. The bill is the one the payment is held
    /// to (`grossRaw`), two places today, so a dinar bill with tax on top can be up to 0.009 under.
    /// `whole`: what the store received, at its currency's decimals already.
    static func priceOfPaid(_ total: Double, _ settings: [String: JSONValue], whole: Bool = false, code: String? = nil) -> Double {
        let places = max(2, CurrencyDigits.minor(code ?? shopCode(settings))), unit = pow(10.0, Double(places))
        let paid = whole ? total : StoreBilledOver.toFixed(total, places)
        let profile = OrderFiguresRule.profileFromSettings(settings)
        guard profile.mode == "exclusive", !profile.rates.isEmpty, paid > 0 else { return paid }
        let ctx = OrderFiguresRule.Ctx(settings: settings, clients: [], orders: nil)
        func bill(_ price: Double) -> Double { OrderFiguresRule.grossRaw(.object(["price": .number(price)]), ctx) }
        var steps = OrderFiguresRule.jsRound((paid / OrderFiguresRule.grossFactor(profile.rates) + Double.ulpOfOne) * unit)
        for _ in 0..<12 where steps > 0 && bill(steps / unit) > paid { steps -= 1 }
        return steps / unit
    }

    /// The job's price when the store says what it received for an order paid in full; else nil.
    public static func receivedPrice(_ payload: JSONValue, settings: [String: JSONValue]) -> Double? {
        receivedInFull(payload, shopCode(settings)).map { priceOfPaid($0, settings, whole: true) }
    }

    /// The price from the order's own `paidTotal`; nil when only part of it was paid or money went back:
    /// what is left is not its price. A total of 0 is "paid 0" only on an order that says it is paid.
    public static func totalPrice(_ payload: JSONValue, settings: [String: JSONValue]) -> Double? {
        guard let raw = object(payload)["paidTotal"], raw != .null, storeState(payload).isEmpty else { return nil }
        let said = JSSemantics.number(raw)
        guard said.isFinite, said > 0 || (said == 0 && paidState(payload) == "paid") else { return nil }
        return priceOfPaid(said, settings)
    }

    /// Are the prices on the order's lines in the shop's currency?
    public static func linePricesCount(_ payload: JSONValue, settings: [String: JSONValue]) -> Bool {
        !paidInAnother(payload, shopCode(settings))
    }

    // MARK: - The payment

    /// The lines added up; nil unless every line says its price.
    private static func linesTotal(_ p: [String: JSONValue]) -> Double? {
        guard case .array(let rows)? = p["lines"] else { return nil }
        let lines = rows.compactMap { row -> [String: JSONValue]? in
            if case .object(let o) = row { return o }
            return nil
        }
        guard !lines.isEmpty else { return nil }
        var sum = 0.0
        for l in lines {
            guard let unit = money(l["unitPrice"]) else { return nil }
            let said = l["qty"].flatMap { $0 == .null ? nil : $0 } ?? l["quantity"]
            let q = OrderFiguresRule.jsRound(JSSemantics.number(said))
            sum += unit * (q.isFinite && q > 0 ? q : 1)
        }
        return OrderFiguresRule.jsRound(sum * 100) / 100
    }

    /// `order`: the job, for its currency.
    public static func said(_ payload: JSONValue, order: JSONValue, settings: [String: JSONValue],
                            clients: [JSONValue]) -> Said {
        let state = platform(payload).isEmpty ? "" : paidState(payload)
        if state == "authorized" { return .flag(.reserved) }
        guard state == "paid" else { return .nothing }
        let own = PortalPaymentQuestion.jobCurrency(order, settings: settings, clients: clients)
            .trimmingCharacters(in: JSSemantics.jsWhitespace).uppercased()
        let code = own.isEmpty ? "SAR" : own
        if paidInAnother(payload, code) { return .flag(.currency) }
        if let got = receivedInFull(payload, code) { return got > 0 ? .record(amount: got, fromLines: false) : .nothing }
        let p = object(payload)
        if let total = money(p["paidTotal"]) {
            return total > 0 ? .record(amount: total, fromLines: true) : .flag(.noAmount)
        }
        // Tax on top: nothing says whether the store's prices have it.
        let profile = OrderFiguresRule.profileFromSettings(settings)
        if profile.mode == "exclusive", !profile.rates.isEmpty { return .flag(.noAmount) }
        // Lines at 0 are not a payment of 0: the store said paid, and nothing says how much.
        guard let lines = linesTotal(p), lines > 0 else { return .flag(.noAmount) }
        return .record(amount: lines, fromLines: true)
    }

    /// The marks an answer leaves on the job. Ask with `recorded` once the payment rule has written the
    /// amount; one it couldn't write is asked, never dropped.
    public static func mark(_ order: [String: JSONValue], _ said: Said, recorded: Bool,
                            payload: JSONValue) -> [String: JSONValue] {
        var out = order
        if case .record(_, let fromLines) = said, recorded {
            if fromLines { out["storePaidFrom"] = .string("lines") }
            return out
        }
        let at = paidAt(payload)
        switch said {
        case .record:
            out["storePaidUnknown"] = .bool(true)
            if !at.isEmpty { out["storePaidAt"] = .string(at) }
            return out
        case .flag(let reason):
            out["storePaidUnknown"] = .bool(true)
            if reason == .reserved { out["storePaidReserved"] = .bool(true) }
            else if !at.isEmpty { out["storePaidAt"] = .string(at) }
        case .nothing: break
        }
        // Partly paid, refunded, cancelled, or a state we don't know: what is still owed only the store knows.
        let state = platform(payload).isEmpty ? "" : storeState(payload)
        if !state.isEmpty { out["storePaymentState"] = .string(state) }
        return out
    }

    // MARK: - The day

    /// A moment with its time zone, since 2000, in ms; else nil.
    static func moment(_ v: JSONValue?) -> Double? {
        guard case .string(let s)? = v,
              s.wholeMatch(of: /[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:?[0-9]{2})/) != nil,
              let ms = JSDate.parse(s), ms.isFinite, ms >= 946_684_800_000 else { return nil }
        return ms
    }

    /// `storePayment.paidAt` when it says a moment, else empty.
    static func paidAt(_ payload: JSONValue) -> String {
        guard let raw = object(object(payload)["storePayment"])["paidAt"], moment(raw) != nil,
              case .string(let s) = raw else { return "" }
        return s
    }

    /// The day to record the payment on: the store's own, else the day the order reached Khayt Cloud; in
    /// the shop's time zone and never after `today`.
    public static func day(_ payload: JSONValue, filedAt: JSONValue?, today: String,
                           zone: TimeZone = .current) -> String {
        dayPaid(.string(paidAt(payload)), filedAt, today: today, zone: zone)
    }

    static func dayPaid(_ paidAt: JSONValue?, _ filedAt: JSONValue?, today: String, zone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        for v in [paidAt, filedAt] {
            guard let ms = moment(v) else { continue }
            let c = calendar.dateComponents([.year, .month, .day], from: Date(timeIntervalSince1970: (ms / 1000).rounded(.down)))
            let day = String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
            if day <= today { return day }
        }
        return today
    }
}
