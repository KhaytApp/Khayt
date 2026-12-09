import AppKit
import SwiftUI
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// Settings ▸ Khayt Cloud's export and delete (Figma page 45, 360:235): A nothing pending (owner),
/// C a deletion waits (owner), D it waits (member), and B the delete sheet, en/ar × light/dark, through
/// a never-shown offscreen `NSHostingView`. The sections are drawn in a plain VStack, not a Form: a
/// Form scrolls, and a scroll view photographs blank offscreen. Writes only when `KHAYT_SNAPSHOT_DIR`
/// is set.
@Suite(.serialized) @MainActor
struct CloudDeletionSnapshots {
    @Test("the export and delete sections, and the delete sheet")
    func screens() async throws {
        guard let dir = SnapshotTests.outputDir else { return }
        let waits = CloudShopDeletion.Status(pending: true, shopName: "Najd Prints",
                                             requestedAt: "2026-12-09T10:00:00.000Z",
                                             deleteAfter: "2026-12-23T10:00:00.000Z", canCancel: true)
        for lang in ["en", "ar"] {
            let shop = Shop()
            await shop.load(.sample)
            shop.pretendsControl = true
            await shop.words.load(lang, engine: try KhaytEngine())
            for dark in [false, true] {
                shop.pretendsOwner = true
                try Self.capture(AnyView(CloudDeletionSettings(shop: shop, preset: .init(pending: false))),
                                 name: "A-owner", lang: lang, dark: dark, dir: dir)
                try Self.capture(AnyView(CloudDeletionSettings(shop: shop, preset: waits)),
                                 name: "C-owner-waiting", lang: lang, dark: dark, dir: dir)
                try Self.capture(AnyView(DeleteShopSheet(shop: shop) { _ in }),
                                 name: "B-sheet", lang: lang, dark: dark, dir: dir)
                shop.pretendsOwner = false
                try Self.capture(AnyView(CloudDeletionSettings(shop: shop, preset: .init(pending: true,
                                         deleteAfter: "2026-12-23T10:00:00.000Z", canCancel: false))),
                                 name: "D-member-waiting", lang: lang, dark: dark, dir: dir)
            }
        }
    }

    /// Synchronous: `RunLoop.run` is unavailable from async code.
    static func capture(_ view: AnyView, name: String, lang: String, dark: Bool, dir: URL) throws {
        let size = CGSize(width: 560, height: 520)
        let rtl = lang == "ar"
        let host = NSHostingView(rootView: VStack(alignment: .leading, spacing: 12) {
            view
            Spacer(minLength: 0)
        }
        .padding(20)
        .frame(width: size.width, height: size.height, alignment: .topLeading)
        .environment(\.layoutDirection, rtl ? .rightToLeft : .leftToRight)
        .environment(\.colorScheme, dark ? .dark : .light)
        .background(Khayt.ground))
        host.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        host.userInterfaceLayoutDirection = rtl ? .rightToLeft : .leftToRight
        host.frame = NSRect(origin: .zero, size: size)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        host.layoutSubtreeIfNeeded()
        guard let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { return }
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try #require(rep.representation(using: .png, properties: [:]))
        try png.write(to: dir.appending(path: "cloud-delete-\(name)-\(lang)-\(dark ? "dark" : "light").png"))
    }
}
