import Foundation

/// Library duplicates: keep one copy of a model, delete the others, relink
/// everything that used them — `lib/library-dedupe.js`, the rule the desktop
/// and the phone run too. Pure: the book in, a new book out; the files and
/// the locked write are the app's.
extension KhaytEngine {

    /// The collections the rule reads and writes.
    public static let libraryDedupeKeys = ["printFiles", "printLog", "products", "settings"]

    /// `apply(store, { keepId, deleteIds, bringAcross }, { linkedElsewhere })`:
    /// `{ ok:true, store, removed, undo, plan }` or `{ ok:false, code, ids?,
    /// conflicts? }`.
    public func libraryDedupeApply(store: [String: JSONValue], keepId: String, deleteIds: [String],
                                   bringAcross: Bool, linkedElsewhere: [String]) throws -> JSONValue {
        try runtime.call2("""
            globalThis.KhaytLibraryDedupe.apply(ARG0, { keepId: ARG1, deleteIds: ARG2, bringAcross: ARG3 },
                                                 { linkedElsewhere: ARG4 })
            """,
            [.object(store), .string(keepId), .array(deleteIds.map(JSONValue.string)), .bool(bringAcross),
             .array(linkedElsewhere.map(JSONValue.string))],
            as: JSONValue.self)
    }

    /// `restore(store, applied, ids)`: the book with ONLY what the merge
    /// changed put back, each deleted copy under the id `ids` gives it.
    /// `{ store, ids }`.
    public func libraryDedupeRestore(store: [String: JSONValue], applied: JSONValue,
                                     ids: [String: String]) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytLibraryDedupe.restore(ARG0, ARG1, ARG2)",
                          [.object(store), applied, .object(ids.mapValues(JSONValue.string))],
                          as: JSONValue.self)
    }

    /// The suggested choice for a group: Same file keeps the most used copy;
    /// Looks the same suggests nothing (`keepId` nil).
    public struct DedupeSuggestion: Decodable, Sendable, Equatable {
        public let keepId: String?
        public let deleteIds: [String]
    }

    public func libraryDedupeSuggest(store: [String: JSONValue], ids: [String], kind: String,
                                     uses: [String: (prints: Int, jobs: Int)],
                                     linkedElsewhere: [String]) throws -> DedupeSuggestion {
        var u: [String: JSONValue] = [:]
        for (id, n) in uses { u[id] = .object(["prints": .number(Double(n.prints)), "jobs": .number(Double(n.jobs))]) }
        return try runtime.call2("globalThis.KhaytLibraryDedupe.suggest(ARG0, ARG1, ARG2, ARG3, { linkedElsewhere: ARG4 })",
                                 [.object(store), .array(ids.map(JSONValue.string)), .string(kind), .object(u),
                                  .array(linkedElsewhere.map(JSONValue.string))],
                                 as: DedupeSuggestion.self)
    }
}
