import Foundation

/// A JOB VOIDED, OR CREDITED IN FULL, GIVES ITS GIFT-CARD MONEY BACK TO THE CARDS IT CAME FROM
/// (money fuzz r6, #3211), natively: `lib/gift-card.js restoreOnReversal`, line for line, held to
/// `test/fixtures/gift-card-restore-vectors.json`.
///
/// Each card gets back what it still has out on the job (its `redeemedOrders` for the job, net of
/// earlier restores), in its own money, as a negative entry (`restored: true`). The job records what
/// went back in its own currency: `giftCardRestored` (the total), `giftCardRestoredAt` (the first),
/// and one dated `giftCardRestores` entry per run that gave something back. Once, by what is left: a
/// second run gives back nothing more. A card deleted since it paid is not restored, and `unreturned`
/// (the job's currency) says what is left for the shop to be told.
///
/// Native because the Mac runs no JavaScript (Turki, Dec 4); in KhaytCore, so the phone reads the same
/// rule. Pure: the caller writes the cards and the job it returns, in one write.
public enum GiftCardRestore {

    public struct Restored: Equatable, Sendable {
        /// The card's `code` as stored (lib passes `card.code` through untouched).
        public let code: JSONValue?
        public let amount: Double
    }

    /// A card that had expired and was reopened for the money given back (`reopenOnRestore`, item 96 (a)).
    public struct Reopened: Equatable, Sendable {
        public let code: JSONValue?
        public let from: String?
        public let to: String?
    }

    public struct Result: Equatable, Sendable {
        public let ok: Bool
        /// `notReversed`, `noGiftCard`, `cardGone`, `alreadyRestored` or `bad_today` when nothing went back.
        public let reason: String?
        /// Every card, in order: a card given nothing back is the same card.
        public let cards: [JSONValue]
        /// The job with what it gave back recorded; nil when nothing went back. When the job already
        /// counted all of it (its flag stood while a card's entry was lost) it is the job unchanged.
        public let order: JSONValue?
        public let restored: [Restored]
        /// Cards reopened for the money given back.
        public let reopened: [Reopened]
        /// What could not go back, in the job's currency; nil where lib leaves it out.
        public let unreturned: Double?
    }

    /// `num(v)`: `Number(v)`, and 0 for anything not finite.
    static func num(_ v: JSONValue?) -> Double {
        let n = JSSemantics.number(v)
        return n.isFinite ? n : 0
    }

    /// `Math.round(x * 1000) / 1000`.
    static func r3(_ x: Double) -> Double { JSSemantics.round(x * 1000) / 1000 }

    /// JavaScript truthiness of a property (a missing one is `undefined`, falsy).
    static func truthy(_ v: JSONValue?) -> Bool {
        switch v {
        case nil, .null?: return false
        case .bool(let b)?: return b
        case .number(let n)?: return n != 0 && !n.isNaN
        case .string(let s)?: return !s.isEmpty
        default: return true   // an object or an array
        }
    }

    /// `restoreOnReversal(cards, order, { now, today })`. `today`: the shop's own day, from which a card
    /// that had expired is reopened; when it is not a day, the day of `now`. With neither, a card that has
    /// an expiry cannot be judged and the restore is refused (`bad_today`); a card with none needs no day.
    public static func onReversal(cards: [JSONValue], order: JSONValue?, now: JSONValue?,
                                  today: JSONValue? = nil) -> Result {
        func refused(_ why: String, unreturned: Double? = nil) -> Result {
            Result(ok: false, reason: why, cards: cards, order: nil, restored: [], reopened: [], unreturned: unreturned)
        }
        guard case .object(let job)? = order, truthy(job["voidedAt"]) || truthy(job["creditedAt"]) else {
            return refused("notReversed")
        }
        guard num(job["giftCardDiscount"]) > 0 else { return refused("noGiftCard") }
        let id = GiftCardReopen.str(job["id"])
        let todayText = GiftCardReopen.str(today)
        let day = GiftCardReopen.isDay(todayText) ? todayText : String(GiftCardReopen.str(now).prefix(10))
        let why = truthy(job["voidedAt"]) ? "void" : "credit"
        // One date for the card's restore entry and the job's restore row, so they can be matched (#3243).
        let nowText = GiftCardReopen.str(now)
        let at = !nowText.isEmpty ? nowText
            : GiftCardReopen.str(truthy(job["voidedAt"]) ? job["voidedAt"] : job["creditedAt"])
        var restored: [Restored] = []
        var reopened: [Reopened] = []
        var badDay = false
        var onJob = 0.0   // what went back, in the job's currency
        let out: [JSONValue] = cards.map { card in
            guard case .object(var c) = card else { return card }
            let entries: [JSONValue] = { if case .array(let a)? = c["redeemedOrders"] { return a }; return [] }()
            let mine: [[String: JSONValue]] = entries.compactMap { e in
                guard case .object(let o) = e, GiftCardReopen.str(o["orderId"]) == id else { return nil }
                return o
            }
            let net = mine.reduce(0.0) { $0 + num($1["amount"]) }
            let back = r3(net)
            guard back > 0 else { return card }
            // In the job's currency: an entry's orderAmount is the job's side; without one the card's
            // and the job's money are the same.
            let jobNet = r3(mine.reduce(0.0) { s, e in
                let side: JSONValue? = { if let a = e["orderAmount"], a != .null { return a }; return e["amount"] }()
                return s + num(side)
            })
            onJob += jobNet
            restored.append(Restored(code: c["code"], amount: back))
            var entry: [String: JSONValue] = ["orderId": .string(id), "amount": .number(-back),
                                              "at": .string(at), "restored": .bool(true)]
            if mine.contains(where: { truthy($0["orderCurrency"]) }) { entry["orderAmount"] = .number(-jobNet) }
            c["balance"] = .number(r3(num(c["balance"]) + back))
            c["redeemedOrders"] = .array(entries + [.object(entry)])
            let given = JSONValue.object(c)
            let ro = GiftCardReopen.reopen(given, today: .string(day), why: .string(why), orderId: .string(id))
            if ro.refused != nil {
                if !GiftCardReopen.trimmed(GiftCardReopen.str(c["expiresAt"])).isEmpty { badDay = true }
                return given
            }
            if ro.reopened { reopened.append(Reopened(code: c["code"], from: ro.from, to: ro.to)) }
            return ro.card
        }
        let before = num(job["giftCardRestored"])
        let discount = num(job["giftCardDiscount"])
        guard !restored.isEmpty else {
            return refused(before > 0 && before >= discount - 0.0005 ? "alreadyRestored" : "cardGone",
                           unreturned: r3(max(0, discount - before)))
        }
        if badDay { return refused("bad_today", unreturned: r3(max(0, discount - before))) }
        let given = r3(min(max(0, discount - before), onJob))
        let total = r3(before + given)
        var after = job
        // The job already counts this money (its flag stood while the cards' entry was lost, #3243 review):
        // the cards get it back, and the job gets no restore row of nothing.
        if given > 0.0005 {
            after["giftCardRestored"] = .number(total)
            if !truthy(job["giftCardRestoredAt"]) { after["giftCardRestoredAt"] = .string(at) }
            let earlier: [JSONValue] = { if case .array(let a)? = job["giftCardRestores"] { return a }; return [] }()
            after["giftCardRestores"] = .array(earlier + [.object(["at": .string(at), "amount": .number(given)])])
        }
        return Result(ok: true, reason: nil, cards: out, order: .object(after), restored: restored,
                      reopened: reopened, unreturned: r3(max(0, discount - total)))
    }
}
