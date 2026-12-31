import Foundation
import Testing
@testable import KhaytCore

/// `JobCurrency` against `test/fixtures/job-currency-vectors.json`, which
/// `test/job-currency.test.js` holds `lib/order-new.js` to.
struct JobCurrencyVectorTests {
    struct File: Decodable {
        struct Case: Decodable {
            struct Want: Decodable { let typed: Double; let currency: String?; let fxRate: Double? }
            let kind: String
            let why: String
            let shopPrice: Double
            let clientId: String?
            let settings: [String: JSONValue]?
            let want: Want
        }
        let settings: [String: JSONValue]
        let clients: [JSONValue]
        let cases: [Case]
    }

    static func file() throws -> File {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { root.deleteLastPathComponent() }
        return try JSONDecoder().decode(File.self, from: Data(contentsOf: root.appending(path: "test/fixtures/job-currency-vectors.json")))
    }

    @Test("a product's own price is in the job's currency, at the rate in Settings")
    func productPrices() throws {
        let file = try Self.file()
        let products = file.cases.filter { $0.kind == "product" }
        #expect(products.count == 6)
        for c in products {
            let money = JobCurrency.of(clientId: c.clientId, settings: c.settings ?? file.settings, clients: file.clients)
            #expect(money.price(ofShopPrice: c.shopPrice) == c.want.typed, "\(c.why)")
            #expect(money.code == c.want.currency ?? "SAR", "\(c.why)")
            #expect(money.rate == c.want.fxRate ?? 1, "\(c.why)")
            #expect(money.withoutRate == (c.why.hasPrefix("no rate") ? "USD" : nil), "\(c.why)")
        }
    }

    /// `product-job-price-vectors.json`: the Mac's sheet takes ONE product at its own price, so
    /// the cases with one piece are its cases (more pieces or parts end the product's price).
    @Test("one product's typed price, as the desktop's jobPrice makes it")
    func oneProduct() throws {
        typealias V = DuplicateJobVectorTests
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("product-job-price-vectors.json"))
        let file = V.obj(try JSONDecoder().decode(JSONValue.self, from: data))
        var held = 0
        for c in V.cases(file) where V.rows(c["add"]).count == 1 {
            guard let product = V.rows(c["products"]).first(where: { V.obj($0)["id"] == V.rows(c["add"])[0] }),
                  let typed = V.num(V.obj(product)["priceOverride"]), let want = V.num(V.obj(c["want"])["typed"]) else { continue }
            let settings = V.obj(file["settings"]).merging(V.obj(c["settings"])) { $1 }
            // A currency picked on the job itself has no field on the Mac: the customer's stands in.
            let picked = V.str(c["currency"])
            let clients = picked.isEmpty ? V.rows(c["clients"]) : [.object(["id": .string("CL"), "currency": .string(picked)])]
            let id = picked.isEmpty ? V.str(c["clientId"]) : "CL"
            let money = JobCurrency.of(clientId: id, settings: settings, clients: clients)
            #expect(money.price(ofShopPrice: typed) == want, "\(V.str(c["why"]))")
            held += 1
        }
        #expect(held >= 8)
    }
}
