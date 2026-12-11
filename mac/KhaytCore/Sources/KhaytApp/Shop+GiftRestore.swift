import Foundation
import KhaytCore

/// A void, or a credit note that credits the job in full, gives the job's gift-card money back to
/// the cards it came from (money fuzz r6, #3211), as the desktop's `restoreGiftCardsOnReversal`
/// does: the rule is `GiftCardRestore` (KhaytCore, held to lib's vectors), run INSIDE the reversal's
/// own write, so the job, its cards and the undo are one change.
extension Shop {

    /// What a reversal could not give back (a card deleted since it paid), in the job's currency,
    /// for the sentence said after the write.
    final class GiftUnreturned: @unchecked Sendable {
        var amount = 0.0
        var currency = ""
    }

    /// The restore, on a book in memory: `job` is the reversed job as the reversal left it, not yet
    /// written. Returns the job to write (with what went back recorded) and writes the cards given
    /// money back, each with its undo. A job not reversed, or with no gift card, comes back as it was.
    /// `today`: the shop's own day, from which a card that had expired is reopened (#3243), and
    /// without which a card with an expiry is not restored (`bad_today`): never the UTC day.
    static func restoreGiftCards(_ root: inout [String: JSONValue], job: JSONValue, now: Date, today: String,
                                 unreturned: GiftUnreturned?, settings live: [String: JSONValue],
                                 into undo: inout [ChangedRecord]) -> JSONValue {
        let cards = rows(root, "giftCards")
        let r = GiftCardRestore.onReversal(cards: cards, order: job, now: .string(StoreWriter.iso(now)),
                                           today: .string(today))
        // The cards are written by id, so every card given money back must be one this book names
        // alone (#3244 review): one with no id, a number for an id or an id two cards share would be
        // skipped while the job was still stamped as having given it back. Then nothing is written
        // and the whole of it is said, as for a card that is gone.
        var trial = root
        var written: [ChangedRecord] = []
        var wrote = false
        if r.ok, r.order != nil {
            let changedAt = cards.indices.filter { r.cards[$0] != cards[$0] }
            let ids = cards.compactMap(recordId)
            let named = changedAt.allSatisfy { i in
                guard let id = recordId(cards[i]), !id.isEmpty else { return false }
                return ids.filter { $0 == id }.count == 1
            }
            if named {
                write(&trial, "giftCards", changed: r.cards, before: cards, into: &written)
                wrote = !changedAt.isEmpty && written.count == changedAt.count
            }
        }
        // What could not go back is SAID, never silent, refused or not (#3211 review): it stays
        // repairable, since a later reversal gives back whatever a card still has out on the job.
        let left: Double? = {
            guard r.ok, !wrote, case .object(let o) = job else { return r.unreturned }
            return max(0, JSSemantics.number(o["giftCardDiscount"]) - JSSemantics.number(o["giftCardRestored"] ?? .number(0)))
        }()
        if let left, left > 0.0005, let unreturned {
            unreturned.amount = left
            let own: String? = { if case .object(let o) = job { return plainString(o["currency"]) }; return nil }()
            unreturned.currency = own.flatMap { $0.isEmpty ? nil : $0 } ?? shopCurrencyOf(live)
        }
        guard wrote, let after = r.order else { return job }
        root = trial
        undo += written
        return after
    }

    /// The sentence for money a reversal could not give back, in the job's currency.
    func sayGiftUnreturned(_ left: GiftUnreturned) {
        guard left.amount > 0.0005 else { return }
        // At the currency's own places (#3244 review): a dinar's 12.345, a yen's 1200.
        let amount = Money.text(left.amount, left.currency, digits: CurrencyDigits.minor(left.currency))
        moveNotices.append(words.callIt("gc.restore_unreturned", ["amt": .string(amount)]))
    }
}
