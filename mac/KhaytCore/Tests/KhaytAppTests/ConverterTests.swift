import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Converting a 3MF without Electron.
///
/// The decisions are `lib/mf-convert.js` and are tested where they live. What
/// is tested here is the two ends this app supplies — that it reads a container,
/// hands the rule only what a rule needs, and writes back a file whose geometry
/// is the geometry it was given.
/// SERIALIZED because `refusesAMeshTooBig` lowers `Converter.paintInlineLimit`
/// and puts it back. That is one shared static for the whole process, so a
/// neighbour converting a real file beside it would see the lowered limit and
/// fail for a reason that has nothing to do with it — which is what
/// `SharedStateIsSerializedTests` exists to prevent, and it caught this.
@Suite(.serialized)
@MainActor
struct ConverterTests {

    /// A conversion has to END somewhere the shop can find it.
    ///
    /// It used to end at a file in a folder. The shop then had to go and import
    /// the thing it had just made — in the one app whose whole job is knowing
    /// what models it has — so the converted file was the only model in the
    /// building Khayt did not know about.
    ///
    /// Read as source because the conversion opens an NSSavePanel, which a test
    /// cannot answer. What is checked is the three things that would each have
    /// left the feature half-done: that the import is called at all, that it
    /// does not take the file away from the folder the shop just chose, and
    /// that a failed import does not report itself as a failed conversion.
    @Test("a converted file is put into the library, not only into a folder")
    func conversionReachesTheLibrary() {
        let shop = MenuCoverageTests.source("Shop.swift")
        #expect(!shop.isEmpty, "Shop.swift moved")

        #expect(shop.contains("LibraryImport.add(destination, shop: self, keepOriginal: true)"),
                "a conversion still ends at a file nothing in the app knows about")
        #expect(shop.contains("mac.converted_into_library"),
                "the shop is not told the library has it")
        // The save panel put the file where the shop asked. An import that moves
        // it would take it away again.
        #expect(!shop.contains("LibraryImport.add(destination, shop: self)"),
                "the import would MOVE the converted file out of the folder the shop chose")
    }

    /// Replacing the original PUTS IT ASIDE. It does not delete it.
    ///
    /// A job printed six months ago was printed from the original's bytes.
    /// Deleting them so the converted file could take the record's place would
    /// make that job appear to have been printed from a file it never saw, and
    /// a book that misreports its own history is worse than a library with one
    /// extra thing in it.
    @Test("replacing the original archives it rather than deleting it")
    func replacingArchives() {
        let shop = MenuCoverageTests.source("Shop.swift")
        #expect(shop.contains("func supersede("), "there is no way to put a model aside")
        #expect(shop.contains("record[\"archivedAt\"] = .string(now)"))
        #expect(shop.contains("record[\"supersededBy\"] = .string(replacement)"),
                "a put-aside model does not say what replaced it")
        // Nothing removes the record or the file.
        #expect(!shop.contains("removeItem(at: source)"),
                "replacing an original must not delete anything")
        // And it can be undone.
        #expect(shop.contains("func unarchive("), "a one-way door")
    }

    @Test("a model is only put aside once its replacement is really in the library")
    func asideOnlyAfterTheReplacementLands() {
        let shop = MenuCoverageTests.source("Shop.swift")
        #expect(shop.contains("if replaceOriginal, landed,"),
                "the original could be put aside for a file the library does not have")
    }

    @Test("a put-aside model leaves the library list but not the book")
    func archivedIsHiddenNotGone() {
        let shop = MenuCoverageTests.source("Shop.swift")
        // One matcher now (`Shop.libraryMatcher`): off the Archived view a
        // put-aside model fails it; in that view only those pass.
        // Since the one-pass recount (#2206) the axes are `libraryAxisMisses`,
        // and the matcher skips an axis by masking its bit.
        #expect(shop.contains("if f.isArchived != q.archived { missed |= LibraryAxis.archived.bit }"),
                "the library still offers a model that has been replaced")
        // `files` itself keeps them: the import dedupe, the product links and
        // the job records all read it, and a model vanishing from there would
        // let the same bytes be imported again as a new model.
        #expect(shop.contains("private(set) var files: [LibraryFile] = []"))
        #expect(shop.contains("var archivedCount: Int"),
                "nothing can tell the shop where a model went")
    }

    @Test("the choice is made before the work, not after")
    func askedInTheSavePanel() {
        let shop = MenuCoverageTests.source("Shop.swift")
        #expect(shop.contains("panel.accessoryView = holder"),
                "the question is asked somewhere other than the panel that asks where it goes")
        #expect(shop.contains("replace.state = .off"),
                "replacing must not be the default; keeping both is what loses nothing")
    }

    @Test("a failed import is not reported as a failed conversion")
    func aFailedImportIsItsOwnSentence() {
        let shop = MenuCoverageTests.source("Shop.swift")
        // The note is chosen by whether the import landed, so a conversion that
        // saved and failed to import cannot claim the library has it.
        #expect(shop.contains("words.callIt(landed ? \"mac.converted_into_library\" : \"mac.converted\""),
                "a conversion that saved but did not import says the wrong thing")
    }

    static let model = "<?xml version=\"1.0\"?><model unit=\"millimeter\">"
        + "<resources><object id=\"1\"/></resources></model>"

    static func temp() -> URL {
        let dir = URL(fileURLWithPath: NSTemporaryDirectory())
            .appending(path: "khayt-conv-\(UUID().uuidString)")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    /// A 3MF with a Prusa config, which is what a retarget rewrites.
    static func threeMF(at url: URL, meshPadding: Int = 0) throws {
        let settings = """
            {"printer_model":"Original Prusa MK4","printer_settings_id":"MK4",\
            "filament_colour":["#FF0000","#00FF00"]}
            """
        // Padding makes the mesh big enough to be passed by name rather than by
        // content, which is the path a real model takes.
        let mesh = model + String(repeating: " ", count: meshPadding)
        try ZipWrite.archive([
            .init("[Content_Types].xml", Data("<Types/>".utf8)),
            .init("_rels/.rels", Data("<Relationships/>".utf8)),
            .init("3D/3dmodel.model", Data(mesh.utf8)),
            .init("Metadata/project_settings.config", Data(settings.utf8)),
        ]).write(to: url)
    }

    /// A Bambu-family 3MF whose triangles carry paint codes, which is what a
    /// colour plan is for.
    static func paintedMF(at url: URL) throws {
        let settings = """
            {"printer_model":"X1C","nozzle_diameter":["0.4"],\
            "filament_colour":["#FF0000","#00FF00","#0000FF","#FFFF00","#FF00FF","#00FFFF"],\
            "filament_type":["PLA","PLA","PLA","PLA","PLA","PLA"]}
            """
        var triangles = ""
        for i in 0..<60 {
            triangles += "<triangle v1=\"\(i)\" v2=\"\(i + 1)\" v3=\"\(i + 2)\" "
                + "paint_color=\"\(String(i % 6 + 1, radix: 16))\"/>"
        }
        var vertices = ""
        for i in 0..<64 { vertices += "<vertex x=\"\(i)\" y=\"\(i * 2)\" z=\"0\"/>" }
        let mesh = "<?xml version=\"1.0\"?><model unit=\"millimeter\"><resources>"
            + "<object id=\"1\" type=\"model\"><mesh><vertices>\(vertices)</vertices>"
            + "<triangles>\(triangles)</triangles></mesh></object></resources>"
            + "<build><item objectid=\"1\" transform=\"1 0 0 0 1 0 0 0 1 128 128 0\"/></build></model>"
        try ZipWrite.archive([
            .init("[Content_Types].xml", Data("<Types/>".utf8)),
            .init("3D/3dmodel.model", Data(mesh.utf8)),
            .init("Metadata/project_settings.config", Data(settings.utf8)),
        ]).write(to: url)
    }

    static func engine() throws -> KhaytEngine { try KhaytEngine() }

    @Test("a refusal with a code is said in the shop's language", arguments: ["unclear_filaments", "two_nozzles"])
    @MainActor func refusals(code: String) async throws {
        let failure = Converter.Failure(code: code, error: "English")
        #expect(failure == (code == "two_nozzles" ? .twoNozzles("English") : .unclearFilaments("English")))
        #expect(Converter.Failure(code: nil, error: "why") == .refused("why"))
        #expect(Converter.Failure(code: "not-3mf", error: "why") == .refused("why"))
        // Said in all nine languages, and nowhere as the key or as the English that a
        // missing word falls back to.
        let engine = try Self.engine()
        var said: [String: String] = [:]
        for language in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh"] {
            let words = Words()
            await words.load(language, engine: engine)
            said[language] = failure.said(words)
        }
        for (language, sentence) in said {
            #expect(!sentence.isEmpty && sentence != "conv." + code, Comment(rawValue: language))
            #expect(language == "en" || sentence != said["en"], Comment(rawValue: language))
        }
    }

    /// `held` in test/fixtures/foreign-gcode-vectors.json: a Bambu with two nozzles is refused
    /// from any other model, when the printer is picked and again when it is converted.
    @Test("a printer Khayt can't convert to is refused when it is picked, and no file is made")
    func twoNozzles() async throws {
        let dir = Self.temp()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let repo = (0..<5).reduce(URL(filePath: #filePath)) { u, _ in u.deletingLastPathComponent() }
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: repo.appending(path: "test/fixtures/foreign-gcode-vectors.json"))),
              case .array(let rows)? = root["held"] else { Issue.record("no cases"); return }
        #expect(rows.count >= 25)
        let engine = try Self.engine()
        for (n, row) in rows.enumerated() {
            guard case .object(let o) = row, case .string(let name)? = o["name"], case .string(let from)? = o["from"], case .object(let to)? = o["target"] else { Issue.record("\(row)"); continue }
            var refused: String?
            if case .string(let c)? = o["code"] { refused = c }
            let source = dir.appending(path: "in\(n).3mf"), out = dir.appending(path: "out\(n).3mf")
            try ZipWrite.archive([
                .init("[Content_Types].xml", Data("<Types/>".utf8)),
                .init("3D/3dmodel.model", Data("<model><metadata name=\"Application\">BambuStudio-02.03.00.70</metadata><resources><object id=\"1\"><mesh><vertices><vertex x=\"0\" y=\"0\" z=\"0\"/><vertex x=\"9\" y=\"0\" z=\"0\"/><vertex x=\"0\" y=\"9\" z=\"0\"/></vertices><triangles><triangle v1=\"0\" v2=\"1\" v3=\"2\"/></triangles></mesh></object></resources><build><item objectid=\"1\"/></build></model>".utf8)),
                .init("Metadata/project_settings.config", try JSONEncoder().encode(JSONValue.object([
                    "printer_model": .string(from), "filament_colour": .array([.string("#000000"), .string("#FFFFFF")]), "filament_type": .array([.string("PLA"), .string("PLA")])]))),
            ]).write(to: source)
            let target: [String: JSONValue] = o["custom"] == .bool(true) ? ["targetProfile": .object(to)] : ["targetId": to["id"] ?? .null]
            let preview = try await Converter.preview(source, target: target, bounds: nil, plans: false, engine: engine)
            #expect(preview.ok == (refused == nil) && preview.code == refused, "\(name)")
            do {
                _ = try await Converter.convert(source, into: out, options: target, engine: engine)
                #expect(refused == nil, "\(name)")
            } catch Converter.Failure.twoNozzles { #expect(refused == "two_nozzles", "\(name)") }
            #expect(FileManager.default.fileExists(atPath: out.path) == (refused == nil), "\(name)")
        }
    }

    /// The settings of one case of the converter's own vectors, in a file.
    static func layoutCase(at url: URL, where wanted: ([String: JSONValue]) -> Bool) throws {
        let repo = (0..<5).reduce(URL(filePath: #filePath)) { u, _ in u.deletingLastPathComponent() }
        let data = try Data(contentsOf: repo.appending(path: "test/fixtures/filament-layout-vectors.json"))
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: data),
              case .array(let cases)? = root["cases"] else { throw Converter.Failure.notOurs }
        let rows = cases.compactMap { row -> [String: JSONValue]? in if case .object(let o) = row { return o }; return nil }
        guard case .object(var config)? = rows.first(where: wanted)?["config"] else { throw Converter.Failure.notOurs }
        config["printer_model"] = .string("Bambu Lab X1 Carbon")
        try ZipWrite.archive([
            .init("[Content_Types].xml", Data("<?xml version=\"1.0\"?><Types/>".utf8)),
            .init("3D/3dmodel.model", Data("""
                <model unit="millimeter"><resources><object id="1" type="model"><mesh><vertices>\
                <vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>\
                <triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources>\
                <build><item objectid="1"/></build></model>
                """.utf8)),
            .init("Metadata/project_settings.config", try JSONEncoder().encode(JSONValue.object(config))),
        ]).write(to: url)
    }

    @Test("each filament keeps its own temperature and flow limit when Bambu Studio wrote two of each")
    func ownTemperatures() async throws {
        let dir = Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "in.3mf"), out = dir.appending(path: "out.3mf")
        try Self.layoutCase(at: source) { $0["name"] == .string("PLA, PETG, TPU, PLA from Bambu Studio 2.x: each keeps its own standard value") }
        _ = try await Converter.convert(source, into: out, options: ["targetId": .string("snapmaker-u1")], engine: try Self.engine())
        let entry = try #require(try Zip.entries(of: out).first { $0.name == "Metadata/project_settings.config" })
        let config = try JSONDecoder().decode([String: JSONValue].self, from: try Zip.data(of: entry, in: out))
        func row(_ values: [String]) -> JSONValue { .array(values.map(JSONValue.string)) }
        #expect(config["nozzle_temperature"] == row(["220", "245", "230", "215"]))
        #expect(config["filament_max_volumetric_speed"] == row(["21", "16", "3.6", "12"]))
    }

    @Test("a file that does not say whose its temperatures are is not converted, and nothing is written")
    func unclearWritesNothing() async throws {
        let dir = Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "in.3mf"), out = dir.appending(path: "out.3mf")
        try Self.layoutCase(at: source) { $0["unclear"] == .bool(true) }
        let engine = try Self.engine()
        do {
            _ = try await Converter.convert(source, into: out, options: ["targetId": .string("snapmaker-u1")], engine: engine)
            Issue.record("converted")
        } catch Converter.Failure.unclearFilaments {
        } catch { Issue.record(error) }
        #expect(!FileManager.default.fileExists(atPath: out.path))
    }

    @Test("a 3MF converts, and comes back a readable 3MF")
    func roundTrip() async throws {
        let dir = Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "in.3mf")
        let out = dir.appending(path: "out.3mf")
        try Self.threeMF(at: source)

        let result = try await Converter.convert(
            source, into: out,
            options: ["targetId": .string("snapmaker-u1")], engine: try Self.engine())
        #expect(FileManager.default.fileExists(atPath: result.url.path))

        let entries = try Zip.entries(of: out)
        #expect(entries.contains { $0.name == "3D/3dmodel.model" })
        #expect(entries.contains { $0.name == "[Content_Types].xml" })
    }

    /// THE GUARANTEE. A conversion rewrites metadata and nothing else; the mesh
    /// that comes out is the mesh that went in, to the byte. A converted file
    /// that prints something other than the model chosen is the one failure
    /// this whole design is arranged around.
    @Test("the geometry is byte-identical, and never crosses into the engine")
    func geometryUntouched() async throws {
        let dir = Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "in.3mf")
        let out = dir.appending(path: "out.3mf")
        // Bigger than the inline limit, so it is passed by name — the path a
        // real mesh takes, and the one where a mistake would lose it.
        try Self.threeMF(at: source, meshPadding: Converter.inlineLimit + 1024)

        _ = try await Converter.convert(source, into: out,
                                        options: ["targetId": .string("snapmaker-u1")],
                                        engine: try Self.engine())

        // EVERY member that is not a config, not just the one named
        // `3D/3dmodel.model`. On a real file that one is the CONTAINER — 1,544
        // bytes of a six-megabyte model — and it references the actual meshes
        // beside it, so checking it alone checks almost nothing. Run against
        // the shop's own Forest Dragon this walks twelve members and 44 MB.
        let written = try Zip.entries(of: out)
        var checked = 0
        for entry in try Zip.entries(of: source)
        where !entry.name.lowercased().hasSuffix(".config") {
            let after = try #require(written.first { $0.name == entry.name },
                                     "\(entry.name) is missing from the converted file")
            let a = try Zip.data(of: entry, in: source, limit: .max)
            let b = try Zip.data(of: after, in: out, limit: .max)
            #expect(a == b, "\(entry.name) changed: \(a.count) bytes in, \(b.count) out")
            checked += 1
        }
        #expect(checked >= 3, "only \(checked) member(s) were compared")
    }

    /// The config IS rewritten, or nothing was converted and the test above
    /// would pass on a file that was merely copied.
    @Test("the config is rewritten for the target")
    func configRewritten() async throws {
        let dir = Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "in.3mf")
        let out = dir.appending(path: "out.3mf")
        try Self.threeMF(at: source)

        _ = try await Converter.convert(source, into: out,
                                        options: ["targetId": .string("snapmaker-u1")],
                                        engine: try Self.engine())
        let entry = try #require(try Zip.entries(of: out)
            .first { $0.name == "Metadata/project_settings.config" })
        let text = String(decoding: try Zip.data(of: entry, in: out), as: UTF8.self)
        #expect(!text.contains("Original Prusa MK4"), "the source printer survived the retarget")
    }

    @Test("nothing of the old printer's that could run stays in a converted file: its sliced plate, its preset, G-code typed in at a height")
    func oldPrinterLeavesNothing() async throws {
        let dir = Self.temp()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "in.3mf"), out = dir.appending(path: "out.3mf")
        let old = "M1002 gcode_claim_action : 1"
        func text(_ s: String) -> Data { Data(s.utf8) }
        try ZipWrite.archive([
            .init("[Content_Types].xml", text("<Types/>")), .init("3D/3dmodel.model", text("<model><resources/><build/></model>")),
            .init("Metadata/project_settings.config", text(##"{"printer_model":"Bambu Lab A1","printer_settings_id":"Bambu Lab A1 0.4 nozzle","filament_colour":["#FF0000"],"filament_type":["PLA"],"machine_start_gcode":"\##(old)"}"##)),
            .init("Metadata/machine_settings_1.config", text(#"{"machine_start_gcode":"\#(old)"}"#)),
            .init("Metadata/filament_settings_1.config", text(#"{"inherits":"Bambu PLA Basic @BBL A1","filament_start_gcode":["\#(old)"]}"#)),
            .init("Metadata/custom_gcode_per_layer.xml", text(#"<custom_gcodes_per_layer><plate><layer top_z="5" type="4" extra="\#(old)" gcode="\#(old)"/><layer top_z="7" type="0" gcode="tool_change"/></plate></custom_gcodes_per_layer>"#)),
            .init("Metadata/slice_info.config", text(#"<config><plate><metadata key="printer_model_id" value="N2S"/><metadata key="prediction" value="4000"/></plate></config>"#)),
            .init("Metadata/plate_1.gcode", text(old)), .init("Metadata/plate_1.gcode.md5", text("0")),
        ]).write(to: source)
        _ = try await Converter.convert(source, into: out, options: ["targetId": .string("snapmaker-u1")], engine: try Self.engine())
        let entries = try Zip.entries(of: out)
        #expect(!entries.contains { $0.name.contains("plate_1.gcode") || $0.name.contains("machine_settings_1") })
        for entry in entries {
            let said = String(decoding: try Zip.data(of: entry, in: out), as: UTF8.self)
            #expect(!said.contains("gcode_claim_action") && !said.contains("N2S") && !said.contains("prediction"), "\(entry.name)")
        }
        let layers = try #require(entries.first { $0.name == "Metadata/custom_gcode_per_layer.xml" })
        #expect(String(decoding: try Zip.data(of: layers, in: out), as: UTF8.self).contains("tool_change"), "a colour change stays")
        let facts = await ForeignPrinter.facts(out)
        #expect(facts.sliced == false && facts.carries == nil)
    }

    /// A colour plan rewrites the paint codec inside the mesh, so for those
    /// two options the `.model` members come in with their bytes. This used to
    /// be refused outright and the shop sent to the other app.
    @Test("a colour plan runs here now, on a mesh small enough to bring in")
    func runsPaintPlans() async throws {
        let dir = Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "in.3mf")
        try Self.threeMF(at: source)

        for option in ["fullSpectrum", "bandSwap"] {
            let out = dir.appending(path: "out-\(option).3mf")
            _ = try await Converter.convert(
                source, into: out,
                options: ["targetId": .string("snapmaker-u1"), option: .bool(true)],
                engine: try Self.engine())
            #expect(FileManager.default.fileExists(atPath: out.path),
                    "\(option) produced no file")
        }
    }

    /// AND IT IS STILL REFUSED WHEN IT HAS TO BE — by size, with the size said.
    ///
    /// "Too large" on its own is a wall. A shop told which member and how big
    /// it is can see that a plain retarget of the same file still works, which
    /// is true and is the next thing it would want.
    @Test("a mesh past the colour-plan limit is refused by name and by size")
    func refusesAMeshTooBig() async throws {
        let dir = Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "huge.3mf")
        // Lowered rather than met: proving the gate does not require writing a
        // quarter of a gigabyte to disk on every run.
        let real = Converter.paintInlineLimit
        Converter.paintInlineLimit = 64 << 10
        defer { Converter.paintInlineLimit = real }
        try Self.threeMF(at: source, meshPadding: 128 << 10)

        await #expect(throws: Converter.Failure.self) {
            _ = try await Converter.convert(
                source, into: dir.appending(path: "out.3mf"),
                options: ["targetId": .string("snapmaker-u1"), "fullSpectrum": .bool(true)],
                engine: try Self.engine())
        }
        // The same file, without a colour plan, still converts — which is what
        // the refusal tells the shop to do.
        let plain = dir.appending(path: "plain.3mf")
        _ = try await Converter.convert(source, into: plain,
                                        options: ["targetId": .string("snapmaker-u1")],
                                        engine: try Self.engine())
        #expect(FileManager.default.fileExists(atPath: plain.path),
                "the advice in the refusal does not work")
    }

    /// Each member under `Zip`'s one-gigabyte cap, the sum not: a file of a
    /// dozen such members asked the rebuild to hold all of them at once.
    @Test("a 3MF whose members together are past the rebuild limit is refused before it is read")
    func refusesTooMuchInTotal() async throws {
        let dir = Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "many.3mf")
        let out = dir.appending(path: "out.3mf")
        let real = Converter.rebuildLimit
        Converter.rebuildLimit = 256 << 10
        defer { Converter.rebuildLimit = real }
        // Four 100 KB members: each one is fine, all four are not.
        var members: [ZipWrite.Member] = [
            .init("[Content_Types].xml", Data("<Types/>".utf8)),
            .init("3D/3dmodel.model", Data(Self.model.utf8)),
        ]
        for i in 0..<4 {
            members.append(.init("Metadata/extra\(i).bin", Data(repeating: 0x20, count: 100 << 10)))
        }
        try ZipWrite.archive(members).write(to: source)

        await #expect {
            _ = try await Converter.convert(source, into: out,
                                            options: ["targetId": .string("snapmaker-u1")],
                                            engine: try Self.engine())
        } throws: { error in
            guard case Converter.Failure.tooBig(let bytes)? = error as? Converter.Failure else { return false }
            return bytes > Converter.rebuildLimit
        }
        #expect(!FileManager.default.fileExists(atPath: out.path), "a refused conversion wrote a file")

        // The same file under the real limit converts.
        Converter.rebuildLimit = real
        _ = try await Converter.convert(source, into: out,
                                        options: ["targetId": .string("snapmaker-u1")],
                                        engine: try Self.engine())
        #expect(FileManager.default.fileExists(atPath: out.path))
    }

    /// A COLOUR PLAN REWRITES THE PAINT AND NOTHING ELSE.
    ///
    /// This is the guarantee that replaces "the mesh never crosses". It has
    /// to: a colour plan exists to change `paint_color`, so the old promise —
    /// the model comes out byte-identical — cannot hold for these two
    /// options. What must still hold is that EVERYTHING ELSE in the mesh is
    /// untouched: the same vertices, the same triangles, in the same order.
    ///
    /// Proven by taking the paint attributes out of both sides and requiring
    /// what is left to match exactly. A conversion that dropped a triangle,
    /// reordered the vertices or rewrote a coordinate fails here even though
    /// the file would still open.
    @Test("a colour plan changes the paint and leaves the geometry alone")
    func paintOnlyTouchesPaint() async throws {
        let dir = Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "painted.3mf")
        let out = dir.appending(path: "out.3mf")
        try Self.paintedMF(at: source)

        _ = try await Converter.convert(
            source, into: out,
            options: ["targetId": .string("snapmaker-u1"), "fullSpectrum": .bool(true)],
            engine: try Self.engine())

        func modelText(_ url: URL) throws -> String {
            let entry = try #require(try Zip.entries(of: url).first { $0.name == "3D/3dmodel.model" })
            return String(decoding: try Zip.data(of: entry, in: url, limit: .max), as: UTF8.self)
        }
        let before = try modelText(source), after = try modelText(out)

        // The paint really moved — otherwise everything below passes on a copy.
        #expect(before != after, "the colour plan changed nothing at all")

        let strip = { (t: String) in
            t.replacingOccurrences(of: #"\s*paint_color="[0-9A-Fa-f]+""#,
                                   with: "", options: .regularExpression)
        }
        #expect(strip(before) == strip(after),
                "the colour plan changed something other than the paint")
    }

    /// The message says the megabytes, and says the same number the limit is.
    @Test("the refusal quotes the real limit")
    func refusalQuotesTheLimit() {
        let said = Converter.Failure.meshTooBig("3D/3dmodel.model", bytes: 64 << 20).description
        #expect(said.contains("3D/3dmodel.model"), "it does not say which member")
        #expect(said.contains("64 MB"), "it does not say how big: \(said)")
        #expect(said.contains("\(Converter.paintLimitMB) MB"), "it does not say the limit: \(said)")
    }

    // ── THE PLATES, AND THE ONE PART OF THE MESH THAT IS A DECISION ───────
    //
    // A multi-plate file lays its objects out in one world grid built from the
    // SOURCE bed. Converted for a bed of another size, that grid no longer
    // matches and the plates drift — so the rule re-places each item, which
    // means reading the `<build>` block inside the root model.
    //
    // That member is the mesh, and the mesh is passed by name. The rule read
    // its bytes anyway and the conversion died with "undefined is not an
    // object" — for every same-family retarget to a different bed, whether or
    // not the file had a second plate. Nothing here caught it because this
    // file's fixture declares no `printable_area`, so the source bed was
    // unknown and the re-tile was never reached.

    /// Two plates, a declared bed, and a mesh big enough to be passed by name.
    static func multiPlate(at url: URL, meshPadding: Int) throws {
        let settings = """
            {"printer_model":"X1C","nozzle_diameter":["0.4"],\
            "printable_area":["0x0","256x0","256x256","0x256"],\
            "filament_colour":["#FF0000"],"filament_type":["PLA"]}
            """
        let plates = """
            <?xml version="1.0"?><config>
            <plate><metadata key="plater_id" value="1"/><model_instance>\
            <metadata key="object_id" value="2"/></model_instance></plate>
            <plate><metadata key="plater_id" value="2"/><model_instance>\
            <metadata key="object_id" value="4"/></model_instance></plate>
            </config>
            """
        // The padding stands in for triangles: it is what makes this member too
        // big to inline, which is the whole point of the test.
        let mesh = "<?xml version=\"1.0\"?><model unit=\"millimeter\"><resources>"
            + "<object id=\"2\"/><object id=\"4\"/>"
            + String(repeating: " ", count: meshPadding)
            + "</resources><build>"
            + "<item objectid=\"2\" transform=\"1 0 0 0 1 0 0 0 1 128 128 0\"/>"
            + "<item objectid=\"4\" transform=\"1 0 0 0 1 0 0 0 1 435 128 0\"/>"
            + "</build></model>"
        try ZipWrite.archive([
            .init("[Content_Types].xml", Data("<Types/>".utf8)),
            .init("3D/3dmodel.model", Data(mesh.utf8)),
            .init("Metadata/project_settings.config", Data(settings.utf8)),
            .init("Metadata/model_settings.config", Data(plates.utf8)),
        ]).write(to: url)
    }

    @Test("a multi-plate file converts for a different bed, mesh and all")
    func plateLayoutIsRetiled() async throws {
        let dir = Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "plates.3mf")
        let out = dir.appending(path: "out.3mf")
        try Self.multiPlate(at: source, meshPadding: Converter.inlineLimit + 1024)

        // It ran at all. Before, this threw the engine's TypeError.
        _ = try await Converter.convert(source, into: out,
                                        options: ["targetId": .string("snapmaker-u1")],
                                        engine: try Self.engine())

        let entry = try #require(try Zip.entries(of: out).first { $0.name == "3D/3dmodel.model" })
        let after = try Zip.data(of: entry, in: out, limit: .max)
        let text = String(decoding: after, as: UTF8.self)

        // Orca's own plate grid (lib/mf-convert.js centrePlates;
        // bedready.io #146): plate k's origin is column x bed x 1.2, so on
        // 256 -> 270 plate 2 (column 1) moves by 1.2 x 14 = 16.8 mm. Both
        // plates also go to the middle of the bigger bed: 7.5 and 8 mm.
        // A file copied through unchanged passes nothing here.
        #expect(text.contains("<item objectid=\"4\" transform=\"1 0 0 0 1 0 0 0 1 459.3 136 0\""),
                "plate 2 did not move by its origin's shift and the bed's centre")
        #expect(text.contains("<item objectid=\"2\" transform=\"1 0 0 0 1 0 0 0 1 135.5 136 0\""),
                "plate 1 did not go to the middle of the bigger bed")
        #expect(text.contains("<item objectid=\"2\""), "an item went missing from the build")
        #expect(text.contains("<item objectid=\"4\""), "an item went missing from the build")

        // AND THE MESH SURVIVED. The block is spliced back into the original
        // bytes, so everything either side of it must be what it was — this is
        // the guarantee the whole design is arranged around, and a splice at
        // the wrong offset would quietly cut the model in half.
        let before = try Zip.data(
            of: try #require(try Zip.entries(of: source).first { $0.name == "3D/3dmodel.model" }),
            in: source, limit: .max)
        let head = try #require(Converter.buildBlockRange(in: before))
        let tail = try #require(Converter.buildBlockRange(in: after))
        #expect(before[..<head.lowerBound] == after[..<tail.lowerBound],
                "the bytes before the layout changed")
        #expect(Data(before[head.upperBound...]) == Data(after[tail.upperBound...]),
                "the bytes after the layout changed")
    }

    // MARK: A model too big to hand over, onto a smaller bed

    /// One 60 mm part in the middle of a U1's bed: its mesh in the root, or in a part of its own.
    static func bigOnU1(at url: URL, split: Bool, unit: String = "millimeter", scale: Double = 1,
                        partMissing: Bool = false) throws {
        let settings = #"{"printer_model":"Snapmaker U1","nozzle_diameter":["0.4"],"#
            + #""printable_area":["0x0","270x0","270x270","0x270"],"enable_prime_tower":"0","#
            + ##""filament_colour":["#FF0000"],"filament_type":["PLA"]}"##
        let plates = #"<?xml version="1.0"?><config><plate><metadata key="plater_id" value="1"/><model_instance>"#
            + #"<metadata key="object_id" value="2"/><metadata key="instance_id" value="0"/></model_instance></plate></config>"#
        let r = 30 / scale, c = 135 / scale
        let mesh = #"<mesh><vertices><vertex x="\#(-r)" y="\#(-r)" z="0"/><vertex x="\#(r)" y="\#(-r)" z="0"/>"#
            + #"<vertex x="\#(r)" y="\#(r)" z="10"/><vertex x="\#(-r)" y="\#(r)" z="10"/></vertices><triangles>"#
            + #"<triangle v1="0" v2="1" v3="2"/><triangle v1="0" v2="2" v3="3"/></triangles></mesh>"#
        let padding = String(repeating: " ", count: Converter.inlineLimit + 1024)
        let build = #"<build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 \#(c) \#(c) 0"/></build></model>"#
        let head = #"<?xml version="1.0"?><model unit="\#(unit)"><resources>"#
        var members: [ZipWrite.Member] = [
            .init("[Content_Types].xml", Data("<Types/>".utf8)),
            .init("Metadata/project_settings.config", Data(settings.utf8)),
            .init("Metadata/model_settings.config", Data(plates.utf8)),
        ]
        if split {
            let part = partMissing ? "/3D/Objects/gone.model" : "/3D/Objects/a.model"
            members.append(.init("3D/3dmodel.model", Data((head
                + #"<object id="2"><components><component p:path="/3D/Objects/a.model" objectid="1"/>"#
                + #"<component p:path="\#(part)" objectid="1"/></components></object></resources>"# + build).utf8)))
            members.append(.init("3D/Objects/a.model",
                                 Data((head + #"<object id="1">"# + mesh + "</object>" + padding + "</resources></model>").utf8)))
        } else {
            members.append(.init("3D/3dmodel.model",
                                 Data((head + #"<object id="2">"# + mesh + "</object>" + padding + "</resources>" + build).utf8)))
        }
        try ZipWrite.archive(members).write(to: url)
    }

    @Test("a model too big to hand over is measured here and goes to the middle of a smaller bed",
          arguments: [(false, "millimeter", 1.0), (true, "millimeter", 1.0), (false, "inch", 25.4)])
    func bigModelIsCentred(split: Bool, unit: String, scale: Double) async throws {
        let dir = Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "big.3mf"), out = dir.appending(path: "out.3mf")
        try Self.bigOnU1(at: source, split: split, unit: unit, scale: scale)

        let layout = try #require(try Mesh.buildLayout(source))
        #expect(layout.unit == unit)
        let box = try #require(layout.boxes.first ?? nil)
        for (got, want) in zip(box, [105.0, 105, 165, 165]) { #expect(abs(got - want) < 1e-6) }

        let result = try await Converter.convert(source, into: out, options: ["targetId": .string("bambu-a1-mini")],
                                                 engine: try Self.engine())
        #expect(!Converter.layoutUnread(result.report), "it was measured, and still says it wasn't")
        let entry = try #require(try Zip.entries(of: out).first { $0.name == "3D/3dmodel.model" })
        let text = String(decoding: try Zip.data(of: entry, in: out, limit: .max), as: UTF8.self)
        let item = try #require(text.firstMatch(of: /<item[^>]*transform="([^"]+)"/))
        let at = item.1.split(separator: " ").compactMap { Double($0) }
        try #require(at.count == 12)
        // The A1 mini's bed is 180 mm: its middle is 90.
        #expect(abs(at[9] * scale - 90) < 0.001)
        #expect(abs(at[10] * scale - 90) < 0.001)
    }

    @Test("a part that isn't in the file leaves its plate where it was, and says so")
    func halfAModelIsNotMeasured() async throws {
        let dir = Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "half.3mf"), out = dir.appending(path: "out.3mf")
        try Self.bigOnU1(at: source, split: true, partMissing: true)
        #expect(try Mesh.buildLayout(source) == Mesh.BuildLayout(boxes: [nil], unit: "millimeter"))
        let result = try await Converter.convert(source, into: out, options: ["targetId": .string("bambu-a1-mini")],
                                                 engine: try Self.engine())
        #expect(Converter.layoutUnread(result.report))
    }

    @Test("only the build's own items are counted, and a part with an unreadable corner gets no box")
    func itemsAndTornParts() throws {
        let dir = Self.temp()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        func layout(_ corner: String, build: String) throws -> Mesh.BuildLayout? {
            let mesh = #"<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/>"# + corner
                + #"</vertices><triangles><triangle v1="0" v2="1" v3="2"/><triangle v1="0" v2="1" v3="3"/></triangles></mesh>"#
            let xml = #"<?xml version="1.0"?><model unit="millimeter"><metadatagroup><itemnote objectid="1"/></metadatagroup><resources>"#
                + #"<object id="1">"# + mesh + "</object></resources>" + build + "</model>"
            let url = dir.appending(path: UUID().uuidString + ".3mf")
            try ZipWrite.archive([.init("3D/3dmodel.model", Data(xml.utf8))]).write(to: url)
            return try Mesh.buildLayout(url)
        }
        let fourth = #"<vertex x="0" y="0" z="5"/>"#
        let one = #"<build><itemgroup objectid="1"/><item objectid="1"/></build>"#
        let whole = [0.0, 0, 10, 20]
        #expect(try layout(#"<vertex x="0" y="20" z="0"/>"# + fourth, build: one)?.boxes == [whole])
        #expect(try layout(#"<vertex x="0" y="?" z="0"/>"# + fourth, build: one)?.boxes == [nil])
        // Once per item, read from the shared copy as well.
        let two = #"<build><item objectid="1"/><item objectid="1" transform="1 0 0 0 1 0 0 0 1 5 0 0"/></build>"#
        #expect(try layout(#"<vertex x="0" y="20" z="0"/>"# + fourth, build: two)?.boxes == [whole, [5, 0, 15, 20]])
        #expect(try layout(#"<vertex x="0" y="?" z="0"/>"# + fourth, build: two)?.boxes == [nil, nil])
        #expect(try layout(#"<vertex x="0" y="20" z="0"/>"#, build: two)?.boxes == [nil, nil], "a triangle to a corner that isn't there")
    }

    @Test("the build block is found by its own name, not by a prefix")
    func buildBlockIsNotAPrefixMatch() {
        // `<buildinfo` is not `<build`, and a range taken from it would splice
        // a rewritten layout over the wrong bytes.
        let decoy = Data("<buildinfo who=\"orca\"/><build><item/></build>".utf8)
        let range = try? #require(Converter.buildBlockRange(in: decoy))
        let found = String(decoding: decoy[range!], as: UTF8.self)
        #expect(found == "<build><item/></build>", "found \(found)")

        // A file with no build block at all is a file with no layout, not a
        // failure: nil, and the conversion goes on without re-tiling.
        #expect(Converter.buildBlockRange(in: Data("<model><build/></model>".utf8)) == nil)
    }

    @Test("something that is not a 3MF is refused, not written")
    func refusesRubbish() async throws {
        let dir = Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "notes.3mf")
        let out = dir.appending(path: "out.3mf")
        try Data("this is not a container".utf8).write(to: source)

        await #expect(throws: Converter.Failure.self) {
            _ = try await Converter.convert(source, into: out,
                                            options: ["targetId": .string("snapmaker-u1")],
                                            engine: try Self.engine())
        }
        #expect(!FileManager.default.fileExists(atPath: out.path), "it wrote a file anyway")
    }
}

/// The colour-plan budget, which comes from the machine rather than a constant.
///
/// A Mac with 32 GB should not be held to what one with 8 GB can do, and a
/// fixed limit picks the smaller machine for everybody.
@Suite(.serialized)
@MainActor
struct MeshBudgetTests {

    @Test("the budget follows the machine's memory")
    func followsTheMachine() {
        let budget = Converter.defaultMeshBudget()
        let ram = Int(ProcessInfo.processInfo.physicalMemory)
        // A sixth of the machine, and a bound mesh peaks at about six times
        // its own size — so roughly a thirty-sixth, between the two bounds.
        #expect(budget <= ram / 30, "the budget is a larger share of memory than intended")
        #expect(budget >= 64 << 20, "below the floor")
        #expect(budget <= 2 << 30, "above the ceiling")
    }

    /// A machine's worth of headroom is not the same as a file's worth. This
    /// is the number a shop actually gets on the Mac the tests run on.
    @Test("this machine can plan a colour for a real model")
    func thisMachineIsUseful() {
        let budget = Converter.defaultMeshBudget()
        let ram = Double(ProcessInfo.processInfo.physicalMemory) / 1_073_741_824
        // 8 GB is the smallest Mac this app supports, and it must still reach
        // a model of a few hundred megabytes.
        if ram >= 8 { #expect(budget >= 200 << 20,
                              Comment(rawValue: "only \(budget >> 20) MB on a \(Int(ram)) GB machine")) }
    }

    /// THE ONE THAT WAS WRONG FIRST. Every mesh in a file is bound at the same
    /// time, so the budget is the TOTAL. Checking each member on its own let a
    /// model in twelve painted parts through at twelve times the budget.
    @Test("the budget counts every part of a model, not the largest one")
    func countsTheWholeFile() async throws {
        let dir = ConverterTests.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appending(path: "parts.3mf")
        let real = Converter.paintInlineLimit
        Converter.paintInlineLimit = 300 << 10          // 300 KB of model
        defer { Converter.paintInlineLimit = real }

        // Four parts of 100 KB: each fits, the file does not.
        let colours = "[\"#FF0000\",\"#00FF00\",\"#0000FF\",\"#FFFF00\",\"#00FFFF\"]"
        let settings = "{\"printer_model\":\"X1C\",\"filament_colour\":\(colours)}"
        var members: [ZipWrite.Member] = [
            .init("[Content_Types].xml", Data("<Types/>".utf8)),
            .init("Metadata/project_settings.config", Data(settings.utf8)),
        ]
        let padding = String(repeating: " ", count: 100 << 10)
        for i in 1...4 {
            let xml = "<?xml version=\"1.0\"?><model><resources><object id=\"\(i)\"><mesh/></object>"
                + padding + "</resources><build/></model>"
            members.append(.init("3D/part\(i).model", Data(xml.utf8)))
        }
        try ZipWrite.archive(members).write(to: source)

        await #expect(throws: Converter.Failure.self, "four parts over the budget were accepted") {
            _ = try await Converter.convert(
                source, into: dir.appending(path: "out.3mf"),
                options: ["targetId": .string("snapmaker-u1"), "fullSpectrum": .bool(true)],
                engine: try ConverterTests.engine())
        }
    }
}
