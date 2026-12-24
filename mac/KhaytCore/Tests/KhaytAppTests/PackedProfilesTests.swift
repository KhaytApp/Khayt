import Foundation
import Testing
@testable import KhaytApp

/// OrcaSlicer 2.5 keeps a printer's settings in packed `.opc` profiles that
/// Khayt cannot read yet; `lib/slicer-presets.js choosePresets` says so with
/// `code: 'packed-profiles'` (#2749). Slicing the bare model anyway would use
/// the slicer's defaults: G-code that looks fine, for the wrong printer. The
/// Mac stops there, on Send and on a quote, and since Dec 24 2026 whenever a
/// model needs the slicer's settings and none went in.
struct PackedProfilesTests {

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

    @Test("no settings that fit: never sliced with the slicer's own defaults, and it says why",
          arguments: ["", "A printer nobody has"])
    func none(machine: String) async throws {
        let s = try Self.shop(machine: machine)
        defer { try? FileManager.default.removeItem(at: s.root) }
        let input = await SlicerRun.sliceInput(engine: try KhaytEngine(), slicer: s.slicer, template: "", model: s.model, outDir: s.out, home: s.home)
        #expect(input.stops)
        #expect(!(input.problem ?? "").isEmpty)
    }

    @Test("the printer is there and no print settings fit it")
    func noProcess() async throws {
        let s = try Self.shop(machine: Self.u1)
        defer { try? FileManager.default.removeItem(at: s.root) }
        let process = s.root.appending(path: "Snapmaker Orca.app/Contents/Resources/profiles/Snapmaker/process")
        try FileManager.default.removeItem(at: process)
        let input = await SlicerRun.sliceInput(engine: try KhaytEngine(), slicer: s.slicer, template: "", model: s.model, outDir: s.out, home: s.home)
        #expect(input.stops)
        #expect(!(input.problem ?? "").isEmpty)
    }

    @Test("a slicer never opened, and a file no settings can go into, stop as well")
    func neverOpened() async throws {
        let s = try Self.shop(machine: Self.u1, folder: false)
        defer { try? FileManager.default.removeItem(at: s.root) }
        let engine = try KhaytEngine()
        let input = await SlicerRun.sliceInput(engine: engine, slicer: s.slicer, template: "", model: s.model, outDir: s.out, home: s.home)
        #expect(input.stops)
        let obj = s.root.appending(path: "part.obj")
        try Data("v 0 0 0".utf8).write(to: obj)
        let other = await SlicerRun.sliceInput(engine: engine, slicer: s.slicer, template: "", model: obj, outDir: s.out, home: s.home)
        #expect(other.stops)
    }

    @Test("a Bambu Lab printer: not until the reader finds its own start code")
    func bambu() async throws {
        let s = try Self.shop(machine: "Bambu Lab P1S 0.4 nozzle")
        defer { try? FileManager.default.removeItem(at: s.root) }
        let bbl = s.root.appending(path: "Snapmaker Orca.app/Contents/Resources/profiles/BBL")
        for (kind, name, json) in [
            ("machine", "Bambu Lab P1S 0.4 nozzle", #"{"printer_model":"Bambu Lab P1S","default_print_profile":"0.20mm @P1S","default_filament_profile":["PLA @P1S"]}"#),
            ("process", "0.20mm @P1S", #"{"layer_height":"0.2","compatible_printers":["Bambu Lab P1S 0.4 nozzle"]}"#),
            ("filament", "PLA @P1S", #"{"filament_type":["PLA"],"compatible_printers":["Bambu Lab P1S 0.4 nozzle"]}"#),
        ] {
            let dir = bbl.appending(path: kind)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try Data(json.utf8).write(to: dir.appending(path: name + ".json"))
        }
        let input = await SlicerRun.sliceInput(engine: try KhaytEngine(), slicer: s.slicer, template: "", model: s.model, outDir: s.out, home: s.home)
        #expect(input.stops)
        #expect(input.problem?.contains("Bambu Studio") == true, Comment(rawValue: input.problem ?? "no reason"))
    }

    @Test("whose printer a preset is", arguments: [("Bambu Lab P1S", true), ("BambuLab A1", true), ("Snapmaker U1", false), ("Bambu Labs", false), ("", false)])
    func whose(model: String, bambu: Bool) {
        #expect(SlicerProject.isBambu(.object(["printer_model": .string(model)])) == bambu)
        #expect(SlicerProject.isBambu(.object(["name": .string(model + " 0.4 nozzle")])) == bambu)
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
        // Said in the shop's language, not the lib's English: the key the rule names.
        #expect(MenuCoverageTests.source("Shop+PrintPrep.swift").contains("input.key.map { words.callIt($0) }"))
        #expect(MenuCoverageTests.source("SlicerRun.swift").contains("stops: true, key: choice.key)"))
    }
}
