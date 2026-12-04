import Foundation
import Testing
@testable import KhaytApp

/// #2981 read (Dev Hub): a carry onto a job counts as paid only when the money
/// rules are handed the WHOLE book (`ctx.orders`). Without it the carry counts
/// 0 and the job asks for money already settled. The engine's money calls take
/// it as an optional `orders:` that defaults to no carry — so a new Mac call
/// site that forgets it compiles and over-asks. This guard makes every call
/// site in the Mac app say what book it nets against.
struct CarryBookGuardTests {

    static let calls = ["owedRaw", "cashDue", "owedByOrder", "orderFigures", "billedAndPaidByOrder", "recordPayment"]

    /// Each `engine.<name>(` call's whole argument list, read to the matching
    /// parenthesis so a call broken over lines is read whole.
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

    @Test("every Mac call to the engine's money rules hands them the book (orders:)")
    func everyCallPassesTheBook() throws {
        let folder = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let files = try FileManager.default.contentsOfDirectory(atPath: folder.path).filter { $0.hasSuffix(".swift") }
        var seen = 0
        var missing: [String] = []
        for file in files {
            let source = try String(contentsOf: folder.appending(path: file), encoding: .utf8)
            for name in Self.calls {
                for call in Self.callTexts(source, name: name) {
                    seen += 1
                    if !call.contains("orders:") { missing.append("\(file): \(call.prefix(90))") }
                }
            }
        }
        #expect(seen >= 10, "the guard found only \(seen) calls: has the engine been renamed?")
        #expect(missing.isEmpty, Comment(rawValue: "no book handed to the money rules:\n" + missing.joined(separator: "\n")))
    }

    @Test("the reader takes a call broken over lines whole")
    func readsWholeCalls() {
        let src = "let a = try engine.cashDue(order: f(x), settings: s,\n    orders: rows)\nlet b = engine.cashDue(order: o, settings: s)"
        let found = Self.callTexts(src, name: "cashDue")
        #expect(found.count == 2)
        #expect(found[0].hasSuffix("orders: rows)") && !found[1].contains("orders:"))
    }
}
