import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Item 17, frame 1b: "Not duplicates" on a "Looks the same" cluster, kept on
/// the model records; "They are duplicates after all" takes it back.
/// Store-backed: in `LibraryEditPerfTests`, which is `@Suite(.serialized)`.
extension LibraryEditPerfTests {

    static let lookAlikeKey = "1000:5000.0:60x40x30"

    static func lookAlikeBook() -> [String: JSONValue] {
        func model(_ id: String, _ hash: String, marks: [String]? = nil) -> JSONValue {
            var o: [String: JSONValue] = [
                "id": .string(id), "name": .string(id), "originalName": .string(id + ".stl"), "folder": .string(""),
                "tags": .array([]), "createdAt": .number(1_750_000_000_000), "updatedAt": .string("2026-12-01T10:00:00.000Z"),
                "contentHash": .string(hash), "geometryKey": .string(lookAlikeKey),
                "sourceFile": .object(["ext": .string("stl"), "filename": .string(id + ".stl"), "kind": .string("model"),
                                       "originalName": .string(id + ".stl"), "size": .number(1000)]),
            ]
            if let marks { o["notDuplicateOf"] = .array(marks.map(JSONValue.string)) }
            return .object(o)
        }
        // The harness's own book (it has a library), with two look-alikes.
        // A stale mark on L names a model deleted long ago.
        var root = PerfBook.synthesize(models: 0)
        root["printFiles"] = .array([model("PF-L", "h1", marks: ["PF-GONE"]), model("PF-R", "h2")])
        return root
    }

    static func marks(_ url: URL) throws -> [String: [String]] {
        Shop.notDuplicateMarks(try diskRows(url))
    }

    @Test("Not duplicates: written on both records, gone from Library Health, listed as dismissed; a deleted model's id is dropped")
    @MainActor func notDuplicatesMarked() async throws {
        try await withPerfBook(Self.lookAlikeBook()) { shop, url in
            shop.pretendHealthPresence = ["PF-L": .here, "PF-R": .here]
            await shop.checkLibraryHealth()
            #expect(shop.libraryHealthGroups?.contains { $0.kind == .looksSame } == true,
                    "the pair was not shown as looking the same")
            await shop.markNotDuplicates(["PF-L", "PF-R"])
            let marked = try Self.marks(url)
            #expect(marked == ["PF-L": ["PF-R"], "PF-R": ["PF-L"]], "marks: \(marked)")
            #expect(shop.libraryHealthGroups?.contains { $0.kind == .looksSame } != true, "still listed after Not duplicates")
            #expect(shop.libraryHealthDismissed == [["PF-L", "PF-R"]])
            // Said again: nothing changes, so nothing is written (no rev bumped, no sync).
            let before = try Data(contentsOf: url)
            await shop.markNotDuplicates(["PF-L", "PF-R"])
            #expect(try Data(contentsOf: url) == before, "a write that changed nothing")
            // And back: "They are duplicates after all".
            await shop.markNotDuplicates(["PF-L", "PF-R"], undo: true)
            let left = try Self.marks(url)
            #expect(left.isEmpty, "a mark was left: \(left)")
            #expect(shop.libraryHealthGroups?.contains { $0.kind == .looksSame } == true)
            #expect(shop.libraryHealthDismissed.isEmpty)
        }
    }

    @Test("Not duplicates is a library edit: refused where the person may not edit the library")
    @MainActor func notDuplicatesGated() throws {
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp/Shop+LibraryHealth.swift"), encoding: .utf8)
        let body = try #require(src.range(of: "func markNotDuplicates(").map { String(src[$0.lowerBound...].prefix(500)) })
        #expect(body.contains(#"guard permitted("inventory", "edit") else { return }"#))
        #expect(body.contains("StoreWriter.updateOffMain"), "a whole-book write from the main thread")
    }
}
