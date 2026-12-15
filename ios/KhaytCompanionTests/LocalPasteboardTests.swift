import XCTest
import UIKit
@testable import KhaytCompanion

/// Security review, Dec 9 (LOW 7): a refused expense's details are copied for
/// this phone only, for five minutes, never to the general shared pasteboard.
final class LocalPasteboardTests: XCTestCase {

    func testTheDetailsAreCopiedForThisPhoneAndExpire() {
        let board = UIPasteboard.withUniqueName()
        defer { UIPasteboard.remove(withName: board.name) }
        LocalPasteboard.copy("Expense EXP-1: 230.00 SAR", to: board)
        XCTAssertEqual(board.string, "Expense EXP-1: 230.00 SAR")
        LocalPasteboard.copy("later", now: Date().addingTimeInterval(-LocalPasteboard.lifetime - 1), to: board)
        XCTAssertNil(board.string, "expired: gone from the pasteboard")
    }

    /// No book text goes to the general pasteboard as a plain string any more.
    func testTheBannerUsesTheLocalCopy() throws {
        let views = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("KhaytCompanion/Views/ConnectionBanner.swift")
        let text = try String(contentsOf: views, encoding: .utf8)
        XCTAssertFalse(text.contains("UIPasteboard.general.string"))
        XCTAssertTrue(text.contains("LocalPasteboard.copy("))
    }

    /// C4 C: Copy reference, on the job page and on the Jobs list, is the same local, expiring copy.
    func testCopyReferenceUsesTheLocalCopy() throws {
        let views = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("KhaytCompanion/Views")
        for name in ["OrderDetailPage.swift", "OrdersView.swift"] {
            let text = try String(contentsOf: views.appendingPathComponent(name), encoding: .utf8)
            XCTAssertFalse(text.contains("UIPasteboard.general.string"), name)
            XCTAssertTrue(text.contains("LocalPasteboard.copy(order.reference)"), name)
        }
    }
}
