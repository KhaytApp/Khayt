import Foundation
import Testing

/// The Mac twin of the iPhone's TaskOnEmptyGroupTests (#2835): a `.task`, sheet or `onAppear` hung on
/// something with no view of its own never runs. Two shapes:
/// - `EmptyView()` carrying the modifier (Settings ▸ Khayt Cloud's deletion pane shipped like that in
///   #3199's first push: the status never loaded and the delete sheet never opened);
/// - `Group { if … }` with no `else`, which is empty whenever the `if` is false.
struct TaskOnEmptyViewTests {
    static let loaders = [".task", ".onAppear", ".shopSheet", ".shopPopover", ".sheet", ".popover", ".alert"]

    static func sources() throws -> [(String, [String])] {
        let dir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp")
        return try FileManager.default.contentsOfDirectory(atPath: dir.path)
            .filter { $0.hasSuffix(".swift") }.sorted()
            .map { ($0, try String(contentsOf: dir.appending(path: $0), encoding: .utf8).components(separatedBy: "\n")) }
    }
    static func trimmed(_ s: String) -> String { s.trimmingCharacters(in: .whitespaces) }

    @Test("nothing loads itself, or opens a sheet, from an EmptyView")
    func noModifierOnEmptyView() throws {
        let files = try Self.sources()
        #expect(files.count > 50)
        var found: [String] = []
        for (name, lines) in files {
            for (i, line) in lines.enumerated() where Self.trimmed(line) == "EmptyView()" && i + 1 < lines.count {
                let next = Self.trimmed(lines[i + 1])
                if Self.loaders.contains(where: { next.hasPrefix($0) }) { found.append("\(name):\(i + 2)") }
            }
        }
        #expect(found == [], "hang it on a view that is always drawn")
    }

    @Test("nothing loads itself from a Group that can be empty")
    func noTaskOnEmptyGroup() throws {
        var found: [String] = []
        for (name, lines) in try Self.sources() {
            for (i, line) in lines.enumerated() where Self.loaders.contains(where: { Self.trimmed(line).hasPrefix($0) }) {
                guard i > 0, Self.trimmed(lines[i - 1]) == "}" else { continue }
                var depth = 0, j = i - 1
                repeat {
                    depth += lines[j].filter { $0 == "}" }.count - lines[j].filter { $0 == "{" }.count
                    if depth > 0 { j -= 1 }
                } while depth > 0 && j >= 0
                guard j >= 0, Self.trimmed(lines[j]).hasSuffix("Group {"),
                      j + 1 < i, Self.trimmed(lines[j + 1]).hasPrefix("if ") else { continue }
                if lines[(j + 1)..<(i - 1)].contains(where: { Self.trimmed($0).hasPrefix("} else") }) { continue }
                // `if a { x } else { y }` on one line is never empty either.
                if lines[j + 1].contains("} else") { continue }
                found.append(name)
            }
        }
        // Found by this guard's first run (Dec 9, #3199 review), already on main and NOT this PR's:
        // each loads what its `if` needs from a .task on that Group, so it may never load. They are
        // fixed one by one in their own PR (each sits in a Form, so the anchor view changes layout);
        // this list may only shrink. A new file here fails.
        let known: Set<String> = ["BrowserHostSettings.swift", "ConnectorSettings.swift", "Integrations.swift",
                                  "ShopPagesSettings.swift", "Spending.swift", "TimelapseProofCard.swift"]
        let fresh = found.filter { !known.contains($0) }
        #expect(fresh == [], "carry it on a view that is there even when empty")
        // Spending.swift has two; no other known file may gain a second.
        #expect(found.filter { $0 == "Spending.swift" }.count <= 2)
        #expect(found.filter { $0 != "Spending.swift" }.count == Set(found.filter { $0 != "Spending.swift" }).count)
    }
}
