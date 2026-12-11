import Foundation

/// A payment plan on the S1 rule, natively: `lib/payment-plan.js` allocate,
/// applyPlan, coverRow, trimToOwed, monthlyPlan and the plan's part of
/// recordRowPayment, ported line for line and proved against the shared
/// vectors (`test/fixtures/payment-plan-vectors.json`,
/// `scripts/write-payment-plan-vectors.js`).
///
/// Native because the Mac runs no JavaScript (Turki, Dec 4) and the JS
/// ceiling is shared with the phone (Dev Hub on #3192). The money itself is
/// NOT here: a row is collected through the existing payment path
/// (`KhaytEngine.recordPayment`), so the payment log row, the effects and the
/// customer's currency are exactly Record payment's. `owedNow` takes the cash
/// the job can take (`KhaytEngine.cashDue(...).cash`) from the caller.
///
/// Records stay `[String: JSONValue]`, so a row nobody changed goes back byte
/// for byte (a string amount, no `dueDate` key), as the JavaScript keeps it.
public enum PaymentPlanRules {

    public typealias Record = [String: JSONValue]

    // MARK: - JavaScript's arithmetic

    /// `round2`: `Math.round((Number(n) || 0) * 100) / 100`.
    public static func round2(_ n: Double) -> Double {
        let v = n.isNaN ? 0 : n
        return JSSemantics.round(v * 100) / 100
    }

    /// `roundAt(n, digits)`: lib/currencies.js toMinor's rule, `Math.round(|n| × 10^d)` with the
    /// sign put back, then divided back (#3227 review: no nudge, so 1.005 SAR is 1.00 as everywhere).
    /// `digits` outside 0...4 is 2.
    public static func roundAt(_ n: Double, _ digits: Int) -> Double {
        let d = (0...4).contains(digits) ? digits : 2
        let m = pow(10.0, Double(d))
        let v = n.isFinite ? n : 0
        let whole = JSSemantics.round(abs(v) * m)
        return (v < 0 ? -whole : whole) / m
    }

    /// `halfUnit`: half the job's smallest unit, the tolerance for every "is it covered / owed /
    /// nothing" (#3227 review). 0.005 called a 33.330 payment enough for a 33.333 dinar row.
    public static func halfUnit(_ places: Int) -> Double {
        0.5 / pow(10.0, Double((0...4).contains(places) ? places : 2))
    }

    /// `digitsFor(order, ctx)`: the places of the job's currency (its own, else its customer's,
    /// else the shop's). A plan is in the job's currency: a dinar has three, a yen none.
    public static func digitsFor(_ order: Record, settings: [String: JSONValue], clients: [JSONValue]) -> Int {
        let d = PortalPaymentQuestion.minorDigits(PortalPaymentQuestion.orderCurrency(order, settings: settings, clients: clients))
        return d >= 0 ? d : 2
    }

    /// `Number(v) || 0`.
    static func num(_ v: JSONValue?) -> Double {
        let n = JSSemantics.number(v)
        return n.isNaN ? 0 : n
    }

    static func truthy(_ v: JSONValue?) -> Bool { JSSemantics.truthy(v) }

    /// `x || fallback`.
    static func or(_ v: JSONValue?, _ fallback: JSONValue) -> JSONValue { truthy(v) ? v! : fallback }

    /// The day part of a due date (`toIsoDay`): a `YYYY-MM-DD…` string keeps its
    /// first ten characters; anything else falsy or unreadable has none.
    static func isoDay(_ v: JSONValue?) -> String? {
        guard truthy(v), case .string(let s)? = v else { return nil }
        if s.utf8.count >= 10, s.prefix(10).wholeMatch(of: /\d{4}-\d{2}-\d{2}/) != nil { return String(s.prefix(10)) }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let g = ISO8601DateFormatter()
        guard let d = f.date(from: s) ?? g.date(from: s) else { return nil }
        let day = DateFormatter()
        day.calendar = Calendar(identifier: .gregorian); day.locale = Locale(identifier: "en_US_POSIX")
        day.dateFormat = "yyyy-MM-dd"
        return day.string(from: d)
    }

    static func due(_ r: Record) -> String { isoDay(r["dueDate"]) ?? "9999-12-31" }

    /// The rows as stored: `(order.instalments || []).filter(Boolean)`.
    public static func rows(_ order: Record) -> [JSONValue] {
        guard case .array(let a)? = order["instalments"] else { return [] }
        return a.filter { truthy($0) }
    }

    static func obj(_ v: JSONValue) -> Record { if case .object(let o) = v { return o }; return [:] }

    /// `a.id === b.id`.
    static func sameId(_ a: JSONValue?, _ b: JSONValue?) -> Bool {
        switch (a, b) {
        case (nil, nil): return true
        case (.some(let x), .some(let y)): return x == y
        default: return false
        }
    }

    // MARK: - Frozen

    /// `planFrozen`: only a voided or cancelled job stops a plan.
    public static func planFrozen(_ o: Record) -> String? {
        if truthy(o["voidedAt"]) { return "voided" }
        if o["status"] == .string("cancelled") { return "cancelled" }
        return nil
    }

    /// `paymentFrozen`: planFrozen's, a quote, or a job that can owe nothing
    /// (`lib/order-money.js owesAtAll`, the business scope included).
    public static func paymentFrozen(_ o: Record) -> String? {
        if let f = planFrozen(o) { return f }
        if o["status"] == .string("quote") { return "quote" }
        if !owesAtAll(o) { return "nothing_owed" }
        return nil
    }

    /// `owesAtAll` with `earns`: not a quote, cancelled, voided or credited
    /// job, and one that is the business's (`lib/business-scope.js`: not
    /// `nonBusiness`, not a parent replaced by the jobs it was split into).
    static func owesAtAll(_ o: Record) -> Bool {
        guard PaymentTerms.owesAtAll(o) else { return false }
        if o["nonBusiness"] == .bool(true) { return false }
        if o["status"] == .string("split"), case .array(let into)? = o["splitInto"], !into.isEmpty { return false }
        return true
    }

    /// `rowState`: recorded, legacy (ticked paid with no payment recorded) or open.
    public static func rowState(_ r: Record) -> String {
        guard truthy(r["paid"]) else { return "open" }
        return r["recorded"] == .bool(true) ? "recorded" : "legacy"
    }

    // MARK: - What a paid row holds (#3233 review)

    /// `hasTaken`: the row stamps what it holds (`taken`): a finite NUMBER at or
    /// above 0, or a plain decimal string an older book may hold
    /// (`/^\s*\d+(?:\.\d+)?\s*$/`). Anything else (" ", [], true, an object,
    /// a negative, "4e2") is no stamp (#3242, from #3236 review LOW).
    static func hasTaken(_ r: Record) -> Bool {
        switch r["taken"] {
        case .number(let n)?: return n.isFinite && n >= 0
        case .string(let s)?: return isTakenText(s)
        default: return false
        }
    }

    /// The JS `TAKEN_TEXT` test: JavaScript's `\s` around ASCII digits, with
    /// an optional `.` and more ASCII digits (JS `\d` is ASCII only).
    static func isTakenText(_ s: String) -> Bool {
        let core = Array(s.trimmingCharacters(in: JSSemantics.jsWhitespace).unicodeScalars)
        func digits(_ part: ArraySlice<Unicode.Scalar>) -> Bool {
            !part.isEmpty && part.allSatisfy { ("0"..."9").contains($0) }
        }
        guard let dot = core.firstIndex(of: ".") else { return digits(core[...]) }
        return digits(core[..<dot]) && digits(core[(dot + 1)...])
    }

    /// `rowTaken`: what a paid row holds: `taken`, or its amount for a row
    /// from before (every row recorded before it reads exactly as it did).
    /// Every sum of what the rows received reads this, never `amount`.
    /// A stamp is never more than the row's own figure: one above it is capped.
    public static func rowTaken(_ r: Record) -> Double {
        let amount = rowFigure(r)
        return hasTaken(r) ? min(JSSemantics.number(r["taken"]), amount) : amount
    }

    /// `rowFigure`: a row's amount as `rowTaken` reads it, only a finite figure above nothing, else 0
    /// (#3245): a negative read negative, and a text that overflows (`"1e400"`) read infinity.
    static func rowFigure(_ r: Record) -> Double {
        let n = JSSemantics.number(r["amount"])
        return n.isFinite && n > 0 ? n : 0
    }

    /// `hasBase`: the plan has its starting point, a finite `instalmentBase` NUMBER at or above 0
    /// (#3245). A negative (or a text) is no base: allocate, apply (re-bases it) and the row payment
    /// read it alike.
    public static func hasBase(_ order: Record) -> Bool {
        if case .number(let b)? = order["instalmentBase"] { return b.isFinite && b >= 0 }
        return false
    }

    /// What `recordRowPayment` stamps as `taken`: its payment plus the money
    /// from outside the plan the row absorbed (`part`). Short of the amount
    /// when the job owed less than the row (a carry, a credit note). Ask it
    /// of the job BEFORE the payment is recorded.
    public static func taken(_ order: Record, rowId: JSONValue, pay: Double, places: Int) -> Double {
        roundAt(pay + (allocation(order, rowId, places: places)?.part ?? 0), places)
    }

    /// `milli`: sums and comparisons with no job at hand, in thousandths (every currency's places).
    static func milli(_ n: Double) -> Double { roundAt(n, 3) }

    // MARK: - Allocate

    public struct RowAllocation: Equatable, Sendable {
        public let id: JSONValue?
        /// `recorded`, `legacy`, `covered` or `open`.
        public let state: String
        /// What money outside the plan already pays of this row.
        public let part: Double
        public let reopened: Bool
    }

    public struct Allocation: Equatable, Sendable {
        public let unallocated: Double
        public let known: Bool
        public let rows: [RowAllocation]
    }

    /// `allocate`: each row's state and the money recorded outside the plan, judged at half the
    /// job's smallest unit (`places`, `digitsFor`).
    public static func allocate(_ order: Record, places: Int) -> Allocation {
        let half = halfUnit(places)
        let rs = rows(order).map(obj)
        var known = false
        var base = 0.0
        if hasBase(order) { known = true; base = num(order["instalmentBase"]) }
        let paidRows = milli(rs.filter { truthy($0["paid"]) }.reduce(0) { $0 + rowTaken($1) })
        var unallocated = known ? milli(num(order["paidAmount"]) - base - paidRows) : 0
        var reopened = Set<Int>()
        if unallocated < -half {
            let onlyCovered = rs.indices.filter { truthy(rs[$0]["paid"]) && rs[$0]["covered"] == .bool(true) }
                .sorted { a, b in
                    let da = due(rs[a]), db = due(rs[b])
                    return da != db ? da > db : a > b
                }
            for i in onlyCovered {
                if unallocated >= -half { break }
                reopened.insert(i)
                unallocated = milli(unallocated + rowTaken(rs[i]))
            }
        }
        var state = rs.indices.map { reopened.contains($0) ? "open" : (truthy(rs[$0]["paid"]) ? rowState(rs[$0]) : "open") }
        var part = Array(repeating: 0.0, count: rs.count)
        let open = rs.indices.filter { state[$0] == "open" }.sorted { a, b in
            let da = due(rs[a]), db = due(rs[b])
            return da != db ? da < db : a < b
        }
        var left = max(0, unallocated)
        for i in open {
            let amount = milli(num(rs[i]["amount"]))
            if amount > 0, left + half >= amount { state[i] = "covered"; left = milli(left - amount); continue }
            if left > half, amount > 0 { part[i] = milli(left) }
            break
        }
        return Allocation(unallocated: unallocated, known: known, rows: rs.indices.map {
            RowAllocation(id: rs[$0]["id"], state: state[$0], part: part[$0], reopened: reopened.contains($0))
        })
    }

    static func allocation(_ order: Record, _ rowId: JSONValue, places: Int) -> RowAllocation? {
        allocate(order, places: places).rows.first { sameId($0.id, rowId) }
    }

    /// `owedNow`: what the job can still take, at its places. `cash` is lib's `cashDueRaw(order).cash`
    /// (UNROUNDED: cashDue is two places, and a dinar job owes to the fils), the caller's. The cash is
    /// rounded at the job's places FIRST, then what is paid comes off it (#3227 re-check: 771.425 less
    /// a 307.44 deposit owes 463.99, not 463.98).
    public static func owedNow(cash: Double, order: Record, places: Int) -> Double {
        roundAt(max(0, roundAt(cash, places) - num(order["paidAmount"])), places)
    }

    // MARK: - Apply

    /// `keyOf`: what a paid row may not change.
    static func key(_ r: Record) -> [JSONValue] {
        [r["id"] ?? .null, .number(milli(num(r["amount"]))), or(r["dueDate"], .string("")), or(r["note"], .string("")),
         .bool(truthy(r["paid"])), or(r["paidAt"], .null), .bool(r["recorded"] == .bool(true)), or(r["method"], .null),
         hasTaken(r) ? .number(milli(JSSemantics.number(r["taken"]))) : .null]
    }

    public struct Applied: Equatable, Sendable {
        public let ok: Bool
        /// `voided`, `cancelled`, `paid_row_locked`, `paid_needs_payment`,
        /// `bad_amount` or `over_owed`.
        public let reason: String?
        public let over: Double?
        public let changed: Bool
    }

    /// `applyPlan`: save the rows as the dialog holds them. Refused, nothing
    /// changes; it never touches paidAmount.
    public static func apply(_ order: inout Record, rows draft: [JSONValue], owedNow owed: Double, places: Int) -> Applied {
        if let f = planFrozen(order) { return Applied(ok: false, reason: f, over: nil, changed: false) }
        let half = halfUnit(places)
        let next = draft.filter { truthy($0) }.map(obj)
        let old = rows(order).map(obj)
        for p in old where truthy(p["paid"]) {
            guard let kept = next.first(where: { sameId($0["id"], p["id"]) }), key(kept) == key(p) else {
                return Applied(ok: false, reason: "paid_row_locked", over: nil, changed: false)
            }
        }
        for r in next {
            if truthy(r["paid"]), !old.contains(where: { truthy($0["paid"]) && sameId($0["id"], r["id"]) }) {
                return Applied(ok: false, reason: "paid_needs_payment", over: nil, changed: false)
            }
            if truthy(r["paid"]) { continue }
            // ROUNDED FIRST, at the job's places (#3227 review): 0.4 yen is a row of nothing.
            let n = JSSemantics.number(r["amount"])
            if !n.isFinite || roundAt(n, places) <= 0 { return Applied(ok: false, reason: "bad_amount", over: nil, changed: false) }
        }
        var trial = order
        trial["instalments"] = .array(next.map(JSONValue.object))
        let al = allocate(trial, places: places)
        let outside = max(0, al.unallocated)
        let unpaid = roundAt(next.indices.filter { !truthy(next[$0]["paid"]) || al.rows[$0].reopened }
            .reduce(0) { $0 + num(next[$1]["amount"]) } - outside, places)
        if unpaid > owed + half - 1e-9 {
            return Applied(ok: false, reason: "over_owed", over: roundAt(unpaid - owed, places), changed: false)
        }
        let before = [order["instalments"] ?? .null, order["instalmentBase"] ?? .null]
        if next.isEmpty {
            order.removeValue(forKey: "instalments")
            order.removeValue(forKey: "instalmentBase")
        } else {
            if old.isEmpty || !hasBase(order) {
                let paidRows = next.filter { truthy($0["paid"]) }.reduce(0) { $0 + rowTaken($1) }
                order["instalmentBase"] = .number(milli(max(0, num(order["paidAmount"]) - paidRows)))
            }
            order["instalments"] = .array(next.map { r in
                if let same = old.first(where: { sameId($0["id"], r["id"]) && key($0) == key(r) }) { return .object(same) }
                var out: Record = [:]
                if let id = r["id"] { out["id"] = id }
                out["amount"] = .number(roundAt(num(r["amount"]), places))
                out["dueDate"] = or(r["dueDate"], .string(""))
                out["note"] = or(r["note"], .string(""))
                out["paid"] = .bool(truthy(r["paid"]))
                out["paidAt"] = or(r["paidAt"], .null)
                if r["recorded"] == .bool(true) { out["recorded"] = .bool(true) }
                if truthy(r["method"]) { out["method"] = r["method"] }
                if truthy(r["paid"]), hasTaken(r) { out["taken"] = .number(roundAt(JSSemantics.number(r["taken"]), places)) }
                return .object(out)
            })
        }
        let after = [order["instalments"] ?? .null, order["instalmentBase"] ?? .null]
        return Applied(ok: true, reason: nil, over: nil, changed: before != after)
    }

    // MARK: - Cover, trim

    /// `coverRow`: stamp a covered row paid; no money moves. Refused:
    /// planFrozen's reason, `missing`, `not_covered`.
    public static func cover(_ order: inout Record, rowId: JSONValue, today: String, places: Int) -> String? {
        if let f = planFrozen(order) { return f }
        guard case .array(var all)? = order["instalments"],
              let i = all.firstIndex(where: { truthy($0) && sameId(obj($0)["id"], rowId) }) else { return "missing" }
        guard allocation(order, rowId, places: places)?.state == "covered" else { return "not_covered" }
        var r = obj(all[i])
        r["paid"] = .bool(true); r["paidAt"] = .string(today); r["recorded"] = .bool(true); r["covered"] = .bool(true)
        // Covered whole by money already recorded: it holds its full figure.
        r["taken"] = .number(roundAt(num(r["amount"]), places))
        all[i] = .object(r)
        order["instalments"] = .array(all)
        return nil
    }

    /// `trimToOwed`: the excess off the OLDEST unpaid rows; a row trimmed to
    /// nothing is dropped; paid rows are untouched.
    public static func trim(_ order: Record, rows draft: [JSONValue], owedNow owed: Double, places: Int) -> [JSONValue] {
        let half = halfUnit(places)
        var next = draft.filter { truthy($0) }.map(obj)
        var trial = order
        trial["instalments"] = .array(next.map(JSONValue.object))
        let al = allocate(trial, places: places)
        let unpaidIdx = next.indices.filter { !truthy(next[$0]["paid"]) || al.rows[$0].reopened }
        let asked = unpaidIdx.reduce(0) { $0 + num(next[$1]["amount"]) } - max(0, al.unallocated)
        var excess = roundAt(asked - owed, places)
        // Nothing to trim: the rows as they came, nothing dropped (lib returns early).
        if excess < half { return next.map(JSONValue.object) }
        do {
            let oldest = unpaidIdx.filter { !truthy(next[$0]["paid"]) }.sorted { a, b in
                let da = due(next[a]), db = due(next[b])
                return da != db ? da < db : a < b
            }
            for i in oldest {
                if excess < half { break }
                let amount = roundAt(num(next[i]["amount"]), places)
                let off = min(amount, excess)
                next[i]["amount"] = .number(roundAt(amount - off, places))
                excess = roundAt(excess - off, places)
            }
        }
        return next.filter { truthy($0["paid"]) || roundAt(num($0["amount"]), places) >= 2 * half }.map(JSONValue.object)
    }

    // MARK: - Record a row (the plan's part)

    public enum RowPayment: Equatable, Sendable {
        /// Refused before any money: the rule's reason.
        case refused(String)
        /// Record `total` (paidAmount + `pay`) through the payment path, then
        /// `stamp` the row.
        case pay(pay: Double, total: Double)
    }

    /// The plan's part of `recordRowPayment`: what is left of the row (money
    /// outside the plan may pay part of it), never more than the job can take.
    public static func rowPayment(_ order: Record, rowId: JSONValue, owedNow owed: Double, places: Int) -> RowPayment {
        let half = halfUnit(places)
        if let f = paymentFrozen(order) { return .refused(f) }
        guard let r = rows(order).map(obj).first(where: { sameId($0["id"], rowId) }) else { return .refused("missing") }
        let al = allocation(order, rowId, places: places)
        if truthy(r["paid"]), al?.state != "open" { return .refused("already_paid") }
        let amount = roundAt(num(r["amount"]), places)
        if !(amount > 0) { return .refused("bad_amount") }
        guard hasBase(order) else { return .refused("no_base") }
        if al?.state == "covered" { return .refused("use_recorded") }
        let pay = roundAt(min(roundAt(amount - (al?.part ?? 0), places), owed), places)
        if !(pay >= 2 * half) { return .refused("over_billed") }   // at least one smallest unit
        return .pay(pay: pay, total: roundAt(num(order["paidAmount"]) + pay, places))
    }

    /// After the payment was recorded (not refused): the row is paid by it.
    /// `order` is the job as the payment left it. `taken`: what the row now
    /// holds (`taken(_:rowId:pay:)`, asked before the payment).
    public static func stamp(_ order: inout Record, rowId: JSONValue, method: String?, paidAt: String?, taken: Double,
                             places: Int) {
        guard case .array(var all)? = order["instalments"],
              let i = all.firstIndex(where: { truthy($0) && sameId(obj($0)["id"], rowId) }) else { return }
        var r = obj(all[i])
        r["paid"] = .bool(true)
        r["paidAt"] = truthy(order["paidAt"]) ? order["paidAt"]! : (paidAt.map(JSONValue.string) ?? .null)
        r["recorded"] = .bool(true)
        r.removeValue(forKey: "covered")
        if let method, !method.isEmpty { r["method"] = .string(method) }
        r["taken"] = .number(roundAt(taken, places))
        all[i] = .object(r)
        order["instalments"] = .array(all)
    }

    // MARK: - Chase (#3216, money fuzz p2)

    /// `dueRows`: the rows a reminder may chase: open (not paid, not covered),
    /// due by `today`, oldest first. Never on a voided or cancelled job. With
    /// `owedNow` (lib's `ctx`: the whole book), only as far as the job still
    /// owes: none once it is 0 (a gift card, a credit note, a carry), else the
    /// oldest rows that cover what is left, the one crossing it included.
    public static func dueRows(_ order: Record, today: String, owedNow owed: Double?, places: Int) -> [JSONValue] {
        if planFrozen(order) != nil { return [] }
        let all = rows(order)
        let states = allocate(order, places: places).rows
        let due = all.indices.filter { i in
            guard states[i].state == "open", let day = isoDay(obj(all[i])["dueDate"]) else { return false }
            return day <= today
        }
        // Array.prototype.sort is stable: equal days keep the plan's order.
        .sorted { a, b in
            let da = isoDay(obj(all[a])["dueDate"]) ?? "", db = isoDay(obj(all[b])["dueDate"]) ?? ""
            return da != db ? da < db : a < b
        }
        .map { all[$0] }
        guard let owed else { return due }
        var left = owed
        var out: [JSONValue] = []
        for r in due {
            if left < halfUnit(places) { break }
            out.append(r)
            left = roundAt(left - num(obj(r)["amount"]), places)
        }
        return out
    }

    /// `overBilledPlans` with ctx, for one job: how much more its open rows
    /// ask than it owes (`owedNow`), or nil when it is not over (a cent of
    /// rounding is not), the job has no plan, or it is voided or cancelled.
    public static func overBilled(_ order: Record, owedNow owed: Double) -> Double? {
        guard case .array(let a)? = order["instalments"], !a.isEmpty, planFrozen(order) == nil else { return nil }
        let scheduled = round2(a.filter { truthy($0) && !truthy(obj($0)["paid"]) }.reduce(0) { $0 + num(obj($1)["amount"]) })
        guard scheduled - owed > 0.01 else { return nil }
        return round2(scheduled - owed)
    }

    // MARK: - Three monthly payments

    public struct Scheduled: Equatable, Sendable {
        public let dueDate: String
        public let amount: Double
    }

    /// `monthlyPlan` (and `buildSchedule` under it): the first payment a calendar month from
    /// `today` (clamped to that month's length), the rest `intervalDays` apart, at the job's places
    /// (`digits`). Never more rows than smallest units (0.02 in three is two rows of 0.01, never a
    /// row of nothing); a share that would starve the last row is rounded down (8 yen in 5 is
    /// 1, 1, 1, 1, 4); the last absorbs the rounding, so the schedule sums to `owed` exactly.
    public static func monthly(owed: Double, today: String, installments: Int = 3, intervalDays: Int = 30,
                               digits: Int) -> [Scheduled] {
        let r = { (n: Double) in roundAt(n, digits) }
        let unit = 1 / pow(10.0, Double((0...4).contains(digits) ? digits : 2))
        let total = r(r(owed.isFinite && owed > 0 ? owed : 0))
        guard total > 0, installments > 0 else { return [] }
        let p = today.prefix(10).split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return [] }
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC")!
        // `new Date(year, month + 1, 0)`: the next month's last day.
        let next = p[1] == 12 ? (p[0] + 1, 1) : (p[0], p[1] + 1)
        let lastDay = utc.range(of: .day, in: .month, for: utc.date(from: DateComponents(year: next.0, month: next.1, day: 1))!)!.count
        let first = utc.date(from: DateComponents(year: next.0, month: next.1, day: min(p[2], lastDay)))!
        let day = DateFormatter()
        day.calendar = utc; day.timeZone = utc.timeZone; day.locale = Locale(identifier: "en_US_POSIX")
        day.dateFormat = "yyyy-MM-dd"
        // Clamped as a Double first (#3239 review): an absurd total must not trap converting to Int.
        let units = JSSemantics.round(total / unit)
        let count = units >= Double(installments) ? installments : max(1, Int(units.isFinite ? units : 1))
        var per = r(total / Double(count))
        if r(total - per * Double(count - 1)) < unit - 1e-9 {
            per = (total / Double(count) / unit + 1e-9).rounded(.down) * unit
        }
        per = r(per)
        var so = 0.0
        var out: [Scheduled] = []
        for i in 0..<count {
            let amount = i == count - 1 ? r(total - so) : per
            so = r(so + amount)
            let d = utc.date(byAdding: .day, value: intervalDays * i, to: first)!
            out.append(Scheduled(dueDate: day.string(from: d), amount: amount))
        }
        return out
    }
}
