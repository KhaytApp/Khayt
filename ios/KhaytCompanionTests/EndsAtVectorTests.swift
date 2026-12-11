import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The finish clock on the phone (#3260's rule): the shared vectors
/// `test/fixtures/ends-at-vectors.json`, replayed through KhaytCore's `EndsAt`
/// and the phone's `EndsAtWords`, all of them phrase for phrase. The phone writes
/// Western digits always (`*-latn-*`); the `*-arab-*` phrases are replayed with
/// the digits forced, so the words cannot differ from the Mac's either way.
final class EndsAtVectorTests: XCTestCase {
    private struct Vectors: Decodable { let zone: String; let cases: [Case] }
    private struct Case: Decodable {
        let name: String; let now: String; let left: Double?; let paused: Bool; let estimate: Bool
        let out: Out?; let text: [String: String]?
    }
    private struct Out: Decodable { let day: String; let local: String; let approx: Bool }

    private static let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()

    private static func phraseCount(_ v: Vectors) -> Int { v.cases.reduce(0) { $0 + ($1.text?.count ?? 0) } }

    private func vectors() throws -> Vectors {
        let data = try Data(contentsOf: Self.root.appending(path: "test/fixtures/ends-at-vectors.json"))
        return try JSONDecoder().decode(Vectors.self, from: data)
    }

    private func instant(_ iso: String) throws -> Date {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return try XCTUnwrap(f.date(from: iso), iso)
    }

    func testThePlansAreTheSharedOnes() throws {
        let v = try vectors()
        let zone = try XCTUnwrap(TimeZone(identifier: v.zone))
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = zone
        let local = DateFormatter()
        local.calendar = cal; local.timeZone = zone
        local.locale = Locale(identifier: "en_US_POSIX"); local.dateFormat = "yyyy-MM-dd'T'HH:mm"
        XCTAssertGreaterThanOrEqual(v.cases.count, 13)
        for c in v.cases {
            let plan = EndsAt.plan(left: c.left, paused: c.paused, estimate: c.estimate,
                                   now: try instant(c.now), calendar: cal)
            guard let out = c.out else { XCTAssertNil(plan, c.name); continue }
            let p = try XCTUnwrap(plan, c.name)
            XCTAssertEqual(p.day.rawValue, out.day, c.name)
            XCTAssertEqual(p.approx, out.approx, c.name)
            // Truncated to the minute, as the vector writes it.
            XCTAssertEqual(local.string(from: p.at), out.local, c.name)
        }
    }

    func testThePhrasesAreTheMacsWordForWord() throws {
        let v = try vectors()
        let zone = try XCTUnwrap(TimeZone(identifier: v.zone))
        var checked = 0
        for c in v.cases {
            for (key, expected) in c.text ?? [:] {
                let bits = key.split(separator: "-").map(String.init)
                // latn is the phone's own; arab is the Mac's and the desktop's
                // choice, held here through `digits` so the words match all 30.
                guard bits.count == 3, ["latn", "arab"].contains(bits[1]) else { continue }
                let cycle: Locale.HourCycle = bits[2] == "h12" ? .oneToTwelve : .zeroToTwentyThree
                let said = EndsAtWords.line(left: c.left, paused: c.paused, estimate: c.estimate,
                                            now: try instant(c.now), locale: Locale(identifier: bits[0]),
                                            hourCycle: cycle, zone: zone, digits: bits[1],
                                            words: { L10n.tr($0, language: bits[0]) })
                XCTAssertEqual(said, expected, "\(c.name) [\(key)]")
                checked += 1
            }
        }
        XCTAssertEqual(checked, Self.phraseCount(try vectors()), "every phrase in the vectors was read")
    }

    /// The widget works the day out itself (it cannot link KhaytCore, and a
    /// pushed Live Activity state carries no day): case by case, the same day
    /// as KhaytCore's `EndsAt.plan`.
    func testTheWidgetsDayIsTheSharedRulesDay() throws {
        let v = try vectors()
        let zone = try XCTUnwrap(TimeZone(identifier: v.zone))
        var checked = 0
        for c in v.cases {
            guard let out = c.out, let left = c.left else { continue }
            let now = try instant(c.now)
            XCTAssertEqual(EndsAtWords.day(at: now.addingTimeInterval(left), now: now, zone: zone).rawValue,
                           out.day, c.name)
            checked += 1
        }
        XCTAssertGreaterThanOrEqual(checked, 9)
    }

    func testNothingIsSaidWhilePausedOrWithNoTimeLeft() {
        let words: (String) -> String = { L10n.tr($0, language: "en") }
        XCTAssertNil(EndsAtWords.line(left: 600, paused: true, estimate: false, locale: Locale(identifier: "en"), words: words))
        XCTAssertNil(EndsAtWords.line(left: 0, paused: false, estimate: false, locale: Locale(identifier: "en"), words: words))
        XCTAssertNil(EndsAtWords.line(left: nil, paused: false, estimate: false, locale: Locale(identifier: "en"), words: words))
        XCTAssertNil(EndsAtWords.line(left: .nan, paused: false, estimate: false, locale: Locale(identifier: "en"), words: words))
    }

    /// The widget bundle carries its own copy of the two words (the app and the
    /// extension are separate bundles): the same in every language.
    func testTheWidgetSaysItAsTheAppDoes() throws {
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let app = try XCTUnwrap(NSDictionary(contentsOf: Self.root.appending(path: "ios/KhaytCompanion/Resources/\(lang).lproj/Localizable.strings")), lang)
            let widget = try XCTUnwrap(NSDictionary(contentsOf: Self.root.appending(path: "ios/KhaytWidget/\(lang).lproj/Localizable.strings")), lang)
            for key in ["ends_at.when", "ends_at.tomorrow"] {
                XCTAssertNotNil(app[key], "\(lang) \(key)")
                XCTAssertEqual(app[key] as? String, widget[key] as? String, "\(lang) \(key)")
            }
        }
    }
}
