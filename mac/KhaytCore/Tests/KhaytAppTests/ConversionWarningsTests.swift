import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Every warning the converter returns reaches the window, whichever of the
/// three ways the shop converted.
@MainActor
struct ConversionWarningsTests {

    /// Too hot for a U1, and more colours than it has heads: two warnings.
    static func twoWarnings(at url: URL) throws {
        let settings = """
            {"printer_model":"Bambu Lab X1 Carbon","nozzle_diameter":["0.4"],\
            "filament_colour":["#111111","#222222","#333333","#444444","#555555"],\
            "filament_type":["PLA","PLA","PLA","PLA","PLA"],\
            "nozzle_temperature":["320","220","220","220","220"]}
            """
        try ZipWrite.archive([
            .init("[Content_Types].xml", Data("<?xml version=\"1.0\"?><Types/>".utf8)),
            .init("3D/3dmodel.model", Data("""
                <model unit="millimeter"><resources><object id="1" type="model"><mesh><vertices>\
                <vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>\
                <triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources>\
                <build><item objectid="1"/></build></model>
                """.utf8)),
            .init("Metadata/project_settings.config", Data(settings.utf8)),
        ]).write(to: url)
    }

    /// What the engine returned, read here and not with the app's own reader.
    private func raw(_ report: JSONValue?) throws -> [String] {
        struct Report: Decodable { let warnings: [String] }
        return try JSONDecoder().decode(Report.self, from: try JSONEncoder().encode(try #require(report))).warnings
    }

    private let u1: [String: JSONValue] = ["targetId": .string("snapmaker-u1")]

    @Test("one file, then a second: every warning is kept, each naming its files")
    func oneAndSeveral() async throws {
        let dir = ConverterTests.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "in.3mf"), engine = try ConverterTests.engine()
        try Self.twoWarnings(at: source)
        let direct = try await Converter.convert(source, into: dir.appending(path: "x.3mf"), options: u1, engine: engine)
        let said = try raw(direct.report)
        #expect(said.count >= 2, "the file no longer makes the converter warn twice")

        let shop = Shop()
        try await shop.runConversion(source, into: dir.appending(path: "a.3mf"), options: u1, engine: engine)
        #expect(shop.convertWarnings == said.map { ConversionWarning(text: $0, files: ["a.3mf"]) })
        try await shop.runConversion(source, into: dir.appending(path: "b.3mf"), options: u1, engine: engine)
        #expect(shop.convertWarnings == said.map { ConversionWarning(text: $0, files: ["a.3mf", "b.3mf"]) })

        // Until it is closed: another gesture does not take them away.
        shop.clearLastOutcome()
        #expect(shop.convertWarnings.count == said.count)
        let text = ConversionWarningsBanner.said(shop.convertWarnings, shop.words)
        for w in said { #expect(text.contains(w)) }
        #expect(text.contains("a.3mf, b.3mf"))
    }

    @Test("split plates: every plate's warnings are kept, with the plate's file")
    func plates() async throws {
        let dir = ConverterTests.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "statue.3mf"), engine = try ConverterTests.engine()
        try SplitPlatesTests.sixColours(at: source, temperature: "320")
        let shop = Shop()
        let results = try await shop.runPlateSplit(source, into: dir, options: u1, bindMeshes: true, engine: engine)
        #expect(results.count == 2)
        for result in results {
            let file = try #require(result.url).lastPathComponent
            let said = try raw(result.report)
            #expect(!said.isEmpty, "\(file) no longer makes the converter warn")
            for text in said {
                #expect(shop.convertWarnings.contains { $0.text == text && $0.files.contains(file) }, "\(file): \(text)")
            }
        }
    }

    @Test("a warning that is not a sentence is shown, not dropped")
    func odd() {
        let report = JSONValue.object(["warnings": .array([.string("a"), .object(["code": .string("b")])])])
        #expect(Converter.warnings(report, words: Words()) == ["a", "{\"code\":\"b\"}"])
        #expect(Converter.warnings(nil, words: Words()).isEmpty)
    }

    @Test("a coded notice is said once, in the shop's language, before the English warnings")
    func notices() async throws {
        let words = Words()
        await words.load("de", engine: try ConverterTests.engine())
        func notice(_ code: String, _ text: String?) -> JSONValue {
            var o: [String: JSONValue] = ["code": .string(code), "vars": .object([:])]
            if let text { o["text"] = .string(text) }
            return .object(o)
        }
        let german = words.callIt("conv.unclear_filaments")
        #expect(german != "conv.unclear_filaments")
        let report = JSONValue.object([
            "warnings": .array([.string("older"), .string("same in English"), .string("new code")]),
            "notices": .array([notice("unclear_filaments", "same in English"), notice("no_such_code", "new code")])])
        #expect(Converter.warnings(report, words: words) == [german, "new code", "older"])
        // No text to match by: both are shown, neither is dropped.
        let unmatched = JSONValue.object(["warnings": .array([.string("e")]),
                                          "notices": .array([notice("unclear_filaments", nil)])])
        #expect(Converter.warnings(unmatched, words: words) == [german, "e"])
    }

    /// A PrusaSlicer project set up for an MK4S.
    static func prusaProject(at url: URL) throws {
        let config = """
            ; generated by PrusaSlicer 2.9.0
            ; printer_model = MK4S
            ; printer_settings_id = Original Prusa MK4S 0.4 nozzle
            ; printer_notes = PRINTER_MODEL_MK4S
            ; filament_colour = #FF8000
            ; nozzle_diameter = 0.4
            ; start_gcode = M862.3 P "MK4S"
            """
        try ZipWrite.archive([
            .init("[Content_Types].xml", Data("<?xml version=\"1.0\"?><Types/>".utf8)),
            .init("3D/3dmodel.model", Data("""
                <model unit="millimeter"><metadata name="Application">PrusaSlicer-2.9.0</metadata>\
                <resources><object id="1" type="model"><mesh><vertices>\
                <vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>\
                <triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources>\
                <build><item objectid="1"/></build></model>
                """.utf8)),
            .init("Metadata/Slic3r_PE.config", Data(config.utf8)),
            .init("Metadata/Slic3r_PE_model.config", Data("<config><object id=\"1\" instances_count=\"1\"></object></config>".utf8)),
        ]).write(to: url)
    }

    @Test("a project for another Prusa: the sheet says before what the window says after, and no old start code is written")
    func anotherPrusa() async throws {
        let dir = ConverterTests.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "in.3mf"), out = dir.appending(path: "out.3mf")
        try Self.prusaProject(at: source)
        let engine = try ConverterTests.engine()
        let shop = Shop()
        await shop.words.load("de", engine: engine)
        let core: [String: JSONValue] = ["targetId": .string("prusa-core-one")]

        let before = try await Converter.preview(source, target: core, bounds: nil, plans: false, engine: engine)
        let said = Converter.warnings(.object(["notices": .array(before.notices ?? [])]), words: shop.words)
        #expect(said.count >= 2, "nothing is said before converting")
        try await shop.runConversion(source, into: out, options: core, engine: engine)
        #expect(shop.convertWarnings.map(\.text) == said, "each once, in the same words as before converting")
        for text in said { #expect(!text.hasPrefix("conv.") && !text.contains("{t}") && !text.contains("PrusaSlicer before slicing")) }
        for entry in try Zip.entries(of: out) {
            #expect(!String(decoding: try Zip.data(of: entry, in: out), as: UTF8.self).contains("M862.3"), "\(entry.name)")
        }

        // Its own printer: nothing to say.
        let own = try await Converter.preview(source, target: ["targetId": .string("prusa-mk4s")], bounds: nil,
                                              plans: false, engine: engine)
        #expect(own.notices == [])
        #expect(try await engine.printerProfiles().first { $0.id == "prusa-mk4s" }?.flavour == "prusa",
                "the batch sheet's Prusa line depends on it")
    }

    /// The three ways to convert open a panel or write the library, so they are
    /// read here: each goes through the one that keeps the warnings, and nothing
    /// else in the app runs a conversion.
    @Test("one file, several files and split plates all go through the keeper")
    func everyPath() throws {
        let dir = (0..<3).reduce(URL(filePath: #filePath)) { u, _ in u.deletingLastPathComponent() }
            .appending(path: "Sources/KhaytApp")
        let names = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".swift") }
        #expect(names.contains("ConversionWarnings.swift"))
        for name in names where name != "ConversionWarnings.swift" {
            let code = try String(contentsOf: dir.appending(path: name), encoding: .utf8)
                .split(separator: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }.joined(separator: "\n")
            #expect(!code.contains("Converter.convert(") && !code.contains("Converter.convertPlates("),
                    "\(name) converts and drops the warnings")
        }
        for (file, fn, call) in [("Shop+Library.swift", "func convertModel(", "runConversion("),
                                 ("Shop+Library.swift", "func convertModelPlates(", "runPlateSplit("),
                                 ("Shop+PrintPrep.swift", "func convertBatch(", "runConversion(")] {
            let code = try String(contentsOf: dir.appending(path: file), encoding: .utf8)
            let start = try #require(code.range(of: fn))
            let rest = code[start.upperBound...]
            let body = rest.range(of: "\n    }\n").map { rest[..<$0.lowerBound] } ?? rest
            #expect(body.contains(call), "\(fn) does not keep the warnings")
        }
        let banners = try String(contentsOf: dir.appending(path: "Banners.swift"), encoding: .utf8)
        #expect(banners.contains("ConversionWarningsBanner(shop: shop)"))
    }

    @Test("the heading and the button are in the shop's language")
    func words() async throws {
        let engine = try ConverterTests.engine()
        let english = Words()
        await english.load("en", engine: engine)
        for lang in ["ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh"] {
            let words = Words()
            await words.load(lang, engine: engine)
            for key in ["mac.cv_check_first", "mac.cv_check_all"] {
                let said = words.callIt(key)
                #expect(said != key && said != english.callIt(key), "\(lang) \(key)")
            }
        }
    }
}
