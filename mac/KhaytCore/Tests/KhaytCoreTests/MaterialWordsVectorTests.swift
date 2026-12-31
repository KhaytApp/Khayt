import Foundation
import Testing
@testable import KhaytCore

@Suite("A material as customers read it")
struct MaterialWordsVectorTests {
    @Test("the shared cases")
    func shared() throws {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("material-words-vectors.json"))
        guard case .object(let v) = try JSONDecoder().decode(JSONValue.self, from: data),
              case .array(let cases)? = v["shown"] else { Issue.record("no cases"); return }
        #expect(cases.count >= 14)
        for case .object(let c) in cases {
            guard case .string(let material)? = c["material"], case .string(let want)? = c["want"] else { continue }
            #expect(MaterialWords.shown(material) == want)
        }
    }

    @Test("a product's material in the catalogue and the web store is without the sign, and listed once")
    func product() {
        let product: JSONValue = .object(["parts": .array([
            .object(["material": .string("PLA Black  \u{26A0}")]), .object(["material": .string("PLA Black")]),
            .object(["material": .string("PETG")]),
        ])])
        #expect(CatalogueSpecs.specs(of: product).material == "PLA Black, PETG")
    }
}
