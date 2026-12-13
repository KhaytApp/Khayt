import Foundation

/// PAID ABOVE THE BILL (#120, item 105), natively: `lib/order-payment.js` settleAboveBill,
/// aboveBillNow, keepAboveBill, keepRepeatedAsk, keepFromPlan and answerAboveBill, with the helpers
/// they stand on (lowerPaid, logPaymentChange, correctionDay, planFloorOf, addOverpaid, statusOf,
/// owedBackOf, the non-voided half of recordRefund), ported line for line and held to
/// `test/fixtures/synced-above-bill-vectors.json` (`scripts/write-synced-above-bill-vectors.js`,
/// `AboveBillVectorTests`).
///
/// A price cut that arrived from another device left a job paid above its bill. That is legal
/// nowhere (the journal's A/R in credit, the cash flow capped), so the excess is KEPT for the
/// customer, owed back, and the shop is ASKED: Refund now, or Keep as owed back. A payment plan
/// whose recorded rows hold more than the bill holds paid where it is until the shop answers Keep,
/// which collects its newest rows short.
///
/// NO JAVASCRIPT IS RUN HERE: what the bill is comes from `OrderFiguresRule` (lib/order-money.js,
/// natively), a plan row from `PaymentPlanRules.rowTaken`, a plan's floor from
/// `PaymentSheetPreflight.planFloor`, the receipts and the day from `CashFlow`. Foundation only: this
/// file ships inside the iPhone app.
///
/// IT IS JAVASCRIPT'S ARITHMETIC, ON PURPOSE: `+v || 0`, `Math.round` with a half going up, the
/// `1e-9` nudges and the sums in lib's order, so every figure written is the double lib writes.
/// Records stay `[String: JSONValue]`: a field nobody changed goes back as it came.
///
/// Every function that MUTATES takes the job `inout`. Where lib reads the job through the book
/// (`ctx.orders` holds the same object), the book here is read with the job as it now stands put in
/// its place (`book(with:)`).
public enum AboveBill {

    public typealias Record = [String: JSONValue]
    typealias F = OrderFiguresRule

    /// lib's `ctx`: `{ settings, clients, orders, today, now, method }`.
    public struct Context: Sendable {
        /// The shop's settings. The settle acts only on the shop's own (`settingsAreTheShops`).
        public var settings: [String: JSONValue]
        public var clients: [JSONValue]
        /// The whole book (`ctx.orders`): what a carry is checked against. Nil: no book, so a
        /// carry onto the job counts as lib counts it without one.
        public var orders: [JSONValue]?
        /// The shop's day, `YYYY-MM-DD` (`ctx.today`): the day a keep, a lowering and a refund are dated.
        public var today: String?
        /// The moment (`ctx.now`), read only when `today` is not given; without either, the clock.
        public var now: Date?
        /// How a refund was made (`ctx.method`); without it the job's own payment method.
        public var method: String?

        public init(settings: [String: JSONValue], clients: [JSONValue] = [], orders: [JSONValue]? = nil,
                    today: String? = nil, now: Date? = nil, method: String? = nil) {
            self.settings = settings
            self.clients = clients
            self.orders = orders
            self.today = today
            self.now = now
            self.method = method
        }
    }

    /// One plan row collected short: its `id` (as the row holds it) and what it now holds.
    public struct Short: Equatable, Sendable {
        public let id: JSONValue?
        public let taken: Double
    }

    /// `keepRepeatedAsk`'s answer: `{ kept }` or `{ kept: 0, refused: 'plan_recorded' }`.
    public struct Repeated: Equatable, Sendable {
        public let kept: Double
        public let refused: String?
    }

    /// `keepFromPlan`'s answer: `{ kept, short }` or `{ refused }` ('base_above_bill', 'not_kept').
    public struct PlanKeep: Equatable, Sendable {
        public let kept: Double
        public let short: [Short]
        public let refused: String?
    }

    /// `answerAboveBill`'s answer: `{ ok, refunded?, kept?, short? }` or `{ ok: false, refused }`.
    /// `refused` is lib's code, verbatim: no_question, bad_answer, plan_recorded, not_kept,
    /// base_above_bill, or a refund's own (nothing_owed_back, bad_amount); and `changed` from
    /// `answerShown` alone.
    public struct Answer: Equatable, Sendable {
        public let ok: Bool
        public var refused: String? = nil
        public var kept: Double? = nil
        public var refunded: Double? = nil
        public var short: [Short]? = nil
        /// With `changed` from `answer` (a stale ordinary question): what is above the bill now.
        public var above: Double? = nil
    }

    /// lib's `recordRefund` hands a voided or credited job to `recordRefundAfterVoid`, which is not
    /// ported here. `answer` never reaches it (a voided job's question is cleared first).
    public struct RefundAfterVoidIsNotNative: Error, Equatable {}

    // MARK: - JavaScript's values

    /// `+v || 0`.
    static func num(_ v: JSONValue?) -> Double { F.num(v) }
    /// `+n || 0` of a number already in hand.
    static func numberOf(_ n: Double) -> Double { n.isNaN || n == 0 ? 0 : n }
    /// lib `milli`: `Math.round((+n || 0) * 1000) / 1000`.
    static func milli(_ n: Double) -> Double { F.jsRound(numberOf(n) * 1000) / 1000 }
    /// `Math.max` / `Math.min` of two: NaN if either is.
    static func jsMax(_ a: Double, _ b: Double) -> Double { a.isNaN || b.isNaN ? .nan : Swift.max(a, b) }
    static func jsMin(_ a: Double, _ b: Double) -> Double { a.isNaN || b.isNaN ? .nan : Swift.min(a, b) }
    /// `Math.sign`.
    static func sign(_ x: Double) -> Double { x.isNaN ? .nan : (x > 0 ? 1 : (x < 0 ? -1 : x)) }
    static func truthy(_ v: JSONValue?) -> Bool { JSSemantics.truthy(v) }
    /// `String(v)`: a missing field is "undefined" and null is "null" (`JSSemantics.text` prints both empty).
    static func jsString(_ v: JSONValue?) -> String {
        switch v {
        case .none: return "undefined"
        case .null?: return "null"
        default: return JSSemantics.text(v)
        }
    }
    /// `===` on two texts: by UTF-16 code unit, never canonical equivalence.
    static func sameText(_ a: String, _ b: String) -> Bool { a.utf16.elementsEqual(b.utf16) }
    static func starts(_ s: String, _ prefix: String) -> Bool { s.utf16.starts(with: prefix.utf16) }
    /// A non-empty text, else nil (`x || …` on a string).
    static func nonEmpty(_ s: String?) -> String? { (s?.isEmpty ?? true) ? nil : s }

    /// `x.toFixed(places)` for a figure already on the currency's grid (no tie is possible there,
    /// so the C rounding and JavaScript's agree); `-0` prints as `0`, as JavaScript prints it.
    static func fixed(_ x: Double, _ places: Int) -> String {
        guard x.isFinite else { return JSSemantics.string(x) }
        return String(format: "%.\(Swift.max(0, places))f", x == 0 ? 0.0 : x)
    }

    // MARK: - The job's places, its bill, its plan

    static func figures(_ c: Context) -> F.Ctx { F.Ctx(settings: c.settings, clients: c.clients, orders: c.orders) }
    static func idText(_ order: Record) -> String { JSSemantics.text(order["id"]) }

    /// lib `minorDigitsOf(order, ctx)`: the places of the job's currency (its own, its customer's,
    /// else the shop's): SAR 2, KWD 3, JPY 0.
    public static func places(_ order: Record, _ c: Context) -> Int {
        F.minorDigits(F.orderCurrency(.object(order), figures(c)))
    }
    static func unit(_ order: Record, _ c: Context) -> Double { pow(10.0, Double(places(order, c))) }

    /// What the job can take in cash, as keepAboveBill and aboveBillNow read it from `cashDueRaw`:
    /// the bill less credit notes and gift cards, less a standing carry-in AT WHAT WAS CARRIED
    /// (#3191 review 2: the carry is tendered first), never below 0.
    static func cashRoom(_ order: Record, _ c: Context) throws -> Double {
        let o = JSONValue.object(order), fc = figures(c), id = idText(order)
        let gross = numberOf(try F.dueRaw(o, fc, id: id))
        let credited = numberOf(try F.creditedDueRaw(o, fc, id: id))
        let giftCard = num(order["giftCardDiscount"])
        let carriedIn = F.carryStands(o) ? milli(num(F.field(order["carriedFrom"], "amount"))) : 0
        return jsMax(0, gross - credited - giftCard - carriedIn)
    }

    /// lib `statusOf(order, ctx)`: what the job's payment status IS. Text, except a costless job,
    /// which keeps whatever it was given (`order.paymentStatus || 'paid'`).
    public static func status(_ order: Record, _ c: Context) throws -> JSONValue {
        if truthy(order["voidedAt"]) || truthy(order["creditedAt"]) { return .string("voided") }
        if num(order["price"]) == 0 { return truthy(order["paymentStatus"]) ? order["paymentStatus"]! : .string("paid") }
        let o = JSONValue.object(order), fc = figures(c), id = idText(order)
        let credited = numberOf(try F.creditedDueRaw(o, fc, id: id))
        let due = jsMax(0, numberOf(try F.dueRaw(o, fc, id: id)) - credited)
        let paid = num(order["paidAmount"]) + num(order["giftCardDiscount"]) + (try F.carriedRaw(o, fc, id: id))
        if due <= 0 { return .string("paid") }
        if paid <= 0 { return .string("unpaid") }
        return .string(F.underHalfUnit(due - paid, places(order, c)) ? "paid" : "partial")
    }

    /// A plan row that is part of the floor: paid by its own recorded payment, not merely covered.
    static func recorded(_ row: JSONValue) -> Record? {
        guard case .object(let r) = row, truthy(r["paid"]), r["recorded"] == .bool(true), r["covered"] != .bool(true) else { return nil }
        return r
    }

    /// lib `baseOf`: the plan's starting point, a finite number at or above 0, else nothing.
    static func base(_ order: Record) -> Double {
        if case .number(let b)? = order["instalmentBase"], b.isFinite, b >= 0 { return b }
        return 0
    }

    /// lib `planFloorOf(order, ctx)`: the cash the job held when the plan was made plus every row paid
    /// by its own recorded payment, at the job's places. Paid is never lowered below it. Nil: no plan.
    public static func planFloor(_ order: Record, _ c: Context) -> Double? {
        guard case .array(let rows)? = order["instalments"], case .number(let b)? = order["instalmentBase"] else { return nil }
        return PaymentSheetPreflight.planFloor(base: b, rowCount: rows.count,
                                               recordedRows: rows.compactMap(recorded).map(PaymentPlanRules.rowTaken),
                                               digits: places(order, c))
    }

    /// lib `settingsAreTheShops`: more than the numbering counters, and not seen lost. Without the
    /// shop's own settings a tax-on-top bill reads as its price (#3213 review 2).
    public static func settingsAreTheShops(_ s: [String: JSONValue]) -> Bool {
        if truthy(s["settingsLostAt"]) { return false }
        let counters = ["invNumNext", "invNumYear", "quoteNumNext", "quoteNumYear", "cnNumNext", "cnNumYear"]
        return s.keys.contains { !counters.contains($0) }
    }

    // MARK: - The day

    /// The shop's own day of a moment, as lib's `dayOnly(d.toISOString())` gives it: LOCAL.
    static func localDay(_ date: Date) -> String {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone.current
        let ms = (date.timeIntervalSince1970 * 1000).rounded(.down)
        let c = cal.dateComponents([.year, .month, .day], from: Date(timeIntervalSince1970: ms / 1000))
        let p = { (x: Int) in x < 10 ? "0\(x)" : "\(x)" }
        return "\(c.year ?? 0)-\(p(c.month ?? 0))-\(p(c.day ?? 0))"
    }

    /// lib `correctionDay(ctx)`: the day a correction is made: `today`, else the day of `now`, else
    /// this computer's day.
    public static func correctionDay(_ c: Context) -> String {
        if let today = nonEmpty(c.today) { return CashFlow.dayOnly(.string(today)) ?? today }
        return localDay(c.now ?? Date())
    }

    // MARK: - Writing: the payment log, paid, the receipt

    /// lib `logPaymentChange`, for a LOWERING made on `day` (what lowerPaid asks of it): the money
    /// held before the log existed is written first as one combined entry on the last day known for
    /// it, then the lowering on the day it is made, with its `why` and, when keyed, the receipt's key.
    static func logLowering(_ order: inout Record, before: Double, after: Double, day: String, why: String, key: String?) {
        let delta = milli(numberOf(after) - numberOf(before))
        if abs(delta) < 0.0005 { return }
        var log: [JSONValue]
        if case .array(let had)? = order["paymentLog"] {
            log = had
        } else {
            let was = CashFlow.dayOnly(order["paidAt"])
            var first: Record = ["at": (was ?? CashFlow.dayOnly(order["date"])).map(JSONValue.string) ?? .null,
                                 "amount": .number(milli(numberOf(before))), "method": .null, "combined": .bool(true)]
            if was == nil { first["noDate"] = .bool(true) }
            log = numberOf(before) > 0.0005 ? [.object(first)] : []
        }
        var entry: Record = ["at": CashFlow.dayOnly(.string(day)).map(JSONValue.string) ?? .null, "amount": .number(delta),
                             "method": truthy(order["paymentMethod"]) ? order["paymentMethod"]! : .null]
        if !why.isEmpty { entry["why"] = .string(why) }
        if let key = nonEmpty(key) { entry["key"] = .string(key) }
        log.append(.object(entry))
        order["paymentLog"] = .array(log)
    }

    /// lib `lowerPaid(order, to, ctx, why, key)`: lower what the job holds to `to` (never raise it,
    /// never below 0), logged as a lowering on the day it is made. Returns whether it lowered.
    @discardableResult
    static func lowerPaid(_ order: inout Record, to: Double, _ c: Context, why: String?, key: String?) -> Bool {
        let before = num(order["paidAmount"])
        let after = jsMax(0, numberOf(to))
        guard after < before else { return false }
        order["paidAmount"] = .number(after)
        if !(truthy(order["voidedAt"]) || truthy(order["creditedAt"])) {
            logLowering(&order, before: before, after: after, day: correctionDay(c), why: nonEmpty(why) ?? "lowered", key: key)
        }
        return true
    }

    /// `order.overpaid` as lib copies it (`Object.assign({}, op, …)`): an object as it is; a list
    /// (never written by anything, but an object to JavaScript) by its indices; anything else empty.
    static func overpaidObject(_ order: Record) -> Record? {
        switch order["overpaid"] {
        case .object(let op)?: return op
        case .array(let list)?:
            var op: Record = [:]
            for (i, v) in list.enumerated() { op[String(i)] = v }
            return op
        default: return nil
        }
    }

    /// lib `addOverpaid`: one receipt per key, deduped on write (a key already there, a reversed one
    /// included, is not written again: false).
    @discardableResult
    static func addOverpaid(_ order: inout Record, key: String, at: String, amount raw: Double, method: JSONValue) -> Bool {
        let amount = milli(raw)
        guard amount > 0 else { return false }
        let op = overpaidObject(order) ?? [:]
        var receipts: [JSONValue] = []
        if case .array(let had)? = op["receipts"] { receipts = had }
        if !key.isEmpty, receipts.contains(where: { truthy($0) && sameText(jsString(F.field($0, "key")), key) }) { return false }
        receipts.append(.object(["key": key.isEmpty ? .null : .string(key), "at": at.isEmpty ? .null : .string(at),
                                 "amount": .number(amount), "method": truthy(method) ? method : .null]))
        var out = op
        out["receipts"] = .array(receipts)
        if case .array? = op["refunds"] {} else { out["refunds"] = .array([]) }
        order["overpaid"] = .object(out)
        return true
    }

    /// lib `keyHeld(order, key)` (#3281): is `key` held by ANY receipt, one reversed to 0 included?
    /// `addOverpaid` refuses every held key, so a key is free to keep under only when this is false.
    static func keyHeld(_ order: Record, _ key: String) -> Bool {
        guard !key.isEmpty, let op = overpaidObject(order), case .array(let receipts)? = op["receipts"] else { return false }
        return receipts.contains { truthy($0) && sameText(jsString(F.field($0, "key")), key) }
    }

    /// Every key a receipt holds, a reversed one's too (lib `keepRepeatedAsk`'s `taken`, #3281):
    /// receipts whose key is not null or missing.
    static func heldKeys(_ order: Record) -> [String] {
        guard let op = overpaidObject(order), case .array(let receipts)? = op["receipts"] else { return [] }
        return receipts.compactMap { r -> String? in
            guard truthy(r) else { return nil }
            switch F.field(r, "key") {
            case nil, .null?: return nil
            case let k?: return jsString(k)
            }
        }
    }

    // MARK: - Owed back

    /// lib `overpaidIn` and `overpaidRefunded`: money kept above the bill, and refunded out of it.
    static func overpaidIn(_ order: Record) -> Double {
        milli(CashFlow.overpaidReceipts(order).reduce(0) { $0 + num($1["amount"]) })
    }
    static func overpaidRefunded(_ order: Record) -> Double {
        guard case .object(let op)? = order["overpaid"], case .array(let refunds)? = op["refunds"] else { return 0 }
        return milli(refunds.reduce(0) { sum, r in
            let amount = num(F.field(r, "amount"))
            return sum + (truthy(r) && amount > 0 ? amount : 0)
        })
    }

    /// lib `owedBackBeforeCarries`: everything received and not earned, less the refunds recorded.
    static func owedBackBeforeCarries(_ order: Record) -> Double {
        let pav = order["paidAfterVoid"]
        let has = F.isObject(pav)
        let received = CashFlow.paidBeforeVoid(order) + (has ? num(F.field(pav, "amount")) : 0) + overpaidIn(order)
        return jsMax(0, milli(received - (has ? num(F.field(pav, "refunded")) : 0) - overpaidRefunded(order)))
    }

    /// lib `owedBackOf(order, orders, ctx)`: what is still owed back to the customer on this job, net
    /// of the carries live jobs point at it. `orders` is the book, with this job in it as it stands.
    /// (lib adds the carries oldest first; each is to the fils and so is the answer, so the order of
    /// the sum cannot move it, and they are added here in the book's order.)
    public static func owedBack(_ order: Record, orders: [JSONValue], _ c: Context) throws -> Double {
        let before = owedBackBeforeCarries(order)
        guard truthy(order["id"]) else { return before }
        let fc = F.Ctx(settings: c.settings, clients: c.clients, orders: orders)
        var carried = 0.0
        for o in orders where F.carryStands(o) && F.same(F.field(F.field(o, "carriedFrom"), "jobId"), order["id"]) {
            let amount = try F.carriedRaw(o, fc, id: JSSemantics.text(F.field(o, "id")))
            if amount > 0 { carried += amount }
        }
        return jsMax(0, milli(before - carried))
    }

    /// The book as lib's callers hand it: `ctx.orders` with THIS job, as it now stands, in its own
    /// place (the first row with its id); with no book, the job alone.
    static func book(with order: Record, _ c: Context) -> [JSONValue] {
        guard var orders = c.orders else { return [.object(order)] }
        if let i = orders.firstIndex(where: { truthy($0) && F.same(F.field($0, "id"), order["id"]) }) { orders[i] = .object(order) }
        return orders
    }

    /// lib `recordRefund`, for a job that is NOT voided or credited: RECORD a refund of its overpaid
    /// money (it never moves money). Returns lib's refusal (nothing_owed_back, bad_amount), or nil.
    static func recordRefund(_ order: inout Record, amount raw: Double, at: JSONValue, method: JSONValue,
                             orders: [JSONValue], _ c: Context) throws -> String? {
        if truthy(order["voidedAt"]) || truthy(order["creditedAt"]) { throw RefundAfterVoidIsNotNative() }
        let owed = try owedBack(order, orders: orders, c)
        let amount = milli(raw)
        if !(owed > 0) { return "nothing_owed_back" }
        if !(amount > 0) || amount > owed + 0.0005 { return "bad_amount" }
        var op = overpaidObject(order) ?? ["receipts": .array([])]
        var refunds: [JSONValue] = []
        if case .array(let had)? = op["refunds"] { refunds = had }
        refunds.append(.object(["amount": .number(amount), "at": truthy(at) ? at : .null, "method": truthy(method) ? method : .null]))
        op["refunds"] = .array(refunds)
        order["overpaid"] = .object(op)
        return nil
    }

    // MARK: - The rules

    /// lib `aboveBillNow(order, ctx)`: what the job is paid above its cash due now (the bill less
    /// credits, gift cards and a standing carry-in), at its places.
    public static func aboveNow(_ order: Record, _ c: Context) throws -> Double {
        let unit = unit(order, c)
        let due = try cashRoom(order, c)
        return F.jsRound((num(order["paidAmount"]) - due) * unit + 1e-9) / unit
    }

    /// lib `keepAboveBill(order, ctx, key, why)`: money PAID above what the job is now billed is kept
    /// as owed back under `key`: paid is lowered to the bill on the correction day (a whole-unit
    /// lowering at the job's places, the carry tendered first) and the difference is an overpaid
    /// receipt of that day. No cash moves. A key already kept is never kept again and nothing is
    /// lowered for it. A PAYMENT PLAN'S FLOOR HOLDS: when its recorded rows are more than the bill,
    /// paid is not lowered and the job is marked (`aboveBillAsk`, planHeld). `logKey` is lib's
    /// `ctx.logKey`: the lowering's log row carries the key (a settle's does; a credit note's does not).
    /// MUTATES; returns the amount kept (0: nothing).
    @discardableResult
    public static func keep(_ order: inout Record, _ c: Context, key: String?, why: String? = nil,
                            logKey: Bool = false) throws -> Double {
        if truthy(order["voidedAt"]) || truthy(order["creditedAt"]) { return 0 }
        let k = nonEmpty(key) ?? "credit"
        // Held by ANY receipt, a reversed one (amount 0) included (lib #3281): a key read as free here
        // would lower paid and then write nothing. And the job is never left above its bill with no
        // question (as settle's fallback): the question is a repeated one, so Keep and Refund use a fresh key.
        if keyHeld(order, k) {
            let unit0 = unit(order, c)
            let above = try aboveNow(order, c)
            if !truthy(order["aboveBillAsk"]), above >= 0.5 / unit0 {
                order["aboveBillAsk"] = .object(["key": .string(k), "amount": .number(above), "at": .string(correctionDay(c)),
                                                 "repeated": .bool(true)])
            }
            return 0
        }
        let due = try cashRoom(order, c)
        let paid = num(order["paidAmount"])
        let unit = unit(order, c)
        let gap = paid - due
        let excess = (sign(gap) * F.jsRound(abs(gap) * unit + 1e-9)) / unit
        guard excess >= 0.5 / unit else { return 0 }
        let day = correctionDay(c)
        if let floor = planFloor(order, c), milli(paid - excess) < floor - 0.5 / unit {
            if !truthy(order["aboveBillAsk"]) {
                order["aboveBillAsk"] = .object(["key": .string(k), "amount": .number(excess), "at": .string(day), "planHeld": .bool(true)])
            }
            return 0
        }
        lowerPaid(&order, to: milli(paid - excess), c, why: nonEmpty(why) ?? "price_cut", key: logKey ? k : nil)
        addOverpaid(&order, key: k, at: day, amount: excess, method: order["paymentMethod"] ?? .null)
        order["paymentStatus"] = try status(order, c)
        return excess
    }

    /// lib `settleAboveBill(order, ctx)`: A PRICE CUT THAT ARRIVED FROM ANOTHER DEVICE left paid above
    /// the bill. The excess is kept at once, owed back, on the merge day, and the job is MARKED
    /// (`aboveBillAsk`) so the shop is asked: Refund now, or Keep as owed back. The key is the
    /// conflict's, `synced:<price>:<paid before>` at the job's places, so two devices settling the same
    /// merge write the identical receipt and log row. Never on a quote, a cancelled job, a voided or
    /// credited one; only on the shop's own settings. A plan's stale mark is dropped; a plan's held
    /// question is brought up to what is above the bill now; a key already kept still asks (repeated).
    /// Run it after every merge. MUTATES; returns the amount kept (0: nothing).
    /// lib `syncedKeyOf(order, unit)`: the key a merge writes for the conflict the job is in now, its
    /// price and paid at its places.
    static func syncedKey(_ order: Record, _ c: Context) -> String {
        let digits = places(order, c)
        let unit = pow(10.0, Double(digits))
        let at = { (v: JSONValue?) in fixed(F.jsRound(num(v) * unit + 1e-9) / unit, digits) }
        return "synced:" + at(order["price"]) + ":" + at(order["paidAmount"])
    }

    @discardableResult
    public static func settle(_ order: inout Record, _ c: Context) throws -> Double {
        if F.isString(order["status"], "quote") || F.isString(order["status"], "cancelled")
            || truthy(order["voidedAt"]) || truthy(order["creditedAt"]) { return 0 }
        guard settingsAreTheShops(c.settings) else { return 0 }
        let digits = places(order, c)
        let unit = pow(10.0, Double(digits)), half = 0.5 / unit
        if truthy(F.field(order["aboveBillAsk"], "planHeld")), !(try aboveNow(order, c) >= half) {
            order["aboveBillAsk"] = nil
        }
        let key = syncedKey(order, c)
        let kept = try keep(&order, c, key: key, why: "price_cut", logKey: true)
        if kept > 0 {
            order["aboveBillAsk"] = .object(["key": .string(key), "amount": .number(kept), "at": .string(correctionDay(c))])
            return kept
        }
        if case .object(var plan)? = order["aboveBillAsk"], plan["planHeld"] == .bool(true) {
            let now = try aboveNow(order, c)
            if now >= half {
                plan["amount"] = .number(now)
                if starts(jsString(plan["key"]), "synced:"), !keyHeld(order, key) { plan["key"] = .string(key) }
                order["aboveBillAsk"] = .object(plan)
            }
        }
        // An ORDINARY question still standing is about money already kept; the job above its bill again
        // is a new difference, so the question becomes a repeated one at what is above now (lib, Fable
        // #3281 re-check). `typeof … === 'object'`: an object or a list.
        let standing = order["aboveBillAsk"]
        var stale = false
        switch standing {
        case .object?, .array?:
            stale = !truthy(F.field(standing, "planHeld")) && F.field(standing, "repeated") != .bool(true)
        default: break
        }
        if !truthy(standing) || stale {
            let above = try aboveNow(order, c)
            if above >= half {
                order["aboveBillAsk"] = .object(["key": .string(key), "amount": .number(above), "at": .string(correctionDay(c)),
                                                 "repeated": .bool(true)])
            }
        }
        return 0
    }

    /// lib `keepRepeatedAsk(order, ctx)`: A REPEATED question (the conflict's key was kept by an earlier
    /// merge, yet the job is paid above its bill again), or a plan's, looked at again: what is above
    /// the bill now is kept under the first key not yet kept on the job (the plan's own key; else
    /// `<key>:again:<day>`, then `…:2`, `…:3`), and the question becomes an ordinary one for what was
    /// just kept. Only a plan's floor below which paid cannot go makes it the plan's question
    /// (planHeld, refused 'plan_recorded'). Not such a question: nothing done. MUTATES.
    public static func keepRepeatedAsk(_ order: inout Record, _ c: Context) throws -> Repeated {
        let ask = order["aboveBillAsk"]
        guard F.isObject(ask), F.field(ask, "repeated") == .bool(true) || truthy(F.field(ask, "planHeld")) else {
            return Repeated(kept: 0, refused: nil)
        }
        let unit = unit(order, c)
        let day = correctionDay(c)
        // Every key a receipt holds, a reversed one's too (keyHeld): the key chosen must be one addOverpaid writes.
        let taken = heldKeys(order)
        let has = { (k: String) in taken.contains { sameText($0, k) } }
        let own = jsString(F.field(ask, "key"))
        let again = own + ":again:" + day
        var key = F.field(ask, "repeated") != .bool(true) && !has(own) ? own : again
        var n = 2
        while has(key) { key = again + ":" + String(n); n += 1 }
        let kept = try keep(&order, c, key: key, why: "price_cut", logKey: true)
        if kept > 0 {
            order["aboveBillAsk"] = .object(["key": .string(key), "amount": .number(kept), "at": .string(day)])
            return Repeated(kept: kept, refused: nil)
        }
        let above = try aboveNow(order, c)
        if above >= 0.5 / unit, let floor = planFloor(order, c), milli(num(order["paidAmount"]) - above) < floor - 0.5 / unit {
            if case .object(var q)? = order["aboveBillAsk"] {
                q["planHeld"] = .bool(true)
                order["aboveBillAsk"] = .object(q)
            }
            return Repeated(kept: 0, refused: "plan_recorded")
        }
        return Repeated(kept: 0, refused: nil)
    }

    /// lib `keepFromPlan(order, ctx)`: KEEP WHAT A PAYMENT PLAN HOLDS ABOVE THE BILL AS OWED BACK (item
    /// 105 (a)). The NEWEST recorded rows are collected short: each one's `taken` is lowered, newest
    /// first (by the day paid, then the later row), by just what takes the plan's raw sum down to what
    /// the keep leaves paid; the remainder is carried unrounded from row to row, each row is stamped at
    /// the job's places, and the floor is read again (one more unit off the newest row that holds one).
    /// Every row stays paid. Then what is above the bill is kept owed back as any cut's is; a credit
    /// note's question under the note's own key, logged 'credit_note'. Refused with the rows exactly
    /// as they were: 'base_above_bill' (the plan's base alone is above the bill) and 'not_kept'.
    public static func keepFromPlan(_ order: inout Record, _ c: Context) throws -> PlanKeep {
        let refused = { (code: String) in PlanKeep(kept: 0, short: [], refused: code) }
        let unit = unit(order, c)
        let half = 0.5 / unit
        let at = { (n: Double) in F.jsRound(n * unit + 1e-9) / unit }
        let above = try aboveNow(order, c)
        guard above >= half, planFloor(order, c) != nil, case .array(let original)? = order["instalments"] else {
            return refused("not_kept")
        }
        var list = original
        let held = { (i: Int) -> Double in
            if case .object(let r) = list[i] { return PaymentPlanRules.rowTaken(r) }
            return 0
        }
        // Newest first by the DAY paid ("2026-11-05T09:00…" and "2026-11-05" are one day), then the later row.
        let dayOf = { (i: Int) -> [UInt16] in
            let paidAt = F.field(list[i], "paidAt")
            return truthy(paidAt) ? Array(jsString(paidAt).utf16.prefix(10)) : []
        }
        let rows = list.indices.filter { recorded(list[$0]) != nil }.sorted { a, b in
            let da = dayOf(a), db = dayOf(b)
            return da != db ? db.lexicographicallyPrecedes(da) : a > b
        }
        let target = jsMax(0, num(order["paidAmount"]) - above)
        var need = milli(base(order) + rows.reduce(0) { $0 + held($1) } - target)
        var cutOf: [Int: Double] = [:]
        for i in rows {
            if !(need >= half) { break }
            let has = held(i)
            let cut = jsMin(has, need)
            if !(cut > 0) { continue }
            cutOf[i] = at(has - cut)
            need = milli(need - cut)
        }
        let stamp = { (i: Int, taken: Double) in
            if case .object(var r) = list[i] {
                r["taken"] = .number(taken)
                list[i] = .object(r)
            }
        }
        for (i, taken) in cutOf { stamp(i, taken) }
        order["instalments"] = .array(list)
        let floorStands = { (o: Record) -> Bool in (planFloor(o, c) ?? 0) - target >= half }
        var turn = 0
        while turn < rows.count, floorStands(order) {
            guard let i = rows.first(where: { held($0) >= 1 / unit }) else { break }
            let taken = milli(held(i) - 1 / unit)
            cutOf[i] = taken
            stamp(i, taken)
            order["instalments"] = .array(list)
            turn += 1
        }
        if floorStands(order) {
            order["instalments"] = .array(original)
            return refused("base_above_bill")
        }
        let ask = order["aboveBillAsk"]
        let askKey = jsString(F.field(ask, "key"))
        let noteKey = truthy(ask) && starts(askKey, "credit:") && !keyHeld(order, askKey) ? askKey : nil
        let again: Double
        if let noteKey {
            again = try keep(&order, c, key: noteKey, why: "credit_note")
        } else {
            again = try keepRepeatedAsk(&order, c).kept
        }
        if !(again > 0) {
            // Never half done: the rows go back exactly as they were.
            order["instalments"] = .array(original)
            return refused("not_kept")
        }
        return PlanKeep(kept: again, short: rows.filter { cutOf[$0] != nil }.map { Short(id: F.field(list[$0], "id"), taken: cutOf[$0]!) },
                        refused: nil)
    }

    /// lib `answerAboveBill(order, answer, ctx)`: the shop's answer to the question (`order.aboveBillAsk`).
    /// "keep" leaves the receipt owed back and clears the question; "refund" records the refund of what
    /// is still owed back of it, on the day, then clears it. A repeated question first keeps what is
    /// above the bill now. A question a payment plan holds is answered "keep" by `keepFromPlan`;
    /// "refund" on it stays refused (plan_recorded): keep first, then refund from the owed-back card.
    /// A job voided or credited since: the question is cleared, nothing else. MUTATES on ok (and, as
    /// lib does, a refused repeated question that turned out to be the plan's is marked planHeld).
    public static func answer(_ order: inout Record, _ choice: String, _ c: Context) throws -> Answer {
        guard F.isObject(order["aboveBillAsk"]) else { return Answer(ok: false, refused: "no_question") }
        guard choice == "keep" || choice == "refund" else { return Answer(ok: false, refused: "bad_answer") }
        if truthy(order["voidedAt"]) || truthy(order["creditedAt"]) {
            order["aboveBillAsk"] = nil
            return Answer(ok: true)
        }
        let again = try keepRepeatedAsk(&order, c)
        let q = order["aboveBillAsk"]
        let planHeld = truthy(F.field(q, "planHeld"))
        let stillAbove = try aboveNow(order, c) >= 0.5 / unit(order, c)
        // What is above the bill NOW is read only on the shop's own settings, as settle reads it (lib,
        // #3285 review HIGH): with none, a tax-on-top job reads as above its bill.
        let theShops = settingsAreTheShops(c.settings)
        // Asked again after a refund, as settle would ask it: a repeated question at what is above now,
        // under the key a merge writes now; the question only (paid is not touched).
        func askAgain() throws {
            guard theShops else { return }
            let now = try aboveNow(order, c)
            if now >= 0.5 / unit(order, c) {
                order["aboveBillAsk"] = .object(["key": .string(syncedKey(order, c)), "amount": .number(now),
                                                 "at": .string(correctionDay(c)), "repeated": .bool(true)])
            }
        }
        if planHeld && stillAbove && choice == "keep" {
            let r = try keepFromPlan(&order, c)
            if let code = r.refused { return Answer(ok: false, refused: code) }
            order["aboveBillAsk"] = nil
            return Answer(ok: true, kept: r.kept, short: r.short)
        }
        if (planHeld || F.field(q, "repeated") == .bool(true)) && stillAbove {
            return Answer(ok: false, refused: planHeld ? "plan_recorded" : "not_kept")
        }
        if planHeld {
            order["aboveBillAsk"] = nil
            return Answer(ok: true)
        }
        // AN ORDINARY QUESTION WHILE THE JOB IS ABOVE ITS BILL AGAIN (lib, Fable #3281 re-check): it is
        // about money already kept, so Keep would clear it with nothing kept. Refused `changed`, NOTHING
        // written; settle refreshes the question on the next merge or pull.
        // `again.kept > 0`: keepRepeatedAsk has just kept money (a write), and `changed` writes nothing.
        if choice == "keep", theShops, stillAbove, F.field(q, "repeated") != .bool(true), !(again.kept > 0) {
            return Answer(ok: false, refused: "changed", above: try aboveNow(order, c))
        }
        if choice == "keep" {
            order["aboveBillAsk"] = nil
            return again.kept > 0 ? Answer(ok: true, kept: again.kept) : Answer(ok: true)
        }
        let orders = book(with: order, c)
        let owed = try owedBack(order, orders: orders, c)
        let amount = milli(jsMin(num(F.field(q, "amount")), owed))
        if !(amount > 0) {
            // Nothing owed back to refund (refunded since): cleared, and asked again if still above (#3285 MED).
            order["aboveBillAsk"] = nil
            try askAgain()
            return Answer(ok: true, refunded: 0)
        }
        let at = nonEmpty(c.today) ?? correctionDay(c)
        let method: JSONValue = nonEmpty(c.method).map(JSONValue.string) ?? (truthy(order["paymentMethod"]) ? order["paymentMethod"]! : .null)
        if let code = try recordRefund(&order, amount: amount, at: .string(at), method: method, orders: orders, c) {
            return Answer(ok: false, refused: code)
        }
        order["aboveBillAsk"] = nil
        // A stale question refunded while the job is above its bill again: never left above its bill with
        // no question.
        try askAgain()
        return Answer(ok: true, refunded: amount)
    }

    /// THE ANSWER, BOUND TO WHAT THE SHOP SAW: the iPhone's `BookWriter.answerAboveBill` (#3275 review
    /// MED 1, #3276), as a rule. `shown` is the question's key and the amount its line and button
    /// said. Returns the job to write and what was done; on any refusal the job is the one handed in,
    /// untouched, so `changed` is known BEFORE any write:
    ///  - the question is gone (answered elsewhere, a second tap): a Keep has nothing left to do (ok,
    ///    nothing changed); a Refund recorded nothing, so it is `changed`, never said as saved;
    ///  - the book's question is another one now (its key): `changed`;
    ///  - the rule would keep or refund another amount than was shown (to the thousandth), or a Refund
    ///    would refund nothing: `changed`;
    ///  - lib's own refusal: said as lib says it.
    public static func answerShown(_ order: Record, _ choice: String, shown: (key: String, amount: Double),
                                   _ c: Context) throws -> (order: Record, answer: Answer) {
        let changed = (order: order, answer: Answer(ok: false, refused: "changed"))
        let gone = choice == "refund" ? changed : (order: order, answer: Answer(ok: true))
        guard case .object(let ask)? = order["aboveBillAsk"] else { return gone }
        if ask["key"] != .string(shown.key) { return changed }
        var after = order
        let done = try answer(&after, choice, c)
        if !done.ok {
            if done.refused == "no_question" { return gone }
            return (order, Answer(ok: false, refused: done.refused ?? "not_kept", above: done.above))
        }
        if let moved = done.refunded ?? done.kept, abs(moved - shown.amount) >= 0.0005 { return changed }
        if choice == "refund", (done.refunded ?? 0) <= 0 { return changed }
        return (after, done)
    }
}
