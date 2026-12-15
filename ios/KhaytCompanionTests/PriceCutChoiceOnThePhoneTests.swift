import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Item 80 B on the owner's phone (Figma iPhone 403:3): a Record payment save
/// on a job whose price is now below what was paid is ASKED, not refused, and
/// nothing is written until the shop answers. Keep: the job at its bill, the
/// difference owed back (`order.overpaid`, under the sheet's key) with its
/// `paymentLog` row. Refund now: the same, then the refund recorded through
/// the phone's refund call. Each through the phone's own book and calls.
final class PriceCutChoiceOnThePhoneTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private static let sharedEngine = Result { try KhaytEngine() }
    private let key = "manual:test-sheet"
    private let now = ISO8601DateFormatter().date(from: "2026-12-08T12:00:00Z")!

    override func setUpWithError() throws {
        CompanionBook.editsRefused = nil
        dir = FileManager.default.temporaryDirectory.appending(path: "pricecut-choice-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        // Paid 1150, then the price cut to 1000: 150 above the bill.
        let job: JSONValue = .object([
            "id": .string("J1"), "project": .string("Drone arm set"), "status": .string("completed"),
            "date": .string("2026-12-01"), "price": .number(1000), "paidAmount": .number(1150),
            "paidGross": .bool(true), "paymentMethod": .string("cash"), "paidAt": .string("2026-12-01"),
            "priority": .bool(false),
        ])
        try book.replace(with: ["settings": .object(["currency": .string("SAR")]), "printLog": .array([job]),
                                "clients": .array([]), "wasteLog": .array([])], scope: nil)
    }

    override func tearDownWithError() throws {
        CompanionBook.editsRefused = nil
        try? FileManager.default.removeItem(at: dir)
    }

    private func job() throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()["printLog"], case .object(let o)? = rows.first else {
            throw CancellationError()
        }
        return o
    }

    private func save(_ total: Double, _ answer: KhaytEngine.PriceCutAnswer? = nil,
                      key: String? = nil) async throws -> BookWriter.PaymentOutcome {
        try await BookWriter(book: book).recordPayment(orderId: "J1", totalPaid: total, method: "cash",
                                                       engine: try Self.sharedEngine.get(), now: now,
                                                       sheetKey: key ?? self.key, answer: answer)
    }

    @MainActor
    private func readBack() async -> (state: BookWriter.PaymentState?, owedBack: Double) {
        let api = KhaytAPIClient(settings: ConnectionSettings(), protocols: [], book: book)
        return (await api.paymentState(orderId: "J1"), await api.owedBack(orderId: "J1"))
    }

    /// Frame A: Save at the prefilled 1150 asks, with the rule's figures and
    /// words, and the book is exactly as it was.
    func testSaveAsksAndWritesNothing() async throws {
        let before = try job()
        let outcome = try await save(1150)
        guard case .asked(let q) = outcome else { return XCTFail("not asked: \(outcome)") }
        XCTAssertEqual(q.excess, 150, accuracy: 0.0005)
        XCTAssertEqual(q.bill, 1000, accuracy: 0.0005)
        XCTAssertEqual(q.paid, 1150, accuracy: 0.0005)
        for words in [q.head, q.sub, q.keep, q.refund] {
            XCTAssertFalse(words.contains("{") || words.hasPrefix("pay."), words)
            XCTAssertTrue(words.contains("150.00"), words)
        }
        XCTAssertEqual(try job(), before, "an ask wrote")
        // The card, before the answer (D0): paid, 150 above the price, nothing owed back yet.
        let (state, owedBack) = await readBack()
        XCTAssertEqual(state?.status, "paid")
        XCTAssertEqual(state?.aboveBill ?? 0, 150, accuracy: 0.0005)
        XCTAssertEqual(owedBack, 0, accuracy: 0.0005)
    }

    /// Keep (frame D): the job at its bill, the 150 owed back under the
    /// sheet's key, the change in the payment log; the card says so.
    func testKeepWritesTheBillTheOwedBackAndTheLog() async throws {
        let outcome = try await save(1150, .init(choice: .keep, excess: 150))
        XCTAssertEqual(outcome, .kept(amount: 150, refund: nil))
        let o = try job()
        XCTAssertEqual(o["paidAmount"], .number(1000))
        guard case .object(let overpaid)? = o["overpaid"], case .array(let receipts)? = overpaid["receipts"],
              case .object(let kept)? = receipts.first else { return XCTFail("nothing kept owed back: \(o)") }
        XCTAssertEqual(kept["key"], .string("pricecut:\(key):1150"))
        XCTAssertEqual(kept["amount"], .number(150))
        guard case .array(let log)? = o["paymentLog"] else { return XCTFail("no paymentLog row") }
        XCTAssertFalse(log.isEmpty)
        let (state, owedBack) = await readBack()
        XCTAssertEqual(owedBack, 150, accuracy: 0.0005)
        XCTAssertEqual(state?.aboveBill ?? -1, 0, accuracy: 0.0005, "answered: no longer above the price")
        XCTAssertEqual(state?.status, "paid")
    }

    /// Refund now (frame C): saved as Keep, the refund named exactly; once
    /// recorded nothing is owed back. Not recording it leaves it owed back.
    func testRefundNowThenTheRefundIsRecorded() async throws {
        let outcome = try await save(1150, .init(choice: .refund, excess: 150))
        XCTAssertEqual(outcome, .kept(amount: 150, refund: 150))
        var (_, owedBack) = await readBack()
        XCTAssertEqual(owedBack, 150, accuracy: 0.0005, "before the refund sheet: owed back, never lost")
        try await BookWriter(book: book).recordRefund(orderId: "J1", amount: 150, method: "cash",
                                                      engine: try Self.sharedEngine.get(), now: now)
        (_, owedBack) = await readBack()
        XCTAssertEqual(owedBack, 0, accuracy: 0.0005)
        guard case .object(let overpaid)? = try job()["overpaid"], case .array(let refunds)? = overpaid["refunds"] else {
            return XCTFail("no refund recorded")
        }
        XCTAssertEqual(refunds.count, 1)
        // More than is owed back now: refused in words, nothing written.
        let before = try job()
        do {
            try await BookWriter(book: book).recordRefund(orderId: "J1", amount: 10, method: "cash",
                                                          engine: try Self.sharedEngine.get(), now: now)
            XCTFail("a refund with nothing owed back was recorded")
        } catch BookWriter.Refusal.paymentRefused(_, let words) {
            XCTAssertFalse(words.contains("{"), words)
        }
        XCTAssertEqual(try job(), before)
    }

    /// Keep pressed twice: the second changes nothing.
    func testTheSameAnswerTwiceChangesNothing() async throws {
        _ = try await save(1150, .init(choice: .keep, excess: 150))
        let after = try job()
        let again = try await save(1150, .init(choice: .keep, excess: 150))
        XCTAssertEqual(again, .repeated)
        XCTAssertEqual(try job(), after)
    }

    /// Asked about 150, then the price is cut again to 800 before the answer:
    /// refused with the new 350, nothing written (the sheet goes back to Save).
    func testAPriceMovedSinceTheQuestionIsSaidAndNothingWritten() async throws {
        guard case .asked = try await save(1150) else { return XCTFail("not asked") }
        try book.updateRecord(.test, collection: "printLog", id: "J1") { $0["price"] = .number(800) }
        let before = try job()
        do {
            _ = try await save(1150, .init(choice: .keep, excess: 150))
            XCTFail("a stale answer was worked")
        } catch BookWriter.Refusal.paymentRefused(let code, let words) {
            XCTAssertEqual(code, "changed")
            XCTAssertTrue(words.contains("350.00"), words)
        }
        XCTAssertEqual(try job(), before)
    }

    /// The sheet's plain save keeps the shared rule's payment log row, which
    /// the phone used to drop (it copied five named fields).
    func testAPlainPaymentKeepsItsLogRow() async throws {
        try book.updateRecord(.test, collection: "printLog", id: "J1") {
            $0["price"] = .number(1000); $0["paidAmount"] = .number(400)
        }
        let outcome = try await save(1000)
        XCTAssertEqual(outcome, .saved)
        let o = try job()
        XCTAssertEqual(o["paidAmount"], .number(1000))
        guard case .array(let log)? = o["paymentLog"], !log.isEmpty else { return XCTFail("the log row was dropped: \(o)") }
    }

    /// Without a sheet key (the old call, and a manager's route never comes
    /// here) the price cut is the refusal it was: nothing asked, nothing written.
    func testWithoutTheSheetsKeyItIsStillRefused() async throws {
        let before = try job()
        do {
            try await BookWriter(book: book).recordPayment(orderId: "J1", totalPaid: 1150, method: "cash",
                                                           engine: try Self.sharedEngine.get(), now: now)
            XCTFail("saved")
        } catch BookWriter.Refusal.paymentRefused(let code, _) {
            XCTAssertEqual(code, "paid_above_bill")
        }
        XCTAssertEqual(try job(), before)
    }
}
