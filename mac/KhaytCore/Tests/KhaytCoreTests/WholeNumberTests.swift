import Foundation
import Testing
@testable import KhaytCore

/// One absurd figure in the book, from a printer or in a file must not end the
/// app. Each of these stopped it before `Int(saturating:)` was used there: they
/// are run as calls, because a trap is the failure.
@Suite("an absurd figure is drawn, not a crash")
struct WholeNumberTests {
    static let absurd: [Double] = [1e300, -1e300, .infinity, -.infinity, .nan, 1e19, -1e19]

    @Test("the guard itself: whole, held at its limit, and 0 for what is no number")
    func guardItself() {
        #expect(Int(saturating: 41.6) == 41)
        #expect(Int(saturating: -41.6) == -41)
        #expect(Int(saturating: 1e300) == Int.saturationLimit)
        #expect(Int(saturating: -.infinity) == 0)
        #expect(Int(saturating: .nan) == 0)
        #expect(Double(Int.saturationLimit) == 1e15)
    }

    @Test("a day, a month and an hour out of an absurd moment")
    func dates() {
        for ms in Self.absurd {
            _ = JSDate.localYearMonth(ms: ms)
            let at = JSDate.localDayAndHour(ms: ms)
            #expect((0...23).contains(at.hour), "\(ms)")
            _ = OnTime.dayString(ms: ms)
            _ = OwedAdopt.isoString(ms)
        }
    }

    @Test("an ordinary moment still reads as before")
    func ordinary() {
        // Noon UTC on July 15, 2026: the same month everywhere on earth.
        let ms = 1_784_116_800_000.0
        let month = JSDate.localYearMonth(ms: ms)
        #expect(month.year == 2026)
        #expect(month.month == 6)
        #expect(OnTime.dayString(ms: ms).hasPrefix("2026-07-1"))
        #expect(OwedAdopt.isoString(ms) == "2026-07-15T12:00:00.000Z")
    }

    @Test("a MakerRun list whose counts are absurd")
    func makerRun() throws {
        let body = JSONValue.object(["designs": .array([]), "page": .object([
            "limit": .number(1e300), "offset": .number(-1e300), "total": .number(1e19), "returned": .number(3)])])
        let list = try MakerRun.designList(body, materials: [])
        #expect(list.page.limit == Int.saturationLimit)
        #expect(list.page.total == Int.saturationLimit)
        #expect(list.page.returned == 3)
    }

    @Test("a filed tax period written as an absurd number is a sentence, not a crash")
    func filedPeriod() {
        for n in Self.absurd {
            _ = ExpenseRefusals.coveringMark(["vatFiledPeriods": .array([.object(["period": .number(n)])])], .string("2026-07-15"))
        }
    }
}

/// Reads the sources and names every place that makes a whole number out of a
/// figure without the guard. A new one fails here until it uses
/// `Int(saturating:)` (or `Int(exactly:)`), or is added below with its reason.
@Suite("no bare whole number in the Mac app or the shared rules")
struct NoBareWholeNumberTests {
    /// File name, a piece of the line, and why nothing absurd reaches it.
    static let safe: [(file: String, text: String, why: String)] = [
        ("ColourStudio.swift", "Int((max(0, min(1, v)) * 255)", "held to 0…1 on the line"),
        ("Craft.swift", "max(0, min(1, progress))", "held to 0…1 on the line"),
        ("SettingsWindow.swift", "Component * 255", "a colour well's own part, 0…1"),
        ("HueForgeStudio.swift", ") * scale).rounded()", "a decoded picture's size, scaled down"),
        ("ProductPhotos.swift", ") * scale).rounded()", "a decoded picture's size, scaled down"),
        ("ModelOrbit.swift", "Double(count) / Double(budget)", "triangles counted here, over a fixed budget"),
        ("Mesh.swift", "asin(sine) * 180", "an angle; the sine is held to -1…1"),
        ("LibraryDisplay.swift", "(width - 12)", "a tile's width on screen"),
        ("WideWindow.swift", "Int((available", "a window's width on screen"),
        ("WideWindow.swift", "Int(((available", "a window's width on screen"),
        ("SnapshotHelp.swift", "contentLayoutRect", "a window's height on screen"),
        ("InternetUse.swift", "now.timeIntervalSince(since)", "between two dates this Mac wrote"),
        ("LanServer+Connector.swift", "oldest + rule.window - now", "this Mac's own clock, inside a window"),
        ("LanServer.swift", "limits?.SESSION_MS", "a constant in the shared rule"),
        ("LinkedFolders.swift", "d.components", "whole numbers already"),
        ("PrinterFinder.swift", "left * 1000", "seconds left of a few"),
        ("PrinterSweep.swift", "Int(port)", "a UInt16"),
        ("Shop+MakerRun.swift", "retryAfter ?? 60", "1…3600, held where it is read"),
        ("MakerRun.swift", "Double(retryAfter) / 60", "1…3600, held where it is read"),
        ("Shop+PhoneCamera.swift", "wait * 1000", "a lease this Mac gave"),
        ("Shop+Stock.swift", "to.timeIntervalSince(from)", "between two YYYY-MM-DD days"),
        ("Shop+ConnectorActions.swift", "Int(n.rounded(.towardZero))", "1…1,000, asked on the line above"),
        ("Words.swift", "String(Int(n))", "under 1e15, asked on the line above"),
        ("ConnectorOutbox.swift", "String(Int64(n))", "a safe integer, asked on the line above"),
        ("PortalRepublish.swift", "return Int(n)", "a whole number under 1e15, asked on the line above"),
        ("CameraFrameBox.swift", "func jsRound", "a view's size on screen"),
        ("CycleTime.swift", "Double(total) / 12", "months counted from a held year"),
        ("Forecast.swift", "Double(key) / 12", "months counted from a held year"),
        ("ImportPlanner.swift", "Double(lows.count) * share", "a share of the files in a folder"),
        ("ImportPlanner.swift", "Double(n) * x", "a share of the files in a folder"),
        ("RatingTrend.swift", "Swift.min(maxRating", "held to 1…5 on the line"),
        ("RatingTrend.swift", "func jsRound", "a per cent of the ratings counted here"),
    ]

    static var sources: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("Sources")
    }

    /// The lines of `text` that convert a figure without a guard. The same rule
    /// as the phone's own sweep, plus `floor(` and `ceil(`.
    static func bare(in text: String) -> [String] {
        var out: [String] = []
        let lines = text.components(separatedBy: "\n").map { line -> String in
            guard let at = line.range(of: "//"), !line[..<at.lowerBound].hasSuffix(":") else { return line }
            return String(line[..<at.lowerBound])
        }
        for (i, line) in lines.enumerated() {
            for hit in line.matches(of: /(?:^|[^A-Za-z0-9_.])Int(?:64|32)?\(/) {
                var depth = 1, inside = ""
                for c in line[hit.range.upperBound...] {
                    if c == "(" { depth += 1 } else if c == ")" { depth -= 1 }
                    if depth == 0 { break }
                    inside.append(c)
                }
                if ["saturating:", "exactly:", "held:"].contains(where: inside.hasPrefix) { continue }
                if inside.contains("timeIntervalSince1970") { continue }
                // Held on the line itself.
                if inside.drop(while: { $0 == "(" }).hasPrefix("min(") || inside.hasPrefix("max(1, min(") { continue }
                if ["1e15", "Int.max", "maxSafe"].contains(where: line.contains) { continue }
                let name = inside.trimmingCharacters(in: .whitespaces)
                let above = lines[max(0, i - 3)...i].joined(separator: "\n")
                if [".rounded(", "number(", "floor(", "ceil("].contains(where: inside.contains)
                    || inside.contains(/\s[*\/] \d/)
                    || (!name.isEmpty && above.contains(".number(let \(name))")) {
                    out.append(line.trimmingCharacters(in: .whitespaces))
                }
            }
        }
        return out
    }

    @Test("the rule finds a bare one, and leaves a guarded one alone")
    func ruleWorks() {
        #expect(Self.bare(in: "let a = Int(x.rounded())").count == 1)
        #expect(Self.bare(in: "let a = Int64(floor(x))").count == 1)
        #expect(Self.bare(in: "let a = Int(x / 60)").count == 1)
        #expect(Self.bare(in: "guard case .number(let n)? = v else { return 0 }\nreturn Int(n)").count == 1)
        #expect(Self.bare(in: "let a = Int(saturating: x.rounded())").isEmpty)
        #expect(Self.bare(in: "// Int(x.rounded())").isEmpty)
        #expect(Self.bare(in: "let a = Int(text) ?? 0").isEmpty)
    }

    @Test("every place in the sources is guarded, or on the list with its reason")
    func sourcesAreGuarded() throws {
        var found: [String] = [], used = Set<Int>(), read = 0
        let walk = try #require(FileManager.default.enumerator(at: Self.sources, includingPropertiesForKeys: nil))
        for case let url as URL in walk where url.pathExtension == "swift" {
            read += 1
            for line in Self.bare(in: try String(contentsOf: url, encoding: .utf8)) {
                if let i = Self.safe.firstIndex(where: { $0.file == url.lastPathComponent && line.contains($0.text) }) {
                    used.insert(i)
                } else {
                    found.append("\(url.lastPathComponent): \(line)")
                }
            }
        }
        #expect(read > 300, "read \(read) files: the folder moved")
        #expect(found.isEmpty, "use Int(saturating:):\n\(found.joined(separator: "\n"))")
        let gone = Self.safe.indices.filter { !used.contains($0) }.map { "\(Self.safe[$0].file): \(Self.safe[$0].text)" }
        #expect(gone.isEmpty, "no longer there, take it off the list:\n\(gone.joined(separator: "\n"))")
    }
}
