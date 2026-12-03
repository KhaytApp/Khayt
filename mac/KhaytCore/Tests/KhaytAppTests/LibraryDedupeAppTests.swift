import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The duplicates compare's Apply and Undo through the real `Shop` on a
/// store-backed book (Turki, Dec 3): one locked write relinks every job,
/// quote and product to the kept copy and takes the others out; Undo puts it
/// all back. The model folders are not on disk here, so nothing reaches the
/// Trash (a test must never fill the shop's real Trash); the rule itself is
/// pinned in `test/library-dedupe.test.js`. In `LibraryEditPerfTests`
/// (`@Suite(.serialized)`): a store-backed shop sets the support folder.
extension LibraryEditPerfTests {

    static func dedupeBook() -> [String: JSONValue] {
        func s(_ v: String) -> JSONValue { .string(v) }
        var root = MoveJobTests.book()
        root["printFiles"] = .array([
            .object(["id": s("M-A"), "name": s("Gear_housing_v3.3mf"), "contentHash": s("h1"), "tags": .array([s("gearbox")])]),
            .object(["id": s("M-B"), "name": s("Gear_housing_v3 (1).3mf"), "contentHash": s("h1"),
                     "tags": .array([s("PETG")]), "category": s("Mechanical")]),
        ])
        root["printLog"] = .array([
            .object(["id": s("J1"), "project": s("Bracket"), "status": s("completed"),
                     "parts": .array([.object(["printFileId": s("M-B"), "plate": .number(1)])])]),
            .object(["id": s("Q1"), "project": s("Ask"), "status": s("quote"),
                     "quoteFile": .object(["printFileId": s("M-B")]), "parts": .array([])]),
        ])
        root["products"] = .array([.object(["id": s("P1"), "parts": .array([.object(["printFileId": s("M-B")])])])])
        return root
    }

    @MainActor static func dedupeRead(_ url: URL) throws -> [String: JSONValue] {
        try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
    }

    @Test("Apply relinks every job, quote and product to the kept copy in one write; Undo puts the book back")
    @MainActor func mergeAndUndo() async throws {
        try await withPerfBook(Self.dedupeBook()) { shop, url in
            let refused = await shop.mergeDuplicates(keep: "M-A", delete: ["M-B"])
            #expect(refused == nil, Comment(rawValue: "\(String(describing: refused))"))
            var after = try Self.dedupeRead(url)
            // The delete's own tombstone names it, as every delete's does (it
            // is how the delete syncs); nothing ELSE may.
            after["tombstones"] = nil
            let text = String(decoding: try JSONEncoder().encode(JSONValue.object(after)), as: UTF8.self)
            #expect(!text.contains("\"M-B\""), "a reference to the deleted copy was left in the book")
            guard case .array(let models)? = after["printFiles"] else { Issue.record("no models"); return }
            #expect(models.count == 1)
            if case .object(let a)? = models.first {
                #expect(a["tags"] == .array([.string("gearbox"), .string("PETG")]), "tags were not brought across")
                #expect(a["category"] == .string("Mechanical"))
            }
            #expect(shop.lastLibraryMerge?.deleted == ["M-B"])

            #expect(await shop.undoLibraryMerge())
            let back = try Self.dedupeRead(url)
            guard case .array(let restored)? = back["printFiles"] else { Issue.record("no models"); return }
            // The copy comes back — under a NEW id: the write re-mints a record
            // whose id has a tombstone, so it cannot collide with the delete
            // that may already have synced. Found by its name, and every link
            // Undo put back names that new id.
            var backId: String?
            for case .object(let o) in restored where o["name"] == .string("Gear_housing_v3 (1).3mf") {
                if case .string(let id)? = o["id"] { backId = id }
            }
            let copyBack = try #require(backId, "Undo did not bring the deleted copy back")
            #expect(copyBack != "M-A")
            #expect(restored.count == 2)
            guard case .array(let jobs)? = back["printLog"], case .object(let j1)? = jobs.first,
                  case .array(let parts)? = j1["parts"], case .object(let p)? = parts.first else {
                Issue.record("no job"); return
            }
            #expect(p["printFileId"] == .string(copyBack), "Undo did not put the job's link back on the copy")
            guard case .array(let products)? = back["products"], case .object(let p1)? = products.first,
                  case .array(let pparts)? = p1["parts"], case .object(let pp)? = pparts.first else {
                Issue.record("no product"); return
            }
            #expect(pp["printFileId"] == .string(copyBack), "Undo did not put the product's link back on the copy")
            #expect(shop.lastLibraryMerge == nil)
            await shop.settleLibraryWrites()
        }
    }

    @Test("the rule's refusals reach the caller and write nothing: the last copy, and a copy the book lacks")
    @MainActor func mergeRefusals() async throws {
        try await withPerfBook(Self.dedupeBook()) { shop, url in
            let bytes = try Data(contentsOf: url)
            #expect(await shop.mergeDuplicates(keep: "M-A", delete: ["M-A"])?.code == "keep_is_deleted")
            #expect(await shop.mergeDuplicates(keep: "M-A", delete: ["M-Z"])?.code == "delete_missing")
            #expect(try Data(contentsOf: url) == bytes, "a refused merge wrote the book")
            await shop.settleLibraryWrites()
        }
    }
}
