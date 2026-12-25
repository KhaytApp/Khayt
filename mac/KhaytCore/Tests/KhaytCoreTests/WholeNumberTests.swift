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

    @Test("money in its smallest units: held, and the sign kept")
    func minorUnits() {
        for n in Self.absurd { _ = PortalPaymentQuestion.minorUnits(n, "SAR") }
        #expect(PortalPaymentQuestion.minorUnits(1e300, "SAR") == Int64(Int.saturationLimit))
        #expect(PortalPaymentQuestion.minorUnits(-1e300, "KWD") == -Int64(Int.saturationLimit))
        #expect(PortalPaymentQuestion.minorUnits(-10.126, "KWD") == -10_126)
    }

    @Test("two finishes past the limit stay two, and one past Int is no finish")
    func stockSeq() {
        func finish(_ seq: Double) -> StockLedger.Record {
            ["kind": .string("job"), "jobId": .string("J"), "transition": .string("return"), "seq": .number(seq)]
        }
        #expect(StockLedger.targetId(finish(2e15)) == StockLedger.Ids.finish("J", 2_000_000_000_000_000))
        #expect(StockLedger.targetId(finish(3e15)) == StockLedger.Ids.finish("J", 3_000_000_000_000_000))
        #expect(StockLedger.targetId(finish(1e300)) == nil)
    }

    @Test("a filed tax period written as an absurd number is a sentence, not a crash")
    func filedPeriod() {
        for n in Self.absurd {
            _ = ExpenseRefusals.coveringMark(["vatFiledPeriods": .array([.object(["period": .number(n)])])], .string("2026-07-15"))
        }
    }
}

/// Reads the sources and names the places that make a whole number out of a
/// figure without the guard. A new one fails here until it uses
/// `Int(saturating:)` (or `Int(exactly:)`), or is added below with its reason.
///
/// It reads text, not types, so it is a net and not a proof. It sees: a figure
/// rounded, floored, read or worked out inside the brackets; a name given such
/// a figure, or declared a `Double`, up to eight lines above; and a property
/// whose name is only ever declared a `Double`. It does NOT see:
/// - a `Double` that comes back from a function or a tuple, or was named more
///   than eight lines above;
/// - `x / y` and `x * y` where both are names;
/// - anything starting `min(`, which holds the top only: NaN and a figure far
///   below zero still end the app. Hold both ends, or use `saturating:`;
/// - a line that names `1e15`, `Int.max` or `maxSafe`, taken as its own guard.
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
        ("PrinterSweep.swift", "Int(port)", "the port just asked, from a list of our own"),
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
        ("SyncRecovery.swift", "abs(n) < 9_007_199_254_740_992", "asked on the line"),
        ("ProductSheet.swift", "? String(Int(value))", "under the limit, asked on the line above"),
        ("Timelapse.swift", "return Int64(b)", "1 to 8 GB, asked on the line above"),
        ("Mesh.swift", "return Int(v) * 3", "0 to a thousand million, asked on the line above"),
        ("Mesh.swift", "UInt32(first + i", "corners counted here, whole already"),
        ("MeshPreview.swift", "(tone * 235)", "a shade worked out here, held to 0…255 on the line"),
        ("AiClient.swift", "policy?.afterMs", "at most 30 seconds, by the shared rule"),
        ("U1Camera.swift", "plan.renewMs", "a constant in the shared rule"),
        ("U1Camera.swift", "plan.deadlineMs", "a constant in the shared rule"),
        ("LanServer.swift", "limits?.SESSION_GRANT_LIMIT", "a constant in the shared rule"),
        ("LanServer.swift", "limits?.SUBMIT_LIMIT", "a constant in the shared rule"),
        ("LanServer.swift", "Int(Self.sessionLife)", "a constant of our own"),
        ("LanServer.swift", "raw <= 65535", "a port, asked on the line"),
    ]

    static var sources: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("Sources")
    }

    /// The names of the properties declared a `Double` and never anything else.
    static func doubleNames(in texts: [String]) -> Set<String> {
        var types: [String: Set<String>] = [:]
        for text in texts {
            for line in text.utf8.split(separator: UInt8(ascii: "\n")) {
                // Words, not a pattern: this reads every line there is.
                let words = line.split(separator: UInt8(ascii: " "))
                for (i, word) in words.enumerated().dropFirst().dropLast() where word.last == UInt8(ascii: ":") {
                    guard ["let", "var"].contains(String(Substring(words[i - 1]))) else { continue }
                    let type = String(Substring(words[i + 1])).prefix { $0.isLetter || $0.isNumber }
                    types[String(Substring(word.dropLast())), default: []].insert(String(type))
                }
            }
        }
        return Set(types.filter { $0.value.isSubset(of: ["Double", "TimeInterval"]) }.keys)
    }

    /// The lines of `text` that convert a figure without a guard; `doubles` are
    /// the property names known to be one.
    static func bare(in text: String, doubles: Set<String> = []) -> [String] {
        var out: [String] = []
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map { part -> String in
            let line = String(part)
            guard line.utf8.contains(UInt8(ascii: "/")), let at = line.range(of: "//"), !line[..<at.lowerBound].hasSuffix(":") else { return line }
            return String(line[..<at.lowerBound])
        }
        for (i, line) in lines.enumerated() where line.contains("Int") {
            for hit in line.matches(of: /(?:^|[^A-Za-z0-9_.])U?Int(?:8|16|32|64)?\(/) {
                var depth = 1, inside = ""
                // The brackets may close some lines down.
                let rest = ([String(line[hit.range.upperBound...])] + lines[min(i + 1, lines.count)..<min(i + 7, lines.count)])
                    .joined(separator: " ")
                for c in rest {
                    if c == "(" { depth += 1 } else if c == ")" { depth -= 1 }
                    if depth == 0 { break }
                    inside.append(c)
                }
                // The last three take whole numbers only.
                if ["saturating:", "exactly:", "held:", "truncatingIfNeeded:", "bitPattern:", "clamping:"].contains(where: inside.hasPrefix) { continue }
                if inside.contains("timeIntervalSince1970") || inside.hasSuffix(".max") { continue }
                // Held on the line itself.
                if inside.drop(while: { $0 == "(" }).hasPrefix("min(") || inside.hasPrefix("max(1, min(") { continue }
                if ["1e15", "Int.max", "maxSafe"].contains(where: line.contains) { continue }
                let name = (inside.components(separatedBy: " ?? ").first ?? "").trimmingCharacters(in: .whitespaces)
                let above = lines[max(0, i - 3)...i].joined(separator: "\n")
                let isName = !name.isEmpty && name.allSatisfy { $0.isLetter || $0.isNumber || $0 == "_" }
                let named = isName && lines[max(0, i - 8)...i].contains { l in
                    if l.contains(" \(name): Double") || l.contains("(\(name): Double") { return true }
                    guard l.contains("let \(name) = ") || l.contains("var \(name) = ") else { return false }
                    return [".rounded(", "plainNumber(", "jsNum(", "Double(", "number(", "floor(", "ceil("].contains(where: l.contains)
                }
                let path = name.split(separator: ".")
                let property = path.count > 1 && name.allSatisfy { $0.isLetter || $0.isNumber || "_.?!$".contains($0) }
                    && doubles.contains(String(path.last ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "?!")))
                if [".rounded(", "number(", "floor(", "ceil("].contains(where: inside.contains)
                    || inside.contains(/\s[*\/] \d/)
                    || (!name.isEmpty && above.contains(".number(let \(name))")) || named || property {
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
        #expect(Self.bare(in: "let a = UInt8(x.rounded())").count == 1)
        #expect(Self.bare(in: "let a = Int((x\n    + y)\n    .rounded())").count == 1)
        #expect(Self.bare(in: "let n = (x * scale).rounded()\nreturn Int64(n)").count == 1)
        #expect(Self.bare(in: "static func bytes(_ n: Double) -> String {\n    Int64(n).formatted()").count == 1)
        #expect(Self.bare(in: "Text(Int(d.downloadCount ?? 0))", doubles: ["downloadCount"]).count == 1)
        #expect(Self.bare(in: "Text(Int(d.year))", doubles: ["downloadCount"]).isEmpty)
        #expect(Self.doubleNames(in: ["let a: Double", "var a: Int", "var b: Double?"]) == ["b"])
        #expect(Self.bare(in: "let a = Int(saturating: x.rounded())").isEmpty)
        #expect(Self.bare(in: "// Int(x.rounded())").isEmpty)
        #expect(Self.bare(in: "let a = Int(text) ?? 0").isEmpty)
    }

    @Test("every place in the sources is guarded, or on the list with its reason")
    func sourcesAreGuarded() throws {
        var found: [String] = [], used = Set<Int>(), texts: [(name: String, text: String)] = []
        let walk = try #require(FileManager.default.enumerator(at: Self.sources, includingPropertiesForKeys: nil))
        for case let url as URL in walk where url.pathExtension == "swift" {
            texts.append((url.lastPathComponent, try String(contentsOf: url, encoding: .utf8)))
        }
        let doubles = Self.doubleNames(in: texts.map(\.text))
        for (name, text) in texts {
            for line in Self.bare(in: text, doubles: doubles) {
                if let i = Self.safe.firstIndex(where: { $0.file == name && line.contains($0.text) }) {
                    used.insert(i)
                } else {
                    found.append("\(name): \(line)")
                }
            }
        }
        #expect(texts.count > 300, "read \(texts.count) files: the folder moved")
        #expect(found.isEmpty, "use Int(saturating:):\n\(found.joined(separator: "\n"))")
        let gone = Self.safe.indices.filter { !used.contains($0) }.map { "\(Self.safe[$0].file): \(Self.safe[$0].text)" }
        #expect(gone.isEmpty, "no longer there, take it off the list:\n\(gone.joined(separator: "\n"))")
    }
}
