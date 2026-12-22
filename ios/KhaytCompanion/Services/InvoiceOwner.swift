import Foundation
import KhaytCore

/// PHONE JOBS NUMBERED ON ARRIVAL, the phone's half (Dev Hub, Dec 18; PR C of three).
///
/// A job this phone makes in its own book (New job, Duplicate, a QC reprint)
/// carries `numberOwed: "<computer id>"`, naming the computer that owns the
/// shop's invoice counter. That computer numbers the job the first time it
/// sees it (`InvoiceNumberOwed.numberOnArrival`, on the Mac and the desktop),
/// and the numbered copy comes back with a higher rev, without the marker.
///
/// THE PHONE NEVER NUMBERS A JOB. Until the numbered copy arrives, the job is
/// owed a number (`InvoiceNumberOwed.owed`), and the invoice is refused, so it
/// can't be shared or printed (`InvoiceRefusal.notNumbered`). There is no
/// proforma stand-in.
///
/// WHICH COMPUTER: only one this phone is paired with on the shop's Wi-Fi, and
/// only as that computer names itself in its signed `/api/devices/self` answer
/// (`computer`). A phone that has never had that answer (signed in to Khayt
/// Cloud only, a computer from before #3446/#3481, or the sample shop) can't
/// tell which computer owns the counter, so it marks nothing, and its jobs
/// keep their long ids as their numbers, as before.
enum InvoiceOwner {

    /// Where the owner is kept: `{identity, computer}`, the paired host's
    /// identity key it was verified under, and the id it gave.
    nonisolated static let storeKey = "khayt.invoiceNumberOwner"

    /// The computer a verified `/api/devices/self` answer names, or nil.
    nonisolated static func computer(in answer: [String: JSONValue]) -> String? {
        guard case .string(let c)? = answer["computer"], InvoiceNumberOwed.isComputerId(c) else { return nil }
        return c
    }

    /// The owner kept for the paired host `identity`, or nil. Another host's
    /// owner never matches.
    nonisolated static func owner(for identity: String, defaults: UserDefaults = .standard) -> String? {
        guard !identity.isEmpty,
              let kept = defaults.dictionary(forKey: storeKey) as? [String: String],
              kept["identity"] == identity, let c = kept["computer"],
              InvoiceNumberOwed.isComputerId(c) else { return nil }
        return c
    }

    /// Keep what a VERIFIED answer from `identity` said. An answer without a
    /// computer (an older host) forgets the one kept for that host, so its
    /// jobs are no longer marked for a counter it does not number from.
    nonisolated static func note(_ answer: [String: JSONValue], identity: String,
                                 defaults: UserDefaults = .standard) {
        guard !identity.isEmpty else { return }
        if let c = computer(in: answer) {
            defaults.set(["identity": identity, "computer": c], forKey: storeKey)
        } else if let kept = defaults.dictionary(forKey: storeKey) as? [String: String],
                  kept["identity"] == identity {
            defaults.removeObject(forKey: storeKey)
        }
    }

    /// The job as this phone writes it: marked for `owner` unless it is a
    /// quote, which waits for its yes (`lib/order-new.js` newOrder marks only
    /// offline jobs that are not quotes).
    nonisolated static func mark(_ order: [String: JSONValue], owner: String?) -> [String: JSONValue] {
        guard let owner, InvoiceNumberOwed.isComputerId(owner),
              order["status"] != .string("quote") else { return order }
        var o = order
        o["numberOwed"] = .string(owner)
        return o
    }

    /// Owed its number by a computer and not given it yet: no invoice is issued, so it is
    /// never shared, printed, voided, credited or offered as a proforma (Fable, #3493 PR C).
    nonisolated static func owesNumber(_ order: [String: JSONValue]) -> Bool {
        InvoiceNumberOwed.owedTo(order) != nil && !InvoiceNumberOwed.hasNumber(order)
    }

    /// THE SAME HOST, A NEW COMPUTER ID (a reinstall, a moved Mac): the jobs this phone
    /// made (`own`, the `printLog` ids its waiting edits created) still owed by `old`
    /// name `new`, or no computer would ever number them (Fable, #3493 PR C MED 5).
    /// Another device's jobs are left for the computers' own adopt. Returns the ids moved.
    @discardableResult
    nonisolated static func remark(_ book: inout [String: JSONValue], own: Set<String>,
                                   from old: String, to new: String) -> [String] {
        guard old != new, InvoiceNumberOwed.isComputerId(new), case .array(var log)? = book["printLog"] else { return [] }
        var moved: [String] = []
        for i in log.indices {
            guard case .object(var o) = log[i], case .string(let id)? = o["id"], own.contains(id),
                  InvoiceNumberOwed.owedTo(o) == old, owesNumber(o) else { continue }
            o["numberOwed"] = .string(new)
            log[i] = .object(o)
            moved.append(id)
        }
        if !moved.isEmpty { book["printLog"] = .array(log) }
        return moved
    }

    /// The `printLog` ids this phone's waiting edits created.
    nonisolated static func ownJobs(_ entries: [EditJournal.Entry]) -> Set<String> {
        var ids: Set<String> = []
        for e in entries { for k in e.created where k.hasPrefix("printLog/") { ids.insert(String(k.dropFirst(9))) } }
        return ids
    }

    /// Mark the job `id` in `book`'s `printLog`, as `mark`.
    nonisolated static func mark(_ book: inout [String: JSONValue], id: String, owner: String?) {
        guard owner != nil, case .array(var log)? = book["printLog"] else { return }
        for i in log.indices {
            guard case .object(let o) = log[i], o["id"] == .string(id) else { continue }
            log[i] = .object(mark(o, owner: owner))
            book["printLog"] = .array(log)
            return
        }
    }
}
