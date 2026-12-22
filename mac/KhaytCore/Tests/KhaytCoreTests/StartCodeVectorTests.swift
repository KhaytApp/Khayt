import Foundation
import JavaScriptCore
import Testing
@testable import KhaytCore

/// `StartCode` against test/fixtures/start-code-vectors.json (`lib/slicer-project.js`).
struct StartCodeVectorTests {
    @Test("whose start code a project carries")
    func vectors() throws {
        let data = try Data(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "test/fixtures/start-code-vectors.json"))
        guard case .object(let root) = try JSONValue.decode(JSONValue.self, from: data), case .array(let cases)? = root["cases"] else {
            Issue.record("no cases"); return
        }
        #expect(cases.count >= 23)
        for item in cases {
            guard let row = SendRuleVectorTests.object(item) else { continue }
            #expect(StartCode.problem(row["config"])?.rawValue == SendRuleVectorTests.text(row["problem"]), "\(SendRuleVectorTests.text(row["name"]) ?? "")")
        }
    }

    @Test("PrusaSlicer given an Orca project slices the shape with bare defaults")
    func family() throws {
        let orca: JSONValue = .object(["printer_model": .string("Snapmaker U1"), "machine_start_gcode": .string("PRINT_START")])
        func ask(_ config: JSONValue?, _ path: String, args: String = "", prusa: Bool = false) -> StartCode.Problem? {
            StartCode.problem(config, slicer: path, args: args, prusa: prusa)
        }
        #expect(ask(orca, "/Applications/PrusaSlicer.app") == .missing)
        #expect(ask(orca, "/x/PrusaSlicer", args: "--load /a.ini {model}") == nil)
        #expect(ask(orca, "/x/PrusaSlicer", args: "--loader") == .missing)
        #expect(ask(orca, "/x/PrusaSlicer", prusa: true) == nil)
        #expect(ask(nil, "/x/PrusaSlicer") == nil)
        #expect(ask(orca, "/x/OrcaSlicer") == nil)
        let js = try #require(JSContext())
        js.evaluateScript(try String(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "lib/slicers.js"), encoding: .utf8))
        let lib = try #require(js.evaluateScript("KhaytSlicers.slicerFamily"))
        for path in ["/Applications/OrcaSlicer.app", "/a/Snapmaker Orca.app/", "C:\\x\\bambu-studio.EXE", "/a/ELEGOO Cura.app", "/a/SuperSlicer", "/a/slic3r.AppImage",
                     "/a/QIDIStudio", "/a/Creality Print", "/a/AnycubicSlicerNext", "/orca/other-tool", "/a/eufyMake Studio", "/a/SovolPrint", ""] {
            #expect(lib.call(withArguments: [path])?.toString() == StartCode.family(slicer: path).rawValue, "\(path)")
        }
    }

    @Test("a prime tower that prints beside the bed")
    func tower() throws {
        let data = try Data(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "test/fixtures/prime-tower-vectors.json"))
        guard case .object(let root) = try JSONValue.decode(JSONValue.self, from: data), case .array(let cases)? = root["off"] else {
            Issue.record("no cases"); return
        }
        #expect(cases.count >= 8)
        for item in cases {
            guard let row = SendRuleVectorTests.object(item), let gcode = SendRuleVectorTests.text(row["gcode"]) else { continue }
            #expect(.bool(StartCode.towerOffBed(Data(gcode.utf8))) == row["off"], "\(SendRuleVectorTests.text(row["name"]) ?? "")")
        }
    }

    @Test("a finished file whose header names one printer and whose commands are another's")
    func finished() {
        let head = "; printer_model = Creality K1 Max\n"
        #expect(PrinterIdentity.model(inGcode: head) == "Creality K1 Max")
        #expect(StartCode.owner(of: head + ";===== machine: A1 =========\nG28\n", model: "Creality K1 Max") == "Bambu Lab A1")
        #expect(StartCode.owner(of: head + "START_PRINT\nG1 X1\n", model: "Creality K1 Max") == nil)
        #expect(StartCode.owner(of: ";===== machine: P1S =====\n", model: "Bambu Lab P1P") == nil)
        let file = SendRule.File(name: "a.gcode", read: true, printerNames: ["Creality K1 Max"], carries: "Bambu Lab A1")
        for route in SendRule.Route.allCases {
            let a = SendRule.decide(route: route, file: file, machine: .object(["printerModelName": .string("Creality K1 Max")]), found: [])
            #expect(a.send == (route == .window) && !a.start && a.askStart == (route == .window), "\(route)")
            #expect(a.findings?.map(\.model) == ["Bambu Lab A1"])
        }
    }
}
