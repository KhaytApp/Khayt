import Foundation
import Testing
@testable import KhaytApp

/// The Mac's quote-form rules (`QuoteFormEmbed`) against the SAME cases the
/// desktop's `lib/quote-form-embed.js` is tested with
/// (`test/fixtures/quote-form-embed-cases.json`, run by
/// `test/quote-form-embed.test.js`). The desktop ported these rules from this
/// file; this keeps the two from drifting: a case one app passes and the other
/// fails is the two apps disagreeing about what a shop may type or paste.
@Suite struct QuoteFormEmbedParityTests {

    /// Read once from disk and never written: safe to share across tests.
    nonisolated(unsafe) static let cases: [String: Any] = {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()   // …/Tests/KhaytAppTests
            .deletingLastPathComponent()   // …/Tests
            .deletingLastPathComponent()   // …/KhaytCore
            .deletingLastPathComponent()   // …/mac
            .deletingLastPathComponent()   // repo root
        let url = root.appendingPathComponent("test/fixtures/quote-form-embed-cases.json")
        guard let data = try? Data(contentsOf: url),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
        return json
    }()

    static func rows(_ key: String) -> [[Any]] { (cases[key] as? [[Any]]) ?? [] }

    @Test func theFixtureIsThere() {
        #expect(!Self.cases.isEmpty, "test/fixtures/quote-form-embed-cases.json could not be read")
        #expect((Self.cases["maxOrigins"] as? Int) == QuoteFormEmbed.maxOrigins)
    }

    @Test func origins() {
        let rows = Self.rows("isOrigin")
        #expect(rows.count > 20)
        for row in rows {
            guard let text = row[0] as? String, let ok = row[1] as? Bool else { Issue.record("bad row \(row)"); continue }
            #expect(QuoteFormEmbed.isOrigin(text) == ok, "\(text.debugDescription) should be \(ok)")
        }
    }

    @Test func tidy() {
        for row in Self.rows("tidy") {
            guard let text = row[0] as? String, let want = row[1] as? [String] else { Issue.record("bad row \(row)"); continue }
            // The pane splits the text area the way the desktop does, then tidies.
            #expect(QuoteFormEmbed.tidy(text.components(separatedBy: .newlines)) == want, "\(text.debugDescription)")
        }
    }

    @Test func problem() {
        for row in Self.rows("problem") {
            guard let list = row[0] as? [String] else { Issue.record("bad row \(row)"); continue }
            let want = row[1] as? [String: String]
            let got = QuoteFormEmbed.problem(list)
            switch (want?["code"], got) {
            case (nil, nil): break
            case ("too-many"?, .tooMany?): break
            case ("bad-origin"?, .badOrigin(let value)?): #expect(value == want?["value"])
            default: Issue.record("\(list): wanted \(String(describing: want)), got \(String(describing: got))")
            }
        }
    }

    @Test func sharedPlatforms() {
        for row in Self.rows("sharedPlatformOrigins") {
            guard let list = row[0] as? [String], let want = row[1] as? [String] else { Issue.record("bad row \(row)"); continue }
            #expect(QuoteFormEmbed.sharedPlatformOrigins(list) == want)
        }
    }

    @Test func snippets() {
        for row in Self.rows("page") {
            guard let link = row[0] as? String, let lang = row[1] as? String, let theme = row[2] as? String,
                  let want = row[3] as? String else { Issue.record("bad row \(row)"); continue }
            #expect(QuoteFormEmbed.page(link, lang: lang, theme: theme) == want)
        }
        for row in Self.rows("frame") {
            guard let link = row[0] as? String, let title = row[1] as? String, let lang = row[2] as? String,
                  let theme = row[3] as? String, let want = row[4] as? String else { Issue.record("bad row \(row)"); continue }
            #expect(QuoteFormEmbed.frame(link, title: title, lang: lang, theme: theme) == want)
        }
        for row in Self.rows("script") {
            guard let link = row[0] as? String, let shop = row[1] as? String, let lang = row[2] as? String,
                  let theme = row[3] as? String, let want = row[4] as? String else { Issue.record("bad row \(row)"); continue }
            #expect(QuoteFormEmbed.script(link, shopId: shop, lang: lang, theme: theme) == want)
        }
    }
}
