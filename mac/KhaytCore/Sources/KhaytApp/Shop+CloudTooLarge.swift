import CryptoKit
import Foundation
import KhaytCore

/// THE BOOK IS TOO LARGE FOR KHAYT CLOUD (a 413 on `PUT /store`).
///
/// It was treated as any other failure: tried again on the backoff, every five minutes for good, each time
/// with a backup, a merge and the whole book on the wire, while the line said "trying again". Now sync
/// stops and says why, with the size. It is tried again after an edit, when the cloud holds something else
/// or after a day (never twice within `AutoSync.wholeBookFloor`), by hand at once, or after the plan
/// changed. The changes stay in the book.
extension Shop {

    /// The sentence for the owner, or nil when the book is not refused.
    var cloudTooLargeText: String? {
        guard let held = cloudTooLarge else { return nil }
        let key = switch held.size.reason {
        case .plan: "mac.cloud_too_large_plan"
        case .body: "mac.cloud_too_large_body"
        case .server: "mac.cloud_too_large_server"
        case .unsaid: "mac.cloud_too_large"
        }
        return words.callIt(key, ["size": .string(Format.fileSize(Int64(held.size.bytes)))])
    }

    /// The cloud took the book, or there is nothing it lacks.
    func noteBookFits() {
        guard cloudTooLarge != nil else { return }
        cloudTooLarge = nil
        if !syncInFlight, case .tooLarge = syncStatus { syncStatus = .synced(Date()) }
    }

    /// The plan as Settings just read it, or as the shop just chose it (`chosen`). A plan that changed is
    /// a reason to try again now.
    func noteCloudPlan(_ name: String?, chosen: Bool = false) {
        guard var held = cloudTooLarge, let name else { return }
        let changed = chosen || (held.plan != nil && held.plan != name)
        held.plan = name
        if changed { held.at = nil; held.refused = "" }
        cloudTooLarge = held
        if changed { bookChanged() }
    }

    /// The same changes give the same mark, whatever order their fields were read in.
    nonisolated static func tooLargeMark(_ outbox: KhaytEngine.Outbox?) async -> String {
        guard let outbox else { return "" }
        return await Task.detached {
            let coder = JSONEncoder()
            coder.outputFormatting = .sortedKeys
            guard let data = try? coder.encode([outbox.deltas, outbox.tombstones]) else { return "" }
            return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        }.value
    }
}
