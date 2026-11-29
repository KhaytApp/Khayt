import Foundation
import Testing
@testable import KhaytApp

/// Every sheet is opened by the app.
///
/// Page 29's "Printing on" row (Nov 28) was built into `EditJobSheet`,
/// tested, photographed and queued, and nobody could have reached it: the app
/// opens `JobSheet` for Edit Job, and `EditJobSheet` had been kept "in the
/// tree, unused, for a release". Its tests and its snapshot drew the sheet
/// directly, so everything looked right.
///
/// A sheet nothing in the app constructs is a sheet a feature can be added to
/// and never seen. Only capture scenes (`Snapshot*.swift`) and tests do not
/// count as opening it. A retired sheet that is kept on purpose is named in
/// `retired`, with why, so adding to it is a decision rather than an accident.
struct SheetsAreOpenedTests {

    /// Kept on purpose, opened by nothing. DO NOT ADD FEATURES TO THESE.
    static let retired: [String: String] = [
        "EditJobSheet": "replaced by JobSheet (S1 B3b); kept for a release (ShopWindow.swift)",
    ]

    static func sources() throws -> [(name: String, text: String)] {
        let dir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        return try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "swift" }
            .map { ($0.lastPathComponent, try String(contentsOf: $0, encoding: .utf8)) }
    }

    /// The `…Sheet` views declared in a file.
    static func sheets(in text: String) -> [String] {
        guard let pattern = try? Regex(#"struct (\w+Sheet)\s*:\s*View\b"#) else { return [] }
        return text.matches(of: pattern).compactMap { $0.output[1].substring.map(String.init) }
    }

    @Test("every sheet is constructed somewhere in the app, or named as retired")
    func opened() throws {
        let files = try Self.sources()
        // A capture scene's own props (`StatusLabelSheet`) are not app sheets.
        let declared = files.filter { !$0.name.hasPrefix("Snapshot") }
            .flatMap { f in Self.sheets(in: f.text).map { (sheet: $0, file: f.name) } }
        #expect(declared.count > 20, "the sheets moved — this test is reading the wrong directory")
        let app = files.filter { !$0.name.hasPrefix("Snapshot") }
        var unopened: [String] = []
        for (sheet, home) in declared where Self.retired[sheet] == nil {
            let made = app.contains { f in
                // Its own file counts only past its declaration (one sheet opening another of its kind).
                let text = f.name == home ? f.text.replacingOccurrences(of: "struct \(sheet)", with: "") : f.text
                return text.contains("\(sheet)(")
            }
            if !made { unopened.append("\(sheet) (\(home))") }
        }
        #expect(unopened.isEmpty, Comment(rawValue: """
            \(unopened.count) sheet(s) the app never opens: \(unopened.joined(separator: ", ")).
            A feature added to one of these cannot be reached. Open it from the app, \
            delete it, or name it in `retired` with why.
            """))
    }

    @Test("a retired sheet is still retired")
    func retiredStaysRetired() throws {
        let app = try Self.sources().filter { !$0.name.hasPrefix("Snapshot") }
        for sheet in Self.retired.keys {
            let opened = app.filter { $0.name != "\(sheet).swift" && $0.text.contains("\(sheet)(") }.map(\.name)
            #expect(opened.isEmpty, "\(sheet) is opened again (\(opened)): take it out of `retired`")
        }
    }
}
