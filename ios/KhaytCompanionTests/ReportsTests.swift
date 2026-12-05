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

    private func load(cutAfter: String?, wasteCutAfter: String? = nil, labour: [JSONValue] = [],
                      labourHeld: Bool = true) throws {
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
            "wasteLog": .array([]),
            "timeEntries": .array(labour),
        ]
        var held: [String: BookScope.Taken.Held] = [
            "printLog": .init(whole: cutAfter == nil, sent: orders.count, available: cutAfter == nil ? orders.count : 999, keptAfter: cutAfter),
            "expenses": .init(whole: true, sent: 1, available: 1),
            "wasteLog": .init(whole: wasteCutAfter == nil, sent: 0, available: wasteCutAfter == nil ? 0 : 50, keptAfter: wasteCutAfter),
            "timeEntries": .init(whole: true, sent: labour.count, available: labour.count),
        ]
        if !labourHeld { held["timeEntries"] = nil }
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

    /// Release review Dec 2, H1: Profit is shown only with the Mac's hours
    /// (an older Mac sends none), and a period is whole only when its waste
    /// and labour reach back to its first day as well as its jobs.
    func testProfitNeedsTheMacsHours() async throws {
        try load(cutAfter: nil)
        let without = try await reader.reports(byMonth: false, language: "en", now: now, calendar: Calendar(identifier: .gregorian))
        XCTAssertFalse(without.profit)
        XCTAssertEqual(ReportsView.pages(profit: false), [.cash, .outlook])
        let with = try await reader.reports(byMonth: false, language: "en", now: now, calendar: Calendar(identifier: .gregorian),
                                            macHours: ["M-1": 40])
        XCTAssertTrue(with.profit)
        XCTAssertEqual(ReportsView.pages(profit: true), [.profit, .cash, .outlook])
        XCTAssertFalse(with.partial)
    }

    func testAPeriodWhoseWasteIsCutIsOnTheMac() async throws {
        // Every job whole, but the waste log cut on 1 Nov: Q4 began before it.
        try load(cutAfter: nil, wasteCutAfter: "2026-11-01")
        let data = try await reader.reports(byMonth: false, language: "en", now: now, calendar: Calendar(identifier: .gregorian),
                                            macHours: [:])
        XCTAssertNil(data.periods.first { $0.key == "2026-Q4" }?.row, "its waste reaches back only to November")
        XCTAssertTrue(data.partial)
    }

    func testLabourIsALineOfItsOwn() async throws {
        let hours: JSONValue = .object(["id": .string("T-1"), "date": .string("2026-12-03"), "hours": .number(5),
                                        "cost": .number(125), "operatorId": .string("O-1"), "rev": .number(1)])
        try load(cutAfter: nil, labour: [hours])
        let data = try await reader.reports(byMonth: false, language: "en", now: now, calendar: Calendar(identifier: .gregorian),
                                            macHours: [:])
        let q4 = try XCTUnwrap(data.periods.first { $0.key == "2026-Q4" }?.row)
        XCTAssertEqual(q4.labour ?? 0, 125, accuracy: 0.001, "the hours logged, as the Mac's P&L charges them")
        XCTAssertFalse(data.word("pnl.labour").isEmpty)
    }

    /// #2934 read (5): the phone's figures for every period it reports are the
    /// shared P&L's over the WHOLE book — cut by the real `BookScope.take`, not a
    /// faked scope. The book is big enough to be cut (more than 200 finished
    /// jobs), and holds labour logged late against an old VOIDED job the cut
    /// leaves out, which the Mac does not count and the phone must not either.
    func testThePhonesPeriodsAreTheWholeBooksPnl() async throws {
        let f = DateFormatter(); f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = TimeZone(identifier: "UTC"); f.dateFormat = "yyyy-MM-dd"
        let start = ISO8601DateFormatter().date(from: "2025-01-01T12:00:00Z")!
        func day(_ i: Int) -> String { f.string(from: start.addingTimeInterval(Double(i) * 2.75 * 86_400)) }
        var orders: [JSONValue] = (0..<260).map { job("J-\($0)", day($0), Double(80 + ($0 % 7) * 15)) }
        guard case .object(var voided) = job("J-void", "2025-02-03", 400) else { return XCTFail() }
        voided["voidedAt"] = .string("2025-02-10T09:00:00.000Z")
        orders.append(.object(voided))
        let full: [String: JSONValue] = [
            "settings": .object(["currency": .string("SAR")]),
            "printLog": .array(orders),
            "expenses": .array((0..<12).map { m in
                .object(["id": .string("E-\(m)"), "date": .string(String(format: "2026-%02d-03", m + 1)),
                         "amount": .number(40), "category": .string("rent"), "rev": .number(1)])
            }),
            "wasteLog": .array((0..<40).map { i in
                .object(["id": .string("W-\(i)"), "date": .string(day(i * 6)), "material": .string("PLA"),
                         "weight": .number(20), "cost": .number(3), "rev": .number(1)])
            }),
            "timeEntries": .array([
                .object(["id": .string("T-1"), "orderId": .string("J-255"), "date": .string("2026-11-20"),
                         "hours": .number(2), "hourlyRate": .number(25), "rev": .number(1)]),
                .object(["id": .string("T-2"), "date": .string("2026-11-21"), "hours": .number(1),
                         "hourlyRate": .number(30), "rev": .number(1)]),
                // Logged late against the voided job: the Mac's P&L leaves it out.
                .object(["id": .string("T-void"), "orderId": .string("J-void"), "date": .string("2026-11-22"),
                         "hours": .number(10), "hourlyRate": .number(25), "rev": .number(1)]),
            ]),
        ]
        let cut = BookScope.take(from: full, now: now, owner: true)
        XCTAssertEqual(cut.taken.collections["printLog"]?.whole, false, "the fixture must be cut to test the cut")
        try book.replace(with: cut.store, scope: cut.taken)

        let data = try await reader.reports(byMonth: true, language: "en", now: now,
                                            calendar: Calendar(identifier: .gregorian), macHours: [:])
        func rows(_ k: String) -> [JSONValue] { if case .array(let r)? = full[k] { return r }; return [] }
        let engine = try await reader.sharedEngine()
        let whole = try await engine.pnlStatement(PnlInputs(
            orders: rows("printLog"), expenses: rows("expenses"), settings: ["currency": .string("SAR")],
            clients: [], currencies: [:], now: now, granularity: "month", wasteLog: rows("wasteLog"),
            inventory: [], machines: [], recentMonthlyHours: [:], timeEntries: rows("timeEntries")))
        let reported = data.periods.compactMap { p in p.row.map { (p.key, $0) } }
        XCTAssertTrue(reported.contains { $0.0 == "2026-11" }, "the cut reaches November, so it is reported")
        for (key, row) in reported {
            let expected = try XCTUnwrap(whole.rows.first { $0.period == key }, key)
            XCTAssertEqual(row.revenue, expected.revenue, accuracy: 0.001, key)
            XCTAssertEqual(row.labour ?? 0, expected.labour ?? 0, accuracy: 0.001, "\(key): labour")
            XCTAssertEqual(row, expected, key)
        }
        let nov = try XCTUnwrap(reported.first { $0.0 == "2026-11" }?.1)
        XCTAssertEqual(nov.labour ?? 0, 80, accuracy: 0.001, "2h × 25 + 1h × 30, and not the voided job's 10h")
    }

    /// The time log is staff hours and pay: the Mac sends it to an owner
    /// phone only. A manager's book, without it, keeps Profit on the Mac.
    func testAManagersBookWithoutTheTimeLogKeepsProfitOnTheMac() async throws {
        try load(cutAfter: nil, labourHeld: false)
        let data = try await reader.reports(byMonth: false, language: "en", now: now, calendar: Calendar(identifier: .gregorian),
                                            macHours: ["M-1": 40])
        XCTAssertFalse(data.profit)
        XCTAssertFalse(data.partial, "Cash and the outlook are whole; a Profit not shown is not what is partial")
        XCTAssertFalse(BookReader.holdsLabour(book.scope()))
        XCTAssertTrue(BookReader.holdsLabour(nil), "a book with no scope is whole")
    }

    /// The waste log comes as the newest slice: a row that falls out of it at
    /// the next pull leaves this phone's book, and is never sent as a delete.
    func testAWasteRowOutsideTheSliceIsNotADelete() async throws {
        var shop: [String: JSONValue] = ["settings": .object([:]), "printLog": .array([]),
                                         "wasteLog": .array([.object(["id": .string("W-old"), "date": .string("2026-01-05"),
                                                                      "rev": .number(1)])])]
        try book.replace(with: shop, scope: nil)
        shop["wasteLog"] = .array([.object(["id": .string("W-new"), "date": .string("2026-12-10"), "rev": .number(1)])])
        let cut = BookScope.Taken(collections: ["wasteLog": .init(whole: false, sent: 1, available: 2, keptAfter: "2026-12-01")],
                                  omitted: [], takenAt: "2026-12-15T11:00:00.000Z")
        try await reader.adopt(shop, scope: cut)
        let outbox = try await reader.pendingChanges()
        XCTAssertEqual(outbox?.tombstones.count ?? 0, 0, "no delete for a row the slice left out")
        XCTAssertEqual(outbox?.deltas.count ?? 0, 0)
    }

    func testTheMacsHoursAreKeptBesideTheBookAndForgotten() throws {
        XCTAssertNil(book.macHours(), "none until a Mac sends them")
        // Beside the book, so only with one (#3029, `ShopGate`): a pull that
        // comes back after Sign out finds no book and keeps no hours.
        book.writeMacHours(["M-1": 42.5])
        XCTAssertNil(book.macHours(), "hours kept beside a book that is not there")
        // As a pull does: the book first, then the hours it came with.
        try book.replace(with: ["settings": .object([:]), "printLog": .array([])], scope: nil)
        book.writeMacHours(["M-1": 42.5])
        XCTAssertEqual(book.macHours(), ["M-1": 42.5])
        book.writeMacHours(nil)
        XCTAssertNil(book.macHours(), "a Mac that does not send them: Profit goes back to the Mac")
        book.writeMacHours([:])
        XCTAssertEqual(book.macHours(), [:])
        book.forget()
        XCTAssertNil(book.macHours())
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

    /// Review Dec 2, L16: a word the language lacks is English, never a raw key.
    func testThePapersWordsFallBackToEnglish() async throws {
        let engine = try await reader.sharedEngine()
        let words = await BookReader.statementWords(engine, language: "xx")
        for (label, word) in words where label != "title" {
            XCTAssertNotEqual(word, BookReader.statementKeys[label], "\(label) printed as its key")
        }
    }

    /// Every line of the exported statement has the shared catalogue's word,
    /// but its title, which is a Mac word and comes from the phone.
    func testTheStatementsLinesAreInTheSharedCatalogue() async throws {
        try load(cutAfter: nil)
        let engine = try await reader.sharedEngine()
        let words = try await engine.translations(language: "en")
        for (label, key) in BookReader.statementKeys where label != "title" {
            XCTAssertNotNil(words[key], "\(label): \(key)")
        }
    }

}
