import BackgroundTasks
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
/// - **A background refresh** (`com.khaytapp.companion.outbox`), asked for
///   whenever edits are still waiting after that, and again after each run
///   that did not send them all. iOS decides when it runs; it has the network.
/// - **The network coming back** while the app is alive: sent a moment
///   after the path is satisfied again, not on every wobble.
///
/// Nothing here decides WHERE an edit goes (the Mac, else the cloud), or
/// changes what is sent: that is `deliverPending`'s, as when the app is open.
@MainActor
final class OutboxDelivery {
    static let shared = OutboxDelivery()
    /// The background refresh's identifier (Info.plist `BGTaskSchedulerPermittedIdentifiers`).
    static let refreshTask = "com.khaytapp.companion.outbox"
    /// The soonest a background refresh is asked for after leaving the app.
    static let refreshAfter: TimeInterval = 5 * 60
    /// How long the network must have been back before the edits go.
    nonisolated(unsafe) static var settle: Duration = .seconds(2)

    private weak var api: KhaytAPIClient?
    private var monitor: NWPathMonitor?
    private var lastPath: NWPath.Status?
    private var debounce: Task<Void, Never>?

    /// The sender. Tests replace it.
    var deliver: () async -> Void = {}
    /// Edits still waiting, as the sender left them. Tests replace it.
    var waiting: () -> Int = { 0 }
    /// Asks iOS for the background refresh. Tests replace it.
    var submit: (Date) -> Void = { earliest in
        let request = BGAppRefreshTaskRequest(identifier: OutboxDelivery.refreshTask)
        request.earliestBeginDate = earliest
        try? BGTaskScheduler.shared.submit(request)
    }

    func start(api: KhaytAPIClient) {
        self.api = api
        deliver = { [weak api] in await api?.deliverPending() }
        waiting = { [weak api] in api?.pendingCount ?? 0 }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let status = path.status
            Task { @MainActor in self?.pathChanged(status) }
        }
        monitor.start(queue: DispatchQueue(label: "khayt.outbox.path"))
        self.monitor = monitor
    }

    /// The network's state changed. Back to `satisfied` from anything else,
    /// and edits waiting: sent once it has held for `settle`.
    func pathChanged(_ status: NWPath.Status) {
        let before = lastPath
        lastPath = status
        guard status == .satisfied, before != nil, before != .satisfied else {
            if status != .satisfied { debounce?.cancel() }
            return
        }
        guard waiting() > 0 else { return }
        debounce?.cancel()
        debounce = Task { [weak self] in
            try? await Task.sleep(for: Self.settle)
            guard !Task.isCancelled, let self else { return }
            await self.deliver()
        }
    }

    /// The app is going to the background: send now, inside the time iOS
    /// gives for it, and ask for a refresh if anything is still waiting.
    func enteredBackground(now: Date = Date()) {
        guard waiting() > 0 else { return }
        var assertion = UIBackgroundTaskIdentifier.invalid
        assertion = UIApplication.shared.beginBackgroundTask(withName: "Khayt outbox") {
            UIApplication.shared.endBackgroundTask(assertion)
            assertion = .invalid
        }
        Task { [weak self] in
            guard let self else { return }
            await self.deliver()
            self.scheduleIfWaiting(now: now)
            if assertion != .invalid { UIApplication.shared.endBackgroundTask(assertion) }
        }
    }

    /// Asks for a background refresh while edits are waiting; none otherwise.
    func scheduleIfWaiting(now: Date = Date()) {
        guard waiting() > 0 else { return }
        submit(now.addingTimeInterval(Self.refreshAfter))
    }

    /// The background refresh: send what waits, then ask again if any is left.
    func backgroundRefresh(now: Date = Date()) async {
        await deliver()
        scheduleIfWaiting(now: now)
    }
}
