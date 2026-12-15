import XCTest
@testable import KhaytCompanion

/**
 * Every date the phone shows is Gregorian, with Western digits, on every app
 * (the Mac's `Calendar.book`, #1568). A `Date.FormatStyle` takes the phone's
 * own calendar unless told, whatever its locale: on a phone whose region uses
 * Umm al-Qura, the away strip read "as of Jmd. II 26, 1448 AH at 11:11 AM",
 * in English too (Dec 15). The pickers are held by `GregorianPickersTests`.
 */
final class GregorianDatesTests: XCTestCase {

    private func sources() throws -> [(String, [String])] {
        let ios = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        var out: [(String, [String])] = []
        for folder in ["KhaytCompanion", "KhaytWidget", "KhaytAlerts"] {
            guard let walk = FileManager.default.enumerator(at: ios.appending(path: folder), includingPropertiesForKeys: nil) else { continue }
            for case let url as URL in walk where url.pathExtension == "swift" {
                out.append((url.lastPathComponent, try String(contentsOf: url, encoding: .utf8).components(separatedBy: "\n")))
            }
        }
        return out
    }

    /// A display formatter: a `Date.FormatStyle` built here, `.dateTime`, or
    /// `.formatted(date:time:)`. Each is told its calendar within the statement:
    /// `calendar:`, `.gregorian()` or `.calendar =`.
    func testEveryShownDateIsToldItsCalendar() throws {
        let made = try NSRegularExpression(pattern: #"Date\.FormatStyle\(|\.dateTime\b|\.formatted\(date:"#)
        let told = ["calendar:", ".gregorian()", ".calendar ="]
        var seen = 0
        var untold: [String] = []
        for (name, lines) in try sources() {
            for (i, line) in lines.enumerated() {
                let code = line.trimmingCharacters(in: .whitespaces)
                guard !code.hasPrefix("//"), !code.hasPrefix("///"),
                      made.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) != nil else { continue }
                seen += 1
                let statement = lines[i..<min(i + 4, lines.count)].joined(separator: "\n")
                if !told.contains(where: statement.contains) { untold.append("\(name):\(i + 1)") }
            }
        }
        // The widget's "Ends …" words go through its own `format(_:)`, which sets the calendar for each.
        let ends = try XCTUnwrap(try sources().first { $0.0 == "EndsAtWords.swift" }?.1.joined(separator: "\n"))
        XCTAssertTrue(ends.contains("style.calendar = Calendar(identifier: .gregorian)"), "EndsAtWords lost its calendar")
        untold.removeAll { $0.hasPrefix("EndsAtWords.swift:") }
        XCTAssertEqual(untold, [], "written in the phone's own calendar: add .gregorian() (L10n.calendar)")
        XCTAssertGreaterThanOrEqual(seen, 20, "the formatters moved; this test lost them")
    }

    /// A `DateFormatter` is Gregorian too: told so, or POSIX (whose calendar is).
    func testEveryDateFormatterIsGregorian() throws {
        var untold: [String] = []
        for (name, lines) in try sources() {
            for (i, line) in lines.enumerated() where line.contains("DateFormatter()") && !line.contains("ISO8601DateFormatter") {
                let next = lines[i..<min(i + 4, lines.count)].joined(separator: "\n")
                if !(next.contains(".calendar =") || next.contains("en_US_POSIX")) { untold.append("\(name):\(i + 1)") }
            }
        }
        XCTAssertEqual(untold, [])
    }

    /// What the rule buys, shown: a style that was in Umm al-Qura writes the
    /// Gregorian day once told, and the away strip's own default is Gregorian.
    func testAnIslamicStyleWritesTheGregorianDay() {
        var greg = Calendar(identifier: .gregorian)
        greg.timeZone = TimeZone(identifier: "Asia/Riyadh")!
        let day = greg.date(from: DateComponents(year: 2026, month: 12, day: 6, hour: 11, minute: 11))!
        var style = Date.FormatStyle(date: .abbreviated, time: .omitted, locale: Locale(identifier: "en_US"),
                                     calendar: Calendar(identifier: .islamicUmmAlQura), timeZone: greg.timeZone)
        XCTAssertTrue(day.formatted(style).contains("1448"), "sanity: the Hijri year")
        style = style.gregorian()
        XCTAssertTrue(day.formatted(style).contains("2026"), day.formatted(style))
        XCTAssertEqual(L10n.calendar.identifier, .gregorian)
        XCTAssertEqual(OwnerViews.bookCalendar.identifier, .gregorian)
        XCTAssertEqual(Calendar.gregorianHere.identifier, .gregorian)
        // The away strip, from a week back, with its own defaults.
        let shown = ConnectionBanner.asOfWhen(Date().addingTimeInterval(-7 * 86_400), locale: Locale(identifier: "en_US"))
        XCTAssertFalse(shown.contains("AH"), shown)
    }
}
