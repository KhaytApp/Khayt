import XCTest

/// `.task` on a `Group` whose content is an `if` never runs while the `if` is
/// false: a Group has no view of its own, so there is nothing to attach to.
/// A view that loads itself that way never loads, and never appears. Paired
/// phones, Prices in the slicer and the time-lapse card shipped like that
/// (Dec 1 review), after the same thing hid the Connectors list on Nov 9.
final class TaskOnEmptyGroupTests: XCTestCase {
    func testNoViewLoadsItselfFromAGroupThatCanBeEmpty() throws {
        let views = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views")
        let files = try FileManager.default.contentsOfDirectory(at: views, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "swift" }
        XCTAssertGreaterThan(files.count, 20)
        var found: [String] = []
        for file in files {
            let lines = try String(contentsOf: file, encoding: .utf8).components(separatedBy: "\n")
            for (i, line) in lines.enumerated() where line.trimmingCharacters(in: .whitespaces).hasPrefix(".task") {
                // The block this modifier hangs on: walk back to its opening brace.
                guard i > 0, lines[i - 1].trimmingCharacters(in: .whitespaces) == "}" else { continue }
                var depth = 0, j = i - 1
                repeat {
                    depth += lines[j].filter { $0 == "}" }.count - lines[j].filter { $0 == "{" }.count
                    if depth > 0 { j -= 1 }
                } while depth > 0 && j >= 0
                guard j >= 0, lines[j].trimmingCharacters(in: .whitespaces).hasSuffix("Group {"),
                      j + 1 < i, lines[j + 1].trimmingCharacters(in: .whitespaces).hasPrefix("if ") else { continue }
                // An `else` always draws something (Connectors' zero-height
                // anchor), so that Group is never empty.
                if lines[(j + 1)..<(i - 1)].contains(where: { $0.trimmingCharacters(in: .whitespaces).hasPrefix("} else") }) { continue }
                found.append("\(file.lastPathComponent):\(i + 1)")
            }
        }
        XCTAssertEqual(found, [], "carry the .task on a VStack(spacing: 0), which is there even when empty")
    }
}
