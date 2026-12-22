import Foundation
import Testing
@testable import KhaytApp

/// UI review Dec 13, A1: the Mac's Arabic named the business four ways (المتجر, المحل, المطبعة, الورشة),
/// and the sidebar put a group called «المتجر» directly above one called «الورشة». The business is الورشة;
/// متجر is the ONLINE store only.
struct ArabicWorkshopWordTests {

    /// محل / مطبعة as the business: any prefix (ال، لل، ل، و، ب), never المحلية "local", and never the
    /// idiom «يحل محل» "replaces" (محل = place there, as in mac.cloud_pull_why).
    static let notTheWord = try! NSRegularExpression(
        pattern: "(?<![\\u0621-\\u064A])(?<!حل )(ال|لل|ل|و|ب|وال|بال)?(محل(?!ي)|مطبع[ةت])")

    /// متجر where the English names a store; anything else is the business wearing the wrong word.
    /// `mac.ws_page` is the web store's own page ("Shop page" in English, a page OF the online store).
    static let storeAllowed: Set<String> = ["mac.ws_page"]

    static func hits(_ s: String) -> Bool {
        notTheWord.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    @Test("no Mac Arabic string names the business محل or مطبعة")
    func noShopOrPress() {
        let wrong = Words.own.compactMap { key, t -> String? in
            guard let ar = t["ar"], Self.hits(ar) else { return nil }
            return key
        }.sorted()
        #expect(wrong.isEmpty, "use الورشة: \(wrong)")
    }

    @Test("متجر only where the English says store (the online store)")
    func storeIsTheOnlineStore() {
        let wrong = Words.own.compactMap { key, t -> String? in
            guard let ar = t["ar"], ar.contains("متجر") || ar.contains("متاجر"),
                  !(t["en"] ?? "").lowercased().contains("store"), !Self.storeAllowed.contains(key) else { return nil }
            return key
        }.sorted()
        #expect(wrong.isEmpty, "the business is الورشة; متجر is the online store: \(wrong)")
    }

    @Test("the guard itself: المحلية is local, not the business; the old words are caught")
    func theGuard() {
        #expect(!Self.hits("خادم الشبكة المحلية"))
        #expect(!Self.hits("الطلب المحلي"))
        #expect(!Self.hits("السجل الأحدث في السحابة يحل محل النسخة هنا"))
        #expect(!Self.hits("تحل محل القديمة"))
        #expect(Self.hits("ليست محلاً حقيقياً"))
        #expect(Self.hits("يبقى للمحل"))
        #expect(Self.hits("مالك المطبعة"))
        #expect(Self.hits("تجاوزت مطبعتك"))
    }

    @Test("the sidebar: the business group is الورشة, the floor group is الإنتاج, and they differ")
    func sidebar() {
        #expect(Words.own["mac.group_shop"]?["ar"] == "الورشة")
        #expect(Words.own["mac.group_floor"]?["ar"] == "الإنتاج")
        #expect(Words.own["mac.nav_shop"]?["ar"] == "الورشة")
    }
}
