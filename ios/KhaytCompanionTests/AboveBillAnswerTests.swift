import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The phone's own answer to a synced cut's question (#120, item 105), on a
/// copy of a book: `BookWriter.answerAboveBill` and `KhaytAPIClient.answerAboveBill`,
/// what the job page calls. #3275 review: the answer is BOUND to what the
/// shop saw (key and amount); a question changed since is refused `changed`
/// with nothing written (Fable's repro: a second cut synced before a settle).
final class AboveBillAnswerTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private static let sharedEngine = Result { try KhaytEngine() }
    private let now = ISO8601DateFormatter().date(from: "2026-12-09T10:00:00Z")!
    private let key = "synced:1000.00:1150.00"

    private var engine: KhaytEngine { get throws { try Self.sharedEngine.get() } }

    override func setUpWithError() throws {
        CompanionBook.editsRefused = nil
        dir = FileManager.default.temporaryDirectory.appending(path: "above-answer-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
    }

    override func tearDownWithError() throws {
        CompanionBook.editsRefused = nil
        try? FileManager.default.removeItem(at: dir)
    }

    // ── The book ───────────────────────────────────────────────────────

    /// Paid 1150, the price cut to 1000 on another device. `plan`: two
    /// recorded rows 650 + 500 (the money held by the plan). `refundedOnce`:
    /// the same change kept and refunded before (a repeated question).
    private func job(plan: Bool = false, refundedOnce: Bool = false) -> [String: JSONValue] {
        var o: [String: JSONValue] = [
            "id": .string("A"), "project": .string("Drone arm set"), "status": .string("completed"),
            "date": .string("2026-10-01"), "price": .number(1000), "paidAmount": .number(1150), "paidGross": .bool(true),
            "paidAt": .string("2026-10-05"), "paymentMethod": .string("cash"), "priority": .bool(false),
            "paymentLog": .array([.object(["at": .string("2026-10-05"), "amount": .number(1150), "method": .string("cash")])]),
        ]
        if plan {
            o["instalmentBase"] = .number(0)
            o["instalments"] = .array([
                .object(["id": .string("r1"), "amount": .number(650), "dueDate": .string("2026-10-05"), "paid": .bool(true),
                         "paidAt": .string("2026-10-05"), "recorded": .bool(true)]),
                .object(["id": .string("r2"), "amount": .number(500), "dueDate": .string("2026-11-05"), "paid": .bool(true),
                         "paidAt": .string("2026-11-05"), "recorded": .bool(true)]),
            ])
        }
        if refundedOnce {
            o["overpaid"] = .object([
                "receipts": .array([.object(["key": .string(key), "at": .string("2026-12-01"), "amount": .number(150), "method": .string("cash")])]),
                "refunds": .array([.object(["at": .string("2026-12-02"), "amount": .number(150), "method": .string("cash")])]),
            ])
        }
        return o
    }

    /// The job as a merge settles it (lib settleAboveBill), then, with
    /// `secondCut`, a later cut pulled before anything settles it again.
    private func write(_ o: [String: JSONValue], secondCut: Double? = nil) async throws {
        let script = """
            (function (o) { var book = [o]; KhaytOrderPayment.settleAboveBill(o, { settings: { currency: 'SAR' }, clients: [],
              orders: book, today: '2026-12-09' }); return o; })(\(String(data: try JSONEncoder().encode(JSONValue.object(o)), encoding: .utf8)!))
            """
        guard case .object(var settled) = try await engine.raw(script, as: JSONValue.self) else { throw CancellationError() }
        XCTAssertNotNil(settled["aboveBillAsk"], "the merge asked")
        if let secondCut { settled["price"] = .number(secondCut) }
        try book.replace(with: ["settings": .object(["currency": .string("SAR")]), "printLog": .array([.object(settled)]),
                                "clients": .array([]), "wasteLog": .array([])], scope: nil)
    }

    private func stored() throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()["printLog"], case .object(let o)? = rows.first else { throw CancellationError() }
        return o
    }

    @MainActor
    private func client() -> KhaytAPIClient { KhaytAPIClient(settings: ConnectionSettings(), protocols: [], book: book) }

    private func answer(_ a: String, shown: (String, Double)) async throws {
        try await BookWriter(book: book).answerAboveBill(orderId: "A", answer: a, method: "cash", shown: shown,
                                                         engine: try engine, now: now)
    }

    private func refused(_ code: String, _ body: () async throws -> Void, file: StaticString = #filePath, line: UInt = #line) async {
        do { try await body(); XCTFail("not refused", file: file, line: line) }
        catch BookWriter.Refusal.paymentRefused(let c, let words) {
            XCTAssertEqual(c, code, file: file, line: line)
            XCTAssertFalse(words.hasPrefix("above.") || words.hasPrefix("pay."), "said in words: \(words)", file: file, line: line)
        } catch { XCTFail("\(error)", file: file, line: line) }
    }

    // ── Answers ────────────────────────────────────────────────────────

    /// Keep: the question goes, the 150 stays owed back; a second tap (or an
    /// answer from another device first) is not an error.
    @MainActor
    func testKeepAnswersItAndASecondTapIsQuiet() async throws {
        try await write(job())
        let api = client()
        let state = await api.paymentState(orderId: "A")
        let q = try XCTUnwrap(state?.question)
        XCTAssertEqual(q.kind, .asked)
        XCTAssertEqual(q.amount, 150, accuracy: 0.0005)
        try await answer("keep", shown: (q.key, q.amount))
        XCTAssertNil(try stored()["aboveBillAsk"], "answered")
        let owed = await api.owedBack(orderId: "A")
        XCTAssertEqual(owed, 150, accuracy: 0.0005)
        let after = try stored()
        try await answer("keep", shown: (q.key, q.amount))
        XCTAssertEqual(try stored(), after, "a second Keep wrote")
        let later = await api.paymentState(orderId: "A")
        XCTAssertNil(later?.question)
    }

    /// Refund through the API (the Record refund sheet's save): recorded, the
    /// question gone, nothing owed back.
    @MainActor
    func testRefundThroughTheAPI() async throws {
        try await write(job())
        let api = client()
        XCTAssertTrue(api.mayWriteBook)
        try await api.answerAboveBill(orderId: "A", answer: "refund", method: "cash", shown: (key, 150))
        XCTAssertNil(try stored()["aboveBillAsk"])
        let owed = await api.owedBack(orderId: "A")
        XCTAssertEqual(owed, 0, accuracy: 0.0005)
    }

    /// A plan's question, then a second cut pulled before any settle (Fable's
    /// repro 1): the line says what is above the bill NOW (250), and a Keep
    /// from a page that still said 150 writes nothing.
    @MainActor
    func testAPlansKeepIsBoundToWhatWasShown() async throws {
        try await write(job(plan: true), secondCut: 900)
        let api = client()
        let state = await api.paymentState(orderId: "A")
        let q = try XCTUnwrap(state?.question)
        XCTAssertEqual(q.kind, .plan)
        XCTAssertEqual(q.amount, 250, accuracy: 0.0005, "the current excess, not the mark's 150")
        let before = try stored()
        await refused("changed") { try await self.answer("keep", shown: (q.key, 150)) }
        XCTAssertEqual(try stored(), before, "a changed question wrote")
        try await answer("keep", shown: (q.key, q.amount))
        XCTAssertNil(try stored()["aboveBillAsk"])
        XCTAssertEqual(try stored()["paidAmount"], .number(900))
        let owed = await api.owedBack(orderId: "A")
        XCTAssertEqual(owed, 250, accuracy: 0.0005)
    }

    /// A repeated question, then a further cut (Fable's repro 2): the sheet
    /// opened at 150 records nothing; at what is shown now, it records.
    @MainActor
    func testARepeatedRefundIsBoundToWhatWasShown() async throws {
        try await write(job(refundedOnce: true), secondCut: 900)
        let api = client()
        let state = await api.paymentState(orderId: "A")
        let q = try XCTUnwrap(state?.question)
        XCTAssertEqual(q.kind, .again)
        XCTAssertEqual(q.amount, 250, accuracy: 0.0005)
        let before = try stored()
        await refused("changed") { try await api.answerAboveBill(orderId: "A", answer: "refund", method: "cash", shown: (q.key, 150)) }
        XCTAssertEqual(try stored(), before)
        try await api.answerAboveBill(orderId: "A", answer: "refund", method: "cash", shown: (q.key, q.amount))
        XCTAssertNil(try stored()["aboveBillAsk"])
    }

    /// Another device answered Keep first (#3275 re-check LOW): a Refund save
    /// from the sheet still open here recorded nothing, so it is refused
    /// `changed`, never closed as saved. A Keep stays a quiet success.
    func testARefundAfterTheQuestionWentIsChanged() async throws {
        try await write(job())
        try await answer("keep", shown: (key, 150))   // the other device's answer
        let before = try stored()
        await refused("changed") { try await self.answer("refund", shown: (self.key, 150)) }
        XCTAssertEqual(try stored(), before, "nothing recorded")
        try await answer("keep", shown: (key, 150))
        XCTAssertEqual(try stored(), before)
    }

    /// Another question than the one shown (its key): nothing written.
    func testAnotherQuestionIsChanged() async throws {
        try await write(job())
        let before = try stored()
        await refused("changed") { try await self.answer("keep", shown: ("synced:900.00:1150.00", 150)) }
        XCTAssertEqual(try stored(), before)
    }

    /// The rule's own refusal (Refund on a plan's question: plan_recorded) is
    /// said in the desktop's words, and nothing is written.
    func testARefusalWritesNothing() async throws {
        try await write(job(plan: true))
        let before = try stored()
        await refused("plan_recorded") { try await self.answer("refund", shown: (self.key, 150)) }
        XCTAssertEqual(try stored(), before)
    }

    /// A phone that may not write the book (a viewer paired by code) is
    /// refused before anything is read.
    @MainActor
    func testAReadOnlyPhoneIsRefused() async throws {
        try await write(job())
        let settings = ConnectionSettings()
        let was = (settings.pairedByCode, settings.deviceRole)
        defer { settings.pairedByCode = was.0; settings.deviceRole = was.1 }
        settings.pairedByCode = true
        settings.deviceRole = "viewer"
        let api = KhaytAPIClient(settings: settings, protocols: [], book: book)
        XCTAssertFalse(api.mayWriteBook)
        let before = try stored()
        do {
            try await api.answerAboveBill(orderId: "A", answer: "keep", shown: (key, 150))
            XCTFail("a read-only phone answered")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("role.needs_owner_phone"))
        }
        XCTAssertEqual(try stored(), before)
    }
}
