import ActivityKit
import Combine
import Foundation
import KhaytCore

/// What the Live Activities should do, given what the printers say now.
///
/// The RULE is KhaytCore's `LiveActivityPlan`, the one the Mac's pushes use
/// too (`LiveActivityPush`, through Khayt Cloud). If the phone and the push
/// decided apart, the Lock Screen would say one thing while the app is open
/// and another once it closes. This is only the translation between the
/// phone's types and the shared ones, so the tests here hold the shared rule.
///
/// The rules themselves, briefly: a machine that drops out of the readings, or
/// whose poll failed (no state), has not ended; a paused print is still a
/// print; only one seen printing and then seen not printing has ended, with
/// the outcome `FinishDetector` would give it.
enum PrintActivityPlan {
    /// How long a card with no finish estimate stays fresh without a reading.
    static let staleWithoutEstimate: TimeInterval = 5 * 60

    /// When the card should go stale: the estimated finish, or — when the
    /// printer gives no time, or the estimate has passed — a few minutes from
    /// now, so a card nobody updates any more greys out instead of standing at
    /// its last percent for hours (push review, Mac M1 rule, Nov 13).
    static func staleDate(endsAt: Date?, now: Date = Date()) -> Date {
        let soon = now.addingTimeInterval(staleWithoutEstimate)
        guard let endsAt, endsAt > now else { return soon }
        return max(endsAt, soon)
    }
    typealias State = PrintActivityAttributes.ContentState

    enum Step: Equatable {
        case start(machineId: String, name: String, State)
        case update(machineId: String, State)
        case end(machineId: String, State)
    }

    static func steps(readings: [String: MachineLiveStatus], running: [String: State],
                      now: Date = Date()) -> [Step] {
        LiveActivityPlan.steps(readings: readings.mapValues(shared), running: running.mapValues(shared), now: now)
            .map { step in
                switch step {
                case let .start(id, name, s): return .start(machineId: id, name: name, phone(s))
                case let .update(id, s): return .update(machineId: id, phone(s))
                case let .end(id, s): return .end(machineId: id, phone(s))
                }
            }
    }

    static func worthSending(from a: State, to b: State) -> Bool {
        LiveActivityPlan.worthSending(from: shared(a), to: shared(b))
    }

    // MARK: - Translation

    static func shared(_ r: MachineLiveStatus) -> LiveActivityPlan.Reading {
        .init(name: r.name, state: r.state, progress: r.progress, filename: r.filename,
              timeRemaining: r.timeRemaining, error: r.error)
    }

    static func shared(_ s: State) -> LiveActivityPlan.State {
        .init(phase: LiveActivityPlan.Phase(rawValue: s.phase.rawValue) ?? .printing, job: s.job,
              progress: s.progress, startedAt: s.startedAt, endsAt: s.endsAt)
    }

    static func phone(_ s: LiveActivityPlan.State) -> State {
        State(phase: State.Phase(rawValue: s.phase.rawValue) ?? .printing, job: s.job,
              progress: s.progress, startedAt: s.startedAt, endsAt: s.endsAt)
    }
}

/// Starts, updates and ends one Live Activity per printing machine, from the
/// live readings the app already receives.
///
/// Apple lets an app START a Live Activity only while it is in the
/// foreground, which is also when readings arrive. While the app is closed,
/// Khayt Cloud moves them by ActivityKit push (`LiveActivityPush`), when the
/// phone is signed in to it. Otherwise the self-running countdown carries them.
@MainActor
final class PrintActivities {
    private var watching: AnyCancellable?
    private var switchedOff: AnyCancellable?
    private weak var printers: LivePrinters?
    private var holding = false
    private var arrivals: Task<Void, Never>?
    private let settings: ConnectionSettings
    let push: LiveActivityPush

    init(printers: LivePrinters, settings: ConnectionSettings, api: KhaytAPIClient) {
        self.settings = settings
        push = LiveActivityPush(api: api, enabled: { [weak settings] in settings?.liveActivities ?? false })
        api.liveActivityPush = push
        push.begin()
        self.printers = printers
        holdWatch()
        // One the cloud started while the app was closed.
        arrivals = Task { [weak self] in
            for await _ in Activity<PrintActivityAttributes>.activityUpdates { self?.holdWatch() }
        }
        watching = printers.$byMachine.dropFirst().sink { [weak self, weak printers] readings in
            guard let self, printers?.isLive == true else { return }
            Task { await self.apply(readings) }
        }
        switchedOff = settings.$liveActivities.dropFirst().removeDuplicates().sink { [weak self] on in
            guard let self else { return }
            Task {
                if on { await self.push.sendAll() } else { await self.push.withdrawStart(); await self.endAll() }
            }
        }
    }

    /// Still on the Lock Screen and still ours to move. `.stale` counts: the
    /// staleDate is the estimated finish, so a print that runs past its
    /// estimate turns stale — and when only `.active` counted, the phone
    /// stopped seeing it, never updated or ended it, and the card stood at
    /// its last percent long after the print was done (Oct 2026).
    nonisolated static func isRunning(_ state: ActivityState) -> Bool {
        state == .active || state == .stale
    }

    private func running() -> [String: Activity<PrintActivityAttributes>] {
        var out: [String: Activity<PrintActivityAttributes>] = [:]
        for a in Activity<PrintActivityAttributes>.activities where Self.isRunning(a.activityState) {
            out[a.attributes.machineId] = a
        }
        return out
    }

    /// Of the running cards, the ones that repeat a machine another card
    /// already shows: all but the one that started last. Two for one printer
    /// were seen on a Lock Screen (Dec 18); only one is ever moved, so the
    /// other would stand there unchanged. Ids and start times, for the tests.
    nonisolated static func extras(_ cards: [(id: String, machineId: String, startedAt: Date?)]) -> Set<String> {
        var keep: [String: (id: String, startedAt: Date?)] = [:]
        var extra = Set<String>()
        for c in cards {
            guard let k = keep[c.machineId] else { keep[c.machineId] = (c.id, c.startedAt); continue }
            if (c.startedAt ?? .distantPast) > (k.startedAt ?? .distantPast) {
                extra.insert(k.id); keep[c.machineId] = (c.id, c.startedAt)
            } else {
                extra.insert(c.id)
            }
        }
        return extra
    }

    /// Ends the repeats `extras` names, at once.
    private func endRepeats() async {
        let cards = Activity<PrintActivityAttributes>.activities.filter { Self.isRunning($0.activityState) }
        let extra = Self.extras(cards.map { ($0.id, $0.attributes.machineId, $0.content.state.startedAt) })
        for a in cards where extra.contains(a.id) { await a.end(nil, dismissalPolicy: .immediate) }
    }

    /// While a card is up, the app asks the printers whenever it is open, on
    /// any tab. Readings came only while a printer screen was showing, so a
    /// phone opened on Orders never heard the finish and left the card as it was.
    private func holdWatch() {
        let any = Activity<PrintActivityAttributes>.activities.contains { Self.isRunning($0.activityState) }
        guard any != holding else { return }
        holding = any
        if any { printers?.watch() } else { printers?.unwatch() }
    }

    func apply(_ readings: [String: MachineLiveStatus], now: Date = Date()) async {
        guard settings.liveActivities, ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        await endRepeats()
        let live = running()
        // A printer not heard from lately says nothing here: it neither
        // starts a card nor ends one (`LivePrinters.heard`).
        let heard = LivePrinters.heard(readings, now: now)
        for step in PrintActivityPlan.steps(readings: heard, running: live.mapValues(\.content.state), now: now) {
            switch step {
            case let .start(id, name, state):
                // Refused when Live Activities are off for the app or the
                // system's limit is reached; the print carries on regardless.
                // `.token`: the cloud can then move it with the app closed.
                if let started = try? Activity.request(attributes: PrintActivityAttributes(machineId: id, machineName: name),
                                                       content: ActivityContent(state: state, staleDate: PrintActivityPlan.staleDate(endsAt: state.endsAt, now: now)),
                                                       pushType: .token) {
                    push.watch(started)
                }
            case let .update(id, state):
                await live[id]?.update(ActivityContent(state: state, staleDate: PrintActivityPlan.staleDate(endsAt: state.endsAt, now: now)))
            case let .end(id, state):
                // Left on the Lock Screen a while, so the result is seen.
                await live[id]?.end(ActivityContent(state: state, staleDate: nil),
                                    dismissalPolicy: .after(now.addingTimeInterval(30 * 60)))
            }
        }
        holdWatch()
    }

    /// "Hide job names on the lock screen" changed: every running card is
    /// drawn again now, with what it already says. The views read the setting
    /// as they draw, and a paused or waiting print can go a long time without
    /// a new reading (release review L2, Nov 26).
    func redraw() async {
        for a in Activity<PrintActivityAttributes>.activities where Self.isRunning(a.activityState) {
            await a.update(ActivityContent(state: a.content.state, staleDate: a.content.staleDate))
        }
    }

    /// Switched off in Settings: every running one goes at once.
    func endAll() async {
        for a in Activity<PrintActivityAttributes>.activities { await a.end(nil, dismissalPolicy: .immediate) }
        holdWatch()
    }
}
