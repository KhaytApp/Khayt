import Foundation
import Testing
@testable import KhaytCore

/// `FileStart` and what `SendRule` makes of it, against test/fixtures/file-start-vectors.json
/// (`lib/slicer-project.js fileStart`, `lib/send-checks.js sendRule`).
struct FileStartVectorTests {
    static func rows(_ key: String) throws -> [[String: JSONValue]] {
        let data = try Data(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "test/fixtures/file-start-vectors.json"))
        guard case .object(let root) = try JSONValue.decode(JSONValue.self, from: data), case .array(let list)? = root[key] else { return [] }
        return list.compactMap(SendRuleVectorTests.object)
    }

    @Test("how a finished file starts, up to its first extrusion")
    func starts() throws {
        let rows = try Self.rows("starts")
        #expect(rows.count >= 34)
        for row in rows {
            let gcode = try #require(SendRuleVectorTests.text(row["gcode"]))
            #expect(FileStart.of(gcode)?.rawValue == SendRuleVectorTests.text(row["start"]), "\(SendRuleVectorTests.text(row["why"]) ?? "?")")
        }
    }

    @Test("what each start means for a printer, on every road")
    func rule() throws {
        let rows = try Self.rows("rule")
        #expect(rows.count >= 18)
        for row in rows {
            let why = SendRuleVectorTests.text(row["why"]) ?? "?"
            let f = try #require(SendRuleVectorTests.object(row["file"]))
            let start = SendRuleVectorTests.text(f["startCode"]).flatMap(FileStart.init(rawValue:))
            let file = SendRule.File(name: "part.gcode", read: f["read"] == .bool(true), printerNames: SendRuleVectorTests.list(f["printerNames"]), startCode: start)
            let route = try #require(SendRule.Route(rawValue: SendRuleVectorTests.text(row["route"]) ?? ""))
            let got = SendRule.decide(route: route, seen: row["seen"] == .bool(true), sure: SendRuleVectorTests.shown(row["sure"]), file: file,
                                      machine: row["machine"], found: [])
            let hit = got.blocked.filter { $0.code == "no-start-code" }
            #expect(hit.map(\.start) == (row["stopped"] == .bool(true) ? [start?.rawValue] : []), "\(why)")
            if !hit.isEmpty { #expect(!got.send && !got.start && !got.askStart, "\(why)") }
        }
    }

    @Test("a byte-order mark before the first line changes nothing")
    func byteOrderMark() {
        #expect(FileStart.of("\u{FEFF}; machine_start_gcode = \nM109 S200\nG1 X1 Y1 E1\n") == .bare)
        #expect(FileStart.of("\u{FEFF}G28\nG1 X1 Y1 E1\n") == nil)
        #expect(FileStart.of("\u{FEFF}G1 X1 Y1 E1\n") == FileStart.none)
    }

    @Test("a macro named for a tool or a command is a start of its own")
    func macros() {
        for macro in ["T10_START", "T1_START", "G10AB", "M109_HEAT_ALL", "PRINT_START"] {
            #expect(FileStart.of(macro + "\nG1 X10 Y10 E1\n") == nil, "\(macro)")
        }
    }

    @Test("a long file: nothing is said when its first extrusion wasn't read, and its settings count from the end")
    func long() throws {
        #expect(FileStart.of("G1 X1 Y1\n", rest: "G1 X1 Y1\nG1 X1 Y1 E9\n") == nil)
        let generic = try #require(try Self.rows("starts").first { SendRuleVectorTests.text($0["start"]) == "generic" })
        let line = try #require(SendRuleVectorTests.text(generic["gcode"])?.split(separator: "\n").first { $0.hasPrefix("; machine_start_gcode = ") })
        #expect(FileStart.of("PRINT_START\nG1 X1 Y1 E1\n", rest: "x\n\(line)\n") == .generic)
        // The same code in a project for a Bambu Lab: it has none of its own.
        let code = JSONValue.string(String(line.dropFirst("; machine_start_gcode = ".count)).replacing("\\n", with: "\n"))
        #expect(StartCode.problem(.object(["printer_model": .string("Bambu Lab P1S"), "machine_start_gcode": code])) == .missing)
        #expect(StartCode.problem(.object(["printer_model": .string("Bambu Lab P1S"), "machine_start_gcode": .array([code, .string("G4 S1")])])) == nil)
    }

    @Test("the start code Khayt put in is the one that came out")
    func kept() {
        let own = JSONValue.object(["machine_start_gcode": .string("M104 S{first_layer_temperature[0]}\nG28 ; home\n\nSTART \"A\"")])
        func file(_ v: String) -> Data { Data("G28\n; machine_start_gcode = \(v)\n".utf8) }
        #expect(FileStart.kept(own, gcode: file(#"M104 S{first_layer_temperature[0]}\nG28 ; home\n\nSTART \"A\""#)))
        #expect(!FileStart.kept(own, gcode: file(#"G28 ; home all axes\nG1 Z5 F5000 ; lift nozzle\n"#)))
        #expect(!FileStart.kept(own, gcode: Data("G28\n".utf8)), "the slicer says nothing about it")
        #expect(FileStart.kept(.object(["machine_start_gcode": .string("")]), gcode: Data("G28\n".utf8)), "none was put in")
        #expect(FileStart.kept(nil, gcode: Data()))
    }
}
