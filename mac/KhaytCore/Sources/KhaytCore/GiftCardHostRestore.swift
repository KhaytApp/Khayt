import Foundation

/// THE HOST GIVES THE GIFT-CARD MONEY BACK for a job reversed elsewhere (#3211, #3243), natively:
/// `lib/gift-card.js restoreChangedJobs`, `unsettledJobIds` and their helpers, line for line, held to
/// `test/fixtures/gift-card-host-restore-vectors.json`.
///
/// A job voided or credited in full on another device arrives with its gift-card money still out on
/// the cards when that device did not hold them. The device that holds them looks at each reversed
/// gift-card job a write CHANGED, or that a card the write changed paid on, and decides from the
/// CARDS' entries, not the job's flag (a merge can keep one side of a restore and lose the other):
/// money still out goes back (`GiftCardRestore.onReversal`, an expired card reopened); a job that lost
/// its restore fields gets them rebuilt from the cards' entries; what cannot go back is said, and the
/// job is marked `giftCardRestorePending` until it has.
///
/// Only reversals from `restoreFrom` on (the day #3211 merged): an older void was never given back, and
/// whether it is now is the shop's decision (Turki's item 104), not a side effect of a merge.
///
/// In KhaytCore, so the phone reads the same rule. Pure: the caller writes the book it returns.
public enum GiftCardHostRestore {

    /// `GIFT_RESTORE_FROM`.
    public static let restoreFrom = "2026-12-11"

    public typealias Record = [String: JSONValue]

    /// One job acted on or refused (`restoreChangedJobs`' `said`).
    public struct Said: Equatable, Sendable {
        public let id: String
        public let restored: [GiftCardRestore.Restored]
        /// In the job's currency; nil where lib's is null.
        public let unreturned: Double?
        public let reopened: [GiftCardRestore.Reopened]
        /// nil (given back), `rebuilt` (the job's fields rebuilt, nothing to tell) or the refusal.
        public let reason: String?
    }

    static func num(_ v: JSONValue?) -> Double { GiftCardRestore.num(v) }
    static func r3(_ x: Double) -> Double { GiftCardRestore.r3(x) }
    static func str(_ v: JSONValue?) -> String { GiftCardReopen.str(v) }
    static func truthy(_ v: JSONValue?) -> Bool { GiftCardRestore.truthy(v) }
    static func list(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func obj(_ v: JSONValue) -> Record? { if case .object(let o) = v { return o }; return nil }

    /// A restore row: `{ at, amount }`.
    struct Row: Equatable { let at: String; let amount: Double }

    /// `cardsOnJob(cards, id)`: what the cards still have out on the job (`out`), the restores they hold
    /// for it, one per date in the job's money, oldest first (`back`, `backTotal`), and what the cards
    /// still here paid on it (`paid`).
    struct Held { let out: Double; let paid: Double; let back: [Row]; let backTotal: Double }

    static func cardsOnJob(_ cards: [JSONValue], _ id: String) -> Held {
        var out = 0.0, paid = 0.0
        var byAt: [String: Double] = [:]
        for card in cards {
            guard let c = obj(card) else { continue }
            let mine = list(c["redeemedOrders"]).compactMap(obj).filter { str($0["orderId"]) == id }
            if mine.isEmpty { continue }
            func jobOf(_ e: Record) -> Double {
                if let a = e["orderAmount"], a != .null { return num(a) }
                return num(e["amount"])
            }
            out += max(0, mine.reduce(0.0) { $0 + jobOf($1) })
            for e in mine {
                if e["restored"] != .bool(true) { if jobOf(e) > 0 { paid += jobOf(e) }; continue }
                let at = str(e["at"])
                byAt[at] = (byAt[at] ?? 0) - jobOf(e)
            }
        }
        let back = byAt.sorted { jsLess($0.key, $1.key) }
            .map { Row(at: $0.key, amount: r3($0.value)) }.filter { $0.amount > 0.0005 }
        return Held(out: r3(out), paid: r3(paid), back: back, backTotal: r3(back.reduce(0.0) { $0 + $1.amount }))
    }

    /// JavaScript's `<` on two strings: UTF-16 code units, in order.
    static func jsLess(_ a: String, _ b: String) -> Bool { Array(a.utf16).lexicographicallyPrecedes(Array(b.utf16)) }

    /// `jobRestoreRows(o)`: the job's own restore rows; a job with a total and no rows reads as one row.
    static func jobRestoreRows(_ o: Record) -> [Row] {
        var rows = list(o["giftCardRestores"]).compactMap(obj).filter { num($0["amount"]) > 0 }
            .map { Row(at: str($0["at"]), amount: num($0["amount"])) }
        if rows.isEmpty, num(o["giftCardRestored"]) > 0 {
            rows.append(Row(at: str(o["giftCardRestoredAt"]), amount: num(o["giftCardRestored"])))
        }
        return rows
    }

    /// Summed by date, in the order each date first appears (a JavaScript `Map`).
    static func byDate(_ rows: [Row]) -> [(at: String, amount: Double)] {
        var out: [(at: String, amount: Double)] = []
        for r in rows {
            if let i = out.firstIndex(where: { $0.at == r.at }) { out[i].amount += r.amount }
            else { out.append((r.at, r.amount)) }
        }
        return out
    }

    /// `uncountedRestores(o, held)`: the cards' restores the job's own rows do not count, matched by date,
    /// oldest first, never more than it should count (the restores on the cards still here, plus what its
    /// own rows hold for cards deleted since).
    static func uncountedRestores(_ o: Record, _ held: Held) -> [Row] {
        let counted = num(o["giftCardRestored"])
        let discount = num(o["giftCardDiscount"])
        let fromGone = min(counted, max(0, discount - held.paid))
        var need = r3(min(discount, held.backTotal + fromGone) - counted)
        guard need > 0.0005 else { return [] }
        let have = Dictionary(byDate(jobRestoreRows(o)).map { ($0.at, $0.amount) }, uniquingKeysWith: +)
        var missing: [Row] = []
        for b in held.back {
            let gap = r3(b.amount - (have[b.at] ?? 0))
            if !(gap > 0.0005) || !(need > 0.0005) { continue }
            let take = min(gap, need)
            missing.append(Row(at: b.at, amount: r3((have[b.at] ?? 0) + take)))
            need = r3(need - take)
        }
        return missing
    }

    /// `withRestores(o, missing)`: the job with the missing restores added to its rows.
    static func withRestores(_ o: Record, _ missing: [Row]) -> Record {
        var rows = byDate(jobRestoreRows(o))
        for m in missing {
            if let i = rows.firstIndex(where: { $0.at == m.at }) { rows[i].amount = max(rows[i].amount, m.amount) }
            else { rows.append((m.at, m.amount)) }
        }
        let sorted = rows.sorted { jsLess($0.at, $1.at) }.map { Row(at: $0.at, amount: r3($0.amount)) }
        let total = min(num(o["giftCardDiscount"]), r3(sorted.reduce(0.0) { $0 + $1.amount }))
        var out = o
        out["giftCardRestored"] = .number(total)
        out["giftCardRestoredAt"] = .string(sorted.first?.at ?? "")
        out["giftCardRestores"] = .array(sorted.map { .object(["at": .string($0.at), "amount": .number($0.amount)]) })
        return out
    }

    /// `settled(o, done)`: marked `giftCardRestorePending` while money is still to go back, unmarked
    /// once it has all gone back.
    public static func settled(_ o: Record, done: Bool) -> Record {
        var out = o
        if done { out.removeValue(forKey: "giftCardRestorePending"); return out }
        if o["giftCardRestorePending"] != .bool(true) { out["giftCardRestorePending"] = .bool(true) }
        return out
    }

    /// `reversalDay(o)`: the earlier of `voidedAt` and `creditedAt` that is a day.
    public static func reversalDay(_ o: Record) -> String? {
        [o["voidedAt"], o["creditedAt"]].map { String(str($0).prefix(10)) }
            .filter(GiftCardReopen.isDay).sorted(by: jsLess).first
    }

    /// `reversedWithCard(o)`: a reversed job a card paid on, reversed on or after `restoreFrom`.
    public static func reversedWithCard(_ o: Record) -> Bool {
        guard let id = o["id"], id != .null, truthy(o["voidedAt"]) || truthy(o["creditedAt"]),
              num(o["giftCardDiscount"]) > 0, let day = reversalDay(o) else { return false }
        return !jsLess(day, restoreFrom)
    }

    /// `unsettledJobIds(book)`: the reversed gift-card jobs whose job and cards disagree about a restore
    /// that was made. For a one-time pass over a whole book; a job never restored at all is not one.
    public static func unsettledJobIds(printLog: [JSONValue], giftCards: [JSONValue]) -> [String] {
        var ids: [String] = []
        for row in printLog {
            guard let o = obj(row), reversedWithCard(o) else { continue }
            let held = cardsOnJob(giftCards, str(o["id"]))
            let counted = num(o["giftCardRestored"])
            if (counted > 0.0005 && held.out > 0.0005) || !uncountedRestores(o, held).isEmpty { ids.append(str(o["id"])) }
        }
        return ids
    }

    /// `restoreChangedJobs(before, after, { now, today })`. `after` is the book about to be written: its
    /// `printLog` and `giftCards` are changed in place. Repeat-safe.
    ///
    /// Equality of a record before and after is value equality here, where lib compares
    /// `JSON.stringify`: the same record with its keys in another order is unchanged here.
    public static func restoreChangedJobs(beforeJobs: [JSONValue], beforeCards: [JSONValue],
                                          after: inout Record, now: String, today: String) -> [Said] {
        var said: [Said] = []
        var jobs = list(after["printLog"])
        guard case .array? = after["printLog"] else { return said }
        // Only reversed gift-card jobs are ever candidates.
        let reversed = jobs.indices.filter { i in obj(jobs[i]).map(reversedWithCard) ?? false }
        guard !reversed.isEmpty else { return said }
        let wanted = Set(reversed.map { str(obj(jobs[$0])?["id"]) })
        var prevJobs: [String: JSONValue] = [:]
        for row in beforeJobs {
            guard let o = obj(row), let id = o["id"], id != .null, wanted.contains(str(id)) else { continue }
            prevJobs[str(id)] = row
        }
        func keyOfCard(_ c: Record) -> String {
            if let id = c["id"], id != .null { return str(id) }
            return str(c["code"])
        }
        var prevCards: [String: JSONValue] = [:]
        for card in beforeCards { if let c = obj(card) { prevCards[keyOfCard(c)] = card } }
        // Jobs a card changed by this write paid on (its restore entry may be what the write lost).
        var byCard = Set<String>()
        for card in list(after["giftCards"]) {
            guard let c = obj(card) else { continue }
            let ids = list(c["redeemedOrders"]).map { e in str(obj(e)?["orderId"]) }.filter(wanted.contains)
            if ids.isEmpty { continue }
            if let p = prevCards[keyOfCard(c)], p == card { continue }
            byCard.formUnion(ids)
        }
        for i in reversed {
            guard var o = obj(jobs[i]) else { continue }
            let id = str(o["id"])
            let jobChanged = prevJobs[id] != jobs[i]
            if !jobChanged && !byCard.contains(id) { continue }   // not this write's
            let cards = list(after["giftCards"])
            let held = cardsOnJob(cards, id)
            // Reached only through a card: only a restore already started (the job counts some, the
            // cards hold some, or an earlier pass marked it waiting).
            if !jobChanged && !(num(o["giftCardRestored"]) > 0.0005 || held.backTotal > 0.0005
                                || o["giftCardRestorePending"] == .bool(true)) { continue }
            let missing = uncountedRestores(o, held)
            if !jobChanged && !(held.out > 0.0005) && missing.isEmpty { continue }
            if !missing.isEmpty { o = withRestores(o, missing) }
            let counted = num(o["giftCardRestored"])
            let discount = num(o["giftCardDiscount"])
            if !(held.out > 0.0005) && (!missing.isEmpty || counted >= discount - 0.0005) {
                if !missing.isEmpty {
                    jobs[i] = .object(settled(o, done: counted >= discount - 0.0005))
                    after["printLog"] = .array(jobs)
                    said.append(Said(id: id, restored: [], unreturned: 0, reopened: [], reason: "rebuilt"))
                }
                continue
            }
            let r = GiftCardRestore.onReversal(cards: cards, order: .object(o), now: .string(now), today: .string(today))
            let unreturned = r.unreturned
            let done = !((unreturned ?? 0) > 0.0005)
            if r.ok, case .object(let next)? = r.order {
                after["giftCards"] = .array(r.cards)
                jobs[i] = .object(settled(next, done: done))
                said.append(Said(id: id, restored: r.restored, unreturned: unreturned, reopened: r.reopened, reason: nil))
            } else {
                // Not given back (a card gone, no day): marked, so the card arriving later finishes it.
                jobs[i] = .object(settled(o, done: done))
                said.append(Said(id: id, restored: [], unreturned: unreturned, reopened: [], reason: r.reason))
            }
            after["printLog"] = .array(jobs)
        }
        return said
    }
}
