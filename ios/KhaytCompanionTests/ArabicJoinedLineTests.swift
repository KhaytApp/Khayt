import UIKit
import XCTest
@testable import KhaytCompanion

/// The line under a job's title in Arabic, which starts with a Latin number.
final class ArabicJoinedLineTests: XCTestCase {
    func testOnlyArabicGetsMarks() {
        XCTAssertEqual(["S-1045", "Acme", "due Dec 23"].joinedLine(arabic: false), "S-1045 · Acme · due Dec 23")
        XCTAssertEqual([String]().joinedLine(arabic: true), "")
        XCTAssertEqual(["S-1", "PLA"].joinedLine(arabic: true), "\u{200F}\u{2068}S-1\u{2069} · \u{2068}PLA\u{2069}")
    }

    /// Where TextKit really puts each part: the first rightmost, the last
    /// leftmost, whatever the line starts with.
    @MainActor func testThePartsReadFromTheRight() throws {
        for (what, parts) in [
            ("a job number", ["S-1045", "نادي ألعاب الطاولة", "التسليم 23 ديسمبر"]),
            ("a Latin name", ["Bambu X1C", "طقم ذراع طائرة مسيّرة", "تنتهي 10:53 ص"]),
            ("a number alone", ["1045", "Acme Robotics", "التسليم 23 ديسمبر"]),
            ("Latin all through", ["1045", "Acme Robotics", "PETG"]),
        ] {
            let line = parts.joinedLine(arabic: true)
            let x = try parts.map { try middle(of: $0, in: line) }
            XCTAssertEqual(x, x.sorted(by: >), "\(what): \(x)")
        }
    }

    /// The plain join is the fault this is for: the number at the left end.
    @MainActor func testThePlainJoinReadsFromTheLeft() throws {
        for parts in [["S-1045", "نادي ألعاب الطاولة"], ["Bambu X1C", "طقم ذراع طائرة مسيّرة"]] {
            let plain = parts.joined(separator: " · ")
            XCTAssertLessThan(try middle(of: parts[0], in: plain), try middle(of: parts[1], in: plain))
        }
    }

    /// A maintenance interval nobody can mean: a figure is shown, nothing traps.
    func testAnAbsurdNumberOfDaysIsHeld() {
        XCTAssertEqual(CareWords.days(90), 90)
        XCTAssertEqual(CareWords.days(-8.4), 8)
        for v in [1e300, -1e300] { XCTAssertEqual(CareWords.days(v), 9_999_999) }
        for v in [Double.infinity, .nan] { XCTAssertEqual(CareWords.days(v), 0) }
    }

    @MainActor private func middle(of part: String, in line: String) throws -> CGFloat {
        let style = NSMutableParagraphStyle(); style.baseWritingDirection = .natural
        let text = NSTextStorage(string: line, attributes: [.font: UIFont.systemFont(ofSize: 13), .paragraphStyle: style])
        let layout = NSLayoutManager(), box = NSTextContainer(size: CGSize(width: 1000, height: 100))
        layout.addTextContainer(box); text.addLayoutManager(layout)
        let range = (line as NSString).range(of: part)
        XCTAssertNotEqual(range.location, NSNotFound)
        let glyphs = layout.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
        return layout.boundingRect(forGlyphRange: glyphs, in: box).midX
    }
}
