import XCTest
import KhaytCore
@testable import KhaytCompanion

/**
 * Decline cancels a quote, and only the phone that writes the book can do it.
 *
 * Any other phone sent `PATCH /api/orders/:id {status:"cancelled"}`, which the
 * route refuses with 400 "Invalid status" (`lib/lan-rest.js` `ORDER_STATUSES`):
 * a manager's phone offered Decline and failed every time (J11, Dec 16). It is
 * not offered there until the route takes it (J11 B2).
 */
@MainActor
final class DeclineNeedsBookTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, String, Bool, Bool, Bool, String?)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "decline-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        try book.replace(with: ["printLog": .array([.object(["id": .string("Q-1"), "status": .string("quote")])])],
                         scope: nil)
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        try? FileManager.default.removeItem(at: dir)
    }

    private func phone(pairedByCode: Bool, role: String?, withBook: Bool = true) -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        if saved == nil { saved = (s.host, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) }
        s.host = ""; s.pin = ""; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = pairedByCode; s.deviceRole = role
        return KhaytAPIClient(settings: s, book: withBook ? book : nil)
    }

    func testOnlyThePhoneThatWritesTheBookMayDecline() {
        XCTAssertTrue(phone(pairedByCode: false, role: nil).mayDeclineQuote, "the owner's phone: the shop's rule runs here")
        for role in ["manager", "operator", "viewer"] {
            let p = phone(pairedByCode: true, role: role)
            XCTAssertFalse(p.mayWriteBook, "sanity: \(role) does not write the book")
            XCTAssertFalse(p.mayDeclineQuote, "\(role): the route would refuse it (400 Invalid status)")
        }
        XCTAssertFalse(phone(pairedByCode: false, role: nil, withBook: false).mayDeclineQuote, "no book, no decline")
    }

    /// The job page's More offers Decline only behind `mayDeclineQuote`.
    func testTheDeclineRowIsBehindTheGate() throws {
        let page = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views/OrderDetailPage.swift")
        let lines = try String(contentsOf: page, encoding: .utf8).components(separatedBy: "\n")
        let rows = lines.indices.filter { lines[$0].contains("Label(L10n.tr(\"quote.decline\")") }
        XCTAssertEqual(rows.count, 1, "the Decline row moved; this test lost it")
        for i in rows {
            let above = lines[max(0, i - 3)..<i].joined(separator: "\n")
            XCTAssertTrue(above.contains("if api.mayDeclineQuote"), "OrderDetailPage.swift:\(i + 1) offers Decline ungated")
        }
    }
}
