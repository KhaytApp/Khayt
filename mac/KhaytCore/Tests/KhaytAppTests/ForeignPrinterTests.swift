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
        var problem: String? { shop.printerProblem["PM1"] }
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
        let made = dir.appending(path: "made.txt"), ran = dir.appending(path: "ran.txt"), tool = dir.appending(path: "PrusaSlicer")
        try Data(output.utf8).write(to: made)
        try Data("#!/bin/sh\ntouch '\(ran.path)'\ncp '\(made.path)' \"$1\"\n".utf8).write(to: tool)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: tool.path)
        shop.defaultSlicer = .init(id: "s", name: "PrusaSlicer", path: tool.path, args: "{output} {model}")
        return Bench(shop: shop, dir: dir, ran: ran)
    }

    /// A 3MF, with a project's settings when `config` is given.
    static func project(_ dir: URL, _ config: String?, member: String = "Metadata/project_settings.config") throws -> URL {
        let url = dir.appending(path: "plate-\(UUID().uuidString.prefix(6)).3mf")
        var members: [ZipWrite.Member] = [.init("[Content_Types].xml", Data("<Types/>".utf8)), .init("3D/3dmodel.model", Data("<model/>".utf8))]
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
        await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true, sure: true)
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
        await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true, sure: true)
        #expect(b.sliced, "the shop said it is for this printer")
    }

    @Test("this printer's own project, and a model with no settings, go on to the upload")
    func ownProject() async throws {
        for config in [#"{"printer_model":"Snapmaker U1","printer_settings_id":"Snapmaker U1 (0.2 nozzle)"}"#, nil] {
            let b = try await Self.bench(Self.u1)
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

    // MARK: - 2. After a slice Khayt ran

    @Test("a model whose slice came out for another printer is not sent, and no tick lets it")
    func slicedForAnother() async throws {
        let b = try await Self.bench(Self.a1)
        defer { try? FileManager.default.removeItem(at: b.dir) }
        let url = try Self.project(b.dir, nil)
        for sure in [false, true] {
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
        #expect(b.shop.unsureSends == [Shop.unsureKey(url, "PM1")])
        await b.shop.sliceAndSend(url, machineId: "PM1", startPrint: true, sure: true)
        #expect(b.problem != nil && b.problem != Self.says(b, "mac.sf_unknown"), "ticked: it goes on to the upload")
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
        let phone = try #require(await b.shop.sendFindings(file, on: machine, engine: engine, strict: true))
        #expect(phone.first { $0.code == "sliced-for-other" }?.blocks == true)
        let sheet = try #require(await b.shop.sendFindings(file, on: machine, engine: engine))
        #expect(sheet.first { $0.code == "sliced-for-other" }?.severity == "warn")
        #expect(!SendChecks.holds(sheet) && SendChecks.asksAnyway(sheet))
        // Its own file: nothing to say, from either.
        try Data(Self.u1.utf8).write(to: file)
        let own = try #require(await b.shop.sendFindings(file, on: machine, engine: engine, strict: true))
        #expect(!own.contains { $0.code == "sliced-for-other" })
    }

    @Test("both of the phone's checks are the strict one, and the sheet's tick names its file and printer")
    func wiring() throws {
        let phone = MenuCoverageTests.source("Shop+PhonePrinterSend.swift")
        #expect(phone.matches(of: /await sendFindings\(/).count == 2)
        #expect(phone.matches(of: /engine: engine, strict: true\)/).count == 2)
        let sheet = MenuCoverageTests.source("SendToPrinterSheet.swift")
        #expect(sheet.contains("set: { sureOf = $0 ? asking : \"\" }"))
        #expect(sheet.contains("private var sure: Bool { !asking.isEmpty && sureOf == asking }"))
        #expect(sheet.contains("|| checkedFor != asking"), "Send is on before the warning can show")
        #expect(sheet.contains("if foreign, !startHeld { startHeld = true; start = false }"))
    }
}
