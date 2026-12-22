import Foundation
import Testing
@testable import KhaytCore

/// The one send rule (`lib/send-checks.js`), against the vectors every app answers:
/// test/fixtures/send-rule-vectors.json. The names are the ones slicers really write.
struct SendRuleVectorTests {
    static func rows(_ section: String) throws -> [[String: JSONValue]] {
        let data = try Data(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "test/fixtures/send-rule-vectors.json"))
        guard case .object(let root) = try JSONValue.decode(JSONValue.self, from: data), case .array(let list)? = root[section] else { return [] }
        return list.compactMap(Self.object)
    }
    static func object(_ v: JSONValue?) -> [String: JSONValue]? { if case .object(let o)? = v { return o }; return nil }
    static func text(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func list(_ v: JSONValue?) -> [String] {
        guard case .array(let a)? = v else { return [] }
        return a.compactMap { Self.text($0) }
    }

    @Test("samePrinter: same, another, or nobody can tell")
    func samePrinter() throws {
        let rows = try Self.rows("samePrinter")
        #expect(rows.count >= 60)
        for row in rows {
            let file = Self.list(row["file"]), machine = Self.list(row["machine"]), name = Self.text(row["name"]) ?? ""
            let got = PrinterIdentity.verdict(file: file, machine: machine, name: name)
            #expect(got.rawValue == Self.text(row["verdict"]), "\(file) on \(machine) (\(name))")
        }
    }

    @Test("beforeSlice: another printer's project is converted first")
    func beforeSlice() throws {
        let rows = try Self.rows("beforeSlice")
        #expect(rows.count >= 5)
        for row in rows {
            let want = Self.object(row["want"]) ?? [:]
            let got = SendRule.convertFirst(Self.list(row["names"]), machine: row["machine"])
            #expect((got == nil) == (want["ok"] == .bool(true)) && got == Self.text(want["model"]), "\(row["why"] ?? .null)")
        }
    }

    @Test("sendRule: may it go, may it start, by who is sending")
    func rule() async throws {
        let engine = try KhaytEngine()
        let rows = try Self.rows("rule")
        #expect(rows.count >= 33)
        for row in rows {
            let why = "\(Self.text(row["why"]) ?? "?")"
            guard let f = Self.object(row["file"]), let name = Self.text(f["name"]), let machine = row["machine"],
                  let want = Self.object(row["want"]) else { Issue.record("row: \(why)"); continue }
            var sliced: Bool?
            if case .bool(let b)? = f["sliced"] { sliced = b }
            let read = f["read"] == .bool(true)
            let names = Self.list(f["printerNames"])
            let file = SendRule.File(name: name, read: read, printerNames: names, sliced: sliced)
            // Nothing is said about contents nobody read, as `sendAnswer` asks it.
            let said = try await engine.sendChecksVector(file: read ? .object(f) : .object(["name": .string(name)]), machine: machine, loaded: nil)
            let found = try JSONDecoder().decode([KhaytEngine.SendFinding].self, from: JSONEncoder().encode(said))
            let got = SendRule.decide(route: SendRule.Route(rawValue: Self.text(row["route"]) ?? "") ?? .auto,
                                      seen: row["seen"] == .bool(true), file: file,
                                      verdict: PrinterIdentity.verdict(file: names, machineRow: machine), found: found)
            #expect(want["send"] == .bool(got.send) && want["start"] == .bool(got.start) && want["askStart"] == .bool(got.askStart), "\(why): \(got)")
            #expect(Self.short(got.findings) == Self.short(want["findings"]), "\(why)")
            #expect(Self.short(got.blocked) == Self.short(want["blocked"]), "\(why)")
        }
    }
    /// "code:severity:model" for each; nil for no findings at all.
    static func short(_ f: [KhaytEngine.SendFinding]?) -> [String]? { f?.map { "\($0.code):\($0.severity):\($0.model ?? "")" } }
    static func short(_ v: JSONValue?) -> [String]? {
        guard case .array(let a)? = v else { return nil }
        return a.map { let o = object($0) ?? [:]; return "\(text(o["code"]) ?? ""):\(text(o["severity"]) ?? ""):\(text(o["model"]) ?? "")" }
    }

    @Test("the engine's own checks and this rule name the same printer")
    func engineAgrees() async throws {
        let engine = try KhaytEngine()
        for row in try Self.rows("samePrinter") {
            let file = Self.list(row["file"]), machine = Self.list(row["machine"])
            var o: [String: JSONValue] = ["name": row["name"] ?? .string("")]
            if let m = machine.first { o["printerModelName"] = .string(m) }
            if machine.count > 1 { o["printerModel"] = .string(machine[1]) }
            let check = try await engine.sendCheck(fileName: "a.gcode", gcodeText: "G28\n", printerNames: file, machine: .object(o), loaded: nil)
            #expect(check.findings.contains { $0.code == "sliced-for-other" } == (PrinterIdentity.verdict(file: file, machineRow: .object(o)) == .other), "\(file) on \(machine)")
        }
    }

    @Test("the names in a sliced file's comments and in a project")
    func names() {
        let orca = "G28\n; printer_model = Bambu Lab A1\n; printer_settings_id = \"Bambu Lab A1 0.4 nozzle\"\n; printer_model_id = N2S\n"
        #expect(PrinterIdentity.names(inGcode: orca) == ["Bambu Lab A1", "Bambu Lab A1 0.4 nozzle"])
        #expect(PrinterIdentity.names(inGcode: ";TARGET_MACHINE.NAME:Creality Ender-3\nG28\n") == ["Creality Ender-3"])
        #expect(PrinterIdentity.names(inGcode: "; printer_model = \nG1 X1\n").isEmpty)
        #expect(PrinterIdentity.names(inGcode: "; printer_model_id = N2S\n").isEmpty)
        #expect(PrinterIdentity.names(inProject: .object(["printer_model": .string("Snapmaker U1")])) == ["Snapmaker U1"])
        #expect(PrinterIdentity.names(inProject: nil).isEmpty)
    }
}
