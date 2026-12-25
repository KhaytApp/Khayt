import AppKit
import SwiftUI
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// Pictures of a job with a Tabby payment held off it (#3141), en/ar ×
/// light/dark, through a never-shown offscreen `NSHostingView`. Writes only
/// when `KHAYT_SNAPSHOT_DIR` is set.
@Suite(.serialized) @MainActor
struct BnplHeldSnapshots {
    @Test("the held-link row on the job page")
    func heldRow() async throws {
        guard let dir = SnapshotTests.outputDir else { return }
        for lang in ["en", "ar"] {
            let shop = Shop()
            await shop.load(.sample)
            shop.pretendsControl = true   // as the app's own snapshot mode: the buttons show
            await shop.words.load(lang, engine: try KhaytEngine())
            var job = try #require(shop.orders.first)
            job.heldBnpl = [Order.HeldBnpl(provider: "tabby", id: "pay_tabby_1", amount: 1000, currency: "SAR")]
            for dark in [false, true] {
                try Self.capture(job: job, shop: shop, lang: lang, dark: dark, dir: dir)
            }
        }
    }

    /// Synchronous: `RunLoop.run` is unavailable from async code.
    static func capture(job: Order, shop: Shop, lang: String, dark: Bool, dir: URL) throws {
        let size = CGSize(width: 640, height: 1500)
        let rtl = lang == "ar"
        let host = NSHostingView(rootView: VStack(spacing: 0) {
            JobDetail(job: job, shop: shop, split: nil, embedded: true)
            Spacer(minLength: 0)
        }
        .padding(16)
        .frame(width: size.width, height: size.height, alignment: .top)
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
        try png.write(to: dir.appending(path: "bnpl-held-\(lang)-\(dark ? "dark" : "light").png"))
    }
}
