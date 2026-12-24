import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/product-price-kept-vectors.json`.
struct ProductPriceKeptVectorTests {
    typealias V = DuplicateJobVectorTests

    @Test("a product's typed price stays the job's only while the job is just that product")
    func kept() throws {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("product-price-kept-vectors.json"))
        let cases = V.rows(V.obj(try JSONDecoder().decode(JSONValue.self, from: data))["cases"]).map { V.obj($0) }
        #expect(cases.count >= 13)
        func pieces(_ v: JSONValue?) -> [ProductPriceKept.Piece] {
            V.rows(v).map { V.obj($0) }.map { .init(id: $0["id"].map { V.str($0) }, qty: PartFigures.real($0["qty"])) }
        }
        for c in cases {
            #expect(JSONValue.bool(ProductPriceKept.stillProducts(taken: pieces(c["taken"]), parts: pieces(c["parts"])))
                    == c["want"], "\(V.str(c["why"]))")
        }
    }
}
