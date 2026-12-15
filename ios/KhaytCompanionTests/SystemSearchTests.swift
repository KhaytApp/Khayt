import XCTest

/// UI review Dec 13, O1: Jobs, Customers and Inventory search with the
/// system field (`.searchable`), not a field each list builds itself.
final class SystemSearchTests: XCTestCase {
    private func source(_ name: String) throws -> String {
        let views = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views")
        return try String(contentsOf: views.appending(path: name), encoding: .utf8)
    }

    func testTheThreeListsUseTheSystemSearch() throws {
        for name in ["OrdersView.swift", "ClientsView.swift", "InventoryView.swift"] {
            let s = try source(name)
            XCTAssertTrue(s.contains(".searchable(text:"), "\(name): no system search")
            XCTAssertFalse(s.contains("KhaytSearchField("), "\(name): a hand-built search field")
            XCTAssertFalse(s.contains("magnifyingglass"), "\(name): a hand-built search field")
        }
    }
}
