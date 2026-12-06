import Foundation
import Testing

/// A test that hosts a real window must never present a destructive
/// question. On Dec 6 a local run put "Delete print file… This cannot be
/// undone" on the owner's screen: a test hosted `ShopWindow` and set a
/// pending library delete, and SwiftUI presented the question with the window.
/// A text scan, so it runs anywhere and opens no window itself.
@Suite struct NoDestructiveDialogTests {

    @Test("a test that hosts ShopWindow and sets a pending library delete turns the question off")
    func hostedDeleteIsNeverAsked() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var offenders: [String] = []
        for name in try FileManager.default.contentsOfDirectory(atPath: dir.path)
            where name.hasSuffix(".swift") && name != "NoDestructiveDialogTests.swift" {
            let text = try String(contentsOf: dir.appending(path: name), encoding: .utf8)
            guard text.contains("ShopWindow(shop"),
                  text.contains("pendingLibraryDelete = ") || text.contains("pendingLibraryDeletes = [") else { continue }
            if !text.contains("asksDeleteQuestions = false") { offenders.append(name) }
        }
        #expect(offenders.isEmpty, Comment(rawValue:
            "hosts ShopWindow and asks a delete without `shop.asksDeleteQuestions = false`: \(offenders)"))
    }

    @Test("nothing in the app assigns asksDeleteQuestions, and a release build cannot")
    func appNeverTurnsTheQuestionOff() throws {
        let sources = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources")
        let assignment = /asksDeleteQuestions\s*=[^=]/
        var found: [String] = []
        guard let walk = FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil) else {
            Issue.record("Sources not found"); return
        }
        for case let url as URL in walk where url.pathExtension == "swift" {
            let text = try String(contentsOf: url, encoding: .utf8)
            for (i, line) in text.split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
                let code = String(line).components(separatedBy: "//").first ?? ""
                // The one declaration (DEBUG only) is not an assignment.
                if code.contains("var asksDeleteQuestions") { continue }
                if code.contains(assignment) { found.append("\(url.lastPathComponent):\(i + 1)") }
            }
        }
        #expect(found.isEmpty, Comment(rawValue: "the app turns delete questions off at: \(found)"))
        // Release: a constant, never stored.
        let shop = try String(contentsOf: sources.appending(path: "KhaytApp/Shop.swift"), encoding: .utf8)
        #expect(shop.contains("#if DEBUG\n    @ObservationIgnored var asksDeleteQuestions = true\n    #else\n    var asksDeleteQuestions: Bool { true }\n    #endif"),
                "asksDeleteQuestions must be settable in DEBUG only")
    }
}
