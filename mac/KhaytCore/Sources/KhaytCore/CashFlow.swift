import Foundation

/// What actually came in, and what actually went out, month by month.
///
/// NOT the same question as the P&L. A quarter's net says what the shop EARNED;
/// this says what reached and left the bank. A shop can be profitable and
/// unable to pay the rent, and that gap is the whole reason this exists — so it
/// is counted on the day money MOVED, never on the day a job finished.
///
/// ── THREE THINGS THE VERSION THIS REPLACED GOT WRONG ──────────────────────
///
/// 1. It counted a job's whole revenue on the day of its FIRST payment.
///    `paidAt` is set on any payment, a deposit included, so a 10% deposit in
///    June on a 20,000 job put 20,000 of "cash in" into June — money the shop
///    had not received, on the one chart whose entire subject is money it has.
/// 2. It counted voided orders, on a screen where every neighbouring figure
///    excludes them.
/// 3. It ignored the business scope, so a job marked as not the shop's trade
///    still moved the line.
public enum CashFlow {

    public struct Month: Sendable, Equatable, Identifiable {
        /// `YYYY-MM`.
        public let month: String
        public let collected: Double
        public let paidOut: Double
        public let net: Double
        public var id: String { month }
    }

    public struct Totals: Sendable, Equatable {
        public let collected: Double
        public let paidOut: Double
        public let net: Double
        /// Whether there is anything to draw at all. A chart of six empty
        /// months is not a chart, and a caller needs to tell that apart from
        /// six months that genuinely netted nothing.
        public let anyMovement: Bool
        /// Collected money that carries no payment date, so no month can hold
        /// it. NOT part of `collected` or `net` — those are what the timeline
        /// shows, and adding an unplaceable figure to them would make the
        /// columns disagree with the total printed under them.
        public let undated: Double
        /// Refunds of money paid after a void recorded with no day: money out
        /// no month can hold, counted apart as `undated` is (#2960).
        public var undatedOut: Double = 0
    }

    public struct Report: Sendable, Equatable {
        public let rows: [Month]
        public let totals: Totals
    }

    static func num(_ value: JSONValue?) -> Double {
        let n = JSSemantics.number(value)
        return n.isFinite ? n : 0
    }

    /// `KhaytOrderPayment.paidBeforeVoidOf`, in the job's own currency: what
    /// was paid when the invoice was voided (`paidAtVoid`), or on an older
    /// record what was paid less what came in after the void. Used when the
    /// host hands no converted figure (`beforeIn`); the engine always does.
    static func paidBeforeVoid(_ o: [String: JSONValue]) -> Double {
        guard JSSemantics.truthy(o["voidedAt"]) || JSSemantics.truthy(o["creditedAt"]) else { return 0 }
        // To the fils, as lib keeps it (`milli`), not the halala: a dinar's 0.125 is not 0.13.
        if let at = o["paidAtVoid"], at != .null { return max(0, milli(numberOf(at))) }
        var after = 0.0
        if case .object(let pav)? = o["paidAfterVoid"] { after = numberOf(pav["amount"]) }
        return max(0, milli(numberOf(o["paidAmount"]) - after))
    }

    // MARK: - Payments as dated facts (#3108 phase 2, #54; lib/order-payment.js paymentLogFor and
    // lib/journal-rows.js paymentLogRows, natively, #129). Held to test/fixtures/payment-log-vectors.json.

    /// `+v || 0`.
    static func numberOf(_ v: JSONValue?) -> Double {
        let n = JSSemantics.number(v)
        return n.isNaN || n == 0 ? 0 : n
    }
    /// `Math.round`, exactly: a half goes up, and x + 0.5 is never formed (0.49999999999999994 is 0).
    static func jsRound(_ x: Double) -> Double {
        guard x.isFinite else { return x }
        let r = x.rounded(.down)
        return x - r >= 0.5 ? r + 1 : r
    }
    /// lib `milli`: to the fils, `Math.round` with a half going up.
    static func milli(_ n: Double) -> Double { jsRound(n * 1000) / 1000 }

    /// lib/order-payment.js `dayOnly`: the shop's own day. A plain day is itself; a stamp with a time
    /// is read as JavaScript reads it (`JSDate.parse`) and given in LOCAL time, never cut at UTC's; a
    /// stamp nothing can read is its first ten characters.
    static func dayOnly(_ v: JSONValue?) -> String? {
        guard let v, v != .null, v != .string("") else { return nil }
        let s = JSSemantics.text(v)
        let u = Array(s.utf16)
        let digit = { (c: UInt16) in c >= 0x30 && c <= 0x39 }
        if u.count == 10, u[4] == 0x2D, u[7] == 0x2D,
           [0, 1, 2, 3, 5, 6, 8, 9].allSatisfy({ digit(u[$0]) }) { return s }
        guard let ms = JSDate.parse(s) else { return String(decoding: u.prefix(10), as: UTF16.self) }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone.current
        let c = cal.dateComponents([.year, .month, .day], from: Date(timeIntervalSince1970: ms / 1000))
        let p = { (x: Int) in x < 10 ? "0\(x)" : "\(x)" }
        return "\(c.year ?? 0)-\(p(c.month ?? 0))-\(p(c.day ?? 0))"
    }

    struct LogEntry: Equatable { let at: String?; let amount: Double; let noDate: Bool }

    /// lib `paymentLogFor`: the job's payment log when it is the whole story of what is HELD (paid less
    /// what came in after a void), to the fils, or within half a cent for a log written in cents; else nil.
    static func paymentLogFor(_ o: [String: JSONValue]) -> [LogEntry]? {
        guard case .array(let log)? = o["paymentLog"], !log.isEmpty else { return nil }
        var afterVoid = 0.0
        if case .object(let pav)? = o["paidAfterVoid"] { afterVoid = numberOf(pav["amount"]) }
        let held = max(0, numberOf(o["paidAmount"]) - afterVoid)
        let amount = { (e: JSONValue) -> Double in
            if case .object(let x) = e { return numberOf(x["amount"]) }
            return 0
        }
        let sum = log.reduce(0) { $0 + amount($1) }
        let exact = abs(milli(sum) - milli(held)) < 0.0005
        let legacy = !exact && log.allSatisfy({ abs(amount($0) * 100 - jsRound(amount($0) * 100)) < 1e-6 })
            && abs(sum - held) < 0.005 + 1e-9
        guard exact || legacy else { return nil }
        return log.map { e in
            guard case .object(let x) = e else { return LogEntry(at: nil, amount: 0, noDate: false) }
            return LogEntry(at: dayOnly(x["at"]), amount: numberOf(x["amount"]), noDate: x["noDate"] == .bool(true))
        }
    }

    /// lib/journal-rows.js `paymentLogRows(o, cash, milli)`: the log's entries, each to the fils and the
    /// zero ones dropped, ONLY when they add up to `cash`. A voided job's log that nets to 0 still is.
    static func paymentLogRows(_ o: [String: JSONValue], cash: Double) -> [LogEntry]? {
        guard let log = paymentLogFor(o) else { return nil }
        let rows = log.map { LogEntry(at: $0.at, amount: milli($0.amount), noDate: $0.noDate) }.filter { $0.amount != 0 }
        let sum = milli(rows.reduce(0) { $0 + $1.amount })
        guard sum == milli(cash) else { return nil }
        return rows
    }

    /// `KhaytOrderPayment.overpaidReceipts`: the receipts of money received
    /// above the bill that count, one per key, in the order written. A receipt
    /// written twice (two devices, one payment) counts once; one with no key
    /// always counts.
    public static func overpaidReceipts(_ o: [String: JSONValue]) -> [[String: JSONValue]] {
        guard case .object(let op)? = o["overpaid"], case .array(let list)? = op["receipts"] else { return [] }
        var out: [[String: JSONValue]] = [], seen = Set<String>()
        for case .object(let r) in list {
            guard num(r["amount"]) > 0 else { continue }
            let key: String = { switch r["key"] { case .none, .null?: return ""; default: return JSSemantics.text(r["key"]) } }()
            if !key.isEmpty, seen.contains(key) { continue }
            if !key.isEmpty { seen.insert(key) }
            out.append(r)
        }
        return out
    }

    /// `KhaytOrderPayment.overpaidReceiptsGross` (#3171): each receipt at what
    /// it FIRST received — `gross` when a correction lowered its `amount`, else
    /// the amount — one per key, in the order written. A receipt cleared to 0
    /// still counts here: the money did come in, on its day; its reversal is
    /// the money that went back, on the correction's day.
    public static func overpaidReceiptsGross(_ o: [String: JSONValue]) -> [[String: JSONValue]] {
        guard case .object(let op)? = o["overpaid"], case .array(let list)? = op["receipts"] else { return [] }
        var out: [[String: JSONValue]] = [], seen = Set<String>()
        for case .object(var r) in list {
            let gross: Double = {
                if case .number(let g)? = r["gross"], g.isFinite { return g }
                return num(r["amount"])
            }()
            guard gross > 0 else { continue }
            let key: String = { switch r["key"] { case .none, .null?: return ""; default: return JSSemantics.text(r["key"]) } }()
            if !key.isEmpty, seen.contains(key) { continue }
            if !key.isEmpty { seen.insert(key) }
            r["amount"] = .number((gross * 1000).rounded() / 1000)
            out.append(r)
        }
        return out
    }

    /// `KhaytOrderPayment.overpaidReversals` (#3171): the dated corrections of
    /// kept money (`cleared`, `taken_back`, `shrunk`), one per key, in the
    /// order written. Anything else, or nothing to reverse, is not one.
    public static func overpaidReversals(_ o: [String: JSONValue]) -> [[String: JSONValue]] {
        guard case .object(let op)? = o["overpaid"], case .array(let list)? = op["reversals"] else { return [] }
        var out: [[String: JSONValue]] = [], seen = Set<String>()
        for case .object(let r) in list {
            guard num(r["amount"]) > 0 else { continue }
            let why = JSSemantics.text(r["why"])
            guard why == "cleared" || why == "taken_back" || why == "shrunk" else { continue }
            let key: String = { switch r["key"] { case .none, .null?: return ""; default: return JSSemantics.text(r["key"]) } }()
            if !key.isEmpty, seen.contains(key) { continue }
            if !key.isEmpty { seen.insert(key) }
            out.append(r)
        }
        return out
    }

    /// The `YYYY-MM` a stored date falls in — the first seven UTF-16 units of
    /// it, and nothing at all if it is shorter than that. No clock and no
    /// parsing, so a timezone cannot move a month.
    public static func monthOf(_ value: JSONValue?) -> String {
        let units = Array(JSSemantics.text(value).utf16)
        guard units.count >= 7 else { return "" }
        return String(decoding: units.prefix(7), as: UTF16.self)
    }

    /// The `count` months ending at `endMonth`, oldest first.
    public static func monthsEnding(_ endMonth: String, count: Double) -> [String] {
        guard endMonth.range(of: "^[0-9]{4}-[0-9]{2}$", options: .regularExpression) != nil
        else { return [] }
        var year = Int(endMonth.prefix(4)) ?? 0
        var month = Int(endMonth.suffix(2)) ?? 0
        var out: [String] = []
        // `i < Math.max(0, count)` — a count that is not a number runs zero
        // times, because every comparison with NaN is false.
        guard count.isFinite else { return [] }
        var i = 0.0
        while i < Swift.max(0, count) {
            out.insert("\(year)-" + (month < 10 ? "0\(month)" : "\(month)"), at: 0)
            month -= 1
            if month == 0 { month = 12; year -= 1 }
            i += 1
        }
        return out
    }

    /// `revenueOf` is per order and comes from `order-money`, which still lives
    /// in JavaScript; the caller works it out once and hands it in, aligned
    /// with `orders`.
    ///
    /// `billed` is what each order asked the customer to pay, in its own
    /// currency — `orderGrossRaw`, the price plus any tax added on top — and is
    /// the most cash an order can bring in. Without it (or for an order past
    /// its end) the price is the cap, which is the answer for every inclusive
    /// and every untaxed shop.
    public static func report(orders: [JSONValue], revenues: [Double],
                              billed: [Double]? = nil,
                              receiptsIn: [[Double]]? = nil,
                              refundsOut: [[Double]]? = nil,
                              beforeIn: [Double]? = nil,
                              beforeOwnIn: [Double]? = nil,
                              toBaseFactor: [Double]? = nil,
                              overpaidIn: [[Double]]? = nil,
                              overpaidReversed: [[Double]]? = nil,
                              overpaidOut: [[Double]]? = nil,
                              expenses: [JSONValue], endMonth: String,
                              months: Double = 6,
                              countsForBusiness: (JSONValue) -> Bool = {
                                  BusinessScope.countsForBusiness($0)
                              }) -> Report {
        let wanted = monthsEnding(endMonth, count: months)
        var collected: [String: Double] = [:], paidOut: [String: Double] = [:]
        for month in wanted { collected[month] = 0; paidOut[month] = 0 }

        // MONEY THAT WAS PAID ON A DAY NOBODY RECORDED. `paidAt` was added
        // after Khayt had been in use, so older orders carry a `paidAmount` and
        // no date and a timeline cannot place them. Leaving them out SILENTLY
        // is the one thing that must not happen: a shop paid thirty times would
        // read "collected nothing" and believe it.
        var undated = 0.0
        var undatedOut = 0.0

        // MONEY RECEIVED AFTER A VOID (`paidAfterVoid`, #2960): real cash in,
        // though owed back. The loop below skips a voided job and a credited
        // one earns nothing, so it is counted here, in the month it came in,
        // in the shop's currency (`receiptsIn`/`refundsOut`, the host's
        // `toBase` per entry; the amount as stored when none is given) —
        // lib/cash-flow.js, exactly.
        func given(_ list: [[Double]]?, _ index: Int, _ k: Int) -> Double? {
            guard let list, index < list.count, k < list[index].count, list[index][k].isFinite else { return nil }
            return list[index][k]
        }
        for (index, order) in orders.enumerated() {
            guard case .object(let o) = order, countsForBusiness(order) else { continue }
            // MONEY PAID BEFORE THE VOID (Turki, Dec 4: owed back too) really
            // was collected: cash in on the day it came in (`paidAtVoidAt`,
            // kept by the void; on an older record `paidAt`, unless a receipt
            // after the void has moved it). The main loop skips a voided job
            // and nets a credited one to nothing, so without this a refund of
            // it read as cash out of money that never came in. lib/cash-flow.js.
            if JSSemantics.truthy(o["voidedAt"]) || JSSemantics.truthy(o["creditedAt"]) {
                let before = (beforeIn.flatMap { index < $0.count && $0[index].isFinite ? $0[index] : nil })
                    ?? paidBeforeVoid(o)
                // Each payment in its own month where the log is the whole story (as the journal books
                // it), a cleared one netting to 0 included: a void never takes a past month's payment or
                // clearing away (#3181 review 2). In the job's own currency, each entry into the shop's by
                // the order's rate (`toBaseFactor`: orderToBase is one multiplication, so exact).
                let beforeOwn = (beforeOwnIn.flatMap { index < $0.count && $0[index].isFinite ? $0[index] : nil })
                    ?? paidBeforeVoid(o)
                let factor = (toBaseFactor.flatMap { index < $0.count && $0[index].isFinite ? $0[index] : nil }) ?? 1
                if let vlog = paymentLogRows(o, cash: beforeOwn) {
                    for e in vlog {
                        let part = abs(e.amount) * factor
                        guard !e.noDate, let at = e.at, !at.isEmpty else { undated += e.amount > 0 ? part : -part; continue }
                        let month = monthOf(.string(at))
                        guard collected[month] != nil else { continue }
                        if e.amount > 0 { collected[month]! += part } else { paidOut[month]! += part }
                    }
                } else if before > 0 {
                    var movedByReceipt = false
                    if case .object(let p0)? = o["paidAfterVoid"], num(p0["amount"]) > 0 { movedByReceipt = true }
                    let at: JSONValue? = JSSemantics.truthy(o["paidAtVoidAt"]) ? o["paidAtVoidAt"]
                        : (movedByReceipt ? nil : o["paidAt"])
                    if let at, JSSemantics.truthy(at) {
                        let month = monthOf(at)
                        if collected[month] != nil { collected[month]! += before }
                    } else {
                        undated += before
                    }
                }
            }
            // MONEY RECEIVED ABOVE THE BILL (`order.overpaid`, #3055): real cash
            // in, owed back, on each receipt's day (one per key); each refund of
            // it is money out on its day. Not in paidAmount, so the main loop
            // never counts it. lib/cash-flow.js, exactly.
            //
            // EACH CORRECTION IN ITS OWN MONTH (#3171): a receipt is counted at
            // what it first received (`gross`), and each reversal of it on the
            // day it was made — `cleared` and `taken_back` were money that went
            // back, money out; `shrunk` now pays the raised price, which
            // paidAmount below already counts, so it comes off that month's
            // collected. A month already shown never changes.
            for (k, rv) in overpaidReversals(o).enumerated() {
                let base = given(overpaidReversed, index, k) ?? num(rv["amount"])
                guard base > 0 else { continue }
                if JSSemantics.text(rv["why"]) == "shrunk" {
                    guard JSSemantics.truthy(rv["at"]) else { undated -= base; continue }
                    let month = monthOf(rv["at"])
                    if collected[month] != nil { collected[month]! -= base }
                } else {
                    guard JSSemantics.truthy(rv["at"]) else { undatedOut += base; continue }
                    let month = monthOf(rv["at"])
                    if paidOut[month] != nil { paidOut[month]! += base }
                }
            }
            for (k, rc) in overpaidReceiptsGross(o).enumerated() {
                let base = given(overpaidIn, index, k) ?? num(rc["amount"])
                guard base > 0 else { continue }
                guard JSSemantics.truthy(rc["at"]) else { undated += base; continue }
                let month = monthOf(rc["at"])
                if collected[month] != nil { collected[month]! += base }
            }
            if case .object(let op)? = o["overpaid"], case .array(let refunds)? = op["refunds"] {
                for (k, refund) in refunds.enumerated() {
                    guard case .object(let rf) = refund else { continue }
                    let base = given(overpaidOut, index, k) ?? num(rf["amount"])
                    guard base > 0 else { continue }
                    guard JSSemantics.truthy(rf["at"]) else { undatedOut += base; continue }
                    let month = monthOf(rf["at"])
                    if paidOut[month] != nil { paidOut[month]! += base }
                }
            }
            guard case .object(let pav)? = o["paidAfterVoid"] else { continue }
            // EACH RECEIPT in its own month; a record from before receipts is
            // its one receipt ({ at, amount }).
            let receipts: [JSONValue] = {
                if case .array(let list)? = pav["receipts"] { return list }
                guard num(pav["amount"]) > 0 else { return [] }
                return [.object(["at": pav["at"] ?? .null, "amount": pav["amount"] ?? .null])]
            }()
            for (k, receipt) in receipts.enumerated() {
                guard case .object(let rc) = receipt else { continue }
                let base = given(receiptsIn, index, k) ?? num(rc["amount"])
                guard base > 0 else { continue }
                guard JSSemantics.truthy(rc["at"]) else { undated += base; continue }
                let month = monthOf(rc["at"])
                if collected[month] != nil { collected[month]! += base }
            }
            // Each refund the shop recorded of it is money OUT, in its own
            // month; an undated one is counted apart (`undatedOut`). One
            // CARRIED onto the job's new invoice is a transfer: neither.
            if case .array(let refunds)? = pav["refunds"] {
                for (k, refund) in refunds.enumerated() {
                    guard case .object(let rf) = refund, rf["kind"] != .string("carried") else { continue }
                    let base = given(refundsOut, index, k) ?? num(rf["amount"])
                    guard base > 0 else { continue }
                    guard JSSemantics.truthy(rf["at"]) else { undatedOut += base; continue }
                    let month = monthOf(rf["at"])
                    if paidOut[month] != nil { paidOut[month]! += base }
                }
            }
        }

        for (index, order) in orders.enumerated() {
            guard JSSemantics.truthy(order), case .object(let o) = order,
                  !JSSemantics.truthy(o["voidedAt"]),
                  countsForBusiness(order) else { continue }

            // THE SHARE ACTUALLY PAID, not the whole job. `revenueOf` owns the
            // tax and the currency; scaling its answer keeps both rules where
            // they are rather than re-deriving either here.
            //
            // CAPPED AT WHAT WAS BILLED, NOT AT THE PRICE. A tax-on-top shop
            // bills 108.25 on a 100 job at 8.25%, and a customer who paid it
            // handed over 108.25 — capping at the price counted 100. The share
            // is still taken against the price, so 108.25 paid reads as 108.25
            // of a 100 revenue. An inclusive or untaxed shop bills the price,
            // so nothing changes there.
            let price = num(o["price"])
            let gross: Double = {
                // `g > 0 ? g : price` — lib/cash-flow.js `billedOf`, exactly.
                guard let billed, index < billed.count, billed[index].isFinite,
                      billed[index] > 0 else { return price }
                return billed[index]
            }()
            let paid = Swift.min(Swift.max(0, num(o["paidAmount"])), gross)
            // CREDITED IN FULL: its money is counted above, by the void path,
            // as the journal counts it (#3191 review 1); here it would be
            // counted twice, or divided by a float's 2e-13 of the price.
            guard !JSSemantics.truthy(o["creditedAt"]) else { continue }
            // Against the price AFTER its credit notes, as `revenueOf` is
            // (money fuzz r2: 500 paid on 1000 less a 300 note read as 350),
            // in thousandths, never as a float difference (#3191 review 1).
            var credited = 0.0
            if case .array(let notes)? = o["creditNotes"] {
                for n in notes { if case .object(let cn) = n { credited += num(cn["amount"]) } }
            }
            let earnedOn = Swift.max(0, ((price - credited) * 1000).rounded() / 1000)
            // EACH PAYMENT IN ITS OWN MONTH (#3108 phase 2, #54) where the log is the whole story: a
            // lowering is money out in the month it was made, so clearing a November payment in December
            // leaves November as it was. Anywhere else, the rule before: the share paid, in paidAt's month.
            // Read against the price after its notes, as lib/cash-flow.js is.
            if let log = paymentLogRows(o, cash: paid) {
                let revenue = index < revenues.count ? revenues[index] : 0
                let per = earnedOn > 0 ? revenue / earnedOn : 0
                for e in log {
                    let part = per * e.amount
                    guard !e.noDate, let at = e.at, !at.isEmpty else { undated += part; continue }
                    let month = monthOf(.string(at))
                    guard collected[month] != nil else { continue }
                    if part >= 0 { collected[month]! += part } else { paidOut[month]! -= part }
                }
                continue
            }
            guard paid > 0 else { continue }
            let share = earnedOn > 0 ? paid / earnedOn : 0
            let amount = (index < revenues.count ? revenues[index] : 0) * share

            guard JSSemantics.truthy(o["paidAt"]) else { undated += amount; continue }
            let month = monthOf(o["paidAt"])
            guard collected[month] != nil else { continue }
            collected[month]! += amount
        }

        for expense in expenses {
            guard JSSemantics.truthy(expense), case .object(let e) = expense else { continue }
            let month = monthOf(e["date"])
            guard paidOut[month] != nil else { continue }
            paidOut[month]! += num(e["amount"])
        }

        let rows = wanted.map { month in
            Month(month: month, collected: collected[month] ?? 0, paidOut: paidOut[month] ?? 0,
                  net: (collected[month] ?? 0) - (paidOut[month] ?? 0))
        }
        return Report(rows: rows, totals: Totals(
            collected: rows.reduce(0) { $0 + $1.collected },
            paidOut: rows.reduce(0) { $0 + $1.paidOut },
            net: rows.reduce(0) { $0 + $1.net },
            anyMovement: rows.contains { $0.collected != 0 || $0.paidOut != 0 },
            undated: undated, undatedOut: undatedOut))
    }
}

/// `undatedOut` arrived with #2960, so a report written before it (a cached
/// one, the JS rule's, a test's fixture) has no such key. The synthesized
/// decoder requires every stored property even when it has a default, so
/// this one reads it if present and otherwise takes 0 — an older payload
/// never fails to decode. In an extension, so the memberwise init stays.
extension KhaytEngine.CashFlow.Totals {
    private enum CodingKeys: String, CodingKey {
        case collected, paidOut, net, anyMovement, undated, undatedOut
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(collected: try c.decode(Double.self, forKey: .collected),
                  paidOut: try c.decode(Double.self, forKey: .paidOut),
                  net: try c.decode(Double.self, forKey: .net),
                  anyMovement: try c.decode(Bool.self, forKey: .anyMovement),
                  undated: try c.decode(Double.self, forKey: .undated),
                  undatedOut: try c.decodeIfPresent(Double.self, forKey: .undatedOut) ?? 0)
    }
}
