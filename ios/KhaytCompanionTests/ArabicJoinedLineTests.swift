import UIKit
import XCTest
@testable import KhaytCompanion

/// The line under a job's title in Arabic, which starts with a Latin number.
final class ArabicJoinedLineTests: XCTestCase {
    private let parts = ["S-1045", "نادي ألعاب الطاولة", "التسليم 23 ديسمبر"]

    func testOnlyArabicGetsMarks() {
        XCTAssertEqual(["S-1045", "Acme", "due Dec 23"].joinedLine(arabic: false), "S-1045 · Acme · due Dec 23")
        XCTAssertEqual([String]().joinedLine(arabic: true), "")
        XCTAssertEqual(["S-1", "PLA"].joinedLine(arabic: true), "\u{200F}\u{2068}S-1\u{2069} · \u{2068}PLA\u{2069}")
    }

    /// Where TextKit really puts each part: the number rightmost, then the
    /// customer, then the due date.
    @MainActor func testThePartsReadFromTheRight() throws {
        let line = parts.joinedLine(arabic: true)
        let x = try parts.map { try middle(of: $0, in: line) }
        XCTAssertGreaterThan(x[0], x[1]); XCTAssertGreaterThan(x[1], x[2])
        // The plain join is the fault this is for: the number on the left.
        let plain = parts.joined(separator: " · ")
        XCTAssertLessThan(try middle(of: parts[0], in: plain), try middle(of: parts[1], in: plain))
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
