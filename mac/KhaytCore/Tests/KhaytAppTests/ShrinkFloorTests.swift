import Foundation
import Testing
@testable import KhaytApp

/// Nothing the app shows may shrink below the label role (10 pt).
///
/// `.minimumScaleFactor(x)` lets SwiftUI shrink a line that does not fit,
/// down to `x` times its size. The type roles hold every size at 10 pt or
/// more, but a scale factor reaches under them without naming a size, so
/// the TypeScale ratchet cannot see it. The Reports trend card's profit
/// marks were `caption` at 0.6: 6.6 pt, too small to read (C2b review of
/// #3389, Dec 15). The rule here: the role's size × the factor is at least
/// `TypeRole.label.size`.
///
/// What this reads: each `minimumScaleFactor(<literal>)` and the nearest
/// `.font(` above it in the same file, within a modifier chain's reach
/// (12 lines). A role (`TypeScale.caption(`, `TypeScale.font(.body`,
/// `figure(.title`) is its size on the Mac; a macOS text style is its
/// macOS size. A font it cannot read (`.system(size:)`, the kiosk's
/// `wall`) is not judged here.
@MainActor
struct ShrinkFloorTests {

    /// Today's offenders, file → how many, each cleared in its area's C2b
    /// batch. Only goes down.
    static let allowed: [String: Int] = [
        "Calculator.swift": 1,          // title × 0.6 = 9.0
        "GroupMenu.swift": 1,           // title3 × 0.6 = 9.0
        "LibraryInspector.swift": 2,    // caption × 0.8 = 8.8; title × 0.6 = 9.0
        "NewJobSheet.swift": 1,         // caption × 0.7, the sheet's money row (batch 9)
        "Surface.swift": 1,             // a stat's caption unit × 0.55
    ]

    /// macOS's own sizes for its text styles (what `.font(.caption)` is on a Mac).
    static let systemSize: [String: CGFloat] = [
        "largeTitle": 26, "title": 22, "title2": 17, "title3": 15, "headline": 13,
        "body": 13, "callout": 12, "subheadline": 11, "footnote": 10, "caption": 10, "caption2": 10,
    ]

    static func roleSize(_ name: String) -> CGFloat? {
        [TypeRole.hero, .title, .body, .caption, .label].first { "\($0)" == name }?.size
    }

    /// The size a `.font(` line sets, if this can read it.
    static func size(ofFontLine line: String) -> CGFloat? {
        let role = try! Regex(#"TypeScale\.(?:(hero|title|body|caption|label)\(|(?:font|figure|eyebrow)\(\.(hero|title|body|caption|label)\b)"#)
        if let m = line.firstMatch(of: role) {
            let name = (m.output[1].substring ?? m.output[2].substring).map(String.init) ?? ""
            return roleSize(name)
        }
        let style = try! Regex(#"\.font\(\s*(?:Font)?\.(largeTitle|title3|title2|title|headline|subheadline|body|callout|footnote|caption2|caption)\b"#)
        if let m = line.firstMatch(of: style), let name = m.output[1].substring {
            return systemSize[String(name)]
        }
        return nil
    }

    /// Every shrink in a file whose smallest size is under the floor:
    /// "line: size × factor = smallest".
    static func underFloor(_ text: String) -> [String] {
        let lines = text.components(separatedBy: "\n")
        let shrink = try! Regex(#"minimumScaleFactor\(\s*([0-9.]+)\s*\)"#)
        var found: [String] = []
        for (i, line) in lines.enumerated() {
            guard let m = line.firstMatch(of: shrink), let x = Double(m.output[1].substring ?? "") else { continue }
            var size: CGFloat?
            for j in stride(from: i, through: max(0, i - 12), by: -1) where lines[j].contains(".font(") {
                // On the shrink's own line, only a font set before it counts.
                let piece = j == i ? String(lines[j][..<m.range.lowerBound]) : lines[j]
                guard piece.contains(".font(") else { continue }
                size = Self.size(ofFontLine: piece)
                break
            }
            guard let size else { continue }
            let smallest = size * CGFloat(x)
            if smallest < TypeRole.label.size - 0.001 {
                found.append("\(i + 1): \(size) × \(x) = \(String(format: "%.2f", smallest))")
            }
        }
        return found
    }

    @Test("the reader judges what it should")
    func reader() {
        #expect(Self.underFloor(".font(TypeScale.caption(weight: .semibold))\n.lineLimit(1).minimumScaleFactor(0.6)").count == 1)
        #expect(Self.underFloor(".font(TypeScale.caption())\n.minimumScaleFactor(0.91)").isEmpty)
        #expect(Self.underFloor(".font(TypeScale.hero())\n.minimumScaleFactor(0.6)").isEmpty)
        #expect(Self.underFloor(".font(.caption)\n.minimumScaleFactor(0.75)").count == 1)
        #expect(Self.underFloor(".font(.system(size: 9))\n.minimumScaleFactor(0.5)").isEmpty, "a size it cannot read is not judged")
        #expect(Self.underFloor("Text(a).font(TypeScale.label()).minimumScaleFactor(0.9)").count == 1)
    }

    @Test("nothing shrinks below the label role")
    func floor() {
        var over: [String] = [], lower: [String] = []
        for (name, text) in DesignSpecTests.sources {
            let found = Self.underFloor(text), allowed = Self.allowed[name] ?? 0
            if found.count > allowed { over.append("\(name) \(found)") }
            if found.count < allowed { lower.append("\(name): \(allowed) -> \(found.count)") }
        }
        #expect(over.isEmpty, "a shrink reaches under \(TypeRole.label.size) pt; raise its factor or pick a smaller role: \(over)")
        #expect(lower.isEmpty, "lower the allowlist: \(lower)")
    }
}
