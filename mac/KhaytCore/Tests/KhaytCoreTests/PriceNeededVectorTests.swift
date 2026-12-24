import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/price-needed-vectors.json`: jobs whose price nobody has set.
struct PriceNeededVectorTests {

    typealias V = DuplicateJobVectorTests

    @Test("nil is a price, 0 included; a list, even an empty one, is a price still to be set")
    func needed() throws {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("price-needed-vectors.json"))
        let cases = V.rows(V.obj(try JSONDecoder().decode(JSONValue.self, from: data))["needed"]).map { V.obj($0) }
        #expect(cases.count >= 21)
        for c in cases {
            let got = PartFigures.priceNeeded(c["job"] ?? .null)
            let want = V.obj(c["needed"])["parts"].map { V.rows($0).map { V.str($0) } }
            #expect(got == want, "\(V.str(c["why"]))")
        }
    }
}
