import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A converted model keeps the original's photo and details
/// (`lib/conversion-carry.js`, `Shop+ConversionCarry.swift`). The rule's own
/// cases are in `test/conversion-carry.test.js`; these are the Mac's wiring.
extension LibraryEditPerfTests {

    static let photo = "data:image/jpeg;base64," + String(repeating: "QUJD", count: 16)

    static let originalRow: JSONValue = .object([
        "id": .string("PF-orig"), "name": .string("Falcon hood"), "contentHash": .string("h-orig"),
        "createdAt": .number(1_700_000_000_000),
        "userPhoto": .string(photo), "tags": .array([.string("Helmet"), .string("cosplay")]),
        "group": .string("Helmets"), "material": .string("PLA"), "favorite": .bool(true),
        "testedNotes": .string("0.2 mm, no supports"),
        "timesPrinted": .number(7), "lastPrinted": .string("2026-11-30"),
        "makerrun": .object(["slug": .string("falcon-hood"), "license": .string("CC-BY"), "creator": .string("someone")]),
    ])

    static func copyRow(_ id: String, tags: [String] = []) -> JSONValue {
        .object(["id": .string(id), "name": .string("Falcon hood \(id)"), "contentHash": .string("h-\(id)"),
                 "createdAt": .number(1_800_000_000_000), "tags": .array(tags.map(JSONValue.string))])
    }

    static func record(_ rows: [JSONValue], _ id: String) -> [String: JSONValue]? {
        for row in rows { if case .object(let o) = row, o["id"] == .string(id) { return o } }
        return nil
    }

    @Test("convert a model with a photo and tags: the new one shows both")
    @MainActor func conversionKeepsPhotoAndTags() async throws {
        let book: [String: JSONValue] = ["printFiles": .array([Self.originalRow, Self.copyRow("PF-new", tags: ["u1", "helmet"])])]
        try await withPerfBook(book) { shop, url in
            #expect(shop.files.first { $0.id == "PF-new" }?.userPhoto == nil)
            let carried = await shop.carryConversions([.init(originalId: "PF-orig", newId: "PF-new")], retargeted: false)
            #expect(carried)
            await shop.load(shop.source)
            let copy = try #require(shop.files.first { $0.id == "PF-new" })
            #expect(copy.userPhoto == Self.photo)
            // Without case: "Helmet" is the copy's "helmet" already.
            #expect(copy.tags == ["u1", "helmet", "cosplay"])
            #expect(copy.group == "Helmets" && copy.material == "PLA" && copy.favorite == true)
            #expect(copy.testedNotes == "0.2 mm, no supports")
            // The shop's photo is the picture the tile draws.
            if case .inlineData(let shown)? = shop.thumbnail(for: copy) { #expect(shown == Self.photo) }
            else { Issue.record("the tile does not draw the carried photo") }

            // On disk: the copy's own file details untouched, no history
            // carried, and fields the Mac does not decode (MakerRun) carried too.
            let rows = try diskRows(url)
            let o = try #require(Self.record(rows, "PF-new"))
            #expect(o["contentHash"] == .string("h-PF-new"))
            #expect(o["name"] == .string("Falcon hood PF-new"))
            #expect(o["timesPrinted"] == nil && o["lastPrinted"] == nil)
            #expect(o["makerrun"] == .object(["slug": .string("falcon-hood"), "license": .string("CC-BY"),
                                              "creator": .string("someone")]))
            // The original is not touched.
            if case .object(let want) = Self.originalRow {
                let orig = try #require(Self.record(rows, "PF-orig"))
                for (k, v) in want { #expect(orig[k] == v, Comment(rawValue: k)) }
            }
            // A second carry finds nothing left to fill; a model onto itself is refused.
            #expect(await shop.carryConversions([.init(originalId: "PF-orig", newId: "PF-new")], retargeted: false) == false)
            #expect(await shop.carryConversions([.init(originalId: "PF-orig", newId: "PF-orig")], retargeted: false) == false)
        }
    }

    /// By plate: two outputs from one source, both filled in one run; then
    /// the original superseded by one of them — carry first, then supersede,
    /// as `convertModel` orders them. Retargeted, so no tested notes.
    @Test("by plate: two outputs from one source both carry, then the supersede")
    @MainActor func platesCarryThenSupersede() async throws {
        let book: [String: JSONValue] = ["printFiles": .array([Self.originalRow, Self.copyRow("PF-a"), Self.copyRow("PF-b")])]
        try await withPerfBook(book) { shop, url in
            let original = try #require(shop.files.first { $0.id == "PF-orig" })
            let carried = await shop.carryConversions([.init(originalId: "PF-orig", newId: "PF-a"),
                                                       .init(originalId: "PF-orig", newId: "PF-b")], retargeted: true)
            #expect(carried)
            await shop.supersede(original, with: "PF-a")
            let rows = try diskRows(url)
            for id in ["PF-a", "PF-b"] {
                let o = try #require(Self.record(rows, id))
                #expect(o["userPhoto"] == .string(Self.photo), Comment(rawValue: id))
                #expect(o["tags"] == .array([.string("Helmet"), .string("cosplay")]), Comment(rawValue: id))
                #expect(o["testedNotes"] == nil, "retargeted: the old slice's notes stayed behind (\(id))")
                #expect(o["archivedAt"] == nil && o["supersededBy"] == nil, Comment(rawValue: id))
            }
            let orig = try #require(Self.record(rows, "PF-orig"))
            #expect(orig["supersededBy"] == .string("PF-a"))
            if case .string(let at)? = orig["archivedAt"] { #expect(!at.isEmpty) } else { Issue.record("not archived") }
            // Still the shop's own photo on the original: the carry copies, never moves.
            #expect(orig["userPhoto"] == .string(Self.photo))
        }
    }
}

/// Every conversion that lands in the library carries — one model, by plate,
/// and a batch — and a single model carries BEFORE it can be superseded.
@Suite("Conversions carry the original's details")
struct ConversionCarryWiringTests {
    @Test("each conversion import carries, and the carry comes before the supersede")
    func everyImportCarries() throws {
        let dir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        var found: Set<String> = []
        defer { #expect(found.count == 3, "a conversion function was not found: \(found.sorted())") }
        for name in ["Shop+Library.swift", "Shop+PrintPrep.swift"] {
            let text = try String(contentsOf: dir.appending(path: name), encoding: .utf8)
            for fn in ["func convertModel(", "func convertModelPlates(", "func convertBatch("] {
                guard let start = text.range(of: fn) else { continue }
                found.insert(fn)
                let rest = text[start.upperBound...]
                let end = rest.range(of: "\n    func ")?.lowerBound ?? rest.endIndex
                let body = String(rest[..<end])
                guard body.contains("LibraryImport.add(") else { continue }
                #expect(body.contains("carryConversions("), "\(name) \(fn) imports without carrying")
                if let carry = body.range(of: "carryConversions("), let supersede = body.range(of: "await supersede(") {
                    #expect(carry.lowerBound < supersede.lowerBound, "\(fn) supersedes before it carries")
                }
            }
        }
    }
}
