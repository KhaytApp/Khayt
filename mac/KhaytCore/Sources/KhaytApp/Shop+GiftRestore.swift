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
    static func restoreGiftCards(_ root: inout [String: JSONValue], job: JSONValue, now: Date,
                                 unreturned: GiftUnreturned?, settings live: [String: JSONValue],
                                 into undo: inout [ChangedRecord]) -> JSONValue {
        let cards = rows(root, "giftCards")
        let r = GiftCardRestore.onReversal(cards: cards, order: job, now: .string(LanServer.isoNow(now)))
        // What could not go back is SAID, never silent, refused or not (#3211 review): it stays
        // repairable, since a later reversal gives back whatever a card still has out on the job.
        if let left = r.unreturned, left > 0.0005, let unreturned {
            unreturned.amount = left
            let own: String? = { if case .object(let o) = job { return plainString(o["currency"]) }; return nil }()
            unreturned.currency = own.flatMap { $0.isEmpty ? nil : $0 } ?? shopCurrencyOf(live)
        }
        guard r.ok, let after = r.order else { return job }
        write(&root, "giftCards", changed: r.cards, before: cards, into: &undo)
        return after
    }

    /// The sentence for money a reversal could not give back, in the job's currency.
    func sayGiftUnreturned(_ left: GiftUnreturned) {
        guard left.amount > 0.0005 else { return }
        moveNotices.append(words.callIt("gc.restore_unreturned",
                                        ["amt": .string(Money.text(left.amount, left.currency))]))
    }
}
