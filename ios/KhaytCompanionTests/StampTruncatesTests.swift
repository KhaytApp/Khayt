import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A moment in the last millisecond of a day is still that day (#3256): ICU
/// formatters round to the millisecond before splitting the fields, so a
/// DateFormatter wrote 23:59:59.9996 as the next day, and at year end, as the
/// next year. The Mac builds its days from calendar fields, which truncate.
final class StampTruncatesTests: XCTestCase {
    private func lastBreath(_ zone: TimeZone) -> Date {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = zone
        let midnightLess = cal.date(from: DateComponents(year: 2026, month: 12, day: 31, hour: 23, minute: 59, second: 59))!
        return midnightLess.addingTimeInterval(0.9996)
    }

    func testLocalDayKeepsTheLastMillisecondOnItsDay() {
        let riyadh = TimeZone(identifier: "Asia/Riyadh")!
        XCTAssertEqual(BookWriter.localDay(lastBreath(riyadh), in: riyadh), "2026-12-31")
        XCTAssertEqual(BookWriter.localDay(lastBreath(riyadh).addingTimeInterval(0.001), in: riyadh), "2027-01-01",
                       "midnight itself is the next day")
    }

    func testTodayKeepsTheLastMillisecondOnItsDay() {
        XCTAssertEqual(BookReader.today(lastBreath(.current)), "2026-12-31")
    }

    // MARK: - Stamps (#3256: StoreWriter.iso floors to the millisecond)

    private static let sharedEngine = Result { try KhaytEngine() }
    /// 2026-12-31T23:59:59.9996Z: a rounding formatter writes 2027.
    private let lastBreathUTC = Date(timeIntervalSince1970: 1_798_761_599.9996)
    private let floored = "2026-12-31T23:59:59.999Z"

    private func quoteBook() throws -> (CompanionBook, URL) {
        let dir = FileManager.default.temporaryDirectory
            .appending(path: "stamp-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let book = CompanionBook(directory: dir)
        try book.replace(with: [
            "settings": .object(["shopName": .string("Ward"), "currency": .string("SAR")]),
            "printLog": .array([.object(["id": .string("Q-1"), "status": .string("quote"), "project": .string("Bracket"),
                                          "date": .string("2026-12-01"), "price": .number(100), "rev": .number(1)])]),
        ], scope: nil)
        return (book, dir)
    }

    private func quoteSharedAt(_ book: CompanionBook) throws -> JSONValue? {
        guard case .array(let rows)? = try book.read()["printLog"] else { return nil }
        for case .object(let o) in rows where o["id"] == .string("Q-1") { return o["quoteSharedAt"] }
        return nil
    }

    func testAShareInTheLastMillisecondIsStampedInItsOwnYear() async throws {
        let (book, dir) = try quoteBook()
        defer { try? FileManager.default.removeItem(at: dir) }
        try await BookWriter(book: book).markQuoteShared(orderId: "Q-1", now: lastBreathUTC)
        XCTAssertEqual(try quoteSharedAt(book), .string(floored))
    }

    func testAFollowUpInTheLastMillisecondIsStampedInItsOwnYear() async throws {
        let (book, dir) = try quoteBook()
        defer { try? FileManager.default.removeItem(at: dir) }
        try await BookWriter(book: book).recordFollowUp(orderId: "Q-1", engine: try Self.sharedEngine.get(),
                                                        now: lastBreathUTC)
        XCTAssertEqual(try quoteSharedAt(book), .string(floored))
    }

    func testAnImportRequestMeasuredInTheLastMillisecondKeepsItsYear() throws {
        let outbox = KhaytEngine.Outbox(deltas: [
            .object(["collection": .string("clients"), "record": .object(["id": .string("a"), "name": .string("Ay"), "rev": .number(1)])]),
        ], tombstones: [], cursor: .null, settingsDiffer: false)
        let requests = ImportHold.requests(outbox: outbox, baseRevs: [:],
                                           local: ["clients": .array([.object(["id": .string("a"), "name": .string("Ay"), "rev": .number(1)])])],
                                           measuredAt: lastBreathUTC, newId: { "r1" })
        XCTAssertEqual(requests.first?["measuredAt"], .string(floored))
    }
}
