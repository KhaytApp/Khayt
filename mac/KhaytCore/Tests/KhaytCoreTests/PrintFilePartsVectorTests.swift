import Foundation
import Testing
@testable import KhaytCore

/// `PrintFileParts` against `test/fixtures/print-file-parts-vectors.json`:
/// every one of `lib/print-file-parts.js`'s seven functions, and the library
/// inspector's summary as the engine computed it, case by case.
struct PrintFilePartsVectorTests {

    struct Moved: Decodable, Equatable { let files: [JSONValue]; let sourceFile: JSONValue }
    struct Case: Decodable {
        let name: String
        let rec: JSONValue
        let add: [JSONValue]
        let remove: String
        let primary: String
        let partsOf: [JSONValue]
        let primaryOf: JSONValue?
        let isMultiPart: Bool
        let totalSize: Double?   // JSON null for Infinity
        let addParts: Moved
        let removePart: Moved
        let makePrimary: Moved
        let summary: PrintFileParts.Summary
    }
    struct Vectors: Decodable { let cases: [Case] }

    static func vectors() throws -> [Case] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/print-file-parts-vectors.json")
        return try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: url)).cases
    }

    @Test("every shared case: the seven functions and the inspector's summary agree with the lib")
    func agree() throws {
        let cases = try Self.vectors()
        #expect(cases.count >= 13)
        for c in cases {
            #expect(PrintFileParts.partsOf(c.rec) == c.partsOf, "\(c.name): partsOf")
            #expect(PrintFileParts.primaryOf(c.rec) == (c.primaryOf == .null ? nil : c.primaryOf), "\(c.name): primaryOf")
            #expect(PrintFileParts.isMultiPart(c.rec) == c.isMultiPart, "\(c.name): isMultiPart")
            let total = PrintFileParts.totalSize(c.rec)
            #expect((total.isFinite ? total : nil) == c.totalSize, "\(c.name): totalSize")
            let a = PrintFileParts.addParts(c.rec, c.add)
            #expect(Moved(files: a.files, sourceFile: a.sourceFile) == c.addParts, "\(c.name): addParts")
            let r = PrintFileParts.removePart(c.rec, c.remove)
            #expect(Moved(files: r.files, sourceFile: r.sourceFile) == c.removePart, "\(c.name): removePart")
            let m = PrintFileParts.makePrimary(c.rec, c.primary)
            #expect(Moved(files: m.files, sourceFile: m.sourceFile) == c.makePrimary, "\(c.name): makePrimary")
            #expect(PrintFileParts.summary(c.rec) == c.summary, "\(c.name): summary")
        }
    }
}
