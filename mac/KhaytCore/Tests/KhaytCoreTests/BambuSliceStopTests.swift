import Foundation
import Testing
@testable import KhaytCore

/// `BambuSliceStop` against the desktop's own cases (`lib/slicer-project.js bambuSliceStop`).
struct BambuSliceStopTests {
    @Test("what must not be sliced for a Bambu Lab printer: the shared cases")
    func vectors() throws {
        let data = try Data(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "test/fixtures/bambu-slice-stop-vectors.json"))
        guard case .object(let root) = try JSONValue.decode(JSONValue.self, from: data), case .array(let cases)? = root["cases"] else {
            Issue.record("no cases"); return
        }
        #expect(cases.count >= 20)
        for item in cases {
            guard let row = SendRuleVectorTests.object(item), let q = SendRuleVectorTests.object(row["in"]) else {
                Issue.record("a case without its question"); continue
            }
            var printers: [String] = []
            if case .array(let names)? = q["printers"] { printers = names.compactMap { SendRuleVectorTests.text($0) } }
            let answer = BambuSliceStop.reason(slicer: SendRuleVectorTests.text(q["slicerPath"]) ?? "", args: SendRuleVectorTests.text(q["args"]) ?? "",
                                               needsSettings: q["needsSettings"] == .bool(true), printers: printers,
                                               application: SendRuleVectorTests.text(q["application"]) ?? "")
            #expect(answer?.rawValue == SendRuleVectorTests.text(row["stop"]), "\(SendRuleVectorTests.text(row["why"]) ?? "")")
        }
    }
}
