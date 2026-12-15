import XCTest
import SwiftUI
@testable import KhaytCompanion

/// UI review Dec 13, L1: the Live Activity's headline is short. With an hour
/// or more left it is the relative style ("1 hr, 11 min"), which still counts
/// down by itself; under an hour the minute timer ("11 minutes").
@MainActor
final class PrintTimeLeftShortTests: XCTestCase {

    func testAnHourOrMoreIsShort() {
        let now = Date()
        XCTAssertTrue(PrintTimeLeft.short(end: now.addingTimeInterval(3600), now: now))
        XCTAssertTrue(PrintTimeLeft.short(end: now.addingTimeInterval(71 * 60), now: now))
        XCTAssertFalse(PrintTimeLeft.short(end: now.addingTimeInterval(59 * 60), now: now))
    }

    private func width(_ view: some View, _ lang: String) throws -> CGFloat {
        let r = ImageRenderer(content: view.font(PrintActivityLook.display(34).monospacedDigit())
            .lineLimit(1).fixedSize().environment(\.locale, Locale(identifier: lang)))
        r.scale = 1
        return try XCTUnwrap(r.uiImage).size.width
    }

    /// 1 h 11 min left: the headline leaves room for "Ends 12:32 PM" on the
    /// 370-point card in every language, where the spelled-out timer did not
    /// ("1 Stunde und 11 Minuten" was cut).
    func testTheHeadlineFitsBesideTheEndTime() throws {
        let now = Date()
        let end = now.addingTimeInterval(71 * 60 + 30)
        for lang in ["en", "de", "ar", "fr", "es", "tr", "pt-BR", "ja", "zh-Hans"] {
            let short = try width(PrintTimeLeft(end: end, now: now), lang)
            let long = try width(Text(.currentDate, format: .timer(countingDownIn: now..<end, showsHours: true,
                                                                  maxFieldCount: 2, maxPrecision: .seconds(60))), lang)
            XCTAssertLessThanOrEqual(short, long, lang)  // ja, zh: the long form is already "1時間11分"
            XCTAssertLessThan(short, 230, "\(lang): \(short) pt leaves no room for the end time")
        }
    }
}
