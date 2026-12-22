import XCTest
import KhaytCore
@testable import KhaytCompanion

/// #3285 follow-up: a stale question answered on the phone is settled again
/// for that one job at once, as the next pull would settle it, and the page
/// shows the question as it is now. Before, Keep stayed refused ("not kept")
/// until a pull, and a refund of 0 left the old question on the job.
/// The books and the questions expected are the vectors'
/// (`test/fixtures/synced-above-bill-vectors.json`).
final class AboveBillResettleTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private static let sharedEngine = Result { try KhaytEngine() }
    private let now = ISO8601DateFormatter().date(from: "2026-12-09T10:00:00Z")!
    private var engine: KhaytEngine { get throws { try Self.sharedEngine.get() } }

    override func setUpWithError() throws {
        CompanionBook.editsRefused = nil
        dir = FileManager.default.temporaryDirectory.appending(path: "above-resettle-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
    }

    override func tearDownWithError() throws {
        CompanionBook.editsRefused = nil
        try? FileManager.default.removeItem(at: dir)
    }

    private func vector(_ name: String) throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/synced-above-bill-vectors.json")
        guard case .object(let root) = try JSONValue.parse(Data(contentsOf: url)), case .array(let rows)? = root["vectors"],
              case .object(let v)? = rows.first(where: { if case .object(let o) = $0 { o["name"] == .string(name) } else { false } })
        else { throw CocoaError(.fileReadCorruptFile) }
        return v
    }

    /// The vector's book, as this phone holds it (stamped, so a write is seen).
    private func open(_ v: [String: JSONValue]) throws {
        guard case .array(let rows)? = v["book"] else { throw CocoaError(.fileReadCorruptFile) }
        let stamped = rows.map { row -> JSONValue in
            guard case .object(var o) = row else { return row }
            o["rev"] = .number(2)
            return .object(o)
        }
        try book.replace(with: ["settings": v["settings"] ?? .object([:]), "printLog": .array(stamped),
                                "clients": .array([]), "wasteLog": .array([])], scope: nil)
    }

    private func jobA() throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()["printLog"],
              case .object(let o)? = rows.first(where: { if case .object(let o) = $0 { o["id"] == .string("A") } else { false } })
        else { throw CocoaError(.fileReadCorruptFile) }
        return o
    }

    /// The question as the vectors read it: key, amount, day, repeated.
    private func ask(_ o: [String: JSONValue]) -> JSONValue {
        guard case .object(let q)? = o["aboveBillAsk"] else { return .null }
        var out: [String: JSONValue] = ["key": q["key"] ?? .null, "at": q["at"] ?? .null]
        if case .number(let n)? = q["amount"] { out["amount"] = .number((n * 1000).rounded() / 1000) }
        if q["repeated"] == .bool(true) { out["repeated"] = .bool(true) }
        if q["planHeld"] == .bool(true) { out["planHeld"] = .bool(true) }
        return .object(out)
    }

    private func want(_ v: [String: JSONValue], after step: Int) -> JSONValue {
        guard case .array(let after)? = v["after"], case .object(let a) = after[step] else { return .null }
        return a["ask"] ?? .null
    }

    private func answer(_ a: String, shown: (String, Double)) async throws {
        try await BookWriter(book: book).answerAboveBill(orderId: "A", answer: a, method: "cash", shown: shown,
                                                         engine: try engine, now: now)
    }

    private func refusedChanged(_ body: () async throws -> Void, file: StaticString = #filePath, line: UInt = #line) async {
        do { try await body(); XCTFail("not refused", file: file, line: line) }
        catch BookWriter.Refusal.paymentRefused(let code, let words) {
            XCTAssertEqual(code, "changed", file: file, line: line)
            XCTAssertEqual(words, L10n.tr("above.changed"), "said as changed, never as not kept", file: file, line: line)
        } catch { XCTFail("\(error)", file: file, line: line) }
    }

    /// Keep on a stale question (the job is above its bill again): refused
    /// `changed`, nothing kept, and the job settled now: the question is the
    /// one the next settle asks (the vector's step 2). Keep then answers it.
    func testAStaleKeepIsSettledAtOnceAndTheNextKeepAnswers() async throws {
        let v = try vector("stale_question_settle_asks_again")
        try open(v)
        let before = try jobA()
        await refusedChanged { try await self.answer("keep", shown: ("synced:1000.00:1150.00", 150)) }
        let after = try jobA()
        XCTAssertEqual(ask(after), want(v, after: 1), "the question as the settle asks it")
        XCTAssertEqual(after["overpaid"], before["overpaid"], "nothing kept by the refused Keep")
        XCTAssertEqual(after["paidAmount"], before["paidAmount"])
        XCTAssertEqual(after["rev"], .number(3), "stamped, so the refreshed question travels")
        // The page shows it: Keep on the refreshed question answers it (step 3).
        guard case .object(let q)? = after["aboveBillAsk"], case .string(let key)? = q["key"],
              case .number(let amount)? = q["amount"] else { return XCTFail("no question shown") }
        try await answer("keep", shown: (key, amount))
        XCTAssertEqual(ask(try jobA()), want(v, after: 2))
    }

    /// Refund when nothing is owed back any more (refunded since): nothing
    /// refunded, said as changed, and lib's question asked again is written
    /// (the vector's after), so the page shows it now.
    func testARefundOfNothingWritesTheQuestionAskedAgain() async throws {
        let v = try vector("stale_question_refunded_since")
        try open(v)
        let before = try jobA()
        await refusedChanged { try await self.answer("refund", shown: ("synced:1000.00:1150.00", 150)) }
        let after = try jobA()
        XCTAssertEqual(ask(after), want(v, after: 0), "asked again at what is above the bill now")
        XCTAssertEqual(after["overpaid"], before["overpaid"], "no refund recorded")
        XCTAssertEqual(after["paidAmount"], before["paidAmount"])
    }

    /// With no shop settings (the desktop reads none as "not the shop's"):
    /// a refund of 0 clears the question and asks nothing again, as lib and
    /// the desktop do; that is written, said as changed.
    func testARefundOfNothingWithNoShopSettingsClearsTheQuestion() async throws {
        var v = try vector("stale_question_refunded_since")
        v["settings"] = .object([:])
        try open(v)
        let before = try jobA()
        await refusedChanged { try await self.answer("refund", shown: ("synced:1000.00:1150.00", 150)) }
        let after = try jobA()
        XCTAssertNil(after["aboveBillAsk"], "lib's cleared question, written")
        XCTAssertEqual(after["overpaid"], before["overpaid"], "no refund recorded")
        XCTAssertEqual(after["rev"], .number(3), "stamped, so it travels")
    }

    /// Not gated in (a phone that may not send a settle): the refused Keep
    /// writes nothing, as before.
    func testARefusedKeepNotGatedInWritesNothing() async throws {
        let v = try vector("stale_question_settle_asks_again")
        try open(v)
        let before = try jobA()
        do {
            try await BookWriter(book: book).answerAboveBill(orderId: "A", answer: "keep", method: "cash",
                                                             shown: ("synced:1000.00:1150.00", 150),
                                                             engine: try engine, now: now, settles: false)
            XCTFail("not refused")
        } catch BookWriter.Refusal.paymentRefused(let code, _) { XCTAssertEqual(code, "changed") }
        XCTAssertEqual(try jobA(), before)
    }

    /// Only the question is written: a refund of 0 that would move money is
    /// not written here (it is said as changed; the pull settles it).
    func testOnlyTheQuestion() {
        let a: [String: JSONValue] = ["id": .string("A"), "paidAmount": .number(10), "rev": .number(1)]
        var b = a
        b["aboveBillAsk"] = .object(["key": .string("k")])
        b["rev"] = .number(2)
        XCTAssertTrue(BookWriter.onlyTheQuestion(a, b))
        b["paidAmount"] = .number(9)
        XCTAssertFalse(BookWriter.onlyTheQuestion(a, b))
    }

    /// The write is over the copy the rule read: moved in between (a pull),
    /// it is not written, and the next settle has it.
    func testTheSettleIsNotWrittenOverAMovedJob() async throws {
        let v = try vector("stale_question_settle_asks_again")
        try open(v)
        let before = try jobA()
        var after = before
        after["aboveBillAsk"] = .null
        try book.updateRecord(.test, collection: "printLog", id: "A") { $0["paidAmount"] = .number(1200) }
        XCTAssertFalse(BookWriter.writeIfUnchanged(from: before, to: after, orderId: "A", book: book, as: .test))
        XCTAssertEqual(try jobA()["paidAmount"], .number(1200))
        XCTAssertNotNil(try jobA()["aboveBillAsk"])
    }
}
