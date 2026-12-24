import Foundation
import Testing
@testable import KhaytCore

/// `NozzleSize` against the cases it shares with the desktop.
struct NozzleSizeTests {
    @Test("which nozzle size a profile may be chosen by: the shared cases")
    func vectors() throws {
        let data = try Data(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "test/fixtures/nozzle-size-vectors.json"))
        guard case .object(let root) = try JSONValue.decode(JSONValue.self, from: data), case .array(let cases)? = root["cases"] else {
            Issue.record("no cases"); return
        }
        #expect(cases.count >= 20)
        func number(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }
        func numbers(_ v: JSONValue?) -> [Double?] { if case .array(let a)? = v { return a.map { number($0) } }; return [] }
        for item in cases {
            guard let row = SendRuleVectorTests.object(item), let q = SendRuleVectorTests.object(row["in"]) else {
                Issue.record("a case without its question"); continue
            }
            let want: NozzleSize = switch SendRuleVectorTests.text(row["stop"]) {
            case "unknown": .unknown
            case "disagree": .disagree(numbers(row["sizes"]).compactMap { $0 })
            default: .known(number(row["size"]) ?? -1)
            }
            let answer = NozzleSize.of(reported: numbers(q["reported"]), name: SendRuleVectorTests.text(q["name"]) ?? "", stored: number(q["stored"]))
            #expect(answer == want, "\(SendRuleVectorTests.text(row["why"]) ?? "")")
        }
    }
}
