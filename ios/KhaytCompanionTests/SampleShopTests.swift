import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The sample shop is read through the same rules as a real one — if these
/// pass, a reviewer sees a working app, not an empty one.
final class SampleShopTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "sample-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        try book.replace(with: SampleShop.book(), scope: SampleShop.scope())
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    func testEveryScreenHasSomethingToShow() async throws {
        let reader = BookReader(book: book)
        let queue = try await reader.queue()
        XCTAssertEqual(Set(queue.map(\.status)), ["pending", "printing", "post", "qc"], "every stage of the board is in use")
        XCTAssertTrue(queue.contains(where: \.isOverdue), "one job is late, so Home's late rail shows")
        let spools = try await reader.inventory()
        XCTAssertEqual(spools.count, 6)
        XCTAssertEqual(spools.filter(\.isLowStock).count, 3, "three low, from three suppliers, so the shopping list has something to show")
        let clients = try await reader.clients()
        let waiting = try await reader.waitingList()
        let machines = try await reader.machines()
        XCTAssertFalse(clients.isEmpty)
        XCTAssertEqual(waiting.count, 2)
        XCTAssertEqual(machines.count, 3)
        XCTAssertTrue(book.holdsAll("printLog"), "the sample is the whole shop, so every figure is answerable")
    }

    func testTheMoneyOnPulseIsTheShopsOwnRule() async throws {
        // Pinned, so the money is read at one moment and not wherever the run
        // lands; ShopPulseTests walks the month and year edges.
        let now = Calendar(identifier: .gregorian).date(from: DateComponents(year: 2026, month: 10, day: 15, hour: 12))!
        let pulse = try await reader(at: now).pulse(now: now)
        XCTAssertGreaterThan(pulse.owed, 0)
        XCTAssertNotNil(pulse.thisMonth, "a whole book answers the month")
        // Four finished, paid jobs inside the last six weeks: a reviewer's
        // first screen must not say the shop earned nothing this year.
        XCTAssertGreaterThan(pulse.thisYear ?? 0, 0, "year=\(String(describing: pulse.thisYear)) month=\(String(describing: pulse.thisMonth))")
        XCTAssertEqual(pulse.currency, "USD")
    }

    /// Who owes adds up to Home's Owed figure — the same jobs, the same rule —
    /// and lists the biggest debt first.
    func testWhoOwesAddsUpToTheOwedFigure() async throws {
        let reader = BookReader(book: book)
        let pulse = try await reader.pulse()
        let lines = try await reader.owing()
        XCTAssertEqual(lines.count, pulse.unpaid)
        XCTAssertEqual(lines.reduce(0) { $0 + $1.owed }, pulse.owed, accuracy: 0.01)
        XCTAssertEqual(lines.map(\.owed), lines.map(\.owed).sorted(by: >))
        XCTAssertTrue(lines.allSatisfy { $0.owed > 0 && !$0.id.isEmpty })
    }

    /// End of Day is the Mac's report on the phone's book: today's shop day,
    /// every open job counted, and the late ones among them.
    func testEndOfDayIsTheMacsReportOnThePhonesBook() async throws {
        let reader = BookReader(book: book)
        let day = try await reader.endOfDay()
        XCTAssertEqual(day.report.day, Calendar.book.dayString(Date()))
        let queue = try await reader.queue()
        XCTAssertEqual(day.report.inProgress, queue.count, "every open job on the board")
        XCTAssertGreaterThan(day.report.overdue + day.report.dueNotDone.count, 0, "the sample's late job is counted")
        XCTAssertGreaterThanOrEqual(day.report.revenue, 0)
    }

    /// A phone set to Saudi Arabia runs Umm al-Qura. Home keyed this month as
    /// "1448-04" against the P&L's "2026-10" rows and showed 0 and 0.
    ///
    /// The clock is pinned and both calendars share one time zone: the zone
    /// the book's rules run in (the phone's own). This once compared Riyadh's
    /// month with the runner's UTC month, so at 00:13 Riyadh on Dec 1 one said
    /// December (0) and the other November (495). A real phone never splits
    /// like that — its calendar and its rules share the phone's zone.
    func testASaudiPhonesCalendarStillCountsTheShopsMoney() async throws {
        let zone = TimeZone.current
        var gregorian = Calendar(identifier: .gregorian); gregorian.timeZone = zone
        var hijri = Calendar(identifier: .islamicUmmAlQura); hijri.timeZone = zone
        func at(_ y: Int, _ m: Int, _ d: Int, _ h: Int, _ min: Int) -> Date {
            gregorian.date(from: DateComponents(year: y, month: m, day: d, hour: h, minute: min))!
        }
        let firstOfAHijriMonth = hijri.date(from: DateComponents(year: 1448, month: 6, day: 1, hour: 0, minute: 13))!
        let moments: [(String, Date)] = [
            ("mid-month", at(2026, 10, 15, 12, 0)),
            ("just after midnight on the 1st", at(2026, 12, 1, 0, 13)),
            ("just before midnight on the last day", at(2026, 11, 30, 23, 50)),
            ("the last day of a year", at(2026, 12, 31, 23, 50)),
            ("the first of a Hijri month", firstOfAHijriMonth),
        ]
        for (what, now) in moments {
            let reader = try reader(at: now)
            let saudi = try await reader.pulse(now: now, calendar: hijri)
            let plain = try await reader.pulse(now: now, calendar: gregorian)
            XCTAssertEqual(saudi.thisYear, plain.thisYear, what)
            XCTAssertEqual(saudi.thisMonth, plain.thisMonth, what)
            XCTAssertGreaterThan(saudi.thisYear ?? 0, 0, what)
            XCTAssertNotNil(saudi.thisMonth, what)
        }
    }

    /// A sample book written at `now`, so its dates do not move with the day
    /// the test runs (see "tests that decay").
    private func reader(at now: Date) throws -> BookReader {
        let pinned = CompanionBook(directory: dir.appending(path: "at-\(Int(now.timeIntervalSince1970))", directoryHint: .isDirectory))
        try FileManager.default.createDirectory(at: dir.appending(path: "at-\(Int(now.timeIntervalSince1970))"),
                                                withIntermediateDirectories: true)
        try pinned.replace(with: SampleShop.book(now: now), scope: SampleShop.scope(now: now))
        return BookReader(book: pinned)
    }

    func testTheSamplePrintersMoveWithTheClock() {
        let now = Date()
        let a = SampleShop.liveReadings(now: now), b = SampleShop.liveReadings(now: now.addingTimeInterval(600))
        let printing = a.filter(\.isPrinting)
        XCTAssertEqual(printing.count, 2)
        for r in printing { XCTAssertTrue((1...100).contains(r.progress ?? -1)) }
        XCTAssertNotEqual(a.first?.progress, b.first?.progress, "ten minutes later it has moved")
    }

    /// The sample shop has no address and no sign-in, by design. The gate in
    /// front of the tabs once asked for one of the two, so the button wrote
    /// the book and the phone stayed on the pairing screen.
    @MainActor
    func testOpeningTheSampleShopGetsPastPairing() {
        let defaults = UserDefaults.standard
        let keys = ["khayt.host", "khayt.paired", "khayt.sampleShop"]
        let saved = keys.map { defaults.object(forKey: $0) }
        defer {
            for (key, value) in zip(keys, saved) {
                if let value { defaults.set(value, forKey: key) } else { defaults.removeObject(forKey: key) }
            }
        }
        let settings = ConnectionSettings()
        settings.host = ""
        settings.isPaired = true
        settings.isSampleShop = false
        XCTAssertFalse(ContentView.hasAShop(settings: settings, signedInToCloud: false),
                       "paired to nothing is not a shop")
        settings.isSampleShop = true
        XCTAssertTrue(ContentView.hasAShop(settings: settings, signedInToCloud: false))
        settings.unpair()
        XCTAssertFalse(ContentView.hasAShop(settings: settings, signedInToCloud: false),
                       "leaving the sample shop goes back to pairing")
    }
}
