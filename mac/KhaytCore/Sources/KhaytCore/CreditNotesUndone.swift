import Foundation

/// A CREDIT NOTE TAKEN BACK (Dev Hub, Dec 25), native: `lib/order-new.js` keepUndone, joinUndone, takeBackCredit,
/// creditedMoney and `lib/order-payment.js` liveAgain, liveStatus, held to `credit-note-undone-vectors.json`.
///
/// Undo takes the note out of `creditNotes`, so no sum has to know of it, and writes `{ id, number, amount,
/// currency, at }` in `creditNotesUndone`: joined copies never bring it back, its number stays used, and the job
/// page lists it as cancelled. A NOTE PUT BACK IS A NEW NOTE, with a new id and the next number (`reissue`).
public enum CreditNotesUndone {
    public typealias Record = [String: JSONValue]
    public static let key = "creditNotesUndone"

    // MARK: - The lists

    public static func rows(_ v: JSONValue?) -> [Record] {
        guard case .array(let list)? = v else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    private static func text(_ v: JSONValue?) -> String {
        switch v {
        case nil, .null?: return ""
        case let v?: return JSSemantics.text(v)
        }
    }
    private static func milliOf(_ v: JSONValue?) -> Double { CashFlow.jsRound(CashFlow.num(v) * 1000) }
    private static func less(_ a: String, _ b: String) -> Bool { a.utf16.lexicographicallyPrecedes(b.utf16) }

    /// One note in two copies: by id; where one has none, by number and amount; without a number, by amount and
    /// the day it was issued.
    static func same(_ x: Record, _ y: Record) -> Bool {
        let a = text(x["id"]), b = text(y["id"])
        if !a.isEmpty, !b.isEmpty { return a == b }
        if text(x["number"]) != text(y["number"]) || milliOf(x["amount"]) != milliOf(y["amount"]) { return false }
        return !text(x["number"]).isEmpty || text(x["issuedAt"]) == text(y["issuedAt"])
    }

    /// Both lists as one: each note once, the first undo of it, in the order they were undone.
    static func join(_ a: JSONValue?, _ b: JSONValue?) -> [Record] {
        var out: [Record] = []
        // Two undos of one moment: any fixed order does, the same on every computer.
        func word(_ x: Record) -> String {
            x.sorted { less($0.key, $1.key) }.map { $0.key + "=" + JSSemantics.text($0.value) }.joined(separator: "\u{1f}")
        }
        func earlier(_ x: Record, _ y: Record) -> Bool {
            let p = text(x["at"]), q = text(y["at"])
            return p == q ? less(word(x), word(y)) : less(p, q)
        }
        for u in rows(a) + rows(b) {
            guard let i = out.firstIndex(where: { same($0, u) }) else { out.append(u); continue }
            let mine = earlier(u, out[i])
            var first = mine ? u : out[i]
            let rest = mine ? out[i] : u
            if text(first["id"]).isEmpty, !text(rest["id"]).isEmpty { first["id"] = rest["id"] }
            out[i] = first
        }
        func place(_ x: Record) -> String { text(x["at"]) + "|" + text(x["id"]) + "|" + text(x["number"]) }
        return out.enumerated().sorted { x, y in
            let (p, q) = (place(x.element), place(y.element))
            return p == q ? x.offset < y.offset : less(p, q)
        }.map(\.element)
    }

    /// AFTER AN UNDO: `order` as the undo left it, `was` as it stood before. Every note `was` had and `order` has
    /// not is written down as undone, with what was undone before. `currency`: the shop's, for a job without its own.
    /// Returns the notes this undo took back.
    @discardableResult
    public static func keep(_ order: inout Record, was: Record, now: String, currency: String?) -> [Record] {
        let left = rows(order["creditNotes"])
        let gone: [Record] = rows(was["creditNotes"]).filter { n in !left.contains { same($0, n) } }.map { n in
            var row: Record = [:]
            if !text(n["id"]).isEmpty { row["id"] = n["id"] }
            if !text(n["number"]).isEmpty { row["number"] = n["number"] }
            row["amount"] = n["amount"]
            let own = text(order["currency"])
            let code = own.isEmpty ? currency ?? "" : own
            if !code.isEmpty { row["currency"] = .string(code) }
            if row["id"] == nil, row["number"] == nil, JSSemantics.truthy(n["issuedAt"]) { row["issuedAt"] = n["issuedAt"] }
            row["at"] = .string(now)
            return row
        }
        let before = join(was[key], order[key]).map(JSONValue.object)
        let all = join(.array(before), .array(gone.map(JSONValue.object)))
        if !all.isEmpty { order[key] = .array(all.map(JSONValue.object)) }
        return gone
    }

    // MARK: - A merge

    /// What an undone note left on a copy that still had it: "credited in full" while something is left to credit,
    /// and the money it moved to owed back (receipt `credit:<id>`), back to paid on the day of the undo. Not once
    /// some of it was refunded: that money has left. LIVE AGAIN AFTER A FULL CREDIT, the invoice owes what the
    /// credit gave away: a gift card that got its part back keeps it, and a refund stays recorded.
    static func takeBack(_ next: inout Record, _ undone: [Record]) {
        let voided = JSSemantics.truthy(next["voidedAt"])
        if JSSemantics.truthy(next["creditedAt"]), creditRoom(next) > 0 {
            let creditDay = String(text(next["creditedAt"]).prefix(10))
            next.removeValue(forKey: "creditedAt")
            if !voided {
                if CashFlow.num(next["giftCardRestored"]) > 0 {
                    next["giftCardDiscount"] = .number(max(0, AboveBill.milli(CashFlow.num(next["giftCardDiscount"])
                                                                              - CashFlow.num(next["giftCardRestored"]))))
                    for k in ["giftCardRestored", "giftCardRestoredAt", "giftCardRestores"] { next.removeValue(forKey: k) }
                    next["paymentStatus"] = .string(liveStatus(next, room: room(next)))
                }
                if isRecord(next["paidAfterVoid"]) {
                    guard let last = undone.last else { return }
                    let ref = [last["id"], last["number"], last["at"]].map(text).first { !$0.isEmpty } ?? ""
                    liveAgain(&next, room: room(next), creditDay: creditDay, day: String(text(last["at"]).prefix(10)), ref: ref,
                              credits: undone.compactMap { text($0["id"]).isEmpty ? nil : "credit:" + text($0["id"]) })
                    return
                }
                next.removeValue(forKey: "paidAtVoid"); next.removeValue(forKey: "paidAtVoidAt")
            }
        }
        if JSSemantics.truthy(next["creditedAt"]) || voided || !refunds(next).isEmpty { return }
        for u in undone where !text(u["id"]).isEmpty {
            let id = text(u["id"]), day = String(text(u["at"]).prefix(10))
            let back = reverseKept(&next, key: "credit:" + id, day: day, why: "shrunk")
            guard back > 0 else { continue }
            let before = CashFlow.num(next["paidAmount"]), after = AboveBill.milli(before + back)
            next["paidAmount"] = .number(after)
            AboveBill.logLowering(&next, before: before, after: after, day: day, why: "credit_undone", key: "undone:" + id)
        }
    }

    private static let moneyFields = ["paidAmount", "paidAt", "paymentMethod", "paymentStatus", "paymentLog", "overpaid",
                                      "giftCardDiscount"]

    /// THE COPY THAT STANDS IS THE UNDONE ONE, and the other was still credited when money moved on it: a refund, a
    /// receipt after the credit, a gift card that got its part back. Kept as it stands, the invoice would read paid
    /// without that money. So `next` takes the other copy's money, live again, when both held the same money before
    /// the credit; when they didn't, a payment was changed here since, and that is not guessed at.
    static func creditedMoney(_ next: inout Record, _ a: Record, _ b: Record, _ undone: [Record]) {
        if JSSemantics.truthy(next["creditedAt"]) || JSSemantics.truthy(next["voidedAt"]) || isRecord(next["paidAfterVoid"]) { return }
        guard let their = [a, b].first(where: { o in
            JSSemantics.truthy(o["creditedAt"]) && !JSSemantics.truthy(o["voidedAt"])
                && (isRecord(o["paidAfterVoid"]) || CashFlow.num(o["giftCardRestored"]) > 0)
                && rows(o["creditNotes"]).contains { n in undone.contains { same($0, n) } }
        }) else { return }
        let keys = Set(undone.filter { !text($0["id"]).isEmpty }.map { "credit:" + text($0["id"]) })
        func held(_ o: Record, _ paid: Double) -> [JSONValue] {
            var kept: [Record] = []
            if case .object(let op)? = o["overpaid"] { kept = rows(op["receipts"]) }
            let credit = kept.filter { keys.contains(text($0["key"])) }.reduce(0) { $0 + milliOf($1["amount"]) }
            return [.number(AboveBill.numberOf(CashFlow.jsRound(paid * 1000) + credit)),
                    .number(AboveBill.numberOf(milliOf(o["giftCardDiscount"]))),
                    .array(kept.filter { !keys.contains(text($0["key"])) && milliOf($0["amount"]) > 0 }.map(JSONValue.object)),
                    .array(refunds(o).map(JSONValue.object)),
                    .array(rows(o["paymentLog"]).filter { milliOf($0["amount"]) > 0 && $0["why"] != .string("credit_undone") }
                        .map(JSONValue.object))]
        }
        // A copy that met the credited one before already has the card's part taken off: less what went back, the same.
        var lessCard = their
        lessCard["giftCardDiscount"] = .number(max(0, CashFlow.num(their["giftCardDiscount"]) - CashFlow.num(their["giftCardRestored"])))
        let here = held(next, CashFlow.num(next["paidAmount"])), before = CashFlow.paidBeforeVoid(their)
        guard held(their, before) == here || held(lessCard, before) == here else { return }
        var live = their
        for k in ["price", "creditNotes", "carriedFrom"] { live[k] = next[k] }
        takeBack(&live, undone)
        if JSSemantics.truthy(live["creditedAt"]) { return }
        for k in moneyFields { next[k] = live[k] }
    }

    // MARK: - On this Mac

    /// AN UNDO ON THIS MAC, of a credit on which money has moved since (a phone's refund, a payment): `order` as the
    /// field-by-field undo left it, `now` what the credit wrote, `was` the job before the undo. What was refunded
    /// has left, so the invoice owes it again; it never reads paid without that money.
    public static func settleMoney(_ order: inout Record, was: Record, wrote now: Record, undone: [Record]) {
        guard !undone.isEmpty, !JSSemantics.truthy(order["voidedAt"]), !JSSemantics.truthy(order["creditedAt"]) else { return }
        if JSSemantics.truthy(was["creditedAt"]) {
            guard isRecord(order["paidAfterVoid"]) else { return }
            order["creditedAt"] = was["creditedAt"]
            takeBack(&order, undone)
        } else if was["overpaid"] != now["overpaid"], !refunds(was).isEmpty {
            for k in ["paidAmount", "paidAt", "paymentMethod", "paymentLog", "overpaid"] { order[k] = was[k] }
            order["paymentStatus"] = .string(liveStatus(order, room: room(order)))
        }
    }

    /// REDO: a note put back is a NEW note (Dev Hub, Dec 25). Every note of `order` that is written down as undone
    /// gets a new id and, when it had a number, the next one of the year, and what the credit moved to owed back
    /// follows it. False, with nothing changed, when the counter can't give one.
    public static func reissue(_ order: inout Record, counter: inout Record, book: [JSONValue], year: Int, now: String,
                               newId: () -> String) -> Bool {
        let undone = rows(order[key])
        guard !undone.isEmpty, case .array(var notes)? = order["creditNotes"] else { return true }
        var moved = order, c = counter, book = book
        for i in notes.indices {
            guard case .object(var n) = notes[i], undone.contains(where: { same($0, n) }) else { continue }
            let old = text(n["id"]), id = newId()
            n["id"] = .string(id)
            for k in ["printedAt", "sentAt"] { n.removeValue(forKey: k) }
            if JSSemantics.truthy(n["issuedAt"]) { n["issuedAt"] = .string(now) }
            if !text(n["number"]).isEmpty {
                guard let number = CreditNotes.allocate(&c, year: year, book: book) else { return false }
                n["number"] = .string(number)
            }
            notes[i] = .object(n)
            book.append(.object(["creditNotes": .array([notes[i]])]))
            guard !old.isEmpty else { continue }
            func rekey(_ rows: JSONValue?) -> JSONValue? {
                guard case .array(let list)? = rows else { return rows }
                return .array(list.map { row in
                    guard case .object(var o) = row, o["key"] == .string("credit:" + old) else { return row }
                    o["key"] = .string("credit:" + id)
                    return .object(o)
                })
            }
            if case .object(var op)? = moved["overpaid"] {
                op["receipts"] = rekey(op["receipts"])
                moved["overpaid"] = .object(op)
            }
            moved["paymentLog"] = rekey(moved["paymentLog"])
        }
        moved["creditNotes"] = .array(notes)
        order = moved; counter = c
        return true
    }

    // MARK: - The money

    private static func isRecord(_ v: JSONValue?) -> Bool {
        switch v {
        case .object?, .array?: return true
        default: return false
        }
    }
    private static func refunds(_ o: Record) -> [Record] {
        if case .object(let op)? = o["overpaid"] { return rows(op["refunds"]) }
        return []
    }

    /// `creditRoom(order)`: what is left to credit, at the job's own currency's places.
    static func creditRoom(_ o: Record) -> Double {
        let places = AboveBill.places(o, .init(settings: [:]))
        let credited = rows(o["creditNotes"]).reduce(0) { $0 + CashFlow.num($1["amount"]) }
        let raw = CashFlow.num(o["price"]) - credited, u = pow(10, Double(places))
        if places != 2 { return max(0, (raw * u + 1e-6).rounded(.down) / u) }
        return max(0, CashFlow.jsRound(raw * u) / u)
    }
    /// What the customer is to pay in money: less the gift card and what was carried in.
    static func room(_ o: Record) -> Double {
        var carried = 0.0
        if case .object(let from)? = o["carriedFrom"] { carried = CashFlow.num(from["amount"]) }
        return max(0, creditRoom(o) - CashFlow.num(o["giftCardDiscount"]) - carried)
    }

    /// The stored status of a job live again, from the job alone: readers ask `statusOf`.
    static func liveStatus(_ o: Record, room: Double) -> String {
        let paid = CashFlow.numberOf(o["paidAmount"])
        if paid >= room - 0.0005 { return "paid" }
        var carried = 0.0
        if case .object(let from)? = o["carriedFrom"] { carried = CashFlow.numberOf(from["amount"]) }
        return paid > 0 || CashFlow.numberOf(o["giftCardDiscount"]) > 0 || carried > 0 ? "partial" : "unpaid"
    }

    /// A JOB CREDITED IN FULL IS LIVE AGAIN, and money moved while it was credited (`paidAfterVoid`, a record live
    /// jobs don't have): it becomes a live job's own records, each on its own day. `paidAmount` is what the shop
    /// still holds of it all, at most the bill (`room`) and never raised above what was paid before the credit when
    /// that was more; the rest is owed back. Only what is on the job goes in, so two computers write the same rows.
    static func liveAgain(_ order: inout Record, room: Double, creditDay: String, day: String, ref: String, credits: [String]) {
        var pav: Record = [:]
        if case .object(let o)? = order["paidAfterVoid"] { pav = o }
        func counted(_ v: JSONValue?) -> [Record] { rows(v).filter { CashFlow.numberOf($0["amount"]) > 0 } }
        func dayText(_ s: String) -> JSONValue { s.isEmpty ? .null : .string(s) }
        let after = AboveBill.milli(CashFlow.numberOf(pav["amount"]))
        let before = max(0, AboveBill.milli(CashFlow.numberOf(order["paidAmount"]) - after))
        if JSSemantics.truthy(order["paidAtVoidAt"]) { order["paidAt"] = order["paidAtVoidAt"] }
        order["paidAmount"] = .number(before)
        var came: [Record] = after > 0 ? [["at": pav["at"] ?? .null, "amount": .number(after)]] : []
        if case .array(let had)? = pav["receipts"], !had.isEmpty { came = counted(pav["receipts"]) }
        for (i, r) in came.enumerated() {
            AboveBill.addOverpaid(&order, key: "after:\(ref):\(i)", at: JSSemantics.truthy(r["at"]) ? text(r["at"]) : creditDay,
                                  amount: CashFlow.numberOf(r["amount"]), method: r["method"] ?? .null)
        }
        // "carried": the first carry design, never shipped.
        var back = counted(pav["refunds"]).filter { $0["kind"] != .string("carried") }
        let undated = AboveBill.milli(CashFlow.numberOf(pav["refunded"]) - back.reduce(0) { $0 + CashFlow.numberOf($1["amount"]) })
        if undated > 0.005 { back.insert(["amount": .number(undated), "at": .null, "method": .null, "undated": .bool(true)], at: 0) }
        if !back.isEmpty {
            var op = AboveBill.overpaidObject(order) ?? [:]
            if op["receipts"] == nil { op["receipts"] = .array([]) }
            var had: [JSONValue] = []
            if case .array(let list)? = op["refunds"] { had = list }
            op["refunds"] = .array(had + back.map(JSONValue.object))
            order["overpaid"] = .object(op)
        }
        for k in ["paidAfterVoid", "paidAtVoid", "paidAtVoidAt"] { order.removeValue(forKey: k) }
        let held = max(0, AboveBill.milli(before + AboveBill.overpaidIn(order) - AboveBill.overpaidRefunded(order)))
        let paid = min(held, max(AboveBill.milli(room), before))
        if paid < before {
            let key = "refund:" + ref
            AboveBill.addOverpaid(&order, key: key, at: creditDay, amount: AboveBill.milli(before - paid),
                                  method: order["paymentMethod"] ?? .null)
            order["paidAmount"] = .number(paid)
            AboveBill.logLowering(&order, before: before, after: paid, day: creditDay, why: "credit_note", key: key)
        } else if paid > before, var op = AboveBill.overpaidObject(order), case .array(var receipts)? = op["receipts"] {
            var reversals: [JSONValue] = []
            if case .array(let had)? = op["reversals"] { reversals = had }
            func turn(_ r: JSONValue) -> Int {
                let k = AboveBill.jsString(OrderFiguresRule.field(r, "key"))
                return credits.contains(k) ? 0 : k.hasPrefix("after:\(ref):") ? 1 : 2
            }
            var left = AboveBill.milli(paid - before)
            for i in receipts.indices.sorted(by: { (turn(receipts[$0]), $0) < (turn(receipts[$1]), $1) }) {
                let cut = min(left, CashFlow.numberOf(OrderFiguresRule.field(receipts[i], "amount")))
                guard cut > 0 else { continue }
                left = AboveBill.milli(left - cut)
                reverse(&receipts, &reversals, i, cut: cut, why: "shrunk", day: dayText(day))
            }
            put(&op, receipts, reversals); order["overpaid"] = .object(op)
            order["paidAmount"] = .number(paid)
            AboveBill.logLowering(&order, before: before, after: paid, day: day, why: "credit_undone", key: "undone:" + ref)
        }
        // Tax on top is not known here: a job that gave money back is never stored as paid.
        order["paymentStatus"] = .string(paid < before && paid > 0 ? "partial" : liveStatus(order, room: room))
    }

    /// lib `reverseReceipt`: the receipt stays, its amount lowered to what is still kept, with `gross`, and a dated
    /// reversal beside it, once.
    private static func reverse(_ receipts: inout [JSONValue], _ reversals: inout [JSONValue], _ i: Int, cut: Double,
                                why: String, day: JSONValue) {
        let amount = AboveBill.milli(cut)
        guard case .object(var r) = receipts[i], amount > 0 else { return }
        let was = AboveBill.milli(CashFlow.numberOf(r["amount"])), left = AboveBill.milli(was - amount)
        if case .number(let g)? = r["gross"], g.isFinite {} else { r["gross"] = .number(was) }
        r["amount"] = .number(left > 0.0005 ? left : 0)
        receipts[i] = .object(r)
        let named = r["key"].flatMap { $0 == .null ? nil : $0 }
        let id = "rev:\(why):" + (named.map { JSSemantics.text($0) } ?? "") + ":" + text(day) + ":" + JSSemantics.string(was)
            + ":" + JSSemantics.string(amount)
        if reversals.contains(where: { AboveBill.jsString(OrderFiguresRule.field($0, "key")) == id }) { return }
        reversals.append(.object(["key": .string(id), "at": day, "amount": .number(amount), "of": named ?? .null,
                                  "why": .string(why)]))
    }
    private static func put(_ op: inout Record, _ receipts: [JSONValue], _ reversals: [JSONValue]) {
        op["receipts"] = .array(receipts)
        if case .array? = op["refunds"] {} else { op["refunds"] = .array([]) }
        if !reversals.isEmpty { op["reversals"] = .array(reversals) }
    }

    /// lib `reverseKeptReceipt`: take back what an owed-back receipt still keeps under `key`. → the amount reversed.
    private static func reverseKept(_ order: inout Record, key: String, day: String, why: String) -> Double {
        guard var op = AboveBill.overpaidObject(order), case .array(var receipts)? = op["receipts"] else { return 0 }
        var reversals: [JSONValue] = [], taken = 0.0
        if case .array(let had)? = op["reversals"] { reversals = had }
        for i in receipts.indices {
            let r = receipts[i]
            guard JSSemantics.truthy(r), AboveBill.jsString(OrderFiguresRule.field(r, "key")) == key else { continue }
            let amount = AboveBill.milli(CashFlow.numberOf(OrderFiguresRule.field(r, "amount")))
            guard amount > 0 else { continue }
            reverse(&receipts, &reversals, i, cut: amount, why: why, day: day.isEmpty ? .null : .string(day))
            taken = AboveBill.milli(taken + amount)
        }
        if taken > 0 { put(&op, receipts, reversals); order["overpaid"] = .object(op) }
        return taken
    }
}
