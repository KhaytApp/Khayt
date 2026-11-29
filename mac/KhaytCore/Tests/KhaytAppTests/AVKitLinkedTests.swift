import AppKit
import Foundation
import Testing
@testable import KhaytApp

/// "Watch timelapse" quit the app (Turki's U1 test, Nov 29): SwiftUI's
/// `VideoPlayer` is an `AVPlayerView` underneath, and the app linked only
/// `_AVKit_SwiftUI`, never AVKit itself, so the runtime could not resolve the
/// class and trapped ("failed to demangle superclass of VideoPlayerView").
/// Latent since #2025; shipped in beta.43.
@MainActor
struct AVKitLinkedTests {

    @Test("the app target links AVKit by name, and the app build refuses a binary without it")
    func declared() throws {
        let pkg = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent()
        let manifest = try String(contentsOf: pkg.appending(path: "Package.swift"), encoding: .utf8)
        let app = try #require(manifest.range(of: #".executableTarget(name: "KhaytApp""#))
        let next = manifest.range(of: ".executableTarget(", range: app.upperBound..<manifest.endIndex)?.lowerBound ?? manifest.endIndex
        #expect(manifest[app.lowerBound..<next].contains(#".linkedFramework("AVKit")"#))
        let makeApp = try String(contentsOf: pkg.deletingLastPathComponent().appending(path: "make-app.sh"), encoding: .utf8)
        #expect(makeApp.contains("/AVKit.framework/"))
    }

    @Test("the player's class is there at run time")
    func resolves() {
        #expect(NSClassFromString("AVPlayerView") != nil)
    }
}
