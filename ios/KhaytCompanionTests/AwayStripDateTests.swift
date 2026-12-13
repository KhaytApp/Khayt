import XCTest
@testable import KhaytCompanion

/// UI review Dec 13: "as of 11:11 AM" on a copy from last week read as today's.
final class AwayStripDateTests: XCTestCase {
    private var cal: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Asia/Riyadh")!
        return c
    }()
    private let en = Locale(identifier: "en_US")
    private var now: Date { cal.date(from: DateComponents(year: 2026, month: 12, day: 13, hour: 15))! }

    func testTodayIsTheTimeAlone() {
        let copy = cal.date(from: DateComponents(year: 2026, month: 12, day: 13, hour: 11, minute: 11))!
        let s = ConnectionBanner.asOfWhen(copy, now: now, calendar: cal, locale: en)
        XCTAssertTrue(s.contains("11:11"), s)
        XCTAssertFalse(s.contains("Dec"), s)
    }

    func testAnotherDayCarriesTheDate() {
        let copy = cal.date(from: DateComponents(year: 2026, month: 12, day: 6, hour: 11, minute: 11))!
        let s = ConnectionBanner.asOfWhen(copy, now: now, calendar: cal, locale: en)
        XCTAssertTrue(s.contains("11:11"), s)
        XCTAssertTrue(s.contains("Dec") && s.contains("6"), s)
    }

    func testYesterdayLateIsNotToday() {
        let copy = cal.date(from: DateComponents(year: 2026, month: 12, day: 12, hour: 23, minute: 59))!
        XCTAssertTrue(ConnectionBanner.asOfWhen(copy, now: now, calendar: cal, locale: en).contains("Dec"))
    }

    func testNoCopyIsADash() {
        XCTAssertEqual(ConnectionBanner.asOfWhen(nil, now: now, calendar: cal, locale: en), "—")
    }

    /// No string the phone shows about the connection names the old
    /// technical settings ("LAN API", "LAN PIN", "Desktop").
    func testConnectionWordsArePlain() throws {
        for loc in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let res = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
                .appending(path: "KhaytCompanion/Resources/\(loc).lproj/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: res) as? [String: String], loc)
            for (key, value) in table where key.hasPrefix("connection.") || key.hasPrefix("pair.") || key.hasPrefix("error.")
                || key.hasPrefix("settings.connection") || key == "settings.pin" || key == "notify.offline.body" {
                for word in ["LAN API", "LAN PIN", "Desktop", "سطح المكتب"] {
                    XCTAssertFalse(value.contains(word), "\(loc) \(key): \(value)")
                }
            }
        }
    }
}
