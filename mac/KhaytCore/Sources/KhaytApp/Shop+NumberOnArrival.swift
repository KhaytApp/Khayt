import Foundation
import KhaytCore
import os

/// PHONE JOBS NUMBERED ON ARRIVAL, on this Mac (Dev Hub, Dec 18; PR B).
///
/// The two places a phone's job first reaches this Mac, a paired phone's changes
/// folded (`foldFromPhone`) and the cloud's book merged (`pullFromCloud`), both
/// call `numberArrivals` inside their write, on the newest book:
///
///   1. a `numberOwed` marker an edit ADDED to a job the book held unmarked is
///      dropped (`dropAddedMarkers`): an older job's invoice may have gone out;
///   2. a number the book held is never taken away by a copy that arrived
///      without one (`keepNumbers`, write-once);
///   3. every marked job THIS Mac is named for gets its number from this Mac's
///      counter, oldest first (`numberOnArrival`). A job another computer is
///      named for is left for it.
///
/// Both writes fold another copy in (`recordingDeletes: false`), so nothing raises
/// a rev on its own: every job kept or numbered here is stamped, so the number
/// travels on to the cloud and the phone instead of tying with their copy for ever.
extension Shop {

    struct Arrivals: Equatable {
        /// Jobs whose number a stale copy would have dropped, kept.
        var kept: [String] = []
        /// Jobs numbered here, oldest first.
        var given: [String] = []
        /// Jobs a second number was settled on: the first issued stands, the other voided on
        /// the job (`InvoiceNumberOwed.keepNumbers` `settled`; a cloud merge's `settledNumbers`).
        var settled: [String] = []
        /// Jobs whose ADDED marker was dropped (`dropAddedMarkers`). Stamped too: at the
        /// same rev the phone would keep its marked copy for ever (Fable, #3481).
        var unmarked: [String] = []
        /// Phone copies whose number fields were put back to the book's (`phoneNeverNumbers`).
        /// Stamped like a kept one, so the phone holds no numberless copy at the book's rev.
        var restored: [String] = []
        var stamped: [String] {
            var seen = Set<String>()
            return (kept + given + unmarked + restored).filter { seen.insert($0).inserted }
        }
    }

    nonisolated static let numberingLog = Logger(subsystem: "app.khayt.mac", category: "invoice-numbering")

    /// What gives one phone job its number: the one rule (`KhaytEngine.ensureInvoiceNumber`),
    /// for this computer's own jobs on arrival (`computer`) or the shop's choice to number
    /// another computer's here (`adopt`, `Shop+Adopt.swift`).
    nonisolated static func invoiceNumberer(_ engine: KhaytEngine, computer: String? = nil,
                                            adopt: Bool = false, now: Date? = nil,
                                            by: String? = nil) -> InvoiceNumberOwed.Numberer {
        { order, settings, year, orders, clients in
            try await engine.ensureInvoiceNumber(order: order, settings: ShopSetup.withZatcaSaid(settings),
                                                 year: year, orders: orders,
                                                 clients: clients, computer: computer, adopt: adopt,
                                                 now: now, by: by)
        }
    }

    /// After a cloud merge (both pulls): the merge's own kept, dropped and settled jobs, and only
    /// the jobs it applied (`touched`) owed to this Mac numbered, dated by this moment.
    nonisolated static func numberAfterMerge(_ store: inout [String: JSONValue], merged: KhaytEngine.Merged,
                                             engine: KhaytEngine) async throws {
        let now = Date()
        _ = try await numberArrivals(
            &store, held: [], computer: linkedComputerId(), engine: engine,
            year: Calendar.book.component(.year, from: now), alreadyKept: merged.keptNumberIds,
            alreadyDropped: merged.droppedMarkerIds, alreadySettled: merged.settledNumberIds,
            only: merged.touchedJobIds, now: now)
    }

    /// `held`: the log before the copy was taken in. `alreadyKept` and `alreadyDropped`:
    /// the cloud merge (`KhaytCloudInbox.merge`) does steps 1 and 2 itself, and says
    /// which numbers it kept (`keptNumbers`) and which markers it dropped
    /// (`droppedMarkers`, #3482); both are stamped here, as the LAN fold stamps its own.
    nonisolated static func numberArrivals(_ book: inout [String: JSONValue], held: [JSONValue],
                                           computer: String, engine: KhaytEngine, year: Int,
                                           alreadyKept: [String]? = nil,
                                           alreadyDropped: [String] = [],
                                           alreadySettled: [String] = [],
                                           restored: [String] = [],
                                           only: Set<String>? = nil,
                                           now: Date = Date()) async throws -> Arrivals {
        var out = Arrivals()
        out.restored = restored
        if case .array(var log)? = book["printLog"] {
            if let alreadyKept {
                out.kept = alreadyKept
                out.unmarked = alreadyDropped
                out.settled = alreadySettled
            } else {
                out.unmarked = InvoiceNumberOwed.dropAddedMarkers(&log, held: held)
                var settled: [String] = []
                out.kept = InvoiceNumberOwed.keepNumbers(&log, held: held, settled: &settled)
                out.settled = settled
                book["printLog"] = .array(log)
            }
        }
        // A job that cannot be numbered now stays marked for the next fold or pull; the
        // write it rides in still lands. Its id only: never the job or the book.
        // ONLY THE JOBS THIS WRITE BROUGHT IN (`only`, Dev Hub for Turki, Dec 21): a stale Mac
        // numbered every job in its own book still waiting on it, among them one another
        // computer had adopted and numbered meanwhile. `now` dates the number and gives its year.
        out.given = await InvoiceNumberOwed.numberOnArrival(&book, year: year, computer: computer, only: only, failed: { id in
            Self.numberingLog.error("job \(id, privacy: .public) not numbered on arrival; left for the next pass")
        }, number: Self.invoiceNumberer(engine, computer: computer, now: now))
        let stamp = Set(out.stamped)
        if !stamp.isEmpty, case .array(var log)? = book["printLog"] {
            for i in log.indices {
                guard case .object(var o) = log[i], let id = InvoiceNumberOwed.idKey(o), stamp.contains(id) else { continue }
                StoreWriter.stamp(&o)
                log[i] = .object(o)
            }
            book["printLog"] = .array(log)
        }
        return out
    }

    /// ONE JOB, TWO NUMBERS, SAID (Dev Hub for Turki, Dec 21): a fold or a pull that settled a
    /// second number on a job says which stands and which is void, so a shop with only this Mac
    /// knows. The list to check them off comes later (Figma first); this is the notice.
    func announceVoidedNumbers(_ ids: [String]) {
        guard !ids.isEmpty else { return }
        let wanted = Set(ids)
        let fresh = InvoiceNumberOwed.voidedToCheck(orderRows).filter { wanted.contains($0.id) }
        guard !fresh.isEmpty else { return }
        var seen = Set(numbersVoided.map { $0.id + "|" + $0.number })
        for v in fresh where seen.insert(v.id + "|" + v.number).inserted { numbersVoided.append(v) }
    }

    /// A "replaced" loss on a job whose number was kept, differing from the job now in
    /// the book only by that number (a retried push of the phone's copy), is no loss.
    nonisolated static func dropNumberOnlyLosses(_ losses: [SyncLoss], kept: [String],
                                                 book: [String: JSONValue]) -> [SyncLoss] {
        guard !kept.isEmpty else { return losses }
        let keptSet = Set(kept)
        var now: [String: JSONValue] = [:]
        for row in rows(book, "printLog") {
            if case .object(let o) = row, let id = InvoiceNumberOwed.idKey(o), now[id] == nil { now[id] = row }
        }
        return losses.filter { l in
            guard l.kind == .replaced, l.collection == "printLog", keptSet.contains(l.recordId),
                  let current = now[l.recordId] else { return true }
            return !InvoiceNumberOwed.onlyTheNumberDiffers(l.record, current)
        }
    }
}
