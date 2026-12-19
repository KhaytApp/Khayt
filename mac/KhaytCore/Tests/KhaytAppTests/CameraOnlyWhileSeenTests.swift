import AppKit
import Foundation
import SwiftUI
import Testing
import KhaytCore
@testable import KhaytApp

/// A camera is watched only while its window is SEEN (WhileSeen.swift, Dec 19):
/// Big U1 was asked `start_monitor` every minute all day by a Mac left on
/// Machines, minimised or behind other windows.
///
/// HOSTS VIEWS IN WINDOWS: never ordered on screen, but kept to CI all the
/// same (the local full run skips it, like every window-hosting suite).
@MainActor
@Suite(.serialized)
struct CameraOnlyWhileSeenTests {

    /// Whether the window counts as seen, as the test says.
    final class Seen: @unchecked Sendable { var value = true }

    final class Calls { var on = 0; var off = 0 }

    /// A view with `.whileSeen` in a borderless window that is never shown.
    static func host(_ seen: Seen, _ calls: Calls) -> (NSWindow, NSHostingView<AnyView>) {
        let view = AnyView(Color.clear.frame(width: 80, height: 60)
            .whileSeen(on: { calls.on += 1 }, off: { calls.off += 1 })
            .environment(\.windowSeenRule, { _ in seen.value }))
        let size = NSRect(x: 0, y: 0, width: 80, height: 60)
        let host = NSHostingView(rootView: view)
        let window = NSWindow(contentRect: size, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        host.frame = size
        host.layoutSubtreeIfNeeded()
        return (window, host)
    }

    /// Let the main run loop turn until `done`, or 3 s.
    static func settle(_ done: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(3)
        while !done(), Date() < deadline { try await Task.sleep(for: .milliseconds(20)) }
        try await Task.sleep(for: .milliseconds(60))
    }

    @Test("seen: watched once; covered or minimised: let go once; back: watched again")
    func followsTheWindow() async throws {
        let seen = Seen(), calls = Calls()
        let (window, _) = Self.host(seen, calls)
        try await Self.settle { calls.on > 0 }
        #expect(calls.on == 1 && calls.off == 0)

        seen.value = false
        NotificationCenter.default.post(name: NSWindow.didChangeOcclusionStateNotification, object: window)
        try await Self.settle { calls.off > 0 }
        #expect(calls.on == 1 && calls.off == 1, "covered: let go")

        // The same notification again changes nothing: one call per change.
        NotificationCenter.default.post(name: NSWindow.didChangeOcclusionStateNotification, object: window)
        try await Self.settle { false }
        #expect(calls.off == 1)

        seen.value = true
        NotificationCenter.default.post(name: NSWindow.didDeminiaturizeNotification, object: window)
        try await Self.settle { calls.on > 1 }
        #expect(calls.on == 2, "back: watched again")

        seen.value = false
        NotificationCenter.default.post(name: NSApplication.didHideNotification, object: NSApp)
        try await Self.settle { calls.off > 1 }
        #expect(calls.off == 2, "the app hidden: let go")

        // Another window's change is not this one's.
        seen.value = true
        let other = NSWindow(contentRect: .zero, styleMask: [.borderless], backing: .buffered, defer: false)
        other.isReleasedWhenClosed = false
        NotificationCenter.default.post(name: NSWindow.didChangeOcclusionStateNotification, object: other)
        try await Self.settle { false }
        #expect(calls.on == 2, "another window's notification is ignored")
        window.contentView = nil
    }

    @Test("closing the window lets the camera go, and nothing renews after")
    func closingLetsGo() async throws {
        let seen = Seen(), calls = Calls()
        let (window, _) = Self.host(seen, calls)
        try await Self.settle { calls.on > 0 }
        #expect(calls.on == 1)
        window.close()
        try await Self.settle { calls.off > 0 }
        #expect(calls.on == 1 && calls.off == 1, "closed: let go exactly once")
    }

    @Test("a window nobody can see (never shown) never watches, by the real rule")
    func neverShownNeverWatches() async throws {
        let calls = Calls()
        let view = AnyView(Color.clear.frame(width: 80, height: 60)
            .whileSeen(on: { calls.on += 1 }, off: { calls.off += 1 }))
        let size = NSRect(x: 0, y: 0, width: 80, height: 60)
        let host = NSHostingView(rootView: view)
        let window = NSWindow(contentRect: size, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        host.frame = size
        host.layoutSubtreeIfNeeded()
        try await Self.settle { false }
        #expect(!WindowSeen.isSeen(window))
        #expect(calls.on == 0, "a window that is not on screen is not watched")
        window.contentView = nil
    }

    @Test("the real camera: a seen tile counts, a covered one does not, a closed one leaves nothing")
    func theCameraCounts() async throws {
        let camera = Camera()
        let machine = try JSONDecoder().decode(Machine.self, from: Data(#"""
            {"id":"MACH-x","name":"X","status":"idle","webcam":{"enabled":true,"snapshotUrl":"http://192.0.2.1/s.jpg"}}
            """#.utf8))
        let shop = Shop()
        let seen = Seen()
        let view = AnyView(Color.clear.frame(width: 80, height: 60)
            .whileSeen(on: { camera.watch(machine, shop: shop) }, off: { camera.unwatch(machine.id) })
            .environment(\.windowSeenRule, { _ in seen.value }))
        let size = NSRect(x: 0, y: 0, width: 80, height: 60)
        let host = NSHostingView(rootView: view)
        let window = NSWindow(contentRect: size, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        host.frame = size
        host.layoutSubtreeIfNeeded()
        try await Self.settle { camera.shown[machine.id] != nil }
        #expect(camera.shown[machine.id] == 1)

        seen.value = false
        NotificationCenter.default.post(name: NSWindow.didMiniaturizeNotification, object: window)
        try await Self.settle { camera.shown[machine.id] == nil }
        #expect(camera.shown[machine.id] == nil, "minimised: not shown")
        #expect(camera.watchers[machine.id] == nil, "and no renewal held")

        seen.value = true
        NotificationCenter.default.post(name: NSWindow.didDeminiaturizeNotification, object: window)
        try await Self.settle { camera.shown[machine.id] != nil }
        #expect(camera.shown[machine.id] == 1)

        window.close()
        try await Self.settle { camera.shown[machine.id] == nil }
        #expect(camera.shown[machine.id] == nil, "closed: nothing left counting")
        #expect(camera.watchers[machine.id] == nil)
    }
}

/// Runs locally (no windows): every camera watch goes through `.whileSeen`.
struct CameraWatchSitesTests {
    @Test("no camera is watched from a bare onAppear any more")
    func everySiteUsesWhileSeen() throws {
        let app = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let files = try FileManager.default.contentsOfDirectory(atPath: app.path).filter { $0.hasSuffix(".swift") }
        var bare: [String] = []
        for file in files {
            let text = try String(contentsOf: app.appending(path: file), encoding: .utf8)
            for line in text.split(separator: "\n") where line.contains(".onAppear") &&
                (line.contains("camera.watch(") || line.contains("openLive(")) {
                bare.append("\(file): \(line.trimmingCharacters(in: .whitespaces))")
            }
        }
        #expect(bare.isEmpty, Comment(rawValue: bare.joined(separator: "\n")))
        let floor = try String(contentsOf: app.appending(path: "ShopFloor.swift"), encoding: .utf8)
        let light = try String(contentsOf: app.appending(path: "ChamberLight.swift"), encoding: .utf8)
        let live = try String(contentsOf: app.appending(path: "Camera.swift"), encoding: .utf8)
        #expect(floor.contains(".whileSeen(on: { camera.watch(machine, shop: shop) }"))
        #expect(light.contains(".whileSeen(on: { camera.watch(machine, shop: shop) }"))
        #expect(live.contains(".whileSeen(on: { shop.cameras.openLive(machine.id) }"))
    }
}
