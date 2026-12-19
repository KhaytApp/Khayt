import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Help ▸ Join the Khayt community… (Dev Hub, Dec 19): the Discord invite,
/// next to the report items, in all nine languages.
@MainActor
@Suite(.serialized)
struct HelpCommunityTests {

    @Test("it opens exactly the Khayt Discord invite, through the same seam as the report page")
    func opensTheInvite() {
        #expect(Shop.communityURL.absoluteString == "https://discord.gg/A8nQYwUMqq")
        let was = Shop.betaOpen
        defer { Shop.betaOpen = was }
        var opened: [URL] = []
        Shop.betaOpen = { opened.append($0) }
        Shop.openCommunity()
        #expect(opened == [Shop.communityURL])
    }

    @Test("it sits in Help right after Report a problem or idea…, and needs no open book")
    func inTheHelpMenu() throws {
        let app = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let menus = try String(contentsOf: app.appending(path: "Menus.swift"), encoding: .utf8)
        let report = try #require(menus.range(of: #"Button(Words.upfront("mac.report_menu"))"#))
        let join = try #require(menus.range(of: #"Button(Words.upfront("mac.community_menu")) { Shop.openCommunity() }"#))
        #expect(report.upperBound < join.lowerBound)
        let between = menus[report.upperBound..<join.lowerBound]
        #expect(!between.contains("Button("), "nothing in between")
        let line = menus[join.lowerBound...].prefix { $0 != "\n" }
        #expect(!line.contains("needsSignIn"))
    }

    @Test("the label in all nine languages, with the ellipsis character")
    func nineLanguages() {
        let want: [String: String] = [
            "en": "Join the Khayt community\u{2026}",
            "ar": "انضم إلى مجتمع خيط\u{2026}",
            "de": "Der Khayt-Community beitreten\u{2026}",
            "es": "Unirse a la comunidad de Khayt\u{2026}",
            "fr": "Rejoindre la communauté Khayt\u{2026}",
            "ja": "Khayt コミュニティに参加\u{2026}",
            "pt-BR": "Participar da comunidade Khayt\u{2026}",
            "tr": "Khayt topluluğuna katıl\u{2026}",
            "zh": "加入 Khayt 社区\u{2026}",
        ]
        for (lang, label) in want {
            #expect(Words.mine("mac.community_menu", lang) == label, Comment(rawValue: lang))
        }
    }
}
