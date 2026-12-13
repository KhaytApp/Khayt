import XCTest
import KhaytCore
@testable import KhaytCompanion

/// UI review Dec 13, item 6 (Figma 448:3): a price cut below what was paid,
/// made on this phone, is answered from the money card. The card asks again on
/// the book as it is now and the answer is the only write, through the same
/// guarded path as the sheet's (`BookWriter.answerPriceCut`). With #3293's two
/// LOWs: the sheet says why it cannot ask, and offers the question again.
final class MoneyCardCutTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var reader: BookReader!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "moneycut-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        reader = BookReader(book: book)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private func open(price: Double = 1000, paid: Double = 1150, settings: [String: JSONValue] = [:]) throws {
        let order: [String: JSONValue] = ["id": .string("O-1"), "status": .string("completed"), "price": .number(price),
                                          "paidAmount": .number(paid), "paymentStatus": .string("paid"),
                                          "clientId": .string("C-1"), "rev": .number(2)]
        try book.replace(with: ["settings": .object(settings), "printLog": .array([.object(order)]),
                                "clients": .array([.object(["id": .string("C-1"), "name": .string("Maya")])])],
                         scope: nil)
    }

    private func order() throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()["printLog"], case .object(let o)? = rows.first else { return [:] }
        return o
    }

    private func change(_ edit: (inout [String: JSONValue]) -> Void) throws {
        try book.updateRecord(collection: "printLog", id: "O-1") { edit(&$0) }
    }

    /// As `KhaytAPIClient.paymentState` reads it.
    private func state() async throws -> BookWriter.PaymentState {
        let store = try book.read()
        guard case .array(let rows)? = store["printLog"], case .object(let o)? = rows.first else { throw CocoaError(.fileReadCorruptFile) }
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        let due = try await reader.sharedEngine().cashDue(order: .object(o), settings: settings, orders: rows, clients: [])
        return try XCTUnwrap(BookWriter.paymentState(order: o, gross: due.gross, cash: due.cash, cap: due.cap,
                                                     places: BookWriter.moneyPlaces(order: o, settings: settings),
                                                     status: due.status, aboveBill: due.aboveBill, owedBack: due.owedBack))
    }

    /// What the job keeps as customer credit, as `KhaytAPIClient.owedBack` reads it.
    private func credit() async throws -> Double {
        guard case .array(let rows)? = try book.read()["printLog"] else { return 0 }
        let facts = try await reader.sharedEngine().carryFacts(rows, settings: [:], clients: [])
        return max(0, facts["O-1"]?.owedBack ?? 0)
    }

    private func answer(_ choice: KhaytEngine.PriceCutAnswer.Choice,
                        on fresh: BookWriter.PaymentState) async throws -> BookWriter.PaymentOutcome? {
        try await BookWriter(book: book).answerPriceCut(orderId: "O-1", fresh: fresh, choice: choice, method: "cash",
                                                        engine: try await reader.sharedEngine(),
                                                        sheetKey: "manual:" + UUID().uuidString)
    }

    func testKeepOnTheCardKeepsTheDifferenceAsCredit() async throws {
        try open()
        let fresh = try await state()
        XCTAssertEqual(fresh.aboveBill, 150, accuracy: 1e-9)
        let outcome = try await answer(.keep, on: fresh)
        guard case .kept(let kept, let refund)? = outcome else { return XCTFail("not kept: \(String(describing: outcome))") }
        XCTAssertEqual(kept, 150, accuracy: 1e-9)
        XCTAssertNil(refund)
        let after = try await state()
        XCTAssertEqual(after.aboveBill, 0, accuracy: 1e-9, "answered: the card's buttons go")
        let credited = try await credit()
        XCTAssertEqual(credited, 150, accuracy: 1e-9, "the difference is customer credit")
    }

    func testRefundOnTheCardSavesAtThePriceAndHandsTheRefundOn() async throws {
        try open()
        let outcome = try await answer(.refund, on: try await state())
        guard case .kept(_, let refund?)? = outcome else { return XCTFail("no refund: \(String(describing: outcome))") }
        XCTAssertEqual(refund, 150, accuracy: 1e-9, "Record refund opens with exactly the difference")
        let after = try await state()
        XCTAssertEqual(after.aboveBill, 0, accuracy: 1e-9)
        let kept = try await credit()
        XCTAssertEqual(kept, 150, accuracy: 1e-9, "kept as credit until the refund is recorded")
    }

    /// Answered or undone elsewhere: the card's tap writes nothing.
    func testNoQuestionAnyMoreWritesNothing() async throws {
        try open()
        try change { $0["price"] = .number(1300) }
        let before = try order()
        let outcome = try await answer(.keep, on: try await state())
        XCTAssertNil(outcome)
        XCTAssertEqual(try order(), before)
    }

    /// The book moved between the card's read and its answer: refused as
    /// `changed`, nothing written.
    func testABookThatMovedUnderTheAnswerIsRefused() async throws {
        try open()
        let fresh = try await state()
        try change { $0["paidAmount"] = .number(1200) }
        let before = try order()
        do {
            _ = try await answer(.keep, on: fresh)
            XCTFail("answered a moved job")
        } catch BookWriter.Refusal.paymentRefused(let code, _) { XCTAssertEqual(code, "changed") }
        XCTAssertEqual(try order(), before)
    }

    /// #3293 LOW 1: a cut the rule cannot ask about (the payment would send a
    /// webhook) throws the reason, which the sheet now shows, rather than nil.
    func testTheReasonTheQuestionCannotBeAskedIsThrown() async throws {
        try open(settings: ["webhooks": .object(["enabled": .bool(true)])])
        let fresh = try await state()
        let before = try order()
        do {
            _ = try await BookWriter(book: book).priceCutQuestion(orderId: "O-1", shown: fresh, method: "cash",
                                                                  engine: try await reader.sharedEngine(),
                                                                  sheetKey: "manual:test")
            XCTFail("asked a question whose payment would reach the customer")
        } catch let refusal as BookWriter.Refusal {
            XCTAssertEqual(refusal, .paymentWouldReach(["webhooks"]))
            XCTAssertFalse(refusal.localizedDescription.isEmpty, "the sheet has words to show")
        }
        XCTAssertEqual(try order(), before)
    }

    /// #3293 LOW 2: after Cancel the box offers the question again, on the
    /// owner's phone, for this payment, while the job is held paid above its price.
    func testTheBoxOffersTheCutAgain() async throws {
        try open()
        let cut = try await state()
        XCTAssertTrue(RecordPaymentSheet.offersTheCutAgain(cut, receivedNow: false, correcting: false))
        XCTAssertFalse(RecordPaymentSheet.offersTheCutAgain(cut, receivedNow: true, correcting: false), "a manager's phone")
        XCTAssertFalse(RecordPaymentSheet.offersTheCutAgain(cut, receivedNow: false, correcting: true), "correcting the total")
        try change { $0["price"] = .number(1300) }
        let raised = try await state()
        XCTAssertFalse(RecordPaymentSheet.offersTheCutAgain(raised, receivedNow: false, correcting: false))
    }
}
