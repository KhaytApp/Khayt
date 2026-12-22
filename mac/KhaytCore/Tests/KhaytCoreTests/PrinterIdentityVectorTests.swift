import Foundation
import Testing
@testable import KhaytCore

/// `PrinterIdentity` against test/fixtures/printer-identity-vectors.json: the names
/// slicers really write (Orca and Bambu Studio's presets, PrusaSlicer's codes).
struct PrinterIdentityVectorTests {
    static func rows() throws -> [[String: JSONValue]] {
        let data = try Data(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "test/fixtures/printer-identity-vectors.json"))
        guard case .object(let root) = try JSONValue.decode(JSONValue.self, from: data), case .array(let list)? = root["vectors"] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    static func list(_ v: JSONValue?) -> [String] {
        guard case .array(let a)? = v else { return [] }
        return a.compactMap { if case .string(let s) = $0 { return s }; return nil }
    }

    @Test("same printer, another printer, or nobody can tell")
    func vectors() throws {
        let rows = try Self.rows()
        #expect(rows.count >= 40)
        for row in rows {
            guard case .string(let want)? = row["verdict"], case .string(let name)? = row["name"] else { Issue.record("row"); continue }
            let file = Self.list(row["file"]), machine = Self.list(row["machine"])
            let got = PrinterIdentity.verdict(file: file, machine: machine, name: name)
            #expect(got.rawValue == want, "\(file) on \(machine) (\(name))")
        }
    }

    @Test("the names in a sliced file's comments and in a project")
    func names() {
        let orca = "G28\n; printer_model = Bambu Lab A1\n; printer_settings_id = \"Bambu Lab A1 0.4 nozzle\"\n; printer_model_id = N2S\n"
        #expect(PrinterIdentity.names(inGcode: orca) == ["Bambu Lab A1", "Bambu Lab A1 0.4 nozzle"])
        #expect(PrinterIdentity.names(inGcode: ";TARGET_MACHINE.NAME:Creality Ender-3\nG28\n") == ["Creality Ender-3"])
        #expect(PrinterIdentity.names(inGcode: "; printer_model = \nG1 X1\n").isEmpty)
        #expect(PrinterIdentity.names(inProject: .object(["printer_model": .string("Snapmaker U1")])) == ["Snapmaker U1"])
        #expect(PrinterIdentity.names(inProject: nil).isEmpty)
    }

    @Test("another printer is raised, the same one is not warned about, and a phone's send is held")
    func judged() {
        typealias F = KhaytEngine.SendFinding
        func shared(_ bed: F.Size? = nil) -> KhaytEngine.SendCheck {
            .init(findings: [.init(code: "sliced-for-other", severity: "warn", slot: nil, want: nil, have: nil, model: "COREONE", bed: bed, over: nil)])
        }
        let mine = F.Size(x: 250, y: 220, z: 270)
        #expect(shared().judged(.same, model: nil, machineBed: mine, strict: true).findings.isEmpty)
        // The names match but the file's bed is bigger: still said, and a phone's send held.
        let big = shared(.init(x: 360, y: 360, z: 360))
        #expect(big.judged(.same, model: nil, machineBed: mine, strict: false).findings.first?.severity == "warn")
        #expect(big.judged(.same, model: nil, machineBed: mine, strict: true).findings.first?.blocks == true)
        let clean = KhaytEngine.SendCheck()
        #expect(clean.judged(.other, model: "Bambu Lab A1", machineBed: mine, strict: false).findings.map(\.severity) == ["warn"])
        let held = clean.judged(.other, model: "Bambu Lab A1", machineBed: mine, strict: true).findings
        #expect(held.map(\.blocks) == [true] && held.first?.model == "Bambu Lab A1")
        #expect(clean.judged(.unknown, model: nil, machineBed: mine, strict: true).findings.isEmpty)
    }
}
