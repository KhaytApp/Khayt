import AppKit
import SwiftUI

/// ── ON SCREEN MEANS SEEN (Dec 19) ────────────────────────────────────────
///
/// A camera tile used to count as watched from `.onAppear` to `.onDisappear`.
/// SwiftUI sends neither when the window is minimised, hidden (⌘H), covered
/// by other windows, or the screen is locked. Khayt reopens on the screen it
/// was quit on, so a Mac left on Machines asked Big U1 for `start_monitor`
/// every minute, all day, with nobody looking (464 times on beta.46, by the
/// iPhone lane's count), and fetched the still every 2 s.
///
/// `.whileSeen(on:off:)` calls `on` when the view is in the hierarchy AND
/// its window is seen, and `off` when either stops, each exactly once per
/// change. Seen is `WindowSeen.isSeen`: visible, not minimised, the app not
/// hidden, and some of the window not covered (`occlusionState.visible`, which
/// is also off when the screen is locked or the display sleeps). Coming back
/// calls `on` again, which asks the camera at once.
///
/// The rule is an environment value so a test can host a tile in a window it
/// never shows and still say "seen"; the app never sets it.
enum WindowSeen {
    @MainActor static func isSeen(_ window: NSWindow) -> Bool {
        window.isVisible && !window.isMiniaturized && !NSApp.isHidden
            && window.occlusionState.contains(.visible)
    }
}

private struct WindowSeenRuleKey: EnvironmentKey {
    static let defaultValue: @MainActor @Sendable (NSWindow) -> Bool = { WindowSeen.isSeen($0) }
}

extension EnvironmentValues {
    var windowSeenRule: @MainActor @Sendable (NSWindow) -> Bool {
        get { self[WindowSeenRuleKey.self] }
        set { self[WindowSeenRuleKey.self] = newValue }
    }
}

extension View {
    /// `on` while this view is shown in a window someone can see; `off` when
    /// that stops (see `WindowSeen`).
    func whileSeen(on: @escaping @MainActor () -> Void, off: @escaping @MainActor () -> Void) -> some View {
        modifier(WhileSeen(on: on, off: off))
    }
}

/// The window a view sits in, held weakly.
@MainActor final class WindowBox {
    weak var window: NSWindow?
}

private struct WhileSeen: ViewModifier {
    let on: @MainActor () -> Void
    let off: @MainActor () -> Void
    @Environment(\.windowSeenRule) private var rule
    @State private var box = WindowBox()
    @State private var inHierarchy = false
    @State private var active = false

    func body(content: Content) -> some View {
        content
            .background(WindowFinder { window in
                guard box.window !== window else { return }
                box.window = window
                recheck()
            })
            .onAppear { inHierarchy = true; recheck() }
            .onDisappear { inHierarchy = false; recheck() }
            .onReceive(NotificationCenter.default.publisher(for: NSWindow.didChangeOcclusionStateNotification)) { mine($0) }
            .onReceive(NotificationCenter.default.publisher(for: NSWindow.didMiniaturizeNotification)) { mine($0) }
            .onReceive(NotificationCenter.default.publisher(for: NSWindow.didDeminiaturizeNotification)) { mine($0) }
            .onReceive(NotificationCenter.default.publisher(for: NSWindow.willCloseNotification)) { note in
                // Closing: off now, whether or not SwiftUI sends onDisappear.
                guard let window = note.object as? NSWindow, window === box.window else { return }
                box.window = nil
                recheck()
            }
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.didHideNotification)) { _ in recheck() }
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.didUnhideNotification)) { _ in recheck() }
    }

    private func mine(_ note: Notification) {
        guard let window = note.object as? NSWindow, window === box.window else { return }
        recheck()
    }

    private func recheck() {
        let want = inHierarchy && (box.window.map { rule($0) } ?? false)
        guard want != active else { return }
        active = want
        if want { on() } else { off() }
    }
}

/// Reports the window its view lands in (nil when it leaves one).
private struct WindowFinder: NSViewRepresentable {
    let found: @MainActor (NSWindow?) -> Void

    func makeNSView(context: Context) -> Probe {
        let view = Probe()
        view.found = found
        return view
    }

    func updateNSView(_ view: Probe, context: Context) { view.found = found }

    final class Probe: NSView {
        var found: (@MainActor (NSWindow?) -> Void)?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            let window = self.window
            // Not inside SwiftUI's own update pass.
            DispatchQueue.main.async { [weak self] in self?.found?(window) }
        }
    }
}
