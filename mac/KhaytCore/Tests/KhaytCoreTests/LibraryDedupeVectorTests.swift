import Foundation
import Testing
@testable import KhaytCore

/// #2952's duplicates merge, natively (`LibraryDedupe`): every case lib wrote into
/// test/fixtures/library-dedupe-vectors.json (scripts/write-library-dedupe-vectors.js), the same answer:
/// plan's refusals and counts, apply's book and Undo journal, restore's book, ids and listing, and the
/// suggestion.
struct LibraryDedupeVectorTests {
    static func vectors() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/library-dedupe-vectors.json")
        guard case .object(let v) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)) else { return [:] }
        return v
    }
    static func list(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    static func name(_ o: [String: JSONValue]) -> Comment { Comment(rawValue: JSSemantics.text(o["name"])) }
    /// A missing `listingStayed` (lib's answer with no journal) reads as false.
    static func normal(_ v: JSONValue?) -> JSONValue {
        var o = obj(v)
        if o["listingStayed"] == nil, o["store"] != nil { o["listingStayed"] = .bool(false) }
        return .object(o)
    }

    @Test("plan: every refusal and every answer is lib's")
    func plans() throws {
        let cases = Self.list(try Self.vectors()["plans"])
        #expect(cases.count >= 10)
        for c in cases {
            let o = Self.obj(c)
            #expect(LibraryDedupe.plan(Self.obj(o["store"]), choice: o["choice"], ctx: o["ctx"]) == o["expect"], Self.name(o))
        }
    }

    @Test("apply: the same book and the same Undo journal, field by field")
    func applies() throws {
        let cases = Self.list(try Self.vectors()["applies"])
        #expect(cases.count >= 10)
        for c in cases {
            let o = Self.obj(c)
            let got = Self.obj(LibraryDedupe.apply(Self.obj(o["store"]), choice: o["choice"], ctx: o["ctx"]))
            let want = Self.obj(o["expect"])
            for key in Set(want.keys).union(got.keys) {
                #expect(got[key] == want[key], Comment(rawValue: "\(JSSemantics.text(o["name"])) · \(key)"))
            }
        }
    }

    @Test("restore: Undo puts back only what the merge changed, under the ids given")
    func restores() throws {
        let cases = Self.list(try Self.vectors()["restores"])
        #expect(cases.count >= 20)
        for c in cases {
            let o = Self.obj(c)
            var ids: [String: String] = [:]
            for (k, v) in Self.obj(o["ids"]) { ids[k] = JSSemantics.text(v) }
            let book: String? = { if case .string(let b)? = Self.obj(o["opts"])["bookId"] { return b }; return nil }()
            let got = LibraryDedupe.restore(Self.obj(o["store"]), applied: o["applied"], ids: ids, bookId: book)
            #expect(Self.normal(got) == Self.normal(o["expect"]), Self.name(o))
        }
    }

    @Test("suggest: the copy to keep and the copies to delete are lib's")
    func suggests() throws {
        let cases = Self.list(try Self.vectors()["suggests"])
        #expect(cases.count >= 7)
        for c in cases {
            let o = Self.obj(c)
            let s = LibraryDedupe.suggest(Self.obj(o["store"]), ids: Self.list(o["ids"]), kind: JSSemantics.text(o["kind"]),
                                          uses: Self.obj(o["uses"]), ctx: o["ctx"])
            let want = Self.obj(o["expect"])
            #expect(s.keepId.map(JSONValue.string) ?? .null == want["keepId"], Self.name(o))
            #expect(s.deleteIds.map(JSONValue.string) == Self.list(want["deleteIds"]), Self.name(o))
        }
    }
}
