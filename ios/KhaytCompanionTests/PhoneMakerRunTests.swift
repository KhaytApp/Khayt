import XCTest
import KhaytCore
@testable import KhaytCompanion

/// MakerRun on the phone (iPhone parity phase 7b, signed frame 294:3): the
/// shared terms and words, the Mac's reading of MakerRun's codes, and the
/// phone's own Keychain link.
final class PhoneMakerRunTests: XCTestCase {
    private static var cached: PhoneMakerRunTerms?
    private func terms() async throws -> PhoneMakerRunTerms {
        if let t = Self.cached { return t }
        let loaded = await PhoneMakerRun.terms(engine: try KhaytEngine(), language: "en")
        let t = try XCTUnwrap(loaded)
        Self.cached = t
        return t
    }

    private func design(licence: String?, price: Double? = nil) throws -> MakerRun.Design {
        var o: [String: Any] = ["slug": "planter", "title": "Planter", "description": "", "nsfw": false, "downloadCount": 0,
                                "coverAiGenerated": false,
                                "verification": ["badge": false, "fileChecked": false, "printPhotoConfirmed": false]]
        if let licence { o["license"] = licence }
        if let price { o["sale"] = ["kind": "external", "price": price, "currency": "SAR"] }
        return try JSONDecoder().decode(MakerRun.Design.self, from: JSONSerialization.data(withJSONObject: o))
    }

    func testTheSharedTermsAndWords() async throws {
        let t = try await terms()
        XCTAssertFalse(t.categories.isEmpty)
        XCTAssertFalse(t.licences.isEmpty)
        XCTAssertEqual(t.word("mr.connect"), "Connect MakerRun account", "the shared catalogue's own words")
        XCTAssertTrue(t.commercial.values.contains(true) && t.commercial.values.contains(false),
                      "the rule says which licences allow selling prints")
    }

    func testTheUseLineSaysWhatTheShopMayDo() async throws {
        let t = try await terms()
        let yes = try XCTUnwrap(t.commercial.first { $0.value }?.key)
        let no = try XCTUnwrap(t.commercial.first { !$0.value }?.key)
        XCTAssertEqual(PhoneMakerRun.useLine(try design(licence: yes), terms: t).commercial, true)
        XCTAssertEqual(PhoneMakerRun.useLine(try design(licence: yes), terms: t).text, t.word("mr.lic_commercial"))
        XCTAssertEqual(PhoneMakerRun.useLine(try design(licence: no), terms: t).text, t.word("mr.lic_noncommercial"))
        XCTAssertEqual(PhoneMakerRun.useLine(try design(licence: nil), terms: t).text, t.word("mr.lic_check"))
        XCTAssertTrue(PhoneMakerRun.useLine(try design(licence: yes, price: 12), terms: t).text.contains("12"), "for sale first")
    }

    func testMakerRunsCodesAreReadAsTheMacReadsThem() async throws {
        let t = try await terms()
        XCTAssertEqual(PhoneMakerRun.words(MakerRun.Failure("not_linked", ""), terms: t), t.word("mr.err_relink"))
        XCTAssertEqual(PhoneMakerRun.words(MakerRun.Failure("maintenance", "", status: 503, retryAfter: 600), terms: t),
                       t.word("mr.err_maintenance", ["mins": "10"]))
        XCTAssertEqual(PhoneMakerRun.words(MakerRun.Failure("forbidden", ""), terms: t, downloading: true), t.word("mr.err_forbidden_download"))
        XCTAssertEqual(PhoneMakerRun.words(MakerRun.Failure("invalid", ""), terms: t), L10n.tr("makerrun.code.invalid"))
        XCTAssertEqual(PhoneMakerRun.words(MakerRun.Failure("something-new", ""), terms: t), t.word("mr.err_generic"))
        XCTAssertFalse(PhoneMakerRun.words(OutboundBlocked(purpose: .makerrun, reason: "offline", host: "makerrun.com"), terms: t).isEmpty,
                       "the shop's internet switch, in the phone's words")
    }

    func testTheLinkLivesInThisPhonesKeychainAndClearsOnlyItsOwn() async {
        let store = PhoneMakerRunKeychain(account: "test-\(UUID().uuidString)")
        defer { Task { await store.clear(onlyIf: nil) } }
        await store.save(MakerRunTokens(access: "a1", refresh: "r1", expires: 0))
        let first = await store.load()
        XCTAssertEqual(first?.refresh, "r1")
        await store.save(MakerRunTokens(access: "a2", refresh: "r2", expires: 0))
        await store.clear(onlyIf: "r1")
        let kept = await store.load()
        XCTAssertEqual(kept?.refresh, "r2", "a raced-ahead refresh is not clobbered")
        await store.clear(onlyIf: nil)
        let gone = await store.load()
        XCTAssertNil(gone)
    }

    func testTheWordsAreInEveryLanguage() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let en = try XCTUnwrap(NSDictionary(contentsOf: root.appending(path: "KhaytCompanion/Resources/en.lproj/Localizable.strings")) as? [String: String])
        let keys = en.keys.filter { $0.hasPrefix("makerrun.") }
        XCTAssertEqual(keys.count, 12)
        for lang in ["ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let url = root.appending(path: "KhaytCompanion/Resources/\(lang).lproj/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], lang)
            for key in keys { XCTAssertFalse((table[key] ?? "").isEmpty, "\(lang) \(key)") }
        }
    }
}
