import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The phone checks its own expense before writing it, with the rule the
/// computer and the Mac refuse it by (`ExpenseRefusals.add`, KhaytCore, held
/// to `test/fixtures/expense-refusal-vectors.json`): a day inside a filed VAT
/// return, or a book whose settings were lost, is refused here with nothing
/// saved, in the same words as the computer's 409. The phone only ADDS
/// expenses (no edit or delete screen), so `add` is the rule it runs.
@MainActor
final class ExpensePresendTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "expense-presend-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        CompanionBook.editsRefused = nil
        L10n.setLanguage(.en)
    }

    override func tearDownWithError() throws {
        L10n.setLanguage(.system)
        CompanionBook.editsRefused = nil
        try? FileManager.default.removeItem(at: dir)
    }

    private struct Vectors: Decodable {
        struct Add: Decodable {
            let name: String
            let shop: String?
            let settings: JSONValue?
            let settingsLoaded: Bool?
            let day: JSONValue?
            let expect: JSONValue?
        }
        let shops: [String: JSONValue]
        let add: [Add]
    }

    private func vectors() throws -> Vectors {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/expense-refusal-vectors.json")
        return try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: url))
    }

    /// Every add vector with a plain day (the only kind the phone writes:
    /// `expenseDay` falls back to today otherwise) through the phone's own
    /// check, refusal and words alike.
    func testThePhonesCheckIsTheSharedAddRule() throws {
        let v = try vectors()
        var checked = 0
        for c in v.add {
            guard case .string(let day)? = c.day, day.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil else { continue }
            // "This run's settings did not load" is the computer's own state:
            // a phone's book has no such run.
            if c.settingsLoaded != nil { continue }
            var store: [String: JSONValue] = [:]
            if let shop = c.shop, let settings = v.shops[shop] { store["settings"] = settings }
            if let inline = c.settings, inline != .null { store["settings"] = inline }
            var said: String?
            do { try BookWriter.refuseExpense(day: day, store: store) } catch { said = error.localizedDescription }
            switch c.expect {
            case nil, .null?:
                XCTAssertNil(said, c.name)
            case .object(let o)?:
                guard case .string(let reason)? = o["refused"] else { XCTFail(c.name); continue }
                var period: String?
                if case .string(let p)? = o["period"] { period = p }
                XCTAssertEqual(said, KhaytAPIClient.expenseRefused(reason: reason, period: period).localizedDescription, c.name)
            default:
                XCTFail("unreadable expectation: \(c.name)")
            }
            checked += 1
        }
        XCTAssertGreaterThan(checked, 50, "the vectors were read")
    }

    /// Through `BookWriter.addExpense`: a day in a filed quarter is refused,
    /// named, and nothing is written; the day after it is written.
    func testAFiledDayIsRefusedAndNothingIsSaved() throws {
        let settings: JSONValue = .object(["enableVat": .bool(true), "vatFilingFrequency": .string("quarterly"),
                                           "vatFiledPeriods": .array([.object(["period": .string("2026-Q3"),
                                                                               "filedAt": .string("2026-10-12T09:00:00.000Z")])])])
        try book.replace(with: ["settings": settings, "expenses": .array([])], scope: nil)
        let writer = BookWriter(book: book)
        let now = ISO8601DateFormatter().date(from: "2026-12-05T10:00:00Z")!
        XCTAssertThrowsError(try writer.addExpense(ExpenseDraft(amount: 40, category: "materials", note: "", receiptBase64: nil,
                                                                date: "2026-08-14"), now: now)) { error in
            XCTAssertEqual(error.localizedDescription, L10n.format("expense.refused.filed_period", "2026-Q3"))
        }
        guard case .array(let none)? = try book.read()["expenses"] else { return XCTFail() }
        XCTAssertTrue(none.isEmpty, "nothing saved")
        let made = try writer.addExpense(ExpenseDraft(amount: 40, category: "materials", note: "", receiptBase64: nil,
                                                      date: "2026-10-01"), now: now)
        XCTAssertEqual(made["date"], .string("2026-10-01"))
    }

    /// A receipt's date that is not a real day is never quietly replaced
    /// with today (that would file last quarter's receipt into the open
    /// period, what #3047's fail-closed `bad_date` prevents): the sheet asks
    /// for the real date, and the write refuses it, nothing saved. A future
    /// date is asked for the same way; only no date at all is today (Dev Hub, Dec 5).
    func testAReceiptDayThatIsNotRealIsAskedForNeverReplaced() throws {
        let now = ISO8601DateFormatter().date(from: "2026-12-05T10:00:00Z")!
        let today = BookWriter.localDay(now)
        try book.replace(with: ["settings": .object(["currency": .string("SAR")]), "expenses": .array([])], scope: nil)
        XCTAssertNil(BookWriter.expenseDay("2026-02-31", now: now))
        XCTAssertNil(BookWriter.expenseDay("2026-13-01", now: now))
        XCTAssertNil(BookWriter.expenseDay("31/02/2026", now: now))
        XCTAssertTrue(BookWriter.needsRealDay("2026-02-31"))
        XCTAssertFalse(BookWriter.needsRealDay("2026-02-28"))
        XCTAssertFalse(BookWriter.needsRealDay(nil))
        // A future day is asked for too, never made today (Dev Hub, Dec 5).
        XCTAssertNil(BookWriter.expenseDay("2027-01-01", now: now))
        XCTAssertEqual(BookWriter.dayProblem("2027-01-01", now: now), .future)
        XCTAssertEqual(BookWriter.dayProblem("2026-02-31", now: now), .notReal)
        XCTAssertNil(BookWriter.dayProblem(nil, now: now))
        XCTAssertEqual(BookWriter.expenseDay(today, now: now), today)
        XCTAssertThrowsError(try BookWriter(book: book).addExpense(
            ExpenseDraft(amount: 1, category: "other", note: "", receiptBase64: nil, date: "2027-01-01"), now: now)) {
            XCTAssertEqual($0.localizedDescription, L10n.tr("expense.refused.future_date"))
        }
        XCTAssertEqual(BookWriter.expenseDay("2026-02-28", now: now), "2026-02-28")
        XCTAssertEqual(BookWriter.expenseDay(nil, now: now), today)

        XCTAssertThrowsError(try BookWriter(book: book).addExpense(
            ExpenseDraft(amount: 40, category: "materials", note: "", receiptBase64: nil, date: "2026-02-31"), now: now)) {
            XCTAssertEqual($0.localizedDescription, L10n.tr("expense.refused.bad_date"))
        }
        guard case .array(let none)? = try book.read()["expenses"] else { return XCTFail() }
        XCTAssertTrue(none.isEmpty, "nothing saved")
        // The date the person picked is what is filed.
        let made = try BookWriter(book: book).addExpense(
            ExpenseDraft(amount: 40, category: "materials", note: "", receiptBase64: nil, date: "2026-02-21"), now: now)
        XCTAssertEqual(made["date"], .string("2026-02-21"))
    }

    /// A receipt with a photo goes to the computer; a book that is there but
    /// cannot be read is said, never skipped in silence (Dev Hub, #3057 follow-up).
    func testAnUnreadableBookStopsAReceiptBeforeItTravels() async throws {
        try book.replace(with: ["settings": .object(["currency": .string("SAR")]), "expenses": .array([])], scope: nil)
        try Data("not a book".utf8).write(to: book.url)
        let s = ConnectionSettings()
        let saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop)
        defer { (s.host, s.port, s.pin, s.isPaired, s.isSampleShop) = saved }
        s.host = "khayt-unreadable.invalid"; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        let api = KhaytAPIClient(settings: s, book: book)
        do {
            try await api.addExpense(ExpenseDraft(amount: 40, category: "materials", note: "", receiptBase64: "aGVsbG8="))
            XCTFail("an unreadable book must not let the receipt go unchecked")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("expense.check_unreadable"))
        }
    }

    /// A book with no settings at all fails closed, as the shared rule does.
    func testABookWithNoSettingsIsRefused() throws {
        try book.replace(with: ["expenses": .array([])], scope: nil)
        XCTAssertThrowsError(try BookWriter(book: book).addExpense(ExpenseDraft(amount: 5, category: "other", note: "", receiptBase64: nil))) {
            XCTAssertEqual($0.localizedDescription, L10n.tr("expense.refused.settings"))
        }
    }
}
