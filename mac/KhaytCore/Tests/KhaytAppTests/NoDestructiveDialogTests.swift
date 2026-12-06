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
}
