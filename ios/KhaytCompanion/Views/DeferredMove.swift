import SwiftUI
import UIKit

/// A stage move held back under an Undo toast (UI review Dec 13, J4/H10).
///
/// A move can text the customer and deduct filament, which no Undo could take
/// back, so it is not written and then reversed: it WAITS. Nothing reaches the
/// book or the Mac until the toast goes (5 s, longer with VoiceOver), the
/// screen is left, or the app goes to the background; Undo drops it. A second
/// move while one waits sends the first at once.
@MainActor
final class DeferredMove: ObservableObject {
    struct Pending: Equatable {
        let orderId: String
        let reference: String
        let to: String
    }

    @Published private(set) var pending: Pending?
    private var timer: Task<Void, Never>?
    private var commit: (() async -> Void)?
    /// How long the toast waits (tests shorten it).
    var delay: Duration = UIAccessibility.isVoiceOverRunning ? .seconds(12) : .seconds(5)

    /// Hold `move` under the toast; the one already waiting is sent first.
    ///
    /// The new move is in place BEFORE the waiting one is awaited (release
    /// review, Dec 18): a third swipe during that await sends this one and
    /// takes its place, instead of being overwritten when the await returns.
    func start(_ p: Pending, move: @escaping () async -> Void) async {
        timer?.cancel()
        timer = nil
        let previous = commit
        generation += 1
        let mine = generation
        pending = p
        commit = move
        if let previous { await previous() }
        // Replaced, sent or undone meanwhile: that one owns the toast now.
        guard generation == mine, commit != nil else { return }
        timer = Task { [weak self] in
            guard let self, (try? await Task.sleep(for: self.delay)) != nil else { return }
            // Not cancelled from inside: the move's own requests run in this task.
            self.timer = nil
            await self.send()
        }
    }

    /// Which `start` holds the toast.
    private var generation = 0

    /// Undo: nothing was written, nothing is.
    func undo() {
        timer?.cancel()
        timer = nil
        commit = nil
        pending = nil
    }

    /// Send the waiting move now (the toast ran out, the screen was left, or
    /// the app went to the background).
    func send() async {
        timer?.cancel()
        timer = nil
        guard let move = commit else { pending = nil; return }
        commit = nil
        pending = nil
        await move()
    }

    /// Whether a stage dot's move waits under Undo (one stage forward along
    /// the track) or is asked first (backwards, a jump, or off the track).
    enum Gate: Equatable { case undo, ask }

    nonisolated static let track = ["pending", "printing", "post", "qc", "completed"]

    nonisolated static func gate(from: String, to: String) -> Gate {
        guard let a = track.firstIndex(of: from), let b = track.firstIndex(of: to), b == a + 1 else { return .ask }
        return .undo
    }

    /// The stage's name, in the app's language.
    nonisolated static func stageName(_ status: String) -> String {
        let key = "status.\(status)"
        let said = L10n.tr(key)
        return said == key ? (OrderStatus(rawValue: status)?.label ?? status) : said
    }
}

/// "J-1042 moves to Printing · Undo", over the bottom of a list or page.
struct UndoMoveToast: View {
    @ObservedObject var moves: DeferredMove

    var body: some View {
        Group {
            if let p = moves.pending {
                HStack(spacing: 12) {
                    Text(L10n.format("move.undo_toast", p.reference, DeferredMove.stageName(p.to)))
                        .font(.khayt(14, .medium, relativeTo: .subheadline))
                        .foregroundStyle(.white)
                        .lineLimit(2)
                    Spacer(minLength: 8)
                    Button(L10n.tr("move.undo")) {
                        moves.undo()
                        CompanionHaptics.success()
                    }
                    .font(.khayt(15, .bold, relativeTo: .subheadline))
                    .foregroundStyle(Color(red: 0.55, green: 0.75, blue: 1))
                    .tapTarget()
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .background(KhaytDesign.ink, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                .padding(.horizontal, 16)
                .padding(.bottom, 12)
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .accessibilityElement(children: .contain)
                .onAppear {
                    UIAccessibility.post(notification: .announcement,
                                         argument: L10n.format("move.undo_toast", p.reference, DeferredMove.stageName(p.to)))
                }
            }
        }
        .animation(.easeOut(duration: 0.2), value: moves.pending)
    }
}

/// The swipe hint above a list of job cards, until the first swipe.
struct SwipeHint: View {
    @AppStorage("KhaytSwipeHintSeen") private var seen = false

    var body: some View {
        if !seen {
            HStack(spacing: 8) {
                Image(systemName: "arrow.forward")
                    .font(.khayt(12, .semibold, relativeTo: .caption))
                    .accessibilityHidden(true)
                Text(L10n.tr("pulse.swipe_hint"))
                    .font(.khayt(12.5, .medium, relativeTo: .caption))
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(KhaytDesign.textDim)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
        }
    }

    /// The first swipe was made: the hint has done its job.
    static func swiped() { UserDefaults.standard.set(true, forKey: "KhaytSwipeHintSeen") }
}

/// The toast over a screen that holds moves, and the move sent when the
/// screen is left or the app goes to the background (never lost to a switch).
private struct DefersMoves: ViewModifier {
    @ObservedObject var moves: DeferredMove
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content
            .safeAreaInset(edge: .bottom, spacing: 0) { UndoMoveToast(moves: moves) }
            .onDisappear { Task { await moves.send() } }
            .onChange(of: phase) { _, now in
                if now != .active { Task { await moves.send() } }
            }
    }
}

extension View {
    func defersMoves(_ moves: DeferredMove) -> some View { modifier(DefersMoves(moves: moves)) }
}
