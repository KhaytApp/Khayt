import Foundation
import Testing
import KhaytCore
import KhaytWidgetData
@testable import KhaytApp

/// The finish clock (`EndsAt`, `EndsAtText`) against `test/fixtures/ends-at-vectors.json`, the spec
/// the desktop and the iPhone follow.
@Suite struct EndsAtTests {

    static func root() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/ends-at-vectors.json")
        return try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
    }

    static func cases() throws -> [[String: JSONValue]] {
        guard case .array(let a)? = try root()["cases"] else { return [] }
        return a.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    static func calendar() throws -> Calendar {
        guard case .string(let z)? = try root()["zone"], let zone = TimeZone(identifier: z) else {
            throw CocoaError(.coderValueNotFound)
        }
        var c = Calendar(identifier: .gregorian)
        c.timeZone = zone
        return c
    }

    static func now(_ c: [String: JSONValue]) throws -> Date {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard case .string(let s)? = c["now"], let d = f.date(from: s) else { throw CocoaError(.coderValueNotFound) }
        return d
    }

    static func left(_ c: [String: JSONValue]) -> Double? {
        if case .number(let n)? = c["left"] { return n }
        return nil
    }

    static func local(_ at: Date, _ cal: Calendar) -> String {
        let p = cal.dateComponents([.year, .month, .day, .hour, .minute], from: at)
        return String(format: "%04d-%02d-%02dT%02d:%02d", p.year!, p.month!, p.day!, p.hour!, p.minute!)
    }

    @Test("every case: shown or not, the day, the local end, the estimate")
    func plans() throws {
        let cal = try Self.calendar()
        let all = try Self.cases()
        #expect(all.count == 13)
        for c in all {
            let plan = EndsAt.plan(left: Self.left(c), paused: c["paused"] == .bool(true),
                                   estimate: c["estimate"] == .bool(true), now: try Self.now(c), calendar: cal)
            guard case .object(let want)? = c["out"] else {
                #expect(plan == nil, "\(c["name"] ?? .null)")
                continue
            }
            guard let plan else { Issue.record("\(c["name"] ?? .null): nothing, the spec shows it"); continue }
            #expect(want["day"] == .string(plan.day.rawValue), "\(c["name"] ?? .null)")
            #expect(want["local"] == .string(Self.local(plan.at, cal)), "\(c["name"] ?? .null)")
            #expect(want["approx"] == .bool(plan.approx), "\(c["name"] ?? .null)")
        }
    }

    /// "en-latn-h12" → the language, the digits and the Mac's hour cycle.
    static let styles: [(key: String, lang: String, arab: Bool, h23: Bool)] = [
        ("en-latn-h12", "en", false, false), ("en-latn-h23", "en", false, true),
        ("ar-latn-h12", "ar", false, false), ("ar-arab-h12", "ar", true, false), ("ar-latn-h23", "ar", false, true),
    ]

    @MainActor @Test("the phrase, in English and Arabic, both digits, both hour cycles")
    func phrases() async throws {
        let cal = try Self.calendar()
        let engine = try KhaytEngine()
        var said: [String: Words] = [:]
        for lang in ["en", "ar"] { let w = Words(); await w.load(lang, engine: engine); said[lang] = w }
        for c in try Self.cases() {
            guard case .object(let texts)? = c["text"] else { continue }
            for s in Self.styles {
                var mac = Locale.Components(locale: Locale(identifier: s.arab ? "ar_SA" : "en_US"))
                mac.hourCycle = s.h23 ? .zeroToTwentyThree : .oneToTwelve
                let got = Digits.$pinned.withValue(Digits.Pin(followsMac: s.arab, mac: Locale(components: mac))) {
                    EndsAtText.line(left: Self.left(c), paused: c["paused"] == .bool(true),
                                    estimate: c["estimate"] == .bool(true), now: try! Self.now(c),
                                    words: said[s.lang]!, calendar: cal)
                }
                if let want = texts[s.key] {
                    #expect(.string(got ?? "") == want, "\(c["name"] ?? .null) \(s.key)")
                } else {
                    // A case without its text yet: print what the Mac says, to be read and written in.
                    print("ENDS-AT", c["name"] ?? .null, s.key, (got ?? "nil").unicodeScalars.map {
                        $0.isASCII ? String($0) : String(format: "\\u%04X", $0.value) }.joined())
                }
            }
        }
    }
}
