import XCTest
@testable import KhaytCompanion

/// UI review Dec 13, item 7 (after the desktop's #3292): the credit-note sheet
/// opens empty, "Up to" what is left; Save waits for an amount from one cent
/// to what is left, or Credit in full; above what is left it says so in red.
final class CreditNoteSheetTests: XCTestCase {

    func testSaveWaitsForAnAmountOrCreditInFull() {
        let may = { (t: Double?, r: Double, f: Bool) in CreditNoteSheet.mayIssue(typed: t, room: r, full: f) }
        XCTAssertFalse(may(nil, 140, false), "opens empty: Save off")
        XCTAssertFalse(may(0, 140, false))
        XCTAssertFalse(may(0.004, 140, false), "below a cent is no amount")
        XCTAssertFalse(may(-5, 140, false))
        XCTAssertTrue(may(0.01, 140, false))
        XCTAssertTrue(may(140, 140, false))
        XCTAssertFalse(may(140.01, 140, false), "above what is left")
        XCTAssertTrue(may(nil, 140, true), "Credit in full")
        XCTAssertFalse(may(nil, 0.004, true), "nothing left to credit")
    }

    func testAboveWhatIsLeftIsSaid() {
        XCTAssertFalse(CreditNoteSheet.overRoom(typed: nil, room: 140))
        XCTAssertFalse(CreditNoteSheet.overRoom(typed: 140.004, room: 140))
        XCTAssertTrue(CreditNoteSheet.overRoom(typed: 140.01, room: 140))
    }

    /// The desktop's cn.* words, in all nine languages ({amount} → %@).
    func testTheWordsAreTheDesktops() throws {
        let ios = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let repo = ios.deletingLastPathComponent()
        let langs = ["en": "en", "ar": "ar", "de": "de", "es": "es", "fr": "fr", "ja": "ja", "pt-BR": "pt-BR", "tr": "tr", "zh-Hans": "zh"]
        for (dir, lang) in langs {
            let phone = try XCTUnwrap(NSDictionary(contentsOf: ios.appending(
                path: "KhaytCompanion/Resources/\(dir).lproj/Localizable.strings")) as? [String: String])
            let js = try String(contentsOf: repo.appending(path: "renderer/locales/\(lang).js"), encoding: .utf8)
            for key in ["cn.credit_full", "cn.up_to", "cn.over_room", "cn.no_amount", "cn.room_changed"] {
                let pattern = "\"" + NSRegularExpression.escapedPattern(for: key) + "\": \"((?:[^\"\\\\]|\\\\.)*)\""
                let re = try NSRegularExpression(pattern: pattern)
                let m = try XCTUnwrap(re.firstMatch(in: js, range: NSRange(js.startIndex..., in: js)), "\(lang) \(key)")
                let raw = String(js[Range(m.range(at: 1), in: js)!])
                let desk = try XCTUnwrap(JSONSerialization.jsonObject(with: Data("\"\(raw)\"".utf8),
                                                                       options: .fragmentsAllowed) as? String)
                XCTAssertEqual(phone[key], desk.replacingOccurrences(of: "{amount}", with: "%@"), "\(dir) \(key)")
            }
        }
    }
}
