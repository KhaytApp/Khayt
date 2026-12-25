import XCTest
@testable import KhaytCompanion

/// `Int(x)` ends the app when x is not finite or past about 9.2e18. A book can
/// carry 1e300, and so can a tag or a photographed label.
final class HeldNumbersTests: XCTestCase {
    func testAFigureIsHeld() {
        XCTAssertEqual(Int(held: 12.9), 12, "drops the fraction, as Int does")
        XCTAssertEqual(Int(held: -12.9), -12)
        for x in [Double.nan, .infinity, -.infinity] { XCTAssertEqual(Int(held: x), 0) }
        XCTAssertEqual(Int(held: 1e300), 1_000_000_000_000_000)
        XCTAssertEqual(Int(held: -1e300), -1_000_000_000_000_000)
    }

    func testWholeNumbersReadAsJavaScriptWritesThem() {
        // Each right-hand side is `String(n)` in Node.
        for (n, text) in [(0, "0"), (-42, "-42"), (9007199254740991, "9007199254740991"),
                          (9007199254740992, "9007199254740992"), (9223372036854775808, "9223372036854776000"),
                          (-1.2345e19, "-12345000000000000000"), (1e20, "100000000000000000000"),
                          (123456789012345680000, "123456789012345680000")] as [(Double, String)] {
            XCTAssertEqual(JSRead.numberText(n), text)
        }
    }

    func testAnAbsurdFigureInABoxIsWrittenOutNotCut() {
        XCTAssertEqual(EditOrderSheet.plain(1e20), "100000000000000000000.00")
        XCTAssertEqual(EditOrderSheet.plain(1500), "1500")
    }

    func testAPrintsProgressIsHeldToAPercent() throws {
        for (sent, shown) in [("42.5", 43), ("1e300", 100), ("-1e300", 0)] {
            let state = try JSONDecoder().decode(PrintActivityAttributes.ContentState.self,
                                                 from: Data(#"{"phase":"printing","progress":\#(sent)}"#.utf8))
            XCTAssertEqual(state.progress, shown)
        }
    }

    func testAPhotographedLabelSaysNoAbsurdWeight() {
        let nines = String(repeating: "9", count: 40)
        XCTAssertLessThanOrEqual(FilamentLabelParser.parse(text: "PLA \(nines) kg").weightGrams ?? 0, 1_000_000_000_000_000)
    }

    /// Reads the sources, so it sees only what the text shows: a rounded
    /// figure, one read by a `number(…)`, one worked out with a decimal, and
    /// one just taken from a `.number(let x)`. Text (`Int("12")`), bytes,
    /// clock times and figures already inside a `min(` are left alone.
    func testNoFigureBecomesAWholeNumberWithoutBeingHeld() throws {
        let ios = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        var files: [URL] = []
        for folder in ["KhaytCompanion", "KhaytWidget", "KhaytAlerts"] {
            let all = FileManager.default.enumerator(at: ios.appending(path: folder), includingPropertiesForKeys: nil)
            files += (all?.allObjects as? [URL] ?? []).filter { $0.pathExtension == "swift" }
        }
        XCTAssertGreaterThan(files.count, 100)
        var found: [String] = []
        for file in files {
            for line in Self.unheld(in: try String(contentsOf: file, encoding: .utf8)) {
                found.append("\(file.lastPathComponent):\(line)")
            }
        }
        XCTAssertEqual(found.sorted(), [], "use Int(held:)")
    }

    func testTheSweepSeesWhatItShould() {
        for bad in ["let g = Int(w.rounded())", "Int((a ?? 0).rounded())", "x = Int(number(o[\"n\"]))",
                    "Int64((d * 1000).rounded(.down))", "Int(d * 1000)", "Int(g / 1000)",
                    "if case .number(let n)? = v {\n    return Int(n)\n}", "case .number(let v): String(Int64(v))"] {
            XCTAssertFalse(Self.unheld(in: bad).isEmpty, bad)
        }
        for good in ["Int(held: w.rounded())", "// Int(w.rounded())", "Int(\"12\")", "Int(bytes[3])",
                     "Int(min(n, 9).rounded())", "Int(now.timeIntervalSince1970 * 1000)", "UInt8(printC / 5)",
                     "case .string(let n)?: Int(n)"] {
            XCTAssertEqual(Self.unheld(in: good), [], good)
        }
    }

    private static func unheld(in source: String) -> [Int] {
        let lines = source.components(separatedBy: "\n").map { line -> String in
            // A comment, but not the // of an address inside a text.
            guard let at = line.range(of: "//"), !line[..<at.lowerBound].hasSuffix(":") else { return line }
            return String(line[..<at.lowerBound])
        }
        var found: [Int] = []
        for (i, line) in lines.enumerated() {
            for call in line.matches(of: /(?:^|[^A-Za-z0-9_.])Int(?:64|32)?\(/) {
                // The argument, up to its closing bracket.
                var depth = 1, argument = ""
                for c in line[call.range.upperBound...] {
                    if c == "(" { depth += 1 } else if c == ")" { depth -= 1 }
                    if depth == 0 { break }
                    argument.append(c)
                }
                if argument.hasPrefix("held:") || argument.contains("timeIntervalSince1970") { continue }
                if argument.drop(while: { $0 == "(" }).hasPrefix("min(") { continue }
                let bare = argument.trimmingCharacters(in: .whitespaces)
                let above = lines[max(0, i - 3)...i].joined(separator: "\n")
                if argument.contains(".rounded(") || argument.contains("number(")
                    || argument.contains(/\s[*\/] \d/) || above.contains(".number(let \(bare))") {
                    found.append(i + 1)
                }
            }
        }
        return found
    }
}
