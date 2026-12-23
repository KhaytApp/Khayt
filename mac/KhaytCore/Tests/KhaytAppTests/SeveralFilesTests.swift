import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A print of several files has no known weight, time or price on this Mac: not
/// from the first file's slice, not from its plate, not from its mesh.
/// `test/fixtures/several-files-vectors.json` is the desktop's own answer.
@MainActor
struct SeveralFilesTests {
    typealias Row = [String: JSONValue]
    static let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

    static func cases() throws -> [Row] {
        let data = try Data(contentsOf: repo.appending(path: "test/fixtures/several-files-vectors.json"))
        guard case .object(let all) = try JSONDecoder().decode(JSONValue.self, from: data),
              case .array(let rows)? = all["cases"] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { o } else { nil } }
    }
    static func number(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { n } else { nil } }
    static func object(_ v: JSONValue?) -> Row { if case .object(let o)? = v { o } else { [:] } }
    static func text(_ v: JSONValue?) -> String { if case .string(let s)? = v { s } else { "" } }
    static func positive(_ v: Double?) -> Double? { (v ?? 0) > 0 ? v : nil }

    /// The sample shop with this record in place of one of its models, and an
    /// estimate of its mesh on hand: the figure that must not be used.
    static func shop(_ rec: Row) async throws -> (Shop, LibraryFile) {
        let shop = Shop()
        await shop.load(.sample)
        let id = "PF-sample-dallah"
        let estimate = try #require(shop.estimates.values.first { $0.grams > 0 && $0.hours > 0 })
        shop.showEdit([id]) { r in
            var next = rec
            next["id"] = .string(id)
            r = next
        }
        shop.estimates[id] = estimate
        return (shop, try #require(shop.files.first { $0.id == id }))
    }

    @Test("the count, the part, the phone's row and the library's figures, as the desktop has them")
    func vectors() async throws {
        let engine = try KhaytEngine()
        let all = try Self.cases()
        #expect(all.count >= 13)
        for c in all {
            let name = Self.text(c["name"]), rec = Self.object(c["rec"])
            let files = Int(Self.number(c["files"]) ?? -1)
            #expect(SeveralFiles.count(.object(rec)) == files, "\(name)")

            let patch = try await engine.partFieldsFromFile(.object(rec))
            let part = Self.object(c["part"])
            #expect(patch.files == files, "\(name)")
            #expect(Self.number(patch.fields["printWeight"]) == Self.number(part["printWeight"]), "\(name)")
            #expect(Self.number(patch.fields["printTime"]) == Self.number(part["printTime"]), "\(name)")

            let file = try LibraryFile.read(JSONEncoder().encode(JSONValue.object(rec)), with: JSONDecoder())
            #expect(file.severalFiles == files, "\(name)")
            let facts = LibraryFacts.sliced(file), ranges = Self.object(c["ranges"])
            #expect(facts.minutes == Self.number(ranges["minutes"]), "\(name)")
            #expect(facts.grams == Self.number(ranges["grams"]), "\(name)")
            let phone = Self.object(c["phone"])
            #expect(Self.positive(file.parsed?.printTimeMins) == Self.number(phone["printTimeMins"]), "\(name)")
            #expect(Self.positive(file.parsed?.filamentGrams) == Self.number(phone["grams"]), "\(name)")
            if files > 0 { #expect(file.palette.allSatisfy { $0.grams == nil }, "\(name)") }
        }
    }

    @Test("a part, a plate, a job and a quote refuse it before any estimate, and say why")
    func refusedBeforeAnyEstimate() async throws {
        for c in try Self.cases() where (Self.number(c["files"]) ?? 0) > 0 {
            let name = Self.text(c["name"])
            let (shop, file) = try await Self.shop(Self.object(c["rec"]))
            let why = shop.severalFilesText(file.severalFiles)
            #expect(why.contains(String(file.severalFiles)), "the shared sentence: \(why)")
            for plate in [nil, 1, 2] as [Int?] {
                let made = try #require(await shop.modelPart(from: file, plate: plate))
                #expect(made.part["printWeight"] == nil, "\(name), plate \(plate ?? 0)")
                #expect(made.part["printTime"] == nil, "\(name), plate \(plate ?? 0)")
                #expect(made.part["plate"] == nil, "\(name)")
                #expect(made.estimated.isEmpty)
                #expect(made.files == file.severalFiles)
                #expect(made.note?.contains(why) == true, "\(name): \(made.note ?? "")")
                let calc = CalculatorModel()
                let said = await calc.fillFromModel(file, plate: plate, shop: shop)
                #expect(said == why, "\(name)")
            }
            #expect(shop.plates(of: file).isEmpty, "\(name)")
            let job = await shop.jobFromModels([file], asQuote: true)
            #expect(job == nil, "\(name)")
            #expect(shop.productProblem?.contains(why) == true, "\(name)")
        }
    }

    @Test("the phone gets no figure and no estimate for it; a plate that is not there is still not found")
    func phone() async throws {
        let c = try #require(try Self.cases().first { Self.text($0["name"]) == "several files, one with plates" })
        let (shop, file) = try await Self.shop(Self.object(c["rec"]))
        for plate in [nil, 2] as [Int?] {
            let (status, body) = await shop.phoneLibraryEstimate(file.id, plate: plate, qty: 1)
            #expect(status == 200)
            #expect(body == #"{"ok":false,"reason":"several-files","files":2}"#)
        }
        let missing = await shop.phoneLibraryEstimate(file.id, plate: 9, qty: 1)
        #expect(missing.0 == 404)

        let page = Self.object(await shop.phoneLibrary(q: file.title, folder: "", offset: 0, limit: 50))
        guard case .array(let items)? = page["items"] else { Issue.record("no items"); return }
        let item = try #require(items.map { Self.object($0) }.first { $0["id"] == .string(file.id) })
        #expect(item["files"] == .number(2))
        #expect(item["estimable"] == .bool(false))
        #expect(item["grams"] == .null)
        #expect(item["printTimeMins"] == .null)
        #expect(item["plates"] == nil)
    }

    @Test("a mesh of several files is never estimated, and one file still is")
    func neverEstimated() throws {
        func file(_ names: [String]) throws -> LibraryFile {
            let rows = names.map { #"{"filename":"\#($0)"}"# }.joined(separator: ",")
            let json = #"{"id":"a","name":"a","geometryKey":"12:1000:10x10x10","sourceFile":{"filename":"head.stl"},"files":[\#(rows)]}"#
            return try LibraryFile.read(Data(json.utf8), with: JSONDecoder())
        }
        #expect(ModelFigures.meshInputs([try file(["head.stl"])]).count == 1)
        #expect(ModelFigures.meshInputs([try file(["head.stl", "arm.stl"])]).isEmpty)
    }

    @Test("every record reaches the app through LibraryFile.read")
    func oneWayIn() throws {
        let dir = Self.repo.appending(path: "mac/KhaytCore/Sources/KhaytApp")
        for name in try FileManager.default.contentsOfDirectory(atPath: dir.path) where name.hasSuffix(".swift") {
            let source = try String(contentsOf: dir.appending(path: name), encoding: .utf8)
            let n = source.components(separatedBy: "decode(LibraryFile.self").count - 1
            #expect(n == (name == "LibraryFile.swift" ? 1 : 0), "\(name) reads a record without the several-files rule")
        }
    }
}
