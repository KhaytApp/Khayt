import Foundation
import Testing
@testable import KhaytCore

/// `VatShown` against test/fixtures/vat-shown-vectors.json, the desktop's cases.
struct VatShownVectorTests {
    typealias V = LinkedFolderListVectorTests

    @Test("what Settings shows for VAT is what the bills carry")
    func shown() throws {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("vat-shown-vectors.json"))
        guard case .object(let v) = try JSONDecoder().decode(JSONValue.self, from: data) else { Issue.record("no cases"); return }
        let cases = V.cases(v, "shown")
        #expect(cases.count >= 15)
        for c in cases {
            guard case .object(let settings)? = c["settings"] else { Issue.record("no settings"); continue }
            let got = VatShown(settings), name = V.str(c["name"]) ?? ""
            #expect(got.on == V.bool(c["on"]), "\(name)")
            #expect(JSONValue.number(got.rate) == c["rate"], "\(name)")
            #expect(got.line?.rawValue == V.str(c["line"]), "\(name)")
            #expect(got.percent.map(JSONValue.number) == c["percent"], "\(name)")
        }
    }
}
