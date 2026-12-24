import Foundation
import KhaytCore

/// What waits was more than the cloud takes at once (`CloudSync.Pushed.tooLarge`).
/// Sent again at every round it would upload the same 12 MB and more for the
/// same refusal, on mobile data too. So the same batch goes to the cloud again
/// at most every 15 minutes, as the Mac's whole book does
/// (`AutoSync.wholeBookFloor`), and at once when:
///
/// - what waits changed (an edit here, or the shop's computer took a part),
/// - somebody pressed "Sync now".
///
/// NOT when the cloud's revision moves: another device's change makes this
/// batch no smaller, and in a busy shop that would be every few minutes.
///
/// Only the upload waits. Every round still pulls, and the shop's own Wi-Fi
/// route (`KhaytAPIClient.sendPendingChanges`), which sends in parts, never
/// asks here. In memory only: a fresh start of the app tries once.
@MainActor
final class TooLargeHold {
    static let floor: TimeInterval = 15 * 60

    /// Which changes, for which shop. Every write of a record stamps its `rev`
    /// and `updatedAt` (`StoreWriter.stamp`), so those name it without reading
    /// or sealing the rest.
    struct Batch: Equatable {
        let shopId: String
        let changes: Set<String>
        let removals: [JSONValue]

        init(shopId: String, _ outbox: KhaytEngine.Outbox) {
            self.shopId = shopId
            changes = Set(outbox.deltas.map { row in
                guard case .object(let d) = row, case .object(let r)? = d["record"] else { return "\(row)" }
                return [d["collection"], r["id"], r["rev"], r["updatedAt"]].map { "\($0 ?? .null)" }.joined(separator: "/")
            })
            removals = outbox.tombstones
        }
    }

    var now: () -> Date = Date.init
    private var refused: (batch: Batch, at: Date)?
    private var measured: (batch: Batch, tooLarge: Bool)?
    /// "Sync now": the next upload goes, whatever was refused.
    var byHand = false

    /// May this batch go up now?
    func mayTry(_ batch: Batch) -> Bool {
        guard let refused, refused.batch == batch, !byHand else { return true }
        let waited = now().timeIntervalSince(refused.at)
        // A clock set back must not hold it for longer.
        return waited < 0 || waited >= Self.floor
    }

    func wasRefused(_ batch: Batch) { refused = (batch, now()); byHand = false }

    /// The size of one batch is worked out once: it means sealing all of it.
    func isTooLarge(_ batch: Batch, measure: () -> Bool) -> Bool {
        if let measured, measured.batch == batch { return measured.tooLarge }
        let answer = measure()
        measured = (batch, answer)
        return answer
    }

    func clear() { refused = nil; measured = nil; byHand = false }
}
