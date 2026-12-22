import AppKit
import SwiftUI
import Testing
@testable import KhaytApp

/// Why six Mac views never loaded, measured on macOS rather than assumed from the iPhone (Dec 9): a
/// `.task` on a `Group { if … }` whose `if` is false never runs anywhere a real screen puts it — in a
/// VStack, in a Form row, as a Form section — so a view that loaded its own content that way showed
/// nothing, ever. (It does run as a window's root view, which is why a quick probe can mislead.)
///
/// The fix the six use, also measured: the load moves to the parent, onto a view it always draws, and
/// the child is handed the value. A zero-size anchor in the child would run, but it costs the parent
/// one spacing step; the hoist costs nothing. Windowless (a never-shown NSHostingView).
@Suite(.serialized) @MainActor
struct TaskAnchorTests {
    final class Ran { var count = 0 }

    /// The old shape: the child loads itself from an empty Group.
    struct SelfLoading: View {
        let ran: Ran
        @State private var loaded = false
        var body: some View {
            Group { if loaded { Text("loaded") } }
                .task { ran.count += 1; loaded = true }
        }
    }
    /// The new shape's child: it draws what it is given.
    struct Given: View {
        let loaded: Bool
        var body: some View { Group { if loaded { Text("loaded") } } }
    }
    /// The new shape's parent: the load on a view that is always drawn.
    struct Hoisting<Content: View>: View {
        let ran: Ran
        @ViewBuilder let content: (Bool) -> Content
        @State private var loaded = false
        var body: some View {
            content(loaded).task { ran.count += 1; loaded = true }
        }
    }

    static func run<V: View>(_ view: V) {
        let host = NSHostingView(rootView: view.frame(width: 400, height: 300))
        host.frame = NSRect(x: 0, y: 0, width: 400, height: 300)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.4))
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))
    }

    @Test("a child loading itself from an empty Group never loads, in a stack, a Form row or a Form section")
    func selfLoadingNeverRuns() {
        let stack = Ran(), row = Ran(), section = Ran()
        Self.run(VStack(spacing: 10) { Text("a"); SelfLoading(ran: stack); Text("b") })
        Self.run(Form { Section { Text("a"); SelfLoading(ran: row) } }.formStyle(.grouped))
        Self.run(Form { Section { Text("a") }; Group { SelfLoading(ran: section) }; Section { Text("b") } }.formStyle(.grouped))
        #expect(stack.count == 0)
        #expect(row.count == 0)
        #expect(section.count == 0)
    }

    @Test("the same load hoisted onto the parent's always-drawn view runs, in each of those places")
    func hoistedRuns() {
        let stack = Ran(), row = Ran(), section = Ran()
        Self.run(Hoisting(ran: stack) { loaded in VStack(spacing: 10) { Text("a"); Given(loaded: loaded); Text("b") } })
        Self.run(Hoisting(ran: row) { loaded in Form { Section { Text("a"); Given(loaded: loaded) } }.formStyle(.grouped) })
        Self.run(Hoisting(ran: section) { loaded in
            Form { Section { Text("a") }; Given(loaded: loaded); Section { Text("b") } }.formStyle(.grouped)
        })
        #expect(stack.count == 1)
        #expect(row.count == 1)
        #expect(section.count == 1)
    }

    @Test("the hoist costs no layout; a zero-size anchor in the child would cost a spacing step")
    func hoistCostsNothing() {
        func height<V: View>(_ v: V) -> CGFloat { NSHostingView(rootView: v.frame(width: 300)).fittingSize.height }
        let before = height(VStack(spacing: 10) { Text("a"); SelfLoading(ran: Ran()); Text("b") })
        let after = height(VStack(spacing: 10) { Text("a"); Given(loaded: false); Text("b") })
        let anchored = height(VStack(spacing: 10) {
            Text("a"); Color.clear.frame(width: 0, height: 0).task {}; Text("b")
        })
        #expect(after == before)
        #expect(anchored > before)
    }
}
