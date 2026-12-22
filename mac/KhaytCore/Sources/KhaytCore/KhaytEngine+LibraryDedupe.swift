import Foundation

/// Library duplicates: keep one copy of a model, delete the others, relink
/// everything that used them — `lib/library-dedupe.js`, the rule the desktop
/// and the phone run too. Pure: the book in, a new book out; the files and
/// the locked write are the app's.
extension KhaytEngine {

    /// The collections the rule reads and writes.
    public static let libraryDedupeKeys = ["printFiles", "printLog", "products", "settings"]

    /// `apply(store, { keepId, deleteIds, bringAcross }, { linkedElsewhere })`:
    /// `{ ok:true, store, removed, journal, plan }` or `{ ok:false, code, ids?, conflicts? }`.
    /// Native since the port (`LibraryDedupe`, held to library-dedupe-vectors.json).
    public static func libraryDedupeApply(store: [String: JSONValue], keepId: String, deleteIds: [String],
                                   bringAcross: Bool, linkedElsewhere: [String], bookId: String? = nil) throws -> JSONValue {
        var ctx: [String: JSONValue] = ["linkedElsewhere": .array(linkedElsewhere.map(JSONValue.string))]
        if let bookId { ctx["bookId"] = .string(bookId) }
        return LibraryDedupe.apply(store, choice: .object(["keepId": .string(keepId), "deleteIds": .array(deleteIds.map(JSONValue.string)),
                                                           "bringAcross": .bool(bringAcross)]),
                                   ctx: .object(ctx))
    }

    /// `restore(store, applied, ids)`: the book with ONLY what the merge
    /// changed put back, each deleted copy under the id `ids` gives it.
    /// `{ store, ids, listingStayed }`.
    public static func libraryDedupeRestore(store: [String: JSONValue], applied: JSONValue,
                                     ids: [String: String], bookId: String? = nil) throws -> JSONValue {
        LibraryDedupe.restore(store, applied: applied, ids: ids, bookId: bookId)
    }

    /// The suggested choice for a group: Same file keeps the most used copy;
    /// Looks the same suggests nothing (`keepId` nil).
    public struct DedupeSuggestion: Decodable, Sendable, Equatable {
        public let keepId: String?
        public let deleteIds: [String]
    }

    public static func libraryDedupeSuggest(store: [String: JSONValue], ids: [String], kind: String,
                                     uses: [String: (prints: Int, jobs: Int)],
                                     linkedElsewhere: [String]) throws -> DedupeSuggestion {
        var u: [String: JSONValue] = [:]
        for (id, n) in uses { u[id] = .object(["prints": .number(Double(n.prints)), "jobs": .number(Double(n.jobs))]) }
        let s = LibraryDedupe.suggest(store, ids: ids.map(JSONValue.string), kind: kind, uses: u,
                                      ctx: .object(["linkedElsewhere": .array(linkedElsewhere.map(JSONValue.string))]))
        return DedupeSuggestion(keepId: s.keepId, deleteIds: s.deleteIds)
    }
}
