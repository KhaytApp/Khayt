import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The Arabic review of 6 Dec 2026 (Khayt-proposals/arabic-review-dec6) and the
/// one rule for menu paths it proposed for all three apps.
@MainActor
struct ArabicReviewDec6Tests {

    static var wordsSource: String {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp/Words.swift")
        return (try? String(contentsOf: url, encoding: .utf8)) ?? ""
    }

    static var keyPattern: Regex<AnyRegexOutput> { try! Regex(#""([a-z][a-z0-9_.\-]*)":\s*\["#) }
    static var arPattern: Regex<AnyRegexOutput> { try! Regex(#""ar":\s*"((?:[^"\\]|\\.)*)""#) }
    static var escapePattern: Regex<AnyRegexOutput> { try! Regex(#"\\u\{([0-9A-Fa-f]+)\}"#) }
    static var isolatePattern: Regex<AnyRegexOutput> { try! Regex("[\u{2066}\u{2067}\u{2068}][^\u{2069}]*\u{2069}") }

    /// Every `"ar": "…"` value, with `\u{…}` escapes decoded, and its key.
    static func arabicValues() -> [(key: String, value: String)] {
        var out: [(String, String)] = []
        var key = ""
        for line in wordsSource.split(separator: "\n", omittingEmptySubsequences: false) {
            if let k = line.firstMatch(of: keyPattern), let name = k.output[1].substring {
                key = String(name)
            }
            for m in line.matches(of: arPattern) {
                guard let raw = m.output[1].substring else { continue }
                var v = String(raw)
                while let e = v.firstMatch(of: escapePattern), let hex = e.output[1].substring,
                      let code = UInt32(hex, radix: 16), let scalar = Unicode.Scalar(code) {
                    v.replaceSubrange(e.range, with: String(Character(scalar)))
                }
                out.append((key, v))
            }
        }
        return out
    }

    @Test("an Arabic menu path uses ←: no →, ▸, ◂, › or ‹ outside an isolated Latin run")
    func arrowsFollowTheRule() {
        let values = Self.arabicValues()
        #expect(values.count > 3000, "the scan read almost nothing")
        let bad: Set<Character> = ["\u{2192}", "\u{25B8}", "\u{25C2}", "\u{203A}", "\u{2039}"]
        for (key, value) in values {
            guard value.unicodeScalars.contains(where: { (0x0600...0x06FF).contains($0.value) }) else { continue }
            // A Latin path inside U+2066/2067/2068 … U+2069 keeps its own arrow.
            let outside = value.replacing(Self.isolatePattern, with: "")
            #expect(!outside.contains(where: { bad.contains($0) }), "\(key): \(value)")
        }
    }

    @Test("a dual is said without its numeral, so it never carries {n}")
    func dualsHaveNoNumeral() {
        // Words.counting returns a `_two` value as written (n == 2), so a {n}
        // in one is shown to the shop literally.
        let duals = Self.arabicValues().filter { $0.key.hasSuffix("_two") }
        #expect(duals.count > 20)
        for (key, value) in duals {
            #expect(!value.contains("{n}"), "\(key) shows a literal {n}: \(value)")
        }
    }

    @Test("counted words read right at 1, 2, 3–10 and 11+")
    func countingForms() async throws {
        let ar = try await ArabicDualTests.words("ar")
        #expect(ar.counting(1, "mac.terms_net") == "الدفع خلال يوم واحد")
        #expect(ar.counting(2, "mac.terms_net") == "الدفع خلال يومين")
        #expect(ar.counting(7, "mac.terms_net").hasSuffix("أيام"))
        #expect(ar.counting(30, "mac.terms_net").hasSuffix("يومًا"))
        #expect(!ar.counting(30, "mac.terms_net").contains("صافي"))
        #expect(ar.counting(5, "mac.days_word").hasSuffix("أيام"))
        #expect(ar.counting(30, "mac.days_word").hasSuffix("يومًا"))
        #expect(ar.counting(25, "mac.attn_order").contains("طلبًا متأخرًا"))
        #expect(ar.counting(4, "mac.attn_order").contains("طلبات متأخرة"))
        #expect(ar.counting(2, "mac.lh_show_dismissed") == "اعرض المتشابهَين المستبعدَين")
        #expect(ar.counting(2, "mac.prints_word") == "طبعتان")

        let en = try await ArabicDualTests.words("en")
        #expect(en.counting(1, "mac.terms_net") == "Net 1")
        #expect(en.counting(30, "mac.terms_net") == "Net 30")
    }

    @Test("both terms pickers count, so the forms above are reached")
    func termsAreCounted() throws {
        let dir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp")
        for file in ["CustomerSheet.swift", "CustomersTable.swift"] {
            let code = try String(contentsOf: dir.appending(path: file), encoding: .utf8)
            #expect(!code.contains("callIt(\"mac.terms_net\""), "\(file) still says terms without counting")
            #expect(code.contains("\"mac.terms_net\")"))
        }
    }
}
