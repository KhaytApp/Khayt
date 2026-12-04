import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A converted model keeps the original's photo and details
/// (`lib/conversion-carry.js`, `Shop+ConversionCarry.swift`). The rule's own
/// cases are in `test/conversion-carry.test.js`; these are the Mac's wiring.
extension LibraryEditPerfTests {

    static let photo = "data:image/jpeg;base64," + String(repeating: "QUJD", count: 16)

    static func carryBook() -> [String: JSONValue] {
        let original: JSONValue = .object([
            "id": .string("PF-orig"), "name": .string("Falcon hood"), "contentHash": .string("h-orig"),
            "createdAt": .number(1_700_000_000_000),
            "userPhoto": .string(photo), "tags": .array([.string("helmet"), .string("cosplay")]),
            "group": .string("Helmets"), "material": .string("PLA"), "favorite": .bool(true),
            "timesPrinted": .number(7), "lastPrinted": .string("2026-11-30"),
            "makerrun": .object(["slug": .string("falcon-hood"), "license": .string("CC-BY"), "creator": .string("someone")]),
        ])
        let converted: JSONValue = .object([
            "id": .string("PF-new"), "name": .string("Falcon hood → U1"), "contentHash": .string("h-new"),
            "createdAt": .number(1_800_000_000_000), "tags": .array([.string("u1")]),
        ])
        return ["printFiles": .array([original, converted])]
    }

    @Test("convert a model with a photo and tags: the new one shows both")
    @MainActor func conversionKeepsPhotoAndTags() async throws {
        try await withPerfBook(Self.carryBook()) { shop, url in
            let original = try #require(shop.files.first { $0.id == "PF-orig" })
            #expect(shop.files.first { $0.id == "PF-new" }?.userPhoto == nil)
            let carried = await shop.carryConversion(from: original, to: "PF-new")
            #expect(carried)
            await shop.load(shop.source)
            let copy = try #require(shop.files.first { $0.id == "PF-new" })
            #expect(copy.userPhoto == Self.photo)
            #expect(copy.tags == ["u1", "helmet", "cosplay"])
            #expect(copy.group == "Helmets" && copy.material == "PLA" && copy.favorite == true)
            // The shop's photo is the picture the tile draws.
            if case .inlineData(let shown)? = shop.thumbnail(for: copy) { #expect(shown == Self.photo) }
            else { Issue.record("the tile does not draw the carried photo") }

            // On disk: the copy's own file details untouched, no history carried,
            // and fields the Mac does not decode (MakerRun) carried too.
            let rows = try diskRows(url)
            let row = try #require(rows.first { if case .object(let o) = $0 { return o["id"] == .string("PF-new") }; return false })
            guard case .object(let o) = row else { Issue.record("not a record"); return }
            #expect(o["contentHash"] == .string("h-new"))
            #expect(o["name"] == .string("Falcon hood → U1"))
            #expect(o["timesPrinted"] == nil && o["lastPrinted"] == nil)
            #expect(o["makerrun"] == .object(["slug": .string("falcon-hood"), "license": .string("CC-BY"),
                                              "creator": .string("someone")]))
            // The original is not touched.
            let orig = try #require(rows.first { if case .object(let o) = $0 { return o["id"] == .string("PF-orig") }; return false })
            #expect(orig == Self.carryBook()["printFiles"].flatMap { if case .array(let a) = $0 { return a.first }; return nil })

            // A second carry finds nothing left to fill.
            #expect(await shop.carryConversion(from: original, to: "PF-new") == false)
            // And a model is never carried onto itself.
            #expect(await shop.carryConversion(from: original, to: "PF-orig") == false)
        }
    }
}

/// Every conversion that lands in the library carries: one model, by plate,
/// and a batch. A fourth import site added later must carry too.
@Suite("Conversions carry the original's details")
struct ConversionCarryWiringTests {
    @Test("each conversion import calls carryConversion")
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
                let body = rest[..<end]
                if body.contains("LibraryImport.add(") {
                    #expect(body.contains("carryConversion(from:"), "\(name) \(fn) imports without carrying")
                }
            }
        }
    }
}
