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
}
