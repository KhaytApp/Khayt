import Foundation
import Testing
@testable import KhaytCore

/// Time left counted down from the last whole-percent step (`TimeLeftAnchor`), held to
/// `test/fixtures/time-left-anchor-vectors.json`, the file lib's `anchorTimeLeft` is held to,
/// so the Mac's printer card and the desktop's agree poll by poll.
struct TimeLeftAnchorTests {

    static func file() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/time-left-anchor-vectors.json")
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return o
    }

    static func number(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }
    static func text(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }

    /// A run of polls through the rule, as the Mac's PrinterWatch runs it.
    static func run(_ polls: [JSONValue]) -> [Double?] {
        var anchor: TimeLeftAnchor.Anchor?
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        return polls.map { poll in
            guard case .object(let p) = poll else { return nil }
            let out = TimeLeftAnchor.apply(anchor, state: text(p["state"]) ?? "",
                                           progressSource: text(p["progressSource"]),
                                           filename: text(p["filename"]) ?? "",
                                           progress: number(p["progress"]) ?? .nan,
                                           timeRemaining: number(p["timeRemaining"]),
                                           now: start.addingTimeInterval(number(p["t"]) ?? 0))
            anchor = out.anchor
            return out.timeRemaining
        }
    }

    static func shown(_ v: JSONValue?) -> [Double?] {
        guard case .array(let a)? = v else { return [] }
        return a.map { number($0) }
    }

    @Test("every hand case agrees with lib")
    func cases() throws {
        guard case .array(let cases)? = try Self.file()["cases"] else { Issue.record("no cases"); return }
        #expect(cases.count >= 12)
        for case .object(let c) in cases {
            guard case .array(let polls)? = c["polls"] else { Issue.record("no polls"); continue }
            #expect(Self.run(polls) == Self.shown(c["shown"]), "\(Self.text(c["name"]) ?? "?")")
        }
    }

    @Test("the three Dec 13 jobs agree with lib, poll by poll")
    func realJobs() throws {
        guard case .array(let jobs)? = try Self.file()["real"] else { Issue.record("no real jobs"); return }
        #expect(jobs.count == 3)
        for case .object(let j) in jobs {
            guard case .array(let polls)? = j["polls"] else { Issue.record("no polls"); continue }
            let got = Self.run(polls)
            let want = Self.shown(j["shown"])
            #expect(got.count == want.count)
            let first = zip(got, want).enumerated().first { $0.element.0 != $0.element.1 }
            #expect(first == nil, "\(Self.text(j["name"]) ?? "?"): first disagreement at poll \(first?.offset ?? -1)")
        }
    }

    @Test("the printing words are the poll cache's")
    func printingWords() {
        #expect(TimeLeftAnchor.isPrinting("printing") && TimeLeftAnchor.isPrinting("Printing")
                && TimeLeftAnchor.isPrinting("BUSY") && TimeLeftAnchor.isPrinting("running")
                && TimeLeftAnchor.isPrinting("working"))
        #expect(!TimeLeftAnchor.isPrinting("paused") && !TimeLeftAnchor.isPrinting("complete")
                && !TimeLeftAnchor.isPrinting("standby") && !TimeLeftAnchor.isPrinting(""))
    }
}
