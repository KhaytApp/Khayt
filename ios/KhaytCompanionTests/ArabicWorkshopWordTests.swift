import XCTest

/// UI review Dec 13, I3 (the Mac's guard is #3309's ArabicWorkshopWordTests): the business is الورشة.
/// متجر is the ONLINE store only, and محل / مطبعة never name the business. Both of the phone's
/// Arabic tables are read: Localizable.strings and InfoPlist.strings (the Face ID line said «دفتر متجرك»).
final class ArabicWorkshopWordTests: XCTestCase {

    private static let res = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()
        .appending(path: "KhaytCompanion/Resources")

    /// محل / مطبعة as the business: any prefix (ال، لل، ل، و، ب), never المحلية "local", and never the
    /// idiom «يحل محل» / «تحلّ … محلّ» "replaces" (cloud.adopt.message).
    static let notTheWord = try! NSRegularExpression(
        pattern: "(?<![\\u0621-\\u064A])(?<!حل )(ال|لل|ل|و|ب|وال|بال)?(محل(?!ي)|مطبع[ةت])")

    /// «يحل/تحلّ X محلّ Y» "X replaces Y", even with words between the verb and محل: taken out first.
    static let replaces = try! NSRegularExpression(pattern: "(?<![\\u0621-\\u064A])(س?[يت])حلّ?\\s[^.،]*?محلّ?")

    static func hits(_ s: String) -> Bool {
        let s = replaces.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: "")
        return notTheWord.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    private func table(_ language: String, _ name: String) throws -> [String: String] {
        try XCTUnwrap(NSDictionary(contentsOf: Self.res.appending(path: "\(language).lproj/\(name).strings"))
            as? [String: String], "\(language)/\(name)")
    }

    private func pairs() throws -> [(key: String, en: String, ar: String)] {
        var out: [(String, String, String)] = []
        for name in ["Localizable", "InfoPlist"] {
            let en = try table("en", name), ar = try table("ar", name)
            for (key, value) in ar { out.append((key, en[key] ?? "", value)) }
        }
        return out
    }

    func testNoArabicStringNamesTheBusinessShopOrPress() throws {
        let wrong = try pairs().filter { Self.hits($0.ar) }.map(\.key).sorted()
        XCTAssertEqual(wrong, [], "use الورشة")
    }

    func testStoreOnlyWhereTheEnglishSaysStore() throws {
        let wrong = try pairs().filter { p in
            (p.ar.contains("متجر") || p.ar.contains("متاجر")) && !p.en.lowercased().contains("store")
        }.map(\.key).sorted()
        XCTAssertEqual(wrong, [], "the business is الورشة; متجر is the online store")
    }

    func testTheGuardItself() {
        XCTAssertFalse(Self.hits("خادم الشبكة المحلية"))
        XCTAssertFalse(Self.hits("السجل الأحدث في السحابة يحل محل النسخة هنا"))
        XCTAssertFalse(Self.hits("ستحلّ ورشة هذا الحساب محلّ الورشة الموجودة"))
        XCTAssertTrue(Self.hits("ولا شيء عن مطبعتك"))
        XCTAssertTrue(Self.hits("يبقى للمحل"))
        XCTAssertTrue(Self.hits("مالك المطبعة"))
    }
}
