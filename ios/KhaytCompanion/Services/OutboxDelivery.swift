import BackgroundTasks
import Combine
import Foundation
import Network
import UIKit

/// Edits made on this phone go out without the app open (Dec 3 review, item 4).
///
/// Until now the outbox was sent only from the app in front: an edit made
/// offline waited for the next time someone opened Khayt, which could be
/// hours. Now, three ways, all through the one sender (`deliverPending`,
/// one round at a time):
///
/// - **Leaving the app** with edits waiting: sent at once, in the half-minute
///   iOS gives an app going to the background.
/// - **A background refresh** (`com.khaytapp.companion.outbox`). It is asked
///   for BEFORE each send, not after (#2942 read, D1): a send to a Mac that is
///   not there outlasts the time iOS gives, the app is suspended mid-round,
///   and a request made after it would never be made. It is cancelled when
///   the outbox drains. Edits that do not go wait longer each time (5 min,
///   30 min, 2 h, 6 h), back to 5 min once any go (D6).
/// - **The network coming back** while the app is alive — or Wi-Fi joined
///   after cellular, which never stops being "satisfied" (D4) — sent once it
///   has held for a moment, not on every wobble.
///
/// iOS ending the background time cancels the round, and its requests with
/// it, so the app ends on time instead of being killed (D2).
///
/// Nothing here decides WHERE an edit goes (the Mac, else the cloud), or what
/// is sent: that is `deliverPending`'s, as when the app is open. Only edits
/// this phone can deliver count (`sendablePending`): a floor phone's
/// stranded ones would ask for a refresh forever.
@MainActor
final class OutboxDelivery {
    static let shared = OutboxDelivery()
    /// The background refresh's identifier (Info.plist `BGTaskSchedulerPermittedIdentifiers`).
    static let refreshTask = "com.khaytapp.companion.outbox"
    /// How long after each send that left edits waiting the next refresh is
    /// asked for: further apart each time, back to the first once any go.
    static let backoff: [TimeInterval] = [5 * 60, 30 * 60, 2 * 3600, 6 * 3600]
    static var refreshAfter: TimeInterval { backoff[0] }
    /// How long the network must have been back before the edits go.
    nonisolated(unsafe) static var settle: Duration = .seconds(2)
    /// Where the backoff step is kept: a refresh can start a fresh process.
    static let stepKey = "khayt.outbox.backoffStep"

    private var monitor: NWPathMonitor?
    private var last: (status: NWPath.Status, wifi: Bool)?
    private var debounce: Task<Void, Never>?

    /// The sender. Tests replace it.
    var deliver: () async -> Void = {}
    /// Edits waiting that this phone can deliver. Tests replace it.
    var waiting: () -> Int = { 0 }
    /// Counts the outbox afresh: a refresh can be a cold launch, where the
    /// count read so far is 0 (#2942 read, N1). Tests replace it.
    var recount: () async -> Void = {}
    /// Asks iOS for the background refresh. Tests replace it.
    var submit: (Date) -> Void = { earliest in
        let request = BGAppRefreshTaskRequest(identifier: OutboxDelivery.refreshTask)
        request.earliestBeginDate = earliest
        try? BGTaskScheduler.shared.submit(request)
    }
    /// Withdraws it: nothing is left to send. Tests replace it.
    var cancel: () -> Void = { BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: OutboxDelivery.refreshTask) }
    /// The background time iOS gives an app leaving the screen. Tests replace both.
    var beginBackgroundTime: (@escaping @MainActor () -> Void) -> UIBackgroundTaskIdentifier = { expired in
        UIApplication.shared.beginBackgroundTask(withName: "Khayt outbox") { MainActor.assumeIsolated { expired() } }
    }
    var endBackgroundTime: (UIBackgroundTaskIdentifier) -> Void = { UIApplication.shared.endBackgroundTask($0) }
    var defaults: UserDefaults = .standard

    private var watch: AnyCancellable?
    /// Nil until the outbox has been counted for real: the 0 a cold launch
    /// starts with, and the launch count itself, are not "a new edit" (N4).
    private var lastCount: Int?
    /// Bumped whenever the outbox grows: a new edit (N2).
    private var grew = 0

    func start(api: KhaytAPIClient) {
        deliver = { [weak api] in await api?.deliverPending() }
        waiting = { [weak api] in api?.sendablePending ?? 0 }
        recount = { [weak api] in await api?.refreshPendingCount() }
        // The count is real from launch on, not only after a first edit (N1),
        // and is where "grew" is measured from.
        Task { await seed() }
        watch = api.$pendingCount.removeDuplicates().sink { [weak self] count in
            MainActor.assumeIsolated { self?.countChanged(count) }
        }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let status = path.status, wifi = path.usesInterfaceType(.wifi)
            Task { @MainActor in self?.pathChanged(status, wifi: wifi) }
        }
        monitor.start(queue: DispatchQueue(label: "khayt.outbox.path"))
        self.monitor = monitor
    }

    /// The network's state changed. Back to `satisfied` from anything else,
    /// or onto Wi-Fi from cellular, with edits waiting: sent once it has held
    /// for `settle`. The first reading is the app opening, not a return.
    func pathChanged(_ status: NWPath.Status, wifi: Bool = false) {
        let before = last
        last = (status, wifi)
        guard status == .satisfied else { debounce?.cancel(); return }
        guard let before else { return }
        let back = before.status != .satisfied
        let joinedWifi = wifi && !before.wifi
        guard back || joinedWifi, waiting() > 0 else { return }
        debounce?.cancel()
        debounce = Task { [weak self] in
            try? await Task.sleep(for: Self.settle)
            guard !Task.isCancelled, let self else { return }
            await self.deliver()
        }
    }

    /// The app is going to the background: the refresh asked for first, then
    /// the edits sent inside the time iOS gives; the round is cancelled when
    /// that time runs out.
    func enteredBackground(now: Date = Date()) {
        guard waiting() > 0 else { return }
        askForRefresh(now: now)
        var assertion = UIBackgroundTaskIdentifier.invalid
        var round: Task<Void, Never>?
        assertion = beginBackgroundTime { [weak self] in
            round?.cancel()
            if assertion != .invalid { self?.endBackgroundTime(assertion); assertion = .invalid }
        }
        round = Task { [weak self] in
            guard let self else { return }
            await self.sendAndSettle(now: now)
            if assertion != .invalid { self.endBackgroundTime(assertion); assertion = .invalid }
        }
    }

    /// The outbox count moved, from any path (#2942 read, N2): drained, the
    /// backoff starts again and the refresh is withdrawn; grown (a new edit),
    /// the backoff starts again too.
    func countChanged(_ count: Int) {
        guard let last = lastCount else { return }
        lastCount = count
        if count == 0 {
            defaults.set(0, forKey: Self.stepKey)
            if last > 0 { cancel() }
        } else if count > last {
            grew += 1
            defaults.set(0, forKey: Self.stepKey)
        }
    }

    /// Counts the outbox and, the first time, takes that as the starting point.
    func seed() async {
        await recount()
        if lastCount == nil { lastCount = waiting() }
    }

    /// The background refresh. SwiftUI cancels it when iOS's time runs out,
    /// and the cancellation reaches the round's requests (`deliverPending`).
    func backgroundRefresh(now: Date = Date()) async {
        await seed()
        guard waiting() > 0 else { cancel(); return }
        askForRefresh(now: now)
        await sendAndSettle(now: now)
    }

    /// Sends, then settles the backoff: edits that went bring the next ask
    /// back to the first step; none at all moves it on; none left withdraws
    /// the ask already made.
    private func sendAndSettle(now: Date) async {
        let before = waiting(), grewBefore = grew
        await deliver()
        let after = waiting()
        if after == 0 {
            defaults.set(0, forKey: Self.stepKey)
            cancel()
            return
        }
        // Moved on only when nothing went AND nothing new was made meanwhile:
        // an edit landing mid-round is not "nothing went" (N2).
        if after >= before, grew == grewBefore {
            let step = defaults.integer(forKey: Self.stepKey)
            defaults.set(min(step + 1, Self.backoff.count - 1), forKey: Self.stepKey)
        } else {
            defaults.set(0, forKey: Self.stepKey)
        }
        // A round cut short by iOS has already asked; this replaces it with
        // the next step's time.
        if !Task.isCancelled { askForRefresh(now: now) }
    }

    /// Asked for at the current step's distance.
    private func askForRefresh(now: Date) {
        let step = min(max(defaults.integer(forKey: Self.stepKey), 0), Self.backoff.count - 1)
        submit(now.addingTimeInterval(Self.backoff[step]))
    }
}
