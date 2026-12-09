import AppKit
import Foundation
import SwiftUI
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// Turki: "why when signing into cloud it asks for server?" A Mac signs in to
/// Khayt Cloud unless the shop runs its own; the address hides behind "Use my
/// own server" and opens by itself only for an address of the shop's own.
struct CloudSignInDefaultTests {
    @Test("the default is Khayt Cloud, the desktop's and the phone's")
    func defaultIsKhaytCloud() {
        #expect(Shop.defaultCloudURL == "https://cloud.khaytapp.com")
    }

    @Test("the disclosure opens only on a saved address of the shop's own")
    func opensOnlyForOwnServer() {
        #expect(!CloudSignInSheet.opensOwnServer(saved: nil))
        #expect(!CloudSignInSheet.opensOwnServer(saved: ""))
        #expect(!CloudSignInSheet.opensOwnServer(saved: "  "))
        #expect(!CloudSignInSheet.opensOwnServer(saved: "https://cloud.khaytapp.com"))
        #expect(!CloudSignInSheet.opensOwnServer(saved: "https://cloud.khaytapp.com/"))
        #expect(!CloudSignInSheet.opensOwnServer(saved: " HTTPS://Cloud.KhaytApp.com "))
        #expect(CloudSignInSheet.opensOwnServer(saved: "https://cloud.my-workshop.example"))
    }

    @Test("closed, the Mac signs in to Khayt Cloud whatever was typed; open, to the typed address")
    func signInURL() {
        #expect(CloudSignInSheet.signInURL(ownServer: false, typed: "https://elsewhere.example") == "https://cloud.khaytapp.com")
        #expect(CloudSignInSheet.signInURL(ownServer: true, typed: " https://cloud.my-workshop.example ") == "https://cloud.my-workshop.example")
        #expect(CloudSignInSheet.signInURL(ownServer: true, typed: "").isEmpty, "open and empty: nothing to sign in to, Sign in stays off")
    }
}

/// The sheet's pictures, en/ar × closed/own server, through an NSHostingView
/// in a window that is never shown. Writes only when KHAYT_SNAPSHOT_DIR is set.
@Suite(.serialized) @MainActor
struct CloudSignInSnapshots {
    private func capture(_ view: some View, to file: URL, size: CGSize, rtl: Bool) {
        let host = NSHostingView(rootView: view
            .frame(width: size.width, height: size.height, alignment: .top)
            .environment(\.layoutDirection, rtl ? .rightToLeft : .leftToRight)
            .background(Khayt.ground))
        host.appearance = NSAppearance(named: .aqua)
        host.userInterfaceLayoutDirection = rtl ? .rightToLeft : .leftToRight
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = host.appearance
        window.contentView = host
        host.frame = NSRect(origin: .zero, size: size)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        host.layoutSubtreeIfNeeded()
        guard let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { return }
        host.cacheDisplay(in: host.bounds, to: rep)
        guard let png = rep.representation(using: .png, properties: [:]) else { return }
        try? png.write(to: file)
    }

    @Test("the sign-in sheet as framed (p42)")
    func pictures() async throws {
        guard let dir = SnapshotTests.outputDir else { return }
        for lang in ["en", "ar"] {
            let shop = Shop()
            await shop.words.load(lang, engine: try KhaytEngine())
            for own in [false, true] {
                capture(CloudSignInSheet(shop: shop,
                                         savedURLForSnapshot: own ? "https://cloud.my-workshop.example" : nil),
                        to: dir.appending(path: "cloud-sign-in-\(own ? "own" : "default")-\(lang).png"),
                        size: CGSize(width: 460, height: own ? 520 : 440), rtl: lang == "ar")
            }
        }
    }
}
