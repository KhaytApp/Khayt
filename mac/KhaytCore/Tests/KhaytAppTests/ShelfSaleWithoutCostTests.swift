import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The shelf sale shows no job sheet, so it refuses what the sheet refuses (#3593 review, M2):
/// a part nothing can be priced from, while no price is typed for the product.
@MainActor
@Suite(.serialized)
struct ShelfSaleWithoutCostTests {

    private static let costed = JSONValue.object([
        "id": .string("A"), "name": .string("Body"), "printFileId": .string("PF1"), "qty": .number(1),
        "printWeight": .number(100), "printTime": .number(3), "spoolCost": .number(80), "spoolWeight": .number(1000)])
    private static let bare = JSONValue.object([
        "id": .string("B"), "name": .string("Lid"), "printFileId": .string("PF1"), "qty": .number(1)])

    /// Sell one, and return the jobs in the book, the count left and what was said.
    private func sell(_ parts: [JSONValue], price: Double? = nil) async throws
        -> (jobs: [JSONValue], left: Int?, said: String?) {
        var product: [String: JSONValue] = [
            "id": .string("PROD-1"), "name": .string("Lantern"), "margin": .number(30),
            "createdAt": .string("2026-12-01"), "parts": .array(parts)]
        if let price { product["priceOverride"] = .number(price) }
        var root = PerfBook.synthesize(models: 1)
        root["products"] = .array([.object(product)])
        var settings = Shop.asObject(root["settings"] ?? .null) ?? [:]
        settings["storefront"] = .object(["stockQty": .object(["PROD-1": .number(2)])])
        root["settings"] = .object(settings)
        var out: (jobs: [JSONValue], left: Int?, said: String?) = ([], nil, nil)
        try await withPerfBook(root) { shop, url in
            let full = try #require(await shop.productForEditing("PROD-1"))
            await shop.sellFromShelf(full)
            let book = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
            out = (Shop.rows(book, "printLog"),
                   Shop.stockCount(of: "PROD-1", in: book["settings"] ?? .null), shop.writeProblem)
        }
        return out
    }

    @Test("beside a part that has a cost: refused, named, and nothing is written")
    func besideACostedPart() async throws {
        let r = try await sell([Self.costed, Self.bare])
        #expect(r.jobs.isEmpty)
        #expect(r.left == 2)
        #expect(r.said?.contains("Lid") == true)
        #expect(r.said?.contains("Body") == false)
    }

    @Test("alone: refused, and nothing is written")
    func alone() async throws {
        let r = try await sell([Self.bare])
        #expect(r.jobs.isEmpty)
        #expect(r.left == 2)
        #expect(r.said?.contains("Lid") == true)
    }

    @Test("a typed 0 is a price: sold")
    func typedZero() async throws {
        let r = try await sell([Self.costed, Self.bare], price: 0)
        #expect(r.jobs.count == 1)
        #expect(r.left == 1)
        #expect(r.said == nil)
        #expect(Shop.plainNumber(Shop.asObject(r.jobs.first ?? .null)?["price"]) == 0)
    }

    @Test("every part has a cost: sold as before")
    func ordinary() async throws {
        let r = try await sell([Self.costed])
        #expect(r.jobs.count == 1)
        #expect(r.left == 1)
        #expect((Shop.plainNumber(Shop.asObject(r.jobs.first ?? .null)?["price"]) ?? 0) > 0)
    }
}
