import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Reports (iPhone parity phase 3, signed frame 281:3): the shared rules'
/// figures, and a period the phone cannot see whole is not reported.
final class ReportsTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var reader: BookReader!
    private let now = ISO8601DateFormatter().date(from: "2026-12-15T12:00:00Z")!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "reports-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        reader = BookReader(book: book)
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private func job(_ id: String, _ day: String, _ price: Double) -> JSONValue {
        .object(["id": .string(id), "status": .string("completed"), "project": .string(id), "date": .string(day),
                 "completedAt": .string(day + "T10:00:00.000Z"), "price": .number(price), "paidAmount": .number(price),
                 "paidAt": .string(day), "paymentStatus": .string("paid"), "rev": .number(1)])
    }

    private func load(cutAfter: String?) throws {
        var orders: [JSONValue] = []
        for (i, m) in ["06", "07", "08", "09", "10", "11", "12"].enumerated() {
            orders.append(job("J-\(m)a", "2026-\(m)-05", Double(100 + i * 20)))
            orders.append(job("J-\(m)b", "2026-\(m)-12", 50))
        }
        let store: [String: JSONValue] = [
            "settings": .object(["currency": .string("SAR")]),
            "printLog": .array(orders),
            "expenses": .array([.object(["id": .string("E-1"), "date": .string("2026-11-02"), "amount": .number(30),
                                         "category": .string("rent"), "rev": .number(1)])]),
        ]
        let held: [String: BookScope.Taken.Held] = [
            "printLog": .init(whole: cutAfter == nil, sent: orders.count, available: cutAfter == nil ? orders.count : 999, keptAfter: cutAfter),
            "expenses": .init(whole: true, sent: 1, available: 1),
        ]
        try book.replace(with: store, scope: BookScope.Taken(collections: held, omitted: [], takenAt: "2026-12-15T11:00:00.000Z"))
    }

    func testAWholeBookReportsEveryPeriodByTheSharedRule() async throws {
        try load(cutAfter: nil)
        let data = try await reader.reports(byMonth: false, language: "en", now: now, calendar: Calendar(identifier: .gregorian))
        XCTAssertTrue(data.anything)
        XCTAssertFalse(data.partial)
        XCTAssertEqual(data.periods.first?.key, "2026-Q4", "newest first")
        XCTAssertTrue(data.periods.allSatisfy { $0.row != nil })
        // The figures are the rule's own, unaltered.
        let engine = try await reader.sharedEngine()
        let direct = try await engine.pnlStatement(PnlInputs(orders: { guard case .array(let r)? = try book.read()["printLog"] else { return [] }; return r }(),
                                                             expenses: { guard case .array(let r)? = try book.read()["expenses"] else { return [] }; return r }(),
                                                             settings: ["currency": .string("SAR")], now: now))
        XCTAssertEqual(data.periods.first?.row?.revenue, direct.rows.first { $0.period == "2026-Q4" }?.revenue)
        XCTAssertNotNil(data.cash)
        XCTAssertNotNil(data.outlook, "six whole months on the phone")
        XCTAssertEqual(data.word("an.revenue").isEmpty, false)
    }

    /// Release review Dec 2, H1: the phone's net left out labour and most
    /// waste, and called the period whole. Profit waits until it holds them.
    func testProfitIsHeldBackUntilThePhoneHoldsLabourAndWaste() async throws {
        XCTAssertFalse(ReportsData.profitShipped)
        XCTAssertEqual(ReportsView.pages, [.cash, .outlook])
        // A whole book of jobs and expenses is still not partial for Cash and
        // the outlook; a cut one is partial only through them.
        try load(cutAfter: nil)
        let whole = try await reader.reports(byMonth: false, language: "en", now: now, calendar: Calendar(identifier: .gregorian))
        XCTAssertFalse(whole.partial)
    }

    func testAPeriodTheCutBookCannotSeeWholeIsOnTheMac() async throws {
        try load(cutAfter: "2026-09-20")
        let data = try await reader.reports(byMonth: false, language: "en", now: now, calendar: Calendar(identifier: .gregorian))
        XCTAssertTrue(data.partial)
        XCTAssertNotNil(data.periods.first { $0.key == "2026-Q4" }?.row, "Q4 starts after the cut")
        XCTAssertNil(data.periods.first { $0.key == "2026-Q3" }?.row, "Q3 starts before it: not reported short")
        XCTAssertNil(data.outlook, "its six months reach back before the cut")
        XCTAssertFalse((data.cash ?? []).contains { $0.key < "2026-10" }, "only the months the phone sees whole")
        XCTAssertEqual(data.cashTotals?.undated, 0, "a cut book cannot say the undated money")
    }

    func testMonthsAndTheirNames() async throws {
        try load(cutAfter: nil)
        let data = try await reader.reports(byMonth: true, language: "en", now: now, calendar: Calendar(identifier: .gregorian))
        XCTAssertEqual(data.periods.first?.key, "2026-12")
        let cal = Calendar(identifier: .gregorian)
        XCTAssertEqual(BookReader.periodStart("2026-Q3", calendar: cal).map { cal.component(.month, from: $0) }, 7)
        XCTAssertEqual(BookReader.periodStart("2026-09", calendar: cal).map { cal.component(.month, from: $0) }, 9)
        XCTAssertNil(BookReader.periodStart("nonsense", calendar: cal))
        XCTAssertEqual(ReportsView.periodName("2026-Q3"), "Q3 2026")
        XCTAssertTrue(ReportsView.periodName("2026-09").contains("2026"), "Gregorian, whatever the phone's calendar")
    }

    func testNothingFinishedIsTheEmptyState() async throws {
        try book.replace(with: ["settings": .object([:]), "printLog": .array([])], scope: nil)
        let data = try await reader.reports(byMonth: false, language: "en", now: now)
        XCTAssertFalse(data.anything)
    }

    func testTheWordsAreInEveryLanguage() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let en = try XCTUnwrap(NSDictionary(contentsOf: root.appending(path: "KhaytCompanion/Resources/en.lproj/Localizable.strings")) as? [String: String])
        let keys = en.keys.filter { $0.hasPrefix("reports.") }
        XCTAssertEqual(keys.count, 29)
        for lang in ["ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let url = root.appending(path: "KhaytCompanion/Resources/\(lang).lproj/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], lang)
            for key in keys {
                XCTAssertFalse((table[key] ?? "").isEmpty, "\(lang) \(key)")
                XCTAssertEqual(table[key]?.components(separatedBy: "%").count, en[key]?.components(separatedBy: "%").count,
                               "\(lang) \(key): placeholders")
            }
        }
    }

    /// Every line of the exported statement has the shared catalogue's word,
    /// but its title, which is a Mac word and comes from the phone.
    /// Review Dec 2, L16: a word the language lacks is English, never a raw key.
    func testThePapersWordsFallBackToEnglish() async throws {
        let engine = try await reader.sharedEngine()
        let words = await BookReader.statementWords(engine, language: "xx")
        for (label, word) in words where label != "title" {
            XCTAssertNotEqual(word, BookReader.statementKeys[label], "\(label) printed as its key")
        }
    }

    func testTheStatementsLinesAreInTheSharedCatalogue() async throws {
        try load(cutAfter: nil)
        let engine = try await reader.sharedEngine()
        let words = try await engine.translations(language: "en")
        for (label, key) in BookReader.statementKeys where label != "title" {
            XCTAssertNotNil(words[key], "\(label): \(key)")
        }
    }

}
