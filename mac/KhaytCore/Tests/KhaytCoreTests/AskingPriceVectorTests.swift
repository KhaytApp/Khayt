import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/store-asking-price-vectors.json`: an order from outside is priced whole or not at
/// all, through the calls the Mac prices one with.
struct AskingPriceVectorTests {
    typealias V = DuplicateJobVectorTests

    @Test("every line at its price, else the price waits and the lines are named")
    func asking() async throws {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("store-asking-price-vectors.json"))
        let file = V.obj(try JSONDecoder().decode(JSONValue.self, from: data))
        // The catalogue reads the price a product was saved with. Lantern's is its cost and the
        // vectors' 30%: 50 g at 80 a kilo and 3 h at 1, 7.00, so 9.10.
        // Only the catalogue is told: an order's line would take a saved price for the published one.
        let products = V.rows(file["products"])
        let saved = products.map { row -> JSONValue in
            var p = V.obj(row)
            if V.str(p["id"]) == "P1" { p["basePrice"] = .number(9.1) }
            return .object(p)
        }
        let cases = V.rows(file["cases"]).map { V.obj($0) }
        #expect(cases.count >= 22)
        let settings = V.obj(file["settings"])
        let engine = try KhaytEngine()
        let unknown = Set(products.filter(AskingPrice.costUnknown).map { V.str(V.obj($0)["id"]) })
        #expect(unknown.contains("P6") && !unknown.contains("P1"))
        var computed: [String: Double] = [:]
        for row in try await engine.catalogue(saved, language: "en", settings: settings)
        where row.final > 0 && !unknown.contains(row.id) { computed[row.id] = row.final }
        for c in cases {
            let lines = V.rows(c["lines"]), payload = c["payload"] ?? .null
            let priced = try await engine.webStoreLinePrices(lines: lines, products: products,
                                                             settings: .object(settings), computed: computed)
            let saysPaid = try await engine.webStoreDecision(payload).paid
            let got = AskingPrice.of(priced.lines.map { .init(unit: $0.unit, total: $0.total, source: $0.source) },
                                     anyPaid: lines.contains { V.obj($0)["unitPrice"] != nil },
                                     paid: AskingPrice.paidTotal(payload, saysPaid: saysPaid))
            let want = V.obj(c["want"]), why = V.str(c["why"])
            var price: Double?
            if case .number(let n)? = want["price"] { price = n }
            #expect(got.price == price, "\(why)")
            #expect(got.unpriced.map { JSONValue.number(Double($0)) } == V.rows(want["unpriced"]), "\(why)")
        }
    }
}
