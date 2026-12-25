import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// OrcaSlicer 2.5 keeps a printer's settings in packed `.opc` profiles that
/// Khayt cannot read yet; `lib/slicer-presets.js choosePresets` says so with
/// `code: 'packed-profiles'` (#2749). Slicing the bare model anyway would use
/// the slicer's defaults: G-code that looks fine, for the wrong printer. The
/// desktop stops there (main.js); so does the Mac, on Send and on a quote.
@MainActor struct PackedProfilesTests {

    @Test("no settings that fit: never sliced with the slicer's own defaults, and it says why, in words",
          arguments: [("", "slicer.no_printer_chosen"), ("A printer nobody has", "slicer.no_printer_profile")])
    func none(machine: String, key: String) async throws {
        let s = try Self.shop(machine: machine)
        defer { try? FileManager.default.removeItem(at: s.root) }
        let input = await SlicerRun.sliceInput(engine: try KhaytEngine(), slicer: s.slicer, template: "", model: s.model, outDir: s.out, home: s.home)
        #expect(input.stops && input.key == key, Comment(rawValue: input.key ?? "none"))
        // None chosen: there is no name to say.
        if !machine.isEmpty { #expect(input.params["printer"] == .string(machine)) }
        let words = Words()
        await words.load("en", engine: try KhaytEngine())
        #expect(words.callIt(key, input.params) != key)
    }

    @Test("the printer is there and no print or filament settings fit it",
          arguments: [("process", "slicer.no_process_profile"), ("filament", "slicer.no_filament_profile")])
    func missing(kind: String, key: String) async throws {
        let s = try Self.shop(machine: Self.u1)
        defer { try? FileManager.default.removeItem(at: s.root) }
        try FileManager.default.removeItem(at: s.root.appending(path: "Snapmaker Orca.app/Contents/Resources/profiles/Snapmaker/\(kind)"))
        let input = await SlicerRun.sliceInput(engine: try KhaytEngine(), slicer: s.slicer, template: "", model: s.model, outDir: s.out, home: s.home)
        #expect(input.stops && input.key == key, Comment(rawValue: input.key ?? "none"))
        #expect(input.params["printer"] == .string(Self.u1))
    }

    @Test("a slicer never opened, and a file no settings can go into, stop as well")
    func neverOpened() async throws {
        let s = try Self.shop(machine: Self.u1, folder: false)
        defer { try? FileManager.default.removeItem(at: s.root) }
        let engine = try KhaytEngine()
        let input = await SlicerRun.sliceInput(engine: engine, slicer: s.slicer, template: "", model: s.model, outDir: s.out, home: s.home)
        #expect(input.stops && input.key == "slicer.no_profiles")
        let obj = s.root.appending(path: "part.obj")
        try Data("v 0 0 0".utf8).write(to: obj)
        let other = await SlicerRun.sliceInput(engine: engine, slicer: s.slicer, template: "", model: obj, outDir: s.out, home: s.home)
        #expect(other.stops)
    }

    @Test("a name that says no material is not answered with \"load it\"",
          arguments: [("Silk", "PLA", "slicer.no_material_profile"), ("PETG", "PLA", nil), ("PLA", "PLA", nil)] as [(String, String, String?)])
    func unreadable(job: String, head: String, key: String?) async throws {
        let s = try Self.shop(machine: Self.u1)
        defer { try? FileManager.default.removeItem(at: s.root) }
        var templates: [String: String] = [:]
        for k in KhaytEngine.headCheckKeys { templates[k] = k }
        let heads = SlicerProject.HeadTarget(loaded: [.init(slot: 0, hex: "#FFFFFF", material: head)], count: 4, printer: "U1", material: job, lang: "en", templates: templates)
        let input = await SlicerRun.sliceInput(engine: try KhaytEngine(), slicer: s.slicer, template: "", model: s.model, outDir: s.out, heads: heads, home: s.home)
        #expect(input.stops == (job != head))
        #expect(input.key == key)
        #expect((input.said != nil) == (job == "PETG"))
        if key != nil { #expect(input.params["material"] == .string(job)) }
    }

    /// The made-up slicer of `SlicerPresetsTests.tree`, as an app with its settings folder in a
    /// home of its own, last used on `machine`; and a model that needs those settings.
    static func shop(machine: String, folder: Bool = true) throws -> (root: URL, slicer: KhaytEngine.Slicer, home: String, model: URL, out: URL) {
        let t = try SlicerPresetsTests.tree()
        let files = FileManager.default
        let resources = t.root.appending(path: "Snapmaker Orca.app/Contents/Resources")
        try files.createDirectory(at: resources, withIntermediateDirectories: true)
        try files.moveItem(at: t.bundled, to: resources.appending(path: "profiles"))
        let home = t.root.appending(path: "home"), out = t.root.appending(path: "out")
        try files.createDirectory(at: out, withIntermediateDirectories: true)
        let settings = home.appending(path: "Library/Application Support/Snapmaker_Orca")
        if folder {
            try files.createDirectory(at: settings, withIntermediateDirectories: true)
            try SlicerPresetsTests.conf(machine: machine).write(to: settings.appending(path: "Snapmaker_Orca.conf"), atomically: true, encoding: .utf8)
        }
        let model = t.root.appending(path: "part.stl")
        try SlicerProjectTests.stl(SlicerProjectTests.triangles, at: model)
        let slicer = try SlicerRunTests.slicer(t.root.path + "/Snapmaker Orca.app/Contents/MacOS/Snapmaker_Orca")
        return (t.root, slicer, home.path, model, out)
    }

    static let u1 = "Snapmaker U1 (0.4 nozzle)"

    @Test("a printer the slicer has settings for: the model goes in with them")
    func goes() async throws {
        let s = try Self.shop(machine: Self.u1)
        defer { try? FileManager.default.removeItem(at: s.root) }
        let input = await SlicerRun.sliceInput(engine: try KhaytEngine(), slicer: s.slicer, template: "", model: s.model, outDir: s.out, home: s.home)
        #expect(!input.stops, Comment(rawValue: input.problem ?? ""))
        #expect(input.model.lastPathComponent == "khayt-project.3mf")
    }

    @Test("the project names the plate, and a bed that would stay cold is not sliced")
    func plate() async throws {
        let s = try Self.shop(machine: Self.u1)
        defer { try? FileManager.default.removeItem(at: s.root) }
        let engine = try KhaytEngine()
        let folder = s.root.appending(path: "Snapmaker Orca.app/Contents/Resources/profiles/Snapmaker")
        let printer = folder.appending(path: "machine/Snapmaker U1.json")
        try Data(#"{"type":"machine_model","name":"Snapmaker U1","model_id":"SM_U1","default_bed_type":"Textured PEI Plate"}"#.utf8).write(to: printer)
        let own = folder.appending(path: "machine/\(Self.u1).json")
        var preset = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: own))
        preset["printer_model"] = .string("Snapmaker U1")
        try JSONEncoder().encode(preset).write(to: own)
        func slice() async -> SlicerProject.Prepared {
            await SlicerRun.sliceInput(engine: engine, slicer: s.slicer, template: "", model: s.model, outDir: s.out, home: s.home)
        }
        let input = await slice()
        #expect(!input.stops, Comment(rawValue: input.key ?? ""))
        let entries = try Zip.entries(of: input.model)
        let entry = try #require(entries.first { $0.name == "Metadata/project_settings.config" })
        guard case .object(let settings) = try JSONDecoder().decode(JSONValue.self, from: try Zip.data(of: entry, in: input.model)) else {
            Issue.record("no settings"); return
        }
        #expect(settings["curr_bed_type"] == .string("Textured PEI Plate"))
        // The same shop, its filament with a bed of 0 on that plate.
        for file in try FileManager.default.contentsOfDirectory(at: folder.appending(path: "filament"), includingPropertiesForKeys: nil) {
            var preset = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: file))
            preset["hot_plate_temp"] = .array([.string("80")])
            preset["textured_plate_temp"] = .array([.string("0")])
            try JSONEncoder().encode(preset).write(to: file)
        }
        let cold = await slice()
        #expect(cold.stops && cold.key == "slicer.bed_cold")
        #expect(cold.params["plate"] == .string("Textured PEI Plate"))
        #expect(cold.params["filament"] != .string("") && cold.params["filament"] != nil)
    }

    @Test("a profile for another nozzle than the printer's is not sliced with, and both sizes are named")
    func otherNozzle() async throws {
        let s = try Self.shop(machine: Self.u1)
        defer { try? FileManager.default.removeItem(at: s.root) }
        let machine = s.root.appending(path: "Snapmaker Orca.app/Contents/Resources/profiles/Snapmaker/machine/\(Self.u1).json")
        var preset = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: machine)) as? [String: Any])
        preset["nozzle_diameter"] = ["0.4", "0.4", "0.4", "0.4"]
        try JSONSerialization.data(withJSONObject: preset).write(to: machine)
        let engine = try KhaytEngine()
        func run(_ nozzle: NozzleSize) async -> SlicerProject.Prepared {
            await SlicerRun.sliceInput(engine: engine, slicer: s.slicer, template: "", model: s.model, outDir: s.out,
                                       jobPrinter: Self.u1, nozzle: nozzle, home: s.home)
        }
        let wrong = await run(.known(0.6))
        #expect(wrong.stops && wrong.key == "slicer.nozzle_differs")
        #expect(wrong.params == ["printer": .string(Self.u1), "a": .string("0.4"), "b": .string("0.6")])
        let split = await run(.disagree([0.4, 0.8]))
        #expect(split.stops && split.key == "slicer.nozzle_differs")
        for fits in [NozzleSize.known(0.4), .unknown] {
            let input = await run(fits)
            #expect(!input.stops, Comment(rawValue: input.problem ?? ""))
        }
    }

    @Test("for a Bambu Lab printer, by the job's printer or the one picked in the slicer")
    func bambu() async throws {
        let name = "Bambu Lab P1S 0.4 nozzle"
        let s = try Self.shop(machine: name)
        defer { try? FileManager.default.removeItem(at: s.root) }
        let bbl = s.root.appending(path: "Snapmaker Orca.app/Contents/Resources/profiles/BBL")
        for (kind, file, json) in [
            ("machine", name, #"{"printer_model":"Bambu Lab P1S","default_print_profile":"0.20mm @P1S","default_filament_profile":["PLA @P1S"]}"#),
            ("process", "0.20mm @P1S", #"{"layer_height":"0.2","compatible_printers":["Bambu Lab P1S 0.4 nozzle"]}"#),
            ("filament", "PLA @P1S", #"{"filament_type":["PLA"],"compatible_printers":["Bambu Lab P1S 0.4 nozzle"]}"#),
        ] {
            let dir = bbl.appending(path: kind)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try Data(json.utf8).write(to: dir.appending(path: file + ".json"))
        }
        let engine = try KhaytEngine()
        for job in [nil, "Bambu Lab P9X"] as [String?] {
            let input = await SlicerRun.sliceInput(engine: engine, slicer: s.slicer, template: "", model: s.model, outDir: s.out, jobPrinter: job, home: s.home)
            #expect(input.stops && input.key == "slicer.bambu_model", Comment(rawValue: job ?? "picked in the slicer"))
        }
    }

    @Test("Bambu Studio gets only a project it saved itself, whatever the shop's arguments",
          arguments: [("BambuStudio-01.10.02.76", false, "slicer.bambu_model"), ("BambuStudio-02.09.02.65", false, "slicer.bambu_model"),
                      ("", false, "slicer.bambu_model"), ("OrcaSlicer-2.3.0", true, "slicer.bambu_project"),
                      ("", true, "slicer.bambu_project"), ("BambuStudio-02.09.02.65", true, nil)] as [(String, Bool, String?)])
    func studio(signed: String, settings: Bool, key: String?) async throws {
        let s = try Self.shop(machine: Self.u1)
        defer { try? FileManager.default.removeItem(at: s.root) }
        let tag = signed.isEmpty ? "" : "<metadata name=\"Application\">\(signed)</metadata>"
        var members = [ZipWrite.Member("3D/3dmodel.model", Data(("<model>" + tag + "<resources/></model>").utf8))]
        if settings { members.append(ZipWrite.Member("Metadata/project_settings.config", Data(#"{"printer_model":"Bambu Lab P1S"}"#.utf8))) }
        let model = s.root.appending(path: "a.3mf")
        try ZipWrite.archive(members).write(to: model)
        let engine = try KhaytEngine()
        let studio = try SlicerRunTests.slicer("/Applications/BambuStudio.app/Contents/MacOS/BambuStudio")
        for args in ["", "--slice 0 --outputdir {outdir} {model}"] {
            let input = await SlicerRun.sliceInput(engine: engine, slicer: studio, template: args, model: model, outDir: s.out, home: s.home)
            #expect(input.stops == (key != nil))
            #expect(input.key == key)
        }
    }

    @Test("the job's material decides the filament settings: another material's never stand in for it")
    func material() async throws {
        let s = try Self.shop(machine: Self.u1)
        defer { try? FileManager.default.removeItem(at: s.root) }
        let engine = try KhaytEngine()
        let folder = s.root.appending(path: "Snapmaker Orca.app/Contents/Resources/profiles/Snapmaker/filament")
        for type in ["PLA", "PETG"] {
            try Data(#"{"type":"filament","name":"Khayt \#(type)","filament_type":["\#(type)"],"compatible_printers":["\#(Self.u1)"]}"#.utf8)
                .write(to: folder.appending(path: "Khayt \(type).json"))
        }
        for (job, want) in [("PETG", "PETG"), ("PLA", "PLA"), ("ABS", nil), ("Moonstuff", nil)] as [(String, String?)] {
            let input = await SlicerRun.sliceInput(engine: engine, slicer: s.slicer, template: "", model: s.model, outDir: s.out, material: job, home: s.home)
            #expect(input.stops == (want == nil), Comment(rawValue: job))
            guard let want else {
                #expect(input.key == "slicer.no_material_profile" && input.params["material"] == .string(job), Comment(rawValue: job))
                continue
            }
            let entry = try #require(try Zip.entries(of: input.model).first { $0.name == "Metadata/project_settings.config" })
            guard case .object(let made) = try JSONDecoder().decode(JSONValue.self, from: try Zip.data(of: entry, in: input.model)) else {
                Issue.record("no settings"); return
            }
            #expect(made["filament_type"] == .array([.string(want)]), Comment(rawValue: job))
        }
        // Said by neither the job nor the file: chosen as before.
        let input = await SlicerRun.sliceInput(engine: engine, slicer: s.slicer, template: "", model: s.model, outDir: s.out, home: s.home)
        #expect(!input.stops, Comment(rawValue: input.key ?? ""))
    }

    @Test("Send and the LAN quote pass the material on")
    @MainActor func passed() {
        #expect(MenuCoverageTests.source("Shop+PrintPrep.swift").contains("material: jobMaterial(jobId)"))
        #expect(MenuCoverageTests.source("LanServer.swift").contains("outDir: dir, material: material)"))
    }

    @Test("a file nobody can open is not sliced as if it had settings")
    func unread() async throws {
        let s = try Self.shop(machine: Self.u1)
        defer { try? FileManager.default.removeItem(at: s.root) }
        let model = s.root.appending(path: "broken.3mf")
        try Data("not a 3MF".utf8).write(to: model)
        let input = await SlicerRun.sliceInput(engine: try KhaytEngine(), slicer: s.slicer, template: "", model: model, outDir: s.out, home: s.home)
        #expect(input.stops)
    }

    @Test("Send and the LAN quote check it BEFORE the slicer's arguments are built")
    @MainActor func checkedFirst() throws {
        for (file, after) in [("Shop+PrintPrep.swift", "if input.stops {"), ("LanServer.swift", "if input.stops { return nil }")] {
            let source = MenuCoverageTests.source(file)
            let stop = try #require(source.range(of: after), "\(file) does not stop on packed profiles")
            let argv = try #require(source.range(of: "engine.sliceArgv(template: slicer.args", range: stop.upperBound..<source.endIndex),
                                    "\(file): the stop must come before the slice")
            #expect(stop.upperBound <= argv.lowerBound)
        }
        // Said in the shop's language, by the key the refusal names.
        #expect(MenuCoverageTests.source("Shop+PrintPrep.swift").contains("input.key.map { words.callIt($0, input.params) }"))
    }
}
