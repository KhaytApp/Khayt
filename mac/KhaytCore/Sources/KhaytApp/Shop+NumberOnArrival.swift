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
        /// Jobs whose ADDED marker was dropped (`dropAddedMarkers`). Stamped too: at the
        /// same rev the phone would keep its marked copy for ever (Fable, #3481).
        var unmarked: [String] = []
        var stamped: [String] {
            var seen = Set<String>()
            return (kept + given + unmarked).filter { seen.insert($0).inserted }
        }
    }

    nonisolated static let numberingLog = Logger(subsystem: "app.khayt.mac", category: "invoice-numbering")

    /// What gives one phone job its number: the one rule (`KhaytEngine.ensureInvoiceNumber`),
    /// for this computer's own jobs on arrival (`computer`) or the shop's choice to number
    /// another computer's here (`adopt`, `Shop+Adopt.swift`).
    nonisolated static func invoiceNumberer(_ engine: KhaytEngine, computer: String? = nil,
                                            adopt: Bool = false) -> InvoiceNumberOwed.Numberer {
        { order, settings, year, orders, clients in
            try await engine.ensureInvoiceNumber(order: order, settings: settings, year: year, orders: orders,
                                                 clients: clients, computer: computer, adopt: adopt)
        }
    }

    /// `held`: the log before the copy was taken in. `alreadyKept` and `alreadyDropped`:
    /// the cloud merge (`KhaytCloudInbox.merge`) does steps 1 and 2 itself, and says
    /// which numbers it kept (`keptNumbers`) and which markers it dropped
    /// (`droppedMarkers`, #3482); both are stamped here, as the LAN fold stamps its own.
    nonisolated static func numberArrivals(_ book: inout [String: JSONValue], held: [JSONValue],
                                           computer: String, engine: KhaytEngine, year: Int,
                                           alreadyKept: [String]? = nil,
                                           alreadyDropped: [String] = []) async throws -> Arrivals {
        var out = Arrivals()
        if case .array(var log)? = book["printLog"] {
            if let alreadyKept {
                out.kept = alreadyKept
                out.unmarked = alreadyDropped
            } else {
                out.unmarked = InvoiceNumberOwed.dropAddedMarkers(&log, held: held)
                out.kept = InvoiceNumberOwed.keepNumbers(&log, held: held)
                book["printLog"] = .array(log)
            }
        }
        // A job that cannot be numbered now stays marked for the next fold or pull; the
        // write it rides in still lands. Its id only: never the job or the book.
        out.given = await InvoiceNumberOwed.numberOnArrival(&book, year: year, computer: computer, failed: { id in
            Self.numberingLog.error("job \(id, privacy: .public) not numbered on arrival; left for the next pass")
        }, number: Self.invoiceNumberer(engine, computer: computer))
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
