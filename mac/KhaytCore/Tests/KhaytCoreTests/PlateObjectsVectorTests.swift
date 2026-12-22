import Foundation
import Testing
@testable import KhaytCore

/// `PlateObjects` against test/fixtures/objects-left-out-vectors.json (`lib/slicer-project.js objectsLeftOut`).
struct PlateObjectsVectorTests {
    @Test("which objects of a plate are not in its slice")
    func vectors() throws {
        let data = try Data(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "test/fixtures/objects-left-out-vectors.json"))
        guard case .object(let root) = try JSONValue.decode(JSONValue.self, from: data), case .array(let cases)? = root["cases"] else {
            Issue.record("no cases"); return
        }
        #expect(cases.count >= 17)
        func text(_ v: JSONValue?) -> String? { if case .string(let s)? = v { s } else { nil } }
        func number(_ v: JSONValue?) -> Int? { if case .number(let n)? = v { Int(n) } else { nil } }
        for item in cases {
            guard case .object(let row) = item, let gcode = text(row["gcode"]), case .object(let want)? = row["want"], case .array(let names)? = want["names"] else {
                Issue.record("not a case: \(item)"); continue
            }
            let got = PlateObjects.leftOut(gcode: Data(gcode.utf8), settings: text(row["modelSettings"]) ?? text(root["modelSettings"]) ?? "",
                                           build: text(row["build"]) ?? "", plate: number(row["plate"]) ?? 1)
            #expect(got == .init(left: number(want["left"]) ?? -1, names: names.compactMap(text), unsure: want["unsure"] == .bool(true)), "\(text(row["name"]) ?? "")")
        }
    }
}
