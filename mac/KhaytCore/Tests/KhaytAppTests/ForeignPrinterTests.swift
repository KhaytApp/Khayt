import Foundation
import SwiftUI
import Testing
import KhaytCore
@testable import KhaytApp

/// A FILE MADE FOR ONE PRINTER NEVER RUNS ON ANOTHER (P0, Dec 22): a Bambu project
/// picked for a U1 without converting was sliced as it stood and sent, with the
/// Bambu's own start G-code. The slicer here is a shell script that writes the file it
/// is told to, and the printer has a public address, which the upload refuses before
/// any network: "it got that far" is that refusal.
@MainActor
@Suite(.serialized)
struct ForeignPrinterTests {
    static let a1 = "; printer_model = Bambu Lab A1\n; printer_settings_id = Bambu Lab A1 0.4 nozzle\nG28\nG1 X-48.2 F3000\n"
    static let u1 = "; printer_model = Snapmaker U1\n; printer_settings_id = Snapmaker U1 (0.4 nozzle)\nG28\nG1 X10 F3000\n"
    static let mute = "G28\nG1 X10 F3000\n"

    struct Bench {
        let shop: Shop, dir: URL, ran: URL
        @MainActor var problem: String? { shop.printerProblem["PM1"] }
        var sliced: Bool { FileManager.default.fileExists(atPath: ran.path) }
    }

    /// A shop with one U1 (renamed), and a slicer that writes `output`.
    static func bench(_ output: String, model: String? = "Snapmaker U1") async throws -> Bench {
        let shop = await LanPhonePrinterSendTests.sampleShop()
        let recorded = model.map { #","printerModelName":"\#($0)""# } ?? ""
        let row = #"{"id":"PM1","name":"Big one"\#(recorded),"bed":{"x":270,"y":270,"z":270},"printerApi":{"type":"moonraker","host":"8.8.8.8"}}"#
        shop.machines = [try MjpegStreamTests.machine(row)]
        shop.machineRows = [try JSONValue.decode(JSONValue.self, from: Data(row.utf8))]
        let dir = ConverterTests.temp()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let made = dir.appending(path: "made.txt"), ran = dir.appending(path: "ran.txt"), tool = dir.appending(path: "OrcaSlicer")
        try Data(output.utf8).write(to: made)
        try Data("#!/bin/sh\ntouch '\(ran.path)'\ncp '\(made.path)' \"$1\"\n".utf8).write(to: tool)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: tool.path)
        shop.defaultSlicer = .init(id: "s", name: "OrcaSlicer", path: tool.path, args: "{output} {model} --load-settings mine.json")
        return Bench(shop: shop, dir: dir, ran: ran)
    }

    /// A 3MF, with a project's settings when `config` is given.
    static func project(_ dir: URL, _ config: String?, member: String = "Metadata/project_settings.config",
                        application: String? = nil) throws -> URL {
        let url = dir.appending(path: "plate-\(UUID().uuidString.prefix(6)).3mf")
        var members: [ZipWrite.Member] = [.init("[Content_Types].xml", Data("<Types/>".utf8)), .init("3D/3dmodel.model", Data((application.map { "<model><metadata name=\"Application\">\($0)</metadata></model>" } ?? "<model/>").utf8))]
        if let config { members.append(.init(member, Data(config.utf8))) }
        try ZipWrite.archive(members).write(to: url)
        return url
    }
    static func says(_ b: Bench, _ key: String, _ model: String = "Bambu Lab A1") -> String {
        b.shop.words.callIt(key, ["name": .string("Big one"), "model": .string(model)])
    }

    // MARK: - 1. Before slicing

    @Test("a project for another printer is not sliced and not sent")
    func projectForAnother() async throws {
        let b = try await Self.bench(Self.u1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let url = try Self.project(b.dir, #"{"printer_model":"Bambu Lab A1","printer_settings_id":"Bambu Lab A1 0.4 nozzle","print_compatible_printers":["Bambu Lab A1 0.4 nozzle"]}"#)
        await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true)
        #expect(!b.sliced, "the slicer ran on another printer's project")
        #expect(b.problem == Self.says(b, "mac.sf_convert_first"))
        // The tick for "can't tell" is no key to this.
        await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true, sure: ["Bambu Lab A1", "Bambu Lab A1 0.4 nozzle"])
        #expect(!b.sliced)
        #expect(b.problem == Self.says(b, "mac.sf_convert_first"))
    }

    @Test("a PrusaSlicer project says its printer too")
    func prusaProject() async throws {
        let b = try await Self.bench(Self.u1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let url = try Self.project(b.dir, "; printer_model = MK4S\n; printer_settings_id = Original Prusa MK4S HF0.4 nozzle\n", member: "Metadata/Slic3r_PE.config")
        await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true)
        #expect(!b.sliced)
        #expect(b.problem == Self.says(b, "mac.sf_convert_first", "MK4S"))
    }

    @Test("a project that does not say, or cannot be read, waits for the shop's word")
    func projectUnknown() async throws {
        let b = try await Self.bench(Self.u1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        for config in [#"{"layer_height":"0.2"}"#, "not json", #"{"printer_model":"Generic Klipper Printer"}"#] {
            let url = try Self.project(b.dir, config)
            await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true)
            #expect(!b.sliced, Comment(rawValue: config))
            #expect(b.problem == Self.says(b, "mac.sf_unknown"), Comment(rawValue: config))
        }
        let url = try Self.project(b.dir, #"{"layer_height":"0.2"}"#)
        await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true, sure: [])
        #expect(b.sliced, "the shop said it is for this printer")
    }

    @Test("this printer's own project, and a model with no settings, go on to the upload")
    func ownProject() async throws {
        for config in [#"{"printer_model":"Snapmaker U1","printer_settings_id":"Snapmaker U1 (0.2 nozzle)","machine_start_gcode":"PRINT_START"}"#, nil] {
            let b = try await Self.bench(Self.u1 + "; machine_start_gcode = PRINT_START\n")
            defer { try? FileManager.default.removeItem(at: b.dir) }
            let url = try Self.project(b.dir, config)
            await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true)
            #expect(b.sliced)
            let said = try #require(b.problem)
            for key in ["mac.sf_convert_first", "mac.sf_unknown", "mac.sf_sliced_other"] {
                #expect(said != Self.says(b, key) && said != Self.says(b, key, "Snapmaker U1"), Comment(rawValue: said))
            }
        }
    }

    @Test("a converted project with the old printer's start code, or none, never reaches the slicer")
    func startCode() async throws {
        let b = try await Self.bench(Self.u1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let cases = [(#"{"printer_model":"Snapmaker U1","machine_start_gcode":";===== machine: A1 =====\\nG28"}"#, "slicer.foreign_start_code"),
                     (#"{"printer_model":"Snapmaker U1"}"#, "slicer.no_start_code")]
        for (config, key) in cases {
            let url = try Self.project(b.dir, config)
            await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true, sure: [])
            #expect(!b.sliced, Comment(rawValue: key))
            #expect(b.problem?.hasSuffix(b.shop.words.callIt(key)) == true, Comment(rawValue: key))
        }
    }

    @Test("PrusaSlicer with no settings slices nothing to send, ticked or not; with the shop's own, or for a quote, it does")
    func bareDefaults() async throws {
        let b = try await Self.bench(Self.u1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let own = try #require(b.shop.defaultSlicer), prusa = b.dir.appending(path: "PrusaSlicer")
        try FileManager.default.copyItem(at: URL(fileURLWithPath: own.path), to: prusa)
        func slicer(_ args: String) -> KhaytEngine.Slicer { .init(id: "p", name: "PrusaSlicer", path: prusa.path, args: args) }
        let stl = b.dir.appending(path: "cube.stl"), plain = try Self.project(b.dir, nil)
        try Data("solid c\nendsolid c\n".utf8).write(to: stl)
        let line = b.shop.words.callIt("mac.sf_no_settings", ["slicer": .string("PrusaSlicer")])
        b.shop.defaultSlicer = slicer("{output} {model}")
        for model in [stl, plain] {
            for sure in [nil, []] as [[String]?] {
                await b.shop.sliceAndSend(model, machineId: "PM1", startPrint: true, sure: sure)
                #expect(!b.sliced && b.problem?.hasSuffix(line) == true, "\(model.lastPathComponent): \(b.problem ?? "nothing said")")
            }
        }
        // A quote's figures, the shop's own settings, and a project that brings PrusaSlicer's.
        let out = b.dir.appending(path: "q.gcode")
        let ini = try Self.project(b.dir, "; printer_model = MK4S\n", member: "Metadata/Slic3r_PE.config")
        for (model, args, figures) in [(stl, "", true), (stl, "--load /a.ini {model}", false), (ini, "", false)] {
            try? FileManager.default.removeItem(at: out)
            try SlicerRun.slice(model, with: slicer(args), argv: [out.path], allowed: true, figuresOnly: figures)
            #expect(FileManager.default.fileExists(atPath: out.path), "\(model.lastPathComponent) \(args)")
        }
    }

    /// A stand-in named as Bambu Studio is; the real one is never started by a test.
    @Test("a project of several filaments without the lists Bambu Studio reads unchecked never starts it, nor for a quote")
    func shortLists() async throws {
        let b = try await Self.bench(Self.u1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let own = try #require(b.shop.defaultSlicer), studio = b.dir.appending(path: "BambuStudio")
        try FileManager.default.copyItem(at: URL(fileURLWithPath: own.path), to: studio)
        let lists = ["filament_prime_volume", "filament_prime_volume_nc", "filament_change_length",
                     "filament_change_length_nc", "filament_adhesiveness_category"]
        func config(_ filaments: Int, _ lengths: [Int?]) -> String {
            let values = zip(lists, lengths).compactMap { key, n in n.map { "\"\(key)\":[" + Array(repeating: "\"45\"", count: $0).joined(separator: ",") + "]" } }
            let colours = Array(repeating: "\"#FF0000\"", count: filaments).joined(separator: ",")
            return "{" + (["\"printer_model\":\"Snapmaker U1\"", "\"filament_colour\":[\(colours)]"] + values).joined(separator: ",") + "}"
        }
        let out = b.dir.appending(path: "q.gcode")
        func started(_ path: String, _ config: String) throws -> Bool {
            try? FileManager.default.removeItem(at: out)
            let slicer = KhaytEngine.Slicer(id: "b", name: "Bambu Studio", path: path, args: "")
            do { try SlicerRun.slice(try Self.project(b.dir, config), with: slicer, argv: [out.path], allowed: true, figuresOnly: true) }
            catch SlicerRun.Failure.studioLists(.short) {}
            return FileManager.default.fileExists(atPath: out.path)
        }
        let none: [Int?] = [nil, nil, nil, nil, nil], full: [Int?] = [2, 2, 2, 2, 2]
        #expect(try !started(studio.path, config(2, none)))
        for i in lists.indices {
            for short in [nil, 1] as [Int?] {
                var lengths = full
                lengths[i] = short
                #expect(try !started(studio.path, config(2, lengths)), Comment(rawValue: lists[i]))
            }
        }
        #expect(try started(studio.path, config(2, full)))
        #expect(try started(studio.path, config(1, none)), "one filament has no prime tower")
        #expect(try started(own.path, config(2, none)), "another slicer")

        // Settings nobody here can read: not started either, whatever the shop's own arguments load.
        let load = "--load-settings \"/x/machine.json;/x/process.json\" --slice 0 --outputdir {outdir} {model}"
        let whole = config(2, full), none3MF = b.dir.appending(path: "none.3mf")
        try Data("not a 3MF".utf8).write(to: none3MF)
        let files = [try Self.project(b.dir, String(whole.dropLast(20))), try Self.project(b.dir, "[1]", application: "BambuStudio-02.09.00.50"),
                     try Self.project(b.dir, whole + String(repeating: " ", count: 8 << 20)), none3MF]
        let engine = try #require(b.shop.engine)
        for file in files {
            let slicer = KhaytEngine.Slicer(id: "b", name: "Bambu Studio", path: studio.path, args: load)
            try? FileManager.default.removeItem(at: out)
            #expect(throws: SlicerRun.Failure.studioLists(.unread)) {
                try SlicerRun.slice(file, with: slicer, argv: [out.path], allowed: true, figuresOnly: true)
            }
            #expect(!FileManager.default.fileExists(atPath: out.path))
            let input = await SlicerRun.sliceInput(engine: engine, slicer: slicer, template: load, model: file, outDir: b.dir)
            #expect(input.stops && input.key == "slicer.bambu_model")
        }
        // A project Bambu Studio saved itself: the lists are named before anything else is asked; a project without settings, with the shop's own, as before.
        let slicer = KhaytEngine.Slicer(id: "b", name: "Bambu Studio", path: studio.path, args: load)
        let short = await SlicerRun.sliceInput(engine: engine, slicer: slicer, template: load, model: try Self.project(b.dir, config(2, none), application: "BambuStudio-02.09.00.50"), outDir: b.dir)
        #expect(short.stops && short.key == "slicer.bambu_lists")
        let bare = await SlicerRun.sliceInput(engine: engine, slicer: slicer, template: load, model: try Self.project(b.dir, nil), outDir: b.dir)
        #expect(!bare.stops)
    }

    @Test("a customer's quote is still sliced: its settings are gone, and only its figures are kept")
    func quoteStillSliced() async throws {
        let b = try await Self.bench("; filament used [g] = 57.18\n; estimated printing time (normal mode) = 2h 5m 0s\n")
        defer { try? FileManager.default.removeItem(at: b.dir) }
        b.shop.slicers = [try #require(b.shop.defaultSlicer)]
        b.shop.settingsValue = .object(["lanApi": .object(["intakeQuote": .object(["sliceUploads": .bool(true), "sliceWithId": .string("s")])])])
        // Another printer's start code, none at all, and a model with no settings.
        for config in [#"{"printer_model":"Snapmaker U1","machine_start_gcode":";===== machine: A1 ====="}"#, #"{"printer_model":"Snapmaker U1"}"#, nil] {
            let url = try Self.project(b.dir, config)
            let figures = await b.shop.sliceCustomerUpload(try Data(contentsOf: url), ext: "3mf")
            guard case .object(let o)? = figures else { Issue.record("no figures: \(config ?? "none")"); continue }
            #expect(o["filamentGrams"] == .number(57.18))
        }
        // The check itself steps aside for figures, whatever settings a slicer's own presets add.
        let foreign = try Self.project(b.dir, #"{"printer_model":"Snapmaker U1"}"#), out = b.dir.appending(path: "q.gcode")
        let slicer = try #require(b.shop.defaultSlicer)
        #expect(throws: SlicerRun.Failure.startCode(.missing)) { try SlicerRun.slice(foreign, with: slicer, argv: [out.path], allowed: true) }
        // Converted for a Bambu with two nozzles by an older Khayt.
        let nozzles = try Self.project(b.dir, #"{"printer_model":"Bambu Lab H2D","nozzle_diameter":["0.4"],"machine_start_gcode":";===== machine: H2D ====="}"#)
        #expect(throws: SlicerRun.Failure.startCode(.lists)) { try SlicerRun.slice(nozzles, with: slicer, argv: [out.path], allowed: true) }
        #expect(!FileManager.default.fileExists(atPath: out.path))
        let same = try Self.project(b.dir, #"{"printer_model":"Snapmaker U1"}"#)
        try SlicerRun.slice(same, with: slicer, argv: [out.path], allowed: true, figuresOnly: true)
        #expect(FileManager.default.fileExists(atPath: out.path))
    }

    @Test("Khayt's own slice keeps the start code it was given, or goes nowhere")
    func startCodeLost() async throws {
        let config = #"{"printer_model":"Snapmaker U1","machine_start_gcode":"PRINT_START A=\"b\"\nG28"}"#
        for (end, lost) in [("; machine_start_gcode = PRINT_START A=\\\"b\\\"\\nG28\n", false),
                            ("; machine_start_gcode = G28 ; home all axes\\nG1 Z5 F5000 ; lift nozzle\\n\n", true), ("", true)] {
            let b = try await Self.bench(Self.u1 + end)
            defer { try? FileManager.default.removeItem(at: b.dir) }
            // No settings of the shop's own, or there is nothing to compare.
            let tool = try #require(b.shop.defaultSlicer)
            b.shop.defaultSlicer = .init(id: tool.id, name: tool.name, path: tool.path, args: "{output} {model}")
            let line = b.shop.words.callIt("slicer.start_code_lost"), url = try Self.project(b.dir, config)
            await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true)
            #expect(b.sliced && b.problem != nil && b.problem?.hasSuffix(line) == lost, "\(end): \(b.problem ?? "nothing said")")
            // The shop's own arguments load settings of their own; a model with none has nothing to compare.
            let gcode = b.dir.appending(path: "made.txt"), own = try #require(b.shop.defaultSlicer)
            #expect(SlicerRun.look(at: gcode, of: url, slicer: .init(id: "o", name: "OrcaSlicer", path: own.path, args: "--load-settings /a.json {model}")).problem == nil)
            #expect(SlicerRun.look(at: gcode, of: try Self.project(b.dir, nil), slicer: own).problem == nil)
            // The weight of a slice that lost its settings is no quote (sliceCustomerUpload asks the same).
            #expect(SlicerRun.keptStartCode(try Data(contentsOf: gcode), of: url, slicer: own) == !lost)
        }
    }

    @Test("a file without a start code goes to no printer, by any road, and no tick lets it", arguments: [ForeignPrinter.Route.phone, .sheet])
    func noStartCode(_ route: ForeignPrinter.Route) async throws {
        let b = try await Self.bench(Self.u1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let engine = try #require(b.shop.engine), machine = try #require(b.shop.machines.first)
        let none = "; printer_model = Snapmaker U1\nG90\nM83\nG1 X10 Y10 E1\n"
        let plain = b.dir.appending(path: "part.gcode"), plate = b.dir.appending(path: "part.gcode.3mf")
        try Data(none.utf8).write(to: plain)
        try ZipWrite.archive([.init("[Content_Types].xml", Data("<Types/>".utf8)), .init("Metadata/plate_1.gcode", Data(("; printer_model = Snapmaker U1\nPRINT_START\nG1 X1 Y1 E1\n").utf8)),
                              .init("Metadata/plate_2.gcode", Data(none.utf8))]).write(to: plate)
        for file in [plain, plate] {
            #expect(await ForeignPrinter.facts(file).startCode == FileStart.none, "\(file.lastPathComponent)")
        }
        let answer = try #require(await b.shop.sendAnswer(plain, on: machine, engine: engine, route: route)?.answer)
        #expect(!answer.send && !answer.start && !answer.askStart)
        let found = try #require(answer.blocked.first { $0.code == "no-start-code" })
        let said = ForeignPrinter.said(found, route: route, for: machine, in: b.shop)
        #expect(said.contains(b.shop.words.callIt("sc.no_start")) && said.contains(b.shop.words.callIt("sc.no_start_hint", ["printer": .string("Big one")])), "\(said)")
        #expect(Shop.findingJSON(found) == .object(["code": .string("no-start-code"), "severity": .string("block"), "start": .string("none")]))
    }

    @Test("a slicer that refuses the settings is said in words, not as a number or a list")
    func refusedSettings() async throws {
        let b = try await Self.bench(Self.u1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let tool = b.dir.appending(path: "OrcaSlicer")
        try Data("#!/bin/sh\necho 'wall_filament: 0 not in range [1,9]'\nexit 238\n".utf8).write(to: tool)
        await b.shop.sliceAndSend(try Self.project(b.dir, nil), machineId: "PM1", startPrint: true)
        #expect(b.problem == b.shop.words.callIt("slicer.fail") + " " + b.shop.words.callIt("mac.sf_settings_refused"))
    }

    // MARK: - 2. After a slice Khayt ran

    @Test("a model whose slice came out for another printer is not sent, and no tick lets it")
    func slicedForAnother() async throws {
        let b = try await Self.bench(Self.a1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let url = try Self.project(b.dir, nil)
        for sure in [nil, [], ["Bambu Lab A1", "Bambu Lab A1 0.4 nozzle"]] as [[String]?] {
            await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true, sure: sure)
            #expect(b.sliced)
            #expect(b.problem == Self.says(b, "mac.sf_sliced_other"))
        }
    }

    @Test("a slice that does not say is not sent, and the sheet asks next time")
    func slicedUnknown() async throws {
        let b = try await Self.bench(Self.mute)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let url = try Self.project(b.dir, nil)
        await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true)
        #expect(b.problem == Self.says(b, "mac.sf_unknown"))
        #expect(b.shop.unsureSends[Shop.unsureKey(url, "PM1")]?.says == [])
        await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true, sure: [])
        #expect(b.problem != nil && b.problem != Self.says(b, "mac.sf_unknown"), "ticked: it goes on to the upload")
    }

    @Test("the tick answers for the text it was shown with, and for nothing else")
    func tickIsItsText() async throws {
        let home = "; printer_model = Workshop\nG28\n; machine_start_gcode = G28\n"
        let b = try await Self.bench(home)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let machine = try #require(b.shop.machines.first)
        let url = try Self.project(b.dir, #"{"printer_model":"Workshop","machine_start_gcode":"G28"}"#)
        #expect(ForeignPrinter.before(project: ["Workshop"], left: nil, for: machine, in: b.shop) == .notChecked(ask: true, says: ["Workshop"]))
        for shown in [[], ["Another"]] {
            await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true, sure: shown)
            #expect(!b.sliced && b.problem == Self.says(b, "mac.sf_unknown"), "\(shown)")
        }
        await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true, sure: ["Workshop"])
        #expect(b.sliced)
        #expect(b.problem != nil && b.problem != Self.says(b, "mac.sf_unknown") && b.problem != Self.says(b, "mac.sf_unmatched"), "it went on to the upload")
        // A model with no settings whose slice names a printer: that name is what is asked about.
        let bare = try Self.project(b.dir, nil)
        await b.shop.sliceAndSend(bare, machineId: "PM1", startPrint: true, sure: [])
        #expect(b.problem == Self.says(b, "mac.sf_unknown"), "nobody was shown that name: the sheet asks about it next")
        let left = await b.shop.unsureSays(bare, for: machine)
        #expect(left == ["Workshop"])
        #expect(ForeignPrinter.before(project: nil, left: left, for: machine, in: b.shop) == .notChecked(ask: true, says: ["Workshop"]))
        // Two names that disagree: no tick at all.
        let two = ["Bambu Lab A1", "Snapmaker U1 (0.4 nozzle)"]
        #expect(ForeignPrinter.before(project: nil, left: two, for: machine, in: b.shop) == .notChecked(ask: false, says: two))
        // Names that settle it leave no question: the file is sliced again, and stopped by what comes out.
        #expect(ForeignPrinter.before(project: nil, left: ["Creality K1 Max"], for: machine, in: b.shop) == .go)
    }

    @Test("where Khayt can't tell, it says how to settle it for good: the printer's model")
    func wayOut() throws {
        func row(_ model: String?) -> JSONValue { .object(model.map { ["printerModelName": .string($0)] } ?? ["name": .string("Bambu Lab A1")]) }
        #expect(PrinterIdentity.recorded(machineRow: row(nil)) == .none, "the printer's own label is not its model")
        #expect(PrinterIdentity.recorded(machineRow: row("Bambu Lab A1 workshop")) == .unclear)
        #expect(PrinterIdentity.recorded(machineRow: row("طابعة A1")) == .unclear)
        #expect(PrinterIdentity.recorded(machineRow: row("Bambu Lab A1")) == .known)
        for ask in [true, false] {
            #expect(ForeignPrinter.wayOut(.none, canAsk: ask) == "mac.sf_no_model")
            #expect(ForeignPrinter.wayOut(.known, canAsk: ask) == nil)
        }
        #expect(ForeignPrinter.wayOut(.unclear, canAsk: true) == "mac.sf_set_model")
        #expect(ForeignPrinter.wayOut(.unclear, canAsk: false) == nil, "the file's own names disagree: a model does not settle that")
    }

    @Test("a slice whose prime tower prints beside the bed is not sent")
    func towerOffBed() async throws {
        let b = try await Self.bench(Self.u1 + "; printable_area = 0x0,270x0,270x270,0x270\n;TYPE:Prime tower\nG1 X300 Y200 E1\n")
        defer { try? FileManager.default.removeItem(at: b.dir) }
        await b.shop.sliceAndSend(try Self.project(b.dir, nil), machineId: "PM1", startPrint: true)
        #expect(b.sliced && b.problem == b.shop.words.callIt("slicer.fail") + " " + b.shop.words.callIt("slicer.tower_off_bed"))
    }

    // MARK: - The sheet's Start, asked again at the moment of sending (review M1)

    /// What reached the "printer": the bytes, and whether it was started.
    @MainActor final class Sent { var text: String?, started: Bool?, during: (() -> Void)? }
    static func catching(_ b: Bench) -> Sent {
        let sent = Sent()
        b.shop.uploadInstead = { file, start, _ in
            sent.during?()
            sent.text = try String(contentsOf: file, encoding: .utf8)
            sent.started = start
            return PrinterSend.Sent(remoteName: "khayt.gcode", started: start)
        }
        return sent
    }

    @Test("a file sliced again under the same name while the sheet is open is not started without its warning")
    func changedAfterTheSheet() async throws {
        let b = try await Self.bench(Self.u1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let sent = Self.catching(b)
        let engine = try #require(b.shop.engine), machine = try #require(b.shop.machines.first)
        let file = b.dir.appending(path: "own.gcode")
        func put(_ text: String) throws { try Data(text.utf8).write(to: file) }
        func look() async throws -> SendRule.Answer { try #require(await b.shop.sendAnswer(file, on: machine, engine: engine, route: .sheet)).answer }
        // Checked, then sent as it was: started.
        try put(Self.u1)
        let clean = try await look()
        #expect(await b.shop.sendToPrinter(file, machineId: "PM1", startPrint: true, shown: clean) == .sent(started: true))
        #expect(sent.started == true && sent.text == Self.u1)
        // Sliced again meanwhile, for another printer or for one it does not name.
        for (text, line) in [(Self.a1, "mac.sc_sliced_for"), (Self.mute, "mac.sc_unnamed")] {
            try put(text)
            #expect(await b.shop.sendToPrinter(file, machineId: "PM1", startPrint: true, shown: clean) == .sent(started: false))
            #expect(sent.started == false && sent.text == text)
            let note = try #require(b.shop.sendNote)
            #expect(note.hasPrefix(Self.says(b, "mac.sf_not_started")) && note.contains(Self.says(b, line)), "\(note)")
            // The shop saw that very warning, and turned Start on: its word.
            let warned = try await look()
            #expect(warned.askStart)
            #expect(await b.shop.sendToPrinter(file, machineId: "PM1", startPrint: true, shown: warned) == .sent(started: true))
        }
        // One warning seen is not another: unnamed on screen, another printer's now.
        let unnamed = try await look()
        try put(Self.a1)
        #expect(await b.shop.sendToPrinter(file, machineId: "PM1", startPrint: true, shown: unnamed) == .sent(started: false))
        // Nothing known of what was on screen: nothing was shown.
        #expect(await b.shop.sendToPrinter(file, machineId: "PM1", startPrint: true) == .sent(started: false))
    }

    @Test("a check that could not be made starts nothing, and says so")
    func checkFailed() async throws {
        let b = try await Self.bench(Self.u1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let sent = Self.catching(b)
        let file = b.dir.appending(path: "own.gcode")
        try Data(Self.u1.utf8).write(to: file)
        b.shop.machineRows = []
        #expect(await b.shop.sendToPrinter(file, machineId: "PM1", startPrint: true) == .sent(started: false))
        #expect(sent.started == false)
        #expect(b.shop.sendNote == Self.says(b, "mac.sf_not_started") + " " + Self.says(b, "mac.sf_check_failed"))
    }

    @Test("the bytes that were checked are the bytes that are uploaded")
    func sameBytes() async throws {
        let b = try await Self.bench(Self.u1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let sent = Self.catching(b)
        let file = b.dir.appending(path: "own.gcode"), link = b.dir.appending(path: "link.gcode")
        for from in [file, link] {
            try Data(Self.u1.utf8).write(to: file)
            if from == link { try FileManager.default.createSymbolicLink(at: link, withDestinationURL: file) }
            // Written over after the check, a moment before the upload reads it.
            sent.during = { try? Data(Self.a1.utf8).write(to: file) }
            #expect(await b.shop.sendToPrinter(from, machineId: "PM1", startPrint: true) == .sent(started: true))
            #expect(sent.text == Self.u1, "\(from.lastPathComponent)")
        }
        // A file that is gone is said, and nothing is sent.
        sent.text = nil
        let gone = await b.shop.sendToPrinter(b.dir.appending(path: "gone.gcode"), machineId: "PM1", startPrint: true)
        guard case .failed = gone else { Issue.record("\(gone)"); return }
        #expect(sent.text == nil && b.problem != nil)
    }

    // MARK: - What a slice said is kept only while it holds (review M2)

    @Test("once the shop sets the printer's model, or changes the file or the slicer, Send works again")
    func unsureIsForgotten() async throws {
        let home = "; printer_model = Voron 2.4 350\nG28\n"
        for change in ["model", "file", "slicer"] {
            let b = try await Self.bench(home, model: nil)
            defer { try? FileManager.default.removeItem(at: b.dir) }
            let machine = try #require(b.shop.machines.first)
            let url = try Self.project(b.dir, nil), key = Shop.unsureKey(url, "PM1")
            await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true)
            #expect(await b.shop.unsureSays(url, for: machine) == ["Voron 2.4 350"], "\(change)")
            #expect(b.shop.unsureSends[key] != nil)
            switch change {
            case "model":
                let row = #"{"id":"PM1","name":"Big one","printerModelName":"Snapmaker U1","printerApi":{"type":"moonraker","host":"8.8.8.8"}}"#
                b.shop.machineRows = [try JSONValue.decode(JSONValue.self, from: Data(row.utf8))]
            case "file":
                try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: 1_000_000)], ofItemAtPath: url.path)
            default:
                let old = try #require(b.shop.defaultSlicer)
                b.shop.defaultSlicer = .init(id: old.id, name: old.name, path: old.path, args: old.args + " --other")
            }
            let left = await b.shop.unsureSays(url, for: machine)
            #expect(left == nil && b.shop.unsureSends[key] == nil, "\(change)")
            #expect(ForeignPrinter.before(project: nil, left: left, for: machine, in: b.shop) == .go, "\(change): the button stays off")
        }
    }

    @Test("a slice that names the printer after all takes the old question away")
    func unsureIsAnswered() async throws {
        let b = try await Self.bench(Self.mute)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let url = try Self.project(b.dir, nil)
        await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true)
        #expect(!b.shop.unsureSends.isEmpty)
        try Data(Self.u1.utf8).write(to: b.dir.appending(path: "made.txt"))
        await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true, sure: [])
        #expect(b.shop.unsureSends.isEmpty)
    }

    @Test("a finished slice that cannot be read is not sent")
    func unreadSlice() async throws {
        let b = try await Self.bench(Self.u1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        #expect(SlicerRun.look(at: b.dir.appending(path: "gone.gcode"), of: b.dir.appending(path: "x.stl")) == .init(problem: .unreadSlice))
        // A slicer that leaves its file closed to everybody.
        let tool = b.dir.appending(path: "OrcaSlicer"), made = b.dir.appending(path: "made.txt")
        try Data("#!/bin/sh\ncp '\(made.path)' \"$1\"\nchmod 000 \"$1\"\n".utf8).write(to: tool)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: tool.path)
        await b.shop.sliceAndSend(try Self.project(b.dir, nil), machineId: "PM1", startPrint: true)
        #expect(b.problem == b.shop.words.callIt("slicer.fail") + " " + b.shop.words.callIt("mac.sf_unread_slice"))
    }

    @Test("a slice that lost an object is not sent; one that may have is sent, not started")
    func objectsLeftOut() async throws {
        let settings = #"<config><object id="2"><metadata key="name" value="Lid.stl"/></object><object id="4"><metadata key="name" value="Wheel.stl"/></object><plate><metadata key="plater_id" value="1"/><model_instance><metadata key="object_id" value="2"/><metadata key="instance_id" value="0"/></model_instance><model_instance><metadata key="object_id" value="4"/><metadata key="instance_id" value="0"/></model_instance></plate></config>"#
        let model = #"<model><build><item objectid="2"/><item objectid="4"/></build></model>"#
        let both = "\n; printing object Lid.stl id:0 copy 0\nG1 X1\n; printing object Wheel.stl id:1 copy 0\nG1 X2\n"
        for (labels, sent) in [(both, true), (both.replacing("Wheel.stl id:1", with: "Lid.stl id:0"), nil), ("", false)] as [(String, Bool?)] {
            let b = try await Self.bench(Self.u1 + labels)
            defer { try? FileManager.default.removeItem(at: b.dir) }
            let caught = Self.catching(b), url = b.dir.appending(path: "plate.3mf")
            try ZipWrite.archive([.init("3D/3dmodel.model", Data(model.utf8)), .init("Metadata/model_settings.config", Data(settings.utf8))]).write(to: url)
            await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true)
            #expect(b.sliced && caught.started == sent, "\(labels)")
            if sent == nil {
                #expect(b.problem == b.shop.words.callIt("slicer.fail") + " " + b.shop.words.callIt("slicer.objects_left_out", ["n": .string("1")]) + " Wheel.stl")
            } else if sent == false {
                for key in ["sc.objects_unsure", "mac.sf_label_objects"] { #expect(b.shop.sendNote?.contains(b.shop.words.callIt(key)) == true, "\(key)") }
            }
        }
    }

    // MARK: - 3. A phone's send, 4. the sheet

    @Test("from a phone a file for another printer is held, whoever sliced it; the Mac's sheet warns")
    func phoneAndSheet() async throws {
        let b = try await Self.bench(Self.u1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let engine = try #require(b.shop.engine), machine = try #require(b.shop.machines.first)
        let file = b.dir.appending(path: "own.gcode")
        try Data(Self.a1.utf8).write(to: file)
        let outcome = await b.shop.sendToPrinter(file, machineId: "PM1", startPrint: true, byPhone: true)
        guard case .blocked = outcome else { Issue.record("not held: \(outcome)"); return }
        #expect(b.problem == Self.says(b, "mac.sc_sliced_for") + ". " + Self.says(b, "mac.sc_sliced_hint"))
        let phone = try #require(await b.shop.sendAnswer(file, on: machine, engine: engine, route: .phone)).answer
        #expect(!phone.send && phone.blocked.map(\.code) == ["sliced-for-other"])
        let sheet = try #require(await b.shop.sendAnswer(file, on: machine, engine: engine, route: .sheet)).answer
        #expect(sheet.send && sheet.askStart && !sheet.start)
        #expect(SendChecks.asksAnyway(sheet.findings ?? []))
        // Its own file: nothing to say, from either.
        try Data(Self.u1.utf8).write(to: file)
        let own = try #require(await b.shop.sendAnswer(file, on: machine, engine: engine, route: .phone)).answer
        #expect(own.start && own.findings?.isEmpty == true)
    }

    @Test("from a phone, a file that names no printer may be sent and never started; one nobody read has no findings")
    func phoneUnnamed() async throws {
        let b = try await Self.bench(Self.u1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let engine = try #require(b.shop.engine), machine = try #require(b.shop.machines.first)
        let file = b.dir.appending(path: "own.gcode")
        try Data(Self.mute.utf8).write(to: file)
        let started = await b.shop.sendToPrinter(file, machineId: "PM1", startPrint: true, byPhone: true)
        #expect(started == .blocked(Self.says(b, "mac.sf_unknown_phone")), "nothing sent, and no reason an older phone misreads")
        // Without a start it goes on to the upload, which refuses the public address.
        let only = await b.shop.sendToPrinter(file, machineId: "PM1", startPrint: false, byPhone: true)
        guard case .failed = only else { Issue.record("not tried: \(only)"); return }
        let answer = try #require(await b.shop.sendAnswer(file, on: machine, engine: engine, route: .phone)).answer
        #expect(answer.send && !answer.start && answer.findings?.map(\.code) == ["not-checked"])
        let held = try #require(await b.shop.sendAnswer(file, on: machine, engine: engine, route: .sheet)).answer
        #expect(held.send && held.askStart, "the sheet turns Start off until it is ticked")
        let nc = b.dir.appending(path: "own.nc")
        try Data(Self.u1.utf8).write(to: nc)
        let unread = try #require(await b.shop.sendAnswer(nc, on: machine, engine: engine, route: .phone)).answer
        #expect(unread.findings == nil && unread.send && !unread.start)
        let unreadHere = try #require(await b.shop.sendAnswer(nc, on: machine, engine: engine, route: .sheet)).answer
        #expect(unreadHere.send && unreadHere.askStart && !unreadHere.start)
    }

    @Test("a phone's start of a file that names no printer, or that nobody read, answers 422 blocked and sends nothing; without a start it goes on")
    func phoneAnswer() async throws {
        var root = PerfBook.synthesize(models: 1)
        root["printLog"] = .array([.object(["id": .string("S-1041"), "project": .string("P"), "status": .string("pending"),
                                            "parts": .array([.object(["id": .string("PT1"), "name": .string("a"), "printFileId": .string("pf000000000000")])])])])
        try await withPerfBook(root) { shop, _ in
            shop.phoneSends = PhoneSendLog(memoryOnly: true)
            // A public address: the upload refuses it before any network.
            let row = #"{"id":"PM1","name":"Big one","printerModelName":"Snapmaker U1","printerApi":{"type":"moonraker","host":"8.8.8.8"}}"#
            try await LanPhonePrinterSendTests.inBook(shop, printer: row)
            let library = try #require(shop.libraryRoots?.roots.first)
            let folder = URL(fileURLWithPath: library).appending(path: LibraryLocation.itemDirName("pf000000000000"))
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let job = try #require(shop.phoneSendJob("S-1041"))
            // The second one is this printer's own, and closed to Khayt.
            for (name, text, mode) in [("mute.gcode", Self.mute, 0o644), ("unread.gcode", Self.u1, 0o000)] {
                let file = folder.appending(path: name)
                try Data(text.utf8).write(to: file)
                try FileManager.default.setAttributes([.posixPermissions: mode], ofItemAtPath: file.path)
                let id = try #require(shop.phoneSendFiles(for: job).first { $0.url.lastPathComponent == name }?.id)
                let sendId = UUID().uuidString
                let held = await shop.phonePrinterSend("PM1", body: LanPhonePrinterSendTests.body(start: .bool(true), file: id, sendId: sendId),
                                                       who: LanPhonePrinterSendTests.me)
                let said = LanPhonePrinterSendTests.json(held.1)
                #expect(held.0 == 422 && said["reason"] == .string("blocked"), "\(name): \(held)")
                #expect(said["findings"] == .array([.object(["code": .string("not-checked"), "severity": .string("info")])]), "\(name)")
                #expect(shop.printerProblem["PM1"] == nil && shop.sendingTo["PM1"] == nil, "\(name): it went on to the printer")
            }
            // Any background work may reload the book here: this printer is in it, and stays.
            await shop.load(shop.source)
            #expect(shop.machines.map(\.id) == ["PM1"])
            let id = try #require(shop.phoneSendFiles(for: job).first { $0.url.lastPathComponent == "mute.gcode" }?.id)
            let sendId = UUID().uuidString
            let sent = await shop.phonePrinterSend("PM1", body: LanPhonePrinterSendTests.body(start: .bool(false), file: id, sendId: sendId),
                                                   who: LanPhonePrinterSendTests.me)
            #expect(sent.0 == 202, "\(sent)")
            var state: JSONValue? = .string("sending")
            for _ in 0..<200 where state == .string("sending") {
                try await Task.sleep(for: .milliseconds(20))
                state = LanPhonePrinterSendTests.json(shop.phonePrinterSendStatus(sendId, who: LanPhonePrinterSendTests.me).1)["state"]
            }
            #expect(state == .string("failed"), "the upload was tried, and refused the address")
        }
    }

    @Test("the printer checked is the printer sent to: a record turned into another one mid-reload is not checked, and starts nothing")
    func checkedIsSentTo() async throws {
        let b = try await Self.bench(Self.u1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let engine = try #require(b.shop.engine), machine = try #require(b.shop.machines.first)
        let file = b.dir.appending(path: "own.gcode")
        var sent: [(start: Bool, to: Machine)] = []
        b.shop.uploadInstead = { _, start, to in sent.append((start, to)); return PrinterSend.Sent(remoteName: "x.gcode", started: start) }
        func row(_ model: String, _ api: String, _ more: String = "") -> String {
            #"{"id":"PM1","name":"Renamed","printerModelName":"\#(model)","bed":{"x":270,"y":270,"z":270}\#(more),"printerApi":{\#(api)}}"#
        }
        func book(_ rows: String...) throws { b.shop.machineRows = try rows.map { try JSONValue.decode(JSONValue.self, from: Data($0.utf8)) } }
        let here = #""type":"moonraker","host":"8.8.8.8""#, there = #""type":"moonraker","host":"9.9.9.9""#
        // `machines` has the U1 already, `machineRows` still the A1 it was: the file is an A1's.
        try Data(Self.a1.utf8).write(to: file)
        try book(row("Bambu Lab A1", there))
        let phone = await b.shop.sendToPrinter(file, machineId: "PM1", startPrint: true, byPhone: true)
        #expect(sent.isEmpty, "nothing went to the U1")
        if case .blocked = phone {} else { Issue.record("not held: \(phone)") }
        sent = []
        let sheet = await b.shop.sendToPrinter(file, machineId: "PM1", startPrint: true)
        #expect(sheet == .sent(started: false) && sent.map(\.start) == [false], "from the sheet: sent, not started")
        // Any one difference, and two records with one id.
        try Data(Self.u1.utf8).write(to: file)
        let mine = row("Snapmaker U1", here)
        for (what, rows) in [("model", [row("Bambu Lab A1", here)]), ("address", [row("Snapmaker U1", there)]),
                             ("type", [row("Snapmaker U1", #""type":"octoprint","host":"8.8.8.8""#)]),
                             ("port", [row("Snapmaker U1", here + #","port":7126"#)]), ("serial", [row("Snapmaker U1", here + #","serial":"X1""#)]),
                             ("nozzle", [row("Snapmaker U1", here, #","nozzleDiameter":0.6"#)]), ("twice", [mine, mine]), ("gone", [])] {
            b.shop.machineRows = try rows.map { try JSONValue.decode(JSONValue.self, from: Data($0.utf8)) }
            let asked = await b.shop.sendAnswer(file, on: machine, engine: engine, route: .phone)
            #expect(asked == nil, "\(what)")
        }
        // The same printer, renamed, and its key sealed since.
        try book(row("Snapmaker U1", here + #","apiKey":"__enc__x""#, #","color":"red""#))
        let same = await b.shop.sendAnswer(file, on: machine, engine: engine, route: .phone)
        #expect(same != nil, "the same printer")
        // Turned into another printer AFTER the check, right before the upload: the file and the
        // start go to the printer that was checked, not to one looked up again.
        sent = []
        let other = try MjpegStreamTests.machine(row("Bambu Lab A1", there))
        let went = await b.shop.sendToPrinter(file, machineId: "PM1", startPrint: true, startGate: {
            b.shop.machines = [other]
            return nil
        }, byPhone: true)
        #expect(went == .sent(started: true) && sent.map(\.to) == [machine])
    }

    @Test("what `isPrinter` leaves out is still named so in the record")
    func leftOutFieldsExist() throws {
        let machine = try MjpegStreamTests.machine(#"{"id":"M","name":"P","printerApi":{"type":"moonraker"}}"#)
        let fields = Set(Mirror(reflecting: machine).children.compactMap(\.label))
        let api = Set(Mirror(reflecting: try #require(machine.printerApi)).children.compactMap(\.label))
        #expect(Machine.notThePrinter.isSubset(of: fields) && Machine.connectionSecrets.isSubset(of: api))
    }

    @Test("not asked is not a pass: a printer that is not in the book takes nothing from a phone or from Khayt's own slice")
    func notAsked() async throws {
        let b = try await Self.bench(Self.u1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        b.shop.machineRows = []
        let file = b.dir.appending(path: "own.gcode")
        try Data(Self.u1.utf8).write(to: file)
        for own in [false, true] {
            let outcome = await b.shop.sendToPrinter(file, machineId: "PM1", startPrint: false, byPhone: !own, route: .ownSlice(sure: nil))
            guard case .blocked = outcome else { Issue.record("\(outcome)"); continue }
        }
    }

    @Test("a .3mf is opened: whether there is G-code in it, and for which printer")
    func insideA3mf() async throws {
        let dir = ConverterTests.temp()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        func pack(_ name: String, plate: String?, info: String?, config: String?) throws -> URL {
            var members: [ZipWrite.Member] = [.init("3D/3dmodel.model", Data("<model/>".utf8))]
            if let plate { members.append(.init("Metadata/plate_1.gcode", Data(plate.utf8))) }
            if let info { members.append(.init("Metadata/slice_info.config", Data(info.utf8))) }
            if let config { members.append(.init("Metadata/project_settings.config", Data(config.utf8))) }
            let url = dir.appending(path: name)
            try ZipWrite.archive(members).write(to: url)
            return url
        }
        let n2s = #"<config><plate><metadata key="index" value="1"/><metadata key="printer_model_id" value="N2S"/></plate></config>"#
        let a1 = #"{"printer_model":"Bambu Lab A1"}"#, mini = #"{"printer_model":"Bambu Lab A1 mini"}"#
        let sliced = await ForeignPrinter.facts(try pack("a.gcode.3mf", plate: "G28\n", info: n2s, config: a1))
        #expect(sliced.read && sliced.sliced == true && sliced.printerNames == ["Bambu Lab A1", "N2S"])
        #expect(PrinterIdentity.verdict(file: sliced.printerNames, machine: ["Bambu Lab A1"]) == .same)
        #expect(PrinterIdentity.verdict(file: sliced.printerNames, machine: ["Bambu Lab A1 mini"]) == .other)
        // Changed after it was sliced: its two records disagree, so nobody can tell.
        let mixed = await ForeignPrinter.facts(try pack("b.gcode.3mf", plate: "G28\n", info: n2s, config: mini))
        #expect(PrinterIdentity.verdict(file: mixed.printerNames, machine: ["Bambu Lab A1"]) == .unknown)
        // Converted for the U1 after it was sliced: the A1's finished plate is still inside.
        let u1 = #"{"printer_model":"Snapmaker U1"}"#, u1Row: JSONValue = .object(["printerModelName": .string("Snapmaker U1")])
        for plate in [Self.a1, ";===== machine: A1 =========\nM1002 gcode_claim_action : 1\nG28\n"] {
            let old = await ForeignPrinter.facts(try pack("old.gcode.3mf", plate: plate, info: nil, config: u1))
            #expect(old.read && old.sliced == true)
            for route in [SendRule.Route.phone, .ownSlice] {
                let answer = SendRule.decide(route: route, file: old, machine: u1Row, found: [])
                #expect(!answer.blocked.isEmpty && !answer.start, "\(route) \(plate.prefix(20))")
            }
        }
        // A name proves nothing, and neither does an empty plate.
        let named = await ForeignPrinter.facts(try pack("c.gcode.3mf", plate: "", info: nil, config: a1))
        #expect(named.read && named.sliced == false)
        let broken = dir.appending(path: "d.gcode.3mf")
        try Data("not a zip".utf8).write(to: broken)
        #expect(await ForeignPrinter.facts(broken) == .init(name: "d.gcode.3mf", read: false))
    }

    @Test("only the app's own copy is taken away: a file in any other folder keeps its folder and everything in it")
    func thawKeepsAShopsFolder() async throws {
        let fm = FileManager.default
        // Two levels down: were the guard ever gone, the folder above everything handed over
        // here is this test's own, never the temporary folder every program shares.
        let base = fm.temporaryDirectory.appending(path: "thaw-\(UUID().uuidString)")
        let shop = base.appending(path: "shop")
        try fm.createDirectory(at: shop, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: base) }
        let mine = shop.appending(path: "part.gcode"), other = shop.appending(path: "other.txt")
        try Data("G1 X1".utf8).write(to: mine)
        try Data("kept".utf8).write(to: other)

        // The shop's own file, handed over by mistake; and folders that only look like ours.
        ForeignPrinter.thaw(mine)
        ForeignPrinter.thaw(shop)
        let lookalike = base.appending(path: "khayt-slice-\(UUID().uuidString)")
        let named = fm.temporaryDirectory.appending(path: "khayt-slice-of-\(UUID().uuidString)")
        defer { try? fm.removeItem(at: named) }
        for dir in [lookalike, named] {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            try Data("kept".utf8).write(to: dir.appending(path: "a.gcode"))
            ForeignPrinter.thaw(dir.appending(path: "a.gcode"))
            #expect(fm.fileExists(atPath: dir.appending(path: "a.gcode").path), Comment(rawValue: dir.lastPathComponent))
        }
        // A way out of our own folder is not in it.
        let own = try SlicerRun.scratch()
        defer { try? fm.removeItem(at: own) }
        ForeignPrinter.thaw(own.appending(path: "../\(base.lastPathComponent)/shop/part.gcode"))
        #expect(try Data(contentsOf: mine) == Data("G1 X1".utf8))
        #expect(try Data(contentsOf: other) == Data("kept".utf8))
        #expect(fm.fileExists(atPath: own.path))

        // And its own copy does go, folder and all, while the file it was made from stays.
        let copy = try await ForeignPrinter.frozen(mine).get()
        #expect(fm.fileExists(atPath: copy.path) && copy != mine)
        ForeignPrinter.thaw(copy)
        #expect(!fm.fileExists(atPath: copy.deletingLastPathComponent().path))
        #expect(fm.fileExists(atPath: mine.path))
    }

    @Test("a customer's quote asks whether the slicer kept the project's settings before it reads the weight")
    func quoteKeepsSettings() throws {
        let lan = MenuCoverageTests.source("LanServer.swift")
        let from = try #require(lan.range(of: "func sliceCustomerUpload(")), rest = lan[from.upperBound...]
        let asked = try #require(rest.range(of: "SlicerRun.keptStartCode(made, of: sliceable, slicer: slicer)"))
        let read = try #require(rest.range(of: "SlicerRun.totalsText(of: gcode)"))
        #expect(asked.lowerBound < read.lowerBound)
    }

    @Test("both of the phone's checks are the strict one, and the sheet's tick names its file and printer")
    func wiring() throws {
        let phone = MenuCoverageTests.source("Shop+PhonePrinterSend.swift")
        #expect(phone.matches(of: /await sendAnswer\(/).count == 2)
        #expect(phone.matches(of: /engine: engine, route: \.phone\)/).count == 2)
        let sheet = MenuCoverageTests.source("SendToPrinterSheet.swift")
        #expect(sheet.contains("set: { sureOf = $0 ? asking : \"\"; sureSays = says }"))
        #expect(sheet.contains("private var sure: Bool { !asking.isEmpty && sureOf == asking && sureSays == says }"))
        #expect(sheet.contains("|| checkedFor != asking"), "Send is on before the warning can show")
        #expect(sheet.contains("if startHeldFor != asked {"))
        #expect(sheet.contains("let askStart = found?.answer.askStart ?? true"), "a check that failed leaves Start on")
        #expect(sheet.contains("startPrint: go, jobId: jobId, shown: answer)"), "the send is not told what was on screen")
        // The copy is made before the check, and nothing after it knows the original.
        let door = MenuCoverageTests.source("Shop+Printers.swift")
        let from = try #require(door.range(of: "await ForeignPrinter.frozen(original)"))
        let check = try #require(door.range(of: "await blockingCheck(file, on: machine"))
        #expect(from.lowerBound < check.lowerBound)
        // Its name alone: the start is told to the phone under it.
        #expect(door[from.upperBound...].replacing("original.lastPathComponent", with: "").range(of: "original") == nil)
    }
}
