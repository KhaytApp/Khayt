import XCTest
import KhaytCore
@testable import KhaytCompanion

/// "Low" on the inventory list, the spool page, the low filter and the
/// connection health count is the shared rule (`lib/inventory-units.js`,
/// `ReorderRules.isLowStock`, held to the desktop by ShoppingListParityTests):
/// the spool's reorder point, then the shop's threshold in grams, then the
/// unit's default. It was a fixed 200 g, whatever the spool said.
final class InventoryLowStockTests: XCTestCase {
    private func spool(_ fields: [String: JSONValue]) throws -> InventorySpool {
        var o: [String: JSONValue] = ["id": .string("S-1")]
        o.merge(fields) { _, new in new }
        return try JSONDecoder().decode(InventorySpool.self, from: JSONEncoder().encode(JSONValue.object(o)))
    }

    func testTheSpoolsOwnReorderPointDecides() throws {
        XCTAssertTrue(try spool(["weight": .number(400), "reorderPoint": .number(500)]).isLowStock, "400 g under its 500 g mark")
        XCTAssertFalse(try spool(["weight": .number(150), "reorderPoint": .number(100)]).isLowStock, "150 g over its 100 g mark")
        XCTAssertTrue(try spool(["weight": .number(250), "reorderPoint": .string("300")]).isLowStock, "a numeral string")
    }

    func testTheShopThresholdThenTheUnitsDefault() throws {
        var s = try spool(["weight": .number(100)])
        XCTAssertTrue(s.isLowStock, "200 g default")
        s.shopLowThreshold = .number(50)
        XCTAssertFalse(s.isLowStock, "the shop said 50 g")
        XCTAssertFalse(try spool(["weight": .number(160), "unit": .string("ml")]).isLowStock, "ml: 150 default")
        XCTAssertTrue(try spool(["weight": .number(2), "unit": .string("sheet")]).isLowStock, "sheets: 2 default")
    }

    func testTheBookReaderGivesTheShopThreshold() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "low-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        try book.replace(with: ["settings": .object(["lowStockThreshold": .number(500)]),
                                "inventory": .array([.object(["id": .string("S-1"), "weight": .number(400)])])], scope: nil)
        let spools = try await BookReader(book: book).inventory()
        XCTAssertEqual(spools.count, 1)
        XCTAssertTrue(spools[0].isLowStock, "under the shop's 500 g")
    }
}
