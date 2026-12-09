import Foundation
import AppKit
import SwiftUI
import Testing
import KhaytCore
@testable import KhaytApp

/// The statement's period sheet (Figma page 34, 279:221), photographed in a
/// real window: `ImageRenderer` draws the segmented picker and the date
/// fields as "no entry" placeholders. Only when KHAYT_SNAPSHOT_DIR is set.
@Suite(.serialized) @MainActor
struct StatementPeriodSnapshotTests {

    private func hosted(_ view: some View, _ name: String, _ size: CGSize) {
        guard let dir = SnapshotTests.outputDir else { return }
        let rtl = Direction.rtlLanguages.contains(Direction.shopLanguage())
        let host = NSHostingView(rootView: view
            .environment(\.layoutDirection, rtl ? .rightToLeft : .leftToRight)
            .frame(width: size.width, height: size.height)
            .background(Khayt.surface))
        host.appearance = NSAppearance(named: .aqua)
        // AppKit controls (the segmented picker) take their direction from
        // the view, not from SwiftUI's environment — as the real window's do.
        host.userInterfaceLayoutDirection = rtl ? .rightToLeft : .leftToRight
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = host
        host.frame = NSRect(origin: .zero, size: size)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        guard let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { return }
        host.cacheDisplay(in: host.bounds, to: rep)
        try? rep.representation(using: .png, properties: [:])?
            .write(to: dir.appending(path: name + ".png"))
    }

    @Test("frames A and C: Last 3 months, and a start after the end")
    func photographs() async throws {
        guard SnapshotTests.outputDir != nil else { return }
        let shop = Shop()
        await shop.load(.sample)
        let size = CGSize(width: StatementPeriodForm.width, height: 300)
        if let from = Order.day("2026-09-04"), let to = Order.day("2026-12-04") {
            hosted(StatementPeriodForm(shop: shop, name: "Lina Al-Harbi", start: (from, to),
                                       cancel: {}, print: { _ in }), "34a-statement-period", size)
        }
        if let from = Order.day("2026-12-10"), let to = Order.day("2026-12-04") {
            hosted(StatementPeriodForm(shop: shop, name: "Lina Al-Harbi", start: (from, to),
                                       cancel: {}, print: { _ in }), "34c-statement-bad-range",
                   CGSize(width: StatementPeriodForm.width, height: 340))
        }
    }
}
