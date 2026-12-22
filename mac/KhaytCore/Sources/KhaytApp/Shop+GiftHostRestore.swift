import Foundation
import KhaytCore

/// THIS MAC GIVES THE GIFT-CARD MONEY BACK FOR A JOB REVERSED ELSEWHERE (#3211, #3243), as the
/// desktop's `restoreGiftCardsAfterMerge` does after a cloud merge: a job voided or credited in full on
/// a device that did not hold the cards arrives with the money still out on them. The rule is
/// `GiftCardHostRestore` (KhaytCore, held to lib's vectors); this is its home on the Mac, run INSIDE the
/// merge's own write, so the merged book, the cards and the jobs are one write.
///
/// What the merge changed is read by value: `before` is the book as it stood before the merge, so a
/// record the merge left as it was is not this write's (the desktop reads the merge's `touched` list;
/// a touched record the merge left identical is the one difference, and it has nothing to restore).
///
/// ONCE PER MAC AND SHOP, the whole book's unsettled jobs too (`unsettledJobIds`): a merge from before
/// this rule, or one that lost a side, is set right on the next pull. Only reversals from
/// `GiftCardHostRestore.restoreFrom` on: older voids are the shop's decision (item 104).
extension Shop {

    /// The one-time sweep's mark, per cloud and shop, on this Mac only (never in the book: a value in
    /// the book would be a change, and would push).
    nonisolated static func giftSweepKey(_ settings: [String: JSONValue]) -> String {
        var url = "", shop = ""
        if case .object(let cloud)? = settings["cloud"] {
            if case .string(let u)? = cloud["url"] { url = u }
            if case .string(let s)? = cloud["shopId"] { shop = s }
        }
        return "khayt.giftRestoreSweep.v1." + url + "|" + shop
    }

    /// Inside the merge's write: `before` the book before the merge, `merged` the book the merge made,
    /// changed in place (its `giftCards` and `printLog`). A job or card the restore changed is stamped,
    /// since a merge write stamps nothing and an unstamped edit would never leave this Mac. `sweep`:
    /// the one-time pass, which counts every unsettled job as changed. Returns what was done, for the
    /// sentences said after the write.
    nonisolated static func restoreGiftCardsAfterMerge(before: [String: JSONValue], merged: inout [String: JSONValue],
                                                       sweep: Bool, now: Date, today: String) -> [GiftCardHostRestore.Said] {
        let jobs = rows(merged, "printLog"), cards = rows(merged, "giftCards")
        var beforeJobs = rows(before, "printLog")
        if sweep {
            let unsettled = Set(GiftCardHostRestore.unsettledJobIds(printLog: jobs, giftCards: cards))
            if !unsettled.isEmpty {
                beforeJobs = beforeJobs.filter { row in
                    guard case .object(let o) = row else { return true }
                    return !unsettled.contains(GiftCardReopen.str(o["id"]))
                }
            }
        }
        var after: [String: JSONValue] = [:]
        if let p = merged["printLog"] { after["printLog"] = p }
        if let g = merged["giftCards"] { after["giftCards"] = g }
        let said = GiftCardHostRestore.restoreChangedJobs(beforeJobs: beforeJobs, beforeCards: rows(before, "giftCards"),
                                                          after: &after, now: StoreWriter.iso(now), today: today)
        guard !said.isEmpty else { return said }
        // Stamped where the restore changed them: the rule never adds, removes or reorders a row.
        for (collection, was) in [("printLog", jobs), ("giftCards", cards)] {
            guard case .array(var next)? = after[collection] else { continue }
            for i in next.indices where i >= was.count || next[i] != was[i] {
                if case .object(var o) = next[i] { StoreWriter.stamp(&o); next[i] = .object(o) }
            }
            merged[collection] = .array(next)
        }
        return said
    }

    /// Whether this Mac has made its one pass over the whole book for this shop.
    func giftSweepDone(_ settings: [String: JSONValue]) -> Bool {
        UserDefaults.standard.bool(forKey: Self.giftSweepKey(settings))
    }

    func markGiftSweepDone(_ settings: [String: JSONValue]) {
        UserDefaults.standard.set(true, forKey: Self.giftSweepKey(settings))
    }

    /// After the merge's write: what could not go back is said, as on a void made here, at the job's
    /// currency's own places. A job rebuilt from its cards says nothing.
    func sayGiftHostRestores(_ said: [GiftCardHostRestore.Said], book: [String: JSONValue]) {
        let jobs = Self.rows(book, "printLog")
        for line in said where (line.unreturned ?? 0) > 0.0005 {
            let left = GiftUnreturned()
            left.amount = line.unreturned ?? 0
            let job = jobs.first { Self.recordId($0) == line.id }
            let own: String? = { if case .object(let o)? = job { return Self.plainString(o["currency"]) }; return nil }()
            left.currency = own.flatMap { $0.isEmpty ? nil : $0 } ?? Self.shopCurrencyOf(Self.settings(book))
            sayGiftUnreturned(left)
        }
    }
}
