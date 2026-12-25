import Foundation
import Testing
@testable import KhaytCore

/// `PlateOnPrinter` against the desktop's own cases (`lib/slicer-presets.js plateFor`, `bedStaysCold`).
struct PlateOnPrinterTests {
    static func cases() throws -> [String: JSONValue] {
        let data = try Data(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "test/fixtures/build-plate-vectors.json"))
        guard case .object(let root) = try JSONValue.decode(JSONValue.self, from: data) else { return [:] }
        return root
    }

    @Test("the plate the slicer's own window starts with: the shared cases")
    func plate() throws {
        guard case .array(let rows)? = try Self.cases()["plate"] else { Issue.record("no cases"); return }
        #expect(rows.count >= 19)
        for item in rows {
            guard let row = SendRuleVectorTests.object(item) else { Issue.record("not a case"); continue }
            #expect(PlateOnPrinter.name(machine: SendRuleVectorTests.object(row["machine"]) ?? [:], model: SendRuleVectorTests.object(row["model"]))
                        == SendRuleVectorTests.text(row["plate"]), "\(SendRuleVectorTests.text(row["why"]) ?? "")")
        }
    }

    @Test("a bed that would stay cold: the shared cases")
    func cold() throws {
        guard case .array(let rows)? = try Self.cases()["cold"] else { Issue.record("no cases"); return }
        #expect(rows.count >= 14)
        for item in rows {
            guard let row = SendRuleVectorTests.object(item) else { Issue.record("not a case"); continue }
            let cold = PlateOnPrinter.staysCold(SendRuleVectorTests.object(row["filament"]) ?? [:], on: SendRuleVectorTests.text(row["plate"]) ?? "")
            #expect((row["cold"] == .bool(true)) == cold, "\(SendRuleVectorTests.text(row["why"]) ?? "")")
        }
    }

    @Test("the plates and their temperatures are the shared rule's")
    func keys() throws {
        let keys = SendRuleVectorTests.object(try Self.cases()["keys"]) ?? [:]
        #expect(keys.count == PlateOnPrinter.plates.count)
        for (name, key) in PlateOnPrinter.plates { #expect(keys[name] == .string(key)) }
    }
}
