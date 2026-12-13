import Foundation
import Testing

/// A LAN test request may not be given less patience than its turn on the main actor needs.
///
/// `Bench.send(timeout:)` replaces the session's 900 s for one request. It exists for tests whose failure
/// is a hang (`LanConnectorScopeTests`, 300 s). Copied as `timeout: 30` onto ordinary requests, it failed
/// merge groups with -1001 on a server that answers in milliseconds, because under CI load the request
/// waits minutes for the main actor every `@MainActor` suite shares (run 49158159567, Dec 13).
struct LanRequestPatienceTests {

    @Test("no bench request is given under 300 s, and the session keeps its 900")
    func floor() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let files = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "swift" && $0.lastPathComponent != "LanRequestPatienceTests.swift" }
        // A `bench.send(` call, across lines, up to its `timeout:` argument.
        let call = try NSRegularExpression(pattern: #"bench\.send\((?:[^()]|\([^()]*\))*?timeout:\s*([0-9.]+)"#,
                                           options: [.dotMatchesLineSeparators])
        var short: [String] = []
        var seen = 0
        for file in files {
            let text = try String(contentsOf: file, encoding: .utf8)
            let ns = text as NSString
            for m in call.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
                seen += 1
                let value = Double(ns.substring(with: m.range(at: 1))) ?? 0
                if value < 300 { short.append("\(file.lastPathComponent): timeout \(value)") }
            }
        }
        #expect(short.isEmpty, Comment(rawValue: short.joined(separator: "\n")))
        #expect(seen >= 3, "the hang tests' own 300 s requests were not found: the scan itself is broken")

        let bench = try String(contentsOf: dir.appending(path: "LanServerTests.swift"), encoding: .utf8)
        #expect(bench.contains("config.timeoutIntervalForRequest = 900"))
    }
}
