import Foundation
import KhaytCore

/// A list that changed on another device while a sheet held it.
///
/// A sheet writes a list whole: a job's parts, a customer's addresses, a payment plan. When the
/// same list changed elsewhere since the sheet opened, writing it whole would drop what was added
/// there, or bring back what was taken off, without a word. No merge is safe to guess, so the save
/// is refused, nothing of the sheet is written, and it stays open with what was typed.
enum ListClash {

    /// The lists a person is told about, by the name the sheet gives them (`mac.list_…`).
    enum List: String, Sendable { case plan, parts, tiers, docs, pictures, prices, addresses, lines, tags, colours }

    /// Changed here, changed in the book, and not to the same thing.
    static func clashes(opened: JSONValue?, typed: JSONValue?, stored: JSONValue?) -> Bool {
        let was = rows(opened), here = rows(typed), there = rows(stored)
        return here != was && there != was && there != here
    }

    static func rows(_ value: JSONValue?) -> [JSONValue] {
        if case .array(let list)? = value { return list }
        return []
    }

    /// What of a job's part a person sets in the job sheet. The rest (a print's progress, what it
    /// really took) moves by itself and is kept from the book as it is now.
    static let partKeys = ["id", "name", "printWeight", "printTime", "qty", "filamentId", "agreedPrice"]

    static func parts(_ value: JSONValue?) -> JSONValue {
        .array(rows(value).map { row in
            guard case .object(let part) = row else { return row }
            return .object(part.filter { partKeys.contains($0.key) && $0.value != .null })
        })
    }

    @MainActor static func sentence(_ list: List, _ words: Words) -> String {
        words.callIt("mac.list_changed", ["what": .string(words.callIt("mac.list_" + list.rawValue))])
    }
}
