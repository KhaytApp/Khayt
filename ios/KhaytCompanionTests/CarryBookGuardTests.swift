import XCTest

/// The phone's twin of the Mac's `CarryBookGuardTests` (#2981 read): money
/// carried from a voided invoice counts only when the engine's money rules are
/// handed the whole book (`orders:`). The parameter defaults to no carry, so a
/// new call that forgets it compiles and asks for money already settled. Every
/// call in the app must say which book it nets against.
final class CarryBookGuardTests: XCTestCase {
    static let calls = ["owedRaw", "cashDue", "owedByOrder", "orderFigures", "billedAndPaidByOrder",
                        "recordPayment", "removeCarry", "invoiceHtml", "paymentStatus"]

    /// Each `engine.<name>(` call's whole argument list, to the matching
    /// parenthesis, so a call broken over lines is read whole.
    static func callTexts(_ source: String, name: String) -> [String] {
        var out: [String] = []
        let opener = "engine.\(name)("
        var search = source.startIndex
        while let hit = source.range(of: opener, range: search..<source.endIndex) {
            var depth = 1
            var i = hit.upperBound
            while i < source.endIndex, depth > 0 {
                if source[i] == "(" { depth += 1 } else if source[i] == ")" { depth -= 1 }
                i = source.index(after: i)
            }
            out.append(String(source[hit.lowerBound..<i]))
            search = i
        }
        return out
    }

    func testEveryPhoneCallToTheMoneyRulesHandsThemTheBook() throws {
        let app = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion")
        let walker = try XCTUnwrap(FileManager.default.enumerator(at: app, includingPropertiesForKeys: nil))
        var seen = 0
        var missing: [String] = []
        for case let url as URL in walker where url.pathExtension == "swift" {
            let source = try String(contentsOf: url, encoding: .utf8)
            for name in Self.calls {
                for call in Self.callTexts(source, name: name) {
                    seen += 1
                    if !call.contains("orders:") { missing.append("\(url.lastPathComponent): \(call.prefix(90))") }
                }
            }
        }
        // owedByOrder ×3, recordPayment, cashDue, invoiceHtml today.
        XCTAssertGreaterThanOrEqual(seen, 6, "the guard found only \(seen) calls: has the engine been renamed?")
        XCTAssertTrue(missing.isEmpty, "no book handed to the money rules:\n" + missing.joined(separator: "\n"))
    }

    /// Taking a carry off is appended to the job's `carriesRemoved` with
    /// the time it happened (journal-append-only): the rule refuses without
    /// `ctx.now` (`no_time`) and changes nothing. A phone call that forgot it
    /// would fail every time, so every call must pass `now:`.
    func testEveryRemoveCarryCallSaysWhen() throws {
        let app = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion")
        let walker = try XCTUnwrap(FileManager.default.enumerator(at: app, includingPropertiesForKeys: nil))
        var missing: [String] = []
        for case let url as URL in walker where url.pathExtension == "swift" {
            let source = try String(contentsOf: url, encoding: .utf8)
            for call in Self.callTexts(source, name: "removeCarry") where !call.contains("now:") {
                missing.append("\(url.lastPathComponent): \(call.prefix(90))")
            }
        }
        XCTAssertTrue(missing.isEmpty, "removeCarry without the time:\n" + missing.joined(separator: "\n"))
        // The reader catches one that forgets it.
        let found = Self.callTexts("try engine.removeCarry(job, settings: s,\n  orders: rows)", name: "removeCarry")
        XCTAssertEqual(found.count, 1)
        XCTAssertFalse(found[0].contains("now:"))
    }

    /// The papers take the book on their inputs rather than on a call.
    func testThePapersAreHandedTheBook() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Services/ShopPapers.swift")
        let source = try String(contentsOf: url, encoding: .utf8)
        let inputs = Self.callTexts(source.replacingOccurrences(of: "KhaytEngine.PaperInputs(", with: "engine.PaperInputs("),
                                    name: "PaperInputs")
        XCTAssertFalse(inputs.isEmpty)
        for call in inputs { XCTAssertTrue(call.contains("orders:"), String(call.prefix(120))) }
    }

    func testTheReaderTakesACallBrokenOverLinesWhole() {
        let src = "let a = try engine.cashDue(order: f(x), settings: s,\n    orders: rows)\nlet b = engine.cashDue(order: o, settings: s)"
        let found = Self.callTexts(src, name: "cashDue")
        XCTAssertEqual(found.count, 2)
        XCTAssertTrue(found[0].hasSuffix("orders: rows)"))
        XCTAssertFalse(found[1].contains("orders:"))
    }
}
