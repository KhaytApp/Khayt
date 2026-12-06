import XCTest

/// One rule for menu paths in Arabic text (approved Dec 6, all three apps:
/// ~/Khayt-proposals/arabic-review-dec6/arabic-path-separators.md). In an
/// Arabic string a path uses ← ; → stays only inside an all-Latin run that
/// is isolated (U+2066…U+2069); ▸ ◂ › ‹ are never used, since ▸ points
/// backwards in right-to-left text and › shows the opposite of its source.
final class ArabicPathSeparatorTests: XCTestCase {
    private func arabicValues() throws -> [(key: String, value: String)] {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Resources/ar.lproj")
        var out: [(String, String)] = []
        let strings = try String(contentsOf: dir.appending(path: "Localizable.strings"), encoding: .utf8)
        let line = try NSRegularExpression(pattern: #"^"([^"]+)" = "(.*)";$"#, options: [.anchorsMatchLines])
        for m in line.matches(in: strings, range: NSRange(strings.startIndex..., in: strings)) {
            if let k = Range(m.range(at: 1), in: strings), let v = Range(m.range(at: 2), in: strings) {
                out.append((String(strings[k]), String(strings[v])))
            }
        }
        let dict = try String(contentsOf: dir.appending(path: "Localizable.stringsdict"), encoding: .utf8)
        let str = try NSRegularExpression(pattern: #"<string>([^<]*)</string>"#)
        for m in str.matches(in: dict, range: NSRange(dict.startIndex..., in: dict)) {
            if let v = Range(m.range(at: 1), in: dict) { out.append(("stringsdict", String(dict[v]))) }
        }
        XCTAssertGreaterThan(out.count, 1000, "the table was read")
        return out
    }

    func testArabicMenuPathsUseTheOneArrow() throws {
        let isolated = try NSRegularExpression(pattern: "\u{2066}[^\u{2069}]*\u{2069}")
        var bad: [String] = []
        for (key, value) in try arabicValues() where value.range(of: "[\u{0600}-\u{06FF}]", options: .regularExpression) != nil {
            let outside = isolated.stringByReplacingMatches(in: value, range: NSRange(value.startIndex..., in: value), withTemplate: "")
            if outside.range(of: "[→▸◂›‹]", options: .regularExpression) != nil { bad.append("\(key): \(value)") }
        }
        XCTAssertEqual(bad, [], "use ← in Arabic text; → only inside an isolated Latin run")
    }
}
