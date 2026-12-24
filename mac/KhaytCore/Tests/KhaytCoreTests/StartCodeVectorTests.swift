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
        #expect(cases.count >= 45)
        for item in cases {
            guard let row = SendRuleVectorTests.object(item) else { continue }
            #expect(StartCode.problem(row["config"])?.rawValue == SendRuleVectorTests.text(row["problem"]), "\(SendRuleVectorTests.text(row["name"]) ?? "")")
        }
    }

    @Test("a blank start code is none for a Bambu Lab, and the shop's own choice for any other")
    func blank() {
        for blank in [JSONValue.string(""), .string("  \\n "), .array([.string("")]), .array([.string(" "), .string("\n")]), .array([])] {
            #expect(StartCode.problem(.object(["printer_model": .string("Bambu Lab P1S"), "machine_start_gcode": blank])) == .missing)
            #expect(StartCode.problem(.object(["printer_model": .string("Snapmaker U1"), "machine_start_gcode": blank])) == nil)
        }
        #expect(StartCode.problem(.object(["printer_model": .string("Bambu Lab P1S"), "machine_start_gcode": .string("G28")])) == nil)
    }

    @Test("a finished file: the vectors the desktop's foreignCode is held to")
    func finishedVectors() throws {
        let data = try Data(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "test/fixtures/start-code-vectors.json"))
        guard case .object(let root) = try JSONValue.decode(JSONValue.self, from: data), case .array(let cases)? = root["finished"] else {
            Issue.record("no cases"); return
        }
        #expect(cases.count >= 5)
        for item in cases {
            guard let row = SendRuleVectorTests.object(item), let text = SendRuleVectorTests.text(row["text"]) else { continue }
            #expect(.bool(StartCode.owner(of: text, model: SendRuleVectorTests.text(row["model"]) ?? "") != nil) == row["foreign"], "\(SendRuleVectorTests.text(row["name"]) ?? "")")
        }
    }

    /// Every mark against every make, beside the desktop's own answer: a mark the Swift list
    /// lacks, or one that takes a printer's own code for another's, shows here.
    @Test("foreignCode: every mark on every make, as the desktop answers")
    func everyMark() throws {
        let js = try #require(JSContext())
        js.evaluateScript(try String(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "lib/slicer-project.js"), encoding: .utf8))
        let lib = try #require(js.evaluateScript("KhaytSlicerProject.foreignCode"))
        #expect(!lib.isUndefined)
        let lines = ["M1002 gcode_claim_action : 1", "m1002 judge_flag x", "M1002 S1", "M971 S11", "M971 X", "M622 J1", "M620 S1A", "M620 T1", "M142 P1 R35", "M142 P10",
                     "M400 U1", "M400 U10", "M400", "G1 X-48.2 F3000", "G0 X-48", "G1  X-48 E1", "G1 X-480", "G1 X-4 Y8", "G1 Y1 X-48", "G2 X-48", "G9111 bedTemp=60", "G91110", "G91",
                     "SM_PRINT_AUTO_FEED", "SM_PRINT_", "DEFECT_DETECTION_START", "ROUGHLY_CLEAN_NOZZLE_X", "TOOL_CHANGE_START T=1", "TOOL_CHANGE_STARTED",
                     "DISABLE_ALL_SENSOR", "DISABLE_BOX_HEATER", "CLEAR_OOZE", "CLEAR_OOZES", "START_PRINT EXTRUDER_TEMP=220", "START_PRINT BED_TEMP=60", "PRINT_START",
                     "  {if x > 1} M400 U1", "{if a}G1 X-48.2{endif}", "\tM971 S1", "; M971 S1", ";===== machine: A1 mini ====", ";==== H2D 2026", "; ===== X1C", ";===== A10 ====", " ;===== machine: A1 ="]
        let models = ["", "Bambu Lab A1", "Bambu Lab A1 mini", "Bambu Lab P1P 0.4 nozzle", "Bambu Lab X1 Carbon", "Bambu Lab H2D Pro", "Bambu Lab", "Snapmaker U1", "Snapmaker J1", "Snapmaker U10",
                      "Anycubic Kobra S1", "Qidi Q2", "QIDI X-Plus 4", "Creality K1 Max", "Crealityish", "Cubicon Style", "Tiertime UP600", "Voron 2.4 350", " Snapmaker U1 "]
        for model in models {
            for line in lines {
                for named in ["", "0.20mm Standard @Creality K1Max", "Crealitylike", "0.2 @Voron"] {
                    let text = "G28\n" + line + "\nG1 X1 Y1\n"
                    let want = lib.call(withArguments: [text, model, named])?.toBool()
                    #expect(want == (StartCode.owner(of: text, model: model, named: named) != nil), "\(model) | \(line) | \(named)")
                }
            }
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
