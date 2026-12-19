import Foundation
import KhaytCore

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
        var stamped: [String] { kept + given.filter { !kept.contains($0) } }
    }

    /// `held`: the log before the copy was taken in. `markersAlreadyDropped` and
    /// `numbersAlreadyKept`: the cloud merge (`KhaytCloudInbox.merge`) does steps 1
    /// and 2 itself, and says which numbers it kept (`keptNumbers`).
    nonisolated static func numberArrivals(_ book: inout [String: JSONValue], held: [JSONValue],
                                           computer: String, engine: KhaytEngine, year: Int,
                                           alreadyKept: [String]? = nil) async throws -> Arrivals {
        var out = Arrivals()
        if case .array(var log)? = book["printLog"] {
            if let alreadyKept {
                out.kept = alreadyKept
            } else {
                InvoiceNumberOwed.dropAddedMarkers(&log, held: held)
                out.kept = InvoiceNumberOwed.keepNumbers(&log, held: held)
                book["printLog"] = .array(log)
            }
        }
        out.given = try await InvoiceNumberOwed.numberOnArrival(&book, year: year, computer: computer) {
            order, settings, year, orders, clients in
            try await engine.ensureInvoiceNumber(order: order, settings: settings, year: year,
                                                 orders: orders, clients: clients, computer: computer)
        }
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
