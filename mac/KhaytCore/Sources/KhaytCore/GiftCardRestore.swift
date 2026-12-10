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

    public struct Result: Equatable, Sendable {
        public let ok: Bool
        /// `notReversed`, `noGiftCard`, `cardGone` or `alreadyRestored` when nothing went back.
        public let reason: String?
        /// Every card, in order: a card given nothing back is the same card.
        public let cards: [JSONValue]
        /// The job with what it gave back recorded; nil when nothing went back.
        public let order: JSONValue?
        public let restored: [Restored]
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

    public static func onReversal(cards: [JSONValue], order: JSONValue?, now: JSONValue?) -> Result {
        func refused(_ why: String, unreturned: Double? = nil) -> Result {
            Result(ok: false, reason: why, cards: cards, order: nil, restored: [], unreturned: unreturned)
        }
        guard case .object(let job)? = order, truthy(job["voidedAt"]) || truthy(job["creditedAt"]) else {
            return refused("notReversed")
        }
        guard num(job["giftCardDiscount"]) > 0 else { return refused("noGiftCard") }
        let id = GiftCardReopen.str(job["id"])
        var restored: [Restored] = []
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
                                              "at": .string(GiftCardReopen.str(now)), "restored": .bool(true)]
            if mine.contains(where: { truthy($0["orderCurrency"]) }) { entry["orderAmount"] = .number(-jobNet) }
            c["balance"] = .number(r3(num(c["balance"]) + back))
            c["redeemedOrders"] = .array(entries + [.object(entry)])
            return .object(c)
        }
        let before = num(job["giftCardRestored"])
        let discount = num(job["giftCardDiscount"])
        guard !restored.isEmpty else {
            return refused(before > 0 && before >= discount - 0.0005 ? "alreadyRestored" : "cardGone",
                           unreturned: r3(max(0, discount - before)))
        }
        let nowText = GiftCardReopen.str(now)
        let at = !nowText.isEmpty ? nowText
            : GiftCardReopen.str(truthy(job["voidedAt"]) ? job["voidedAt"] : job["creditedAt"])
        let given = min(max(0, discount - before), r3(onJob))
        let total = r3(before + given)
        var after = job
        after["giftCardRestored"] = .number(total)
        if !truthy(job["giftCardRestoredAt"]) { after["giftCardRestoredAt"] = .string(at) }
        let earlier: [JSONValue] = { if case .array(let a)? = job["giftCardRestores"] { return a }; return [] }()
        after["giftCardRestores"] = .array(earlier + [.object(["at": .string(at), "amount": .number(given)])])
        return Result(ok: true, reason: nil, cards: out, order: .object(after), restored: restored,
                      unreturned: r3(max(0, discount - total)))
    }
}
