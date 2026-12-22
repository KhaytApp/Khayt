import Foundation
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

    @Test("a finished file whose header names one printer and whose commands are another's")
    func finished() {
        let head = "; printer_model = Creality K1 Max\n"
        #expect(PrinterIdentity.model(inGcode: head) == "Creality K1 Max")
        #expect(StartCode.owner(of: head + ";===== machine: A1 =========\nG28\n", model: "Creality K1 Max") == "Bambu Lab A1")
        #expect(StartCode.owner(of: head + "START_PRINT\nG1 X1\n", model: "Creality K1 Max") == nil)
        #expect(StartCode.owner(of: ";===== machine: P1S =====\n", model: "Bambu Lab P1P") == nil)
        let file = SendRule.File(name: "a.gcode", read: true, printerNames: ["Creality K1 Max"], carries: "Bambu Lab A1")
        for route in SendRule.Route.allCases {
            let a = SendRule.decide(route: route, file: file, verdict: .same, found: [])
            #expect(a.send == (route == .window) && !a.start && a.askStart == (route == .window), "\(route)")
            #expect(a.findings?.map(\.model) == ["Bambu Lab A1"])
        }
    }
}
