import Foundation
import KhaytCore

/// What was tapped or typed on a spool's page and isn't written yet.
///
/// A tap on ± is a CHANGE and stays one until it is written, on whatever the
/// spool holds then. A typed figure is a weighing, and is the total itself.
struct SpoolWeightEdit: Equatable {
    /// A typed total, with any ± tapped after it. Nil: only ± was tapped.
    private(set) var total: Int?
    private(set) var delta = 0

    var isEmpty: Bool { total == nil && delta == 0 }

    /// ± tapped: the page showed `before` and shows `after`. What it moved
    /// counts, not what the button says: 30 g less 50 is 30 off.
    mutating func nudge(from before: Int, to after: Int) {
        if total != nil { total = after } else { delta += after - before }
    }

    mutating func type(_ grams: Int) { total = grams; delta = 0 }

    /// Not written: kept for the next try, under whatever was tapped since.
    mutating func putBack(_ unwritten: SpoolWeightEdit) {
        guard total == nil else { return }
        if let was = unwritten.total { total = was + delta; delta = 0 } else { delta += unwritten.delta }
    }

    /// The spool's weight now with `delta` on it: never below nothing, never
    /// above the full spool.
    static func adjusted(_ spool: InventorySpool, by delta: Int) -> Int {
        let full = spool.initialWeight.map { Int(held: $0.rounded()) } ?? 50_000
        return max(0, min(full, 50_000, Int(held: (spool.remainingGrams ?? 0).rounded()) + delta))
    }

    /// The same of a record in the book, read as every screen reads it. Nil
    /// for one that can't be read: its weight is not known, so none is written.
    static func adjusted(_ record: [String: JSONValue], by delta: Int) -> Int? {
        guard let data = try? JSONEncoder().encode(JSONValue.object(record)),
              let spool = try? JSONDecoder().decode(InventorySpool.self, from: data) else { return nil }
        return adjusted(spool, by: delta)
    }
}
