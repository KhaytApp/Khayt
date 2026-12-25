import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A job nobody has priced, through the shared rules the phone runs (#3596):
/// what it books is what the desktop and the Mac read, and the other way.
final class PriceToSetRuleTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "price-rule-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR")]), "clients": .array([]), "inventory": .array([]),
            "printLog": .array([.object(["id": .string("J-1"), "project": .string("Lantern"), "status": .string("quote"),
                                         "date": .string("2026-12-24"), "price": .number(0), "priceToSet": .bool(true),
                                         "parts": .array([])])]),
        ], scope: nil)
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private func job() throws -> [String: JSONValue] { try XCTUnwrap(ImportHold.row(try book.read(), "printLog/J-1")) }

    /// The quote stays a quote, and the phone says why.
    func testAcceptingAnUnpricedQuoteIsRefused() async throws {
        let engine = try await BookReader(book: book).sharedEngine()
        do {
            _ = try await BookWriter(book: book).setOrderStatus(orderId: "J-1", to: "pending", engine: engine)
            XCTFail("accepted with no price")
        } catch let refused as BookWriter.MoveRefused {
            XCTAssertEqual(refused.code, "price_to_set")
            XCTAssertEqual(refused.errorDescription, L10n.tr("job.blocked.price_to_set"))
        }
        XCTAssertEqual(try job()["status"], .string("quote"))
    }

    /// Edit job's own fields, typed 0 included, clear the mark; a new date does not.
    func testATypedPriceClearsTheMarkAndADateDoesNot() async throws {
        let engine = try await BookReader(book: book).sharedEngine()
        var start = KhaytAPIClient.OrderEditState(dueDate: nil, priorityLevel: "normal", price: 0)
        start.priceToSet = true
        for (price, due, needed) in [(0.0 as Double?, nil as String?, false), (40, nil, false), (nil, "2026-12-30", true)] {
            let fields = EditOrderSheet.fields(start: start, due: due, level: "normal", price: price)
            let edited = try await engine.applyJobEdit(order: .object(try job()), fields: fields, now: Date(),
                                                       editId: "edit-1", priceId: "price-1")
            XCTAssertTrue(edited.ok)
            guard case .object(let o) = edited.order else { return XCTFail() }
            XCTAssertEqual(PriceToSet.isNeeded(o), needed, "\(fields)")
            if let price { XCTAssertEqual(o["price"], .number(price)) }
        }
    }

    /// What the customer reads on WhatsApp never says 0 for a price nobody set.
    @MainActor
    func testTheWhatsAppTextNeverSaysZero() async throws {
        let api = KhaytAPIClient(settings: ConnectionSettings(), book: book)
        for status in ["quote", "pending", "printing", "ready", "delivered"] {
            try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["status"] = .string(status) }
            for lang in ["en", "ar"] {
                let text = await api.whatsAppUpdate(orderId: "J-1", lang: lang)?.text ?? ""
                XCTAssertFalse(StoreNumbers.zero(in: text), "\(status) \(lang): \(text)")
            }
        }
    }
}

/// A 0 standing as an amount: "0", "0.00", "SAR 0".
enum StoreNumbers {
    static func zero(in text: String) -> Bool { text.range(of: #"(?<![\d.,/:-])0([.,]0+)?(?![\d.,/:-]*\d)"#, options: .regularExpression) != nil }
}
