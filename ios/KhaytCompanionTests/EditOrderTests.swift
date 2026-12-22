import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Editing a job on the phone is the Mac's edit: only what moved is sent,
/// and the shared rule writes it down and carries the money.
final class EditOrderTests: XCTestCase {
    private let start = KhaytAPIClient.OrderEditState(dueDate: "2026-11-10", priorityLevel: "normal", price: 100)

    func testOnlyWhatMovedIsSent() {
        XCTAssertTrue(EditOrderSheet.fields(start: start, due: "2026-11-10", level: "normal", price: 100).isEmpty,
                      "opened and closed: no edit, no revision")
        let moved = EditOrderSheet.fields(start: start, due: nil, level: "urgent", price: 80)
        XCTAssertEqual(moved["dueDate"], .null, "cleared, which is an answer")
        XCTAssertEqual(moved["priorityLevel"], .string("urgent"))
        XCTAssertEqual(moved["price"], .number(80))
        XCTAssertNil(EditOrderSheet.fields(start: start, due: "2026-11-10", level: "normal", price: nil)["price"],
                     "an unreadable price leaves the price alone")
    }

    /// A price in thousandths (KWD) stays as it is when only the date is
    /// edited, and a change of a few thousandths is a change (review of Dec 22, M4).
    func testAPriceInThousandthsIsNotRoundedByEditingTheDate() {
        for (price, places) in [(12.345, 3), (1234.505, 3), (12.345, 2), (12.3456, 3)] {
            let start = KhaytAPIClient.OrderEditState(dueDate: "2026-11-10", priorityLevel: "normal", price: price, places: places)
            let shown = SpoolDraft.price(Money.figure(price, places: places))
            XCTAssertEqual(EditOrderSheet.fields(start: start, due: "2026-11-12", level: "normal", price: shown),
                           ["dueDate": .string("2026-11-12")], "\(price) at \(places)")
        }
        let start = KhaytAPIClient.OrderEditState(dueDate: nil, priorityLevel: "normal", price: 12.345, places: 3)
        XCTAssertEqual(EditOrderSheet.fields(start: start, due: nil, level: "normal", price: 12.347)["price"], .number(12.347))
        // The quote's own terms, the same.
        let quote = KhaytAPIClient.QuoteState(version: 1, followUpCount: 0, followUpSentAt: nil, price: 12.345, notes: "",
                                              revisions: [], invoiceNotes: "", discountPct: 12.345, shippingCost: 1.255)
        func revise(discount: String, shipping: String) -> [String: JSONValue] {
            EditOrderSheet.reviseFields(start: start, quote: quote, due: nil, level: "normal", price: 12.345,
                                        discount: discount, shipping: shipping, notes: "", invoiceNotes: "")
        }
        XCTAssertTrue(revise(discount: EditOrderSheet.plain(12.345), shipping: EditOrderSheet.plain(1.255, places: 3)).isEmpty)
        XCTAssertEqual(revise(discount: "12.5", shipping: "1.257"), ["discountPct": .number(12.5), "shippingCost": .number(1.257)])
    }

    /// The sheet is told how many places the job's money has.
    @MainActor
    func testTheSheetOpensAtTheJobsOwnPlaces() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "places-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        try book.replace(with: ["settings": .object(["currency": .string("KWD")]), "clients": .array([]),
                                "printLog": .array([.object(["id": .string("J-1"), "status": .string("pending"),
                                                             "price": .number(12.345)])])], scope: nil)
        let state = await KhaytAPIClient(settings: ConnectionSettings(), book: book).editState(orderId: "J-1")
        XCTAssertEqual(state?.places, 3)
        XCTAssertEqual(state?.price, 12.345)
    }

    func testThePhonesEngineRunsTheSharedEdit() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "edit-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        try book.replace(with: SampleShop.book(), scope: SampleShop.scope())
        let engine = try await BookReader(book: book).sharedEngine()
        let order: JSONValue = .object(["id": .string("A"), "status": .string("pending"), "price": .number(100),
                                        "paidAmount": .number(50), "priority": .bool(false)])
        let edited = try await engine.applyJobEdit(order: order, fields: ["priorityLevel": .string("urgent"), "price": .number(80)],
                                                   now: Date(), editId: "edit-1", priceId: "price-1")
        XCTAssertTrue(edited.ok)
        XCTAssertTrue(edited.changed)
        guard case .object(let o) = edited.order else { return XCTFail() }
        XCTAssertEqual(o["priorityLevel"], .string("urgent"))
        XCTAssertEqual(o["priority"], .bool(true))
        XCTAssertEqual(o["price"], .number(80))
        XCTAssertEqual(o["paidAmount"], .number(50))
        // Below what was paid: refused, the job as it was — never capped.
        let under = try await engine.applyJobEdit(order: order, fields: ["price": .number(40)],
                                                  now: Date(), editId: "edit-2", priceId: "price-2")
        XCTAssertFalse(under.ok)
        XCTAssertEqual(under.reason, "paid_exceeds_price")
        XCTAssertFalse(under.changed)
    }
}
