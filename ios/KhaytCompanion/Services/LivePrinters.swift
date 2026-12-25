import Foundation
import SwiftUI

/// What the shop's printers are doing right now, for as long as somebody is
/// looking.
///
/// ── IT POLLS ONLY WHILE WATCHED ─────────────────────────────────────────
///
/// Every screen that shows a printer (Machines, Home's printing jobs, an
/// order's page) calls `watch()` when it appears and `unwatch()` when it goes.
/// With nobody watching, or the app in the background, nothing is asked: a
/// phone in an apron pocket polling a Mac every four seconds is a battery and a
/// Wi-Fi channel spent on a screen nobody can see.
///
/// ── AND IT SAYS WHEN IT CANNOT ──────────────────────────────────────────
///
/// `/api/machines/live` is served by the Electron desktop; the native Mac's
/// LAN server is being taught it. Against a Mac that does not answer it, or
/// from outside the shop's Wi-Fi, `isLive` is false and the screens keep
/// showing the book's last status, labelled as such — never a progress bar
/// frozen at whatever it last said, drawn as if it were moving.
/// One answer about the printers, and where it came from.
struct LiveSnapshot: Sendable {
    enum Source: Sendable, Equatable {
        /// Straight from the shop, on its Wi-Fi.
        case shop
        /// Relayed by Khayt Cloud, for a phone that is not in the shop.
        case cloud
    }
    var printers: [MachineLiveStatus]
    var source: Source
    /// When the shop's Mac last reported, when that is known — the cloud's
    /// `receivedAt`. Nil for an answer straight from the shop, which is now.
    var reportedAt: Date?
}

@MainActor
final class LivePrinters: ObservableObject {
    @Published private(set) var byMachine: [String: MachineLiveStatus] = [:]
    /// When the last answer arrived. Nil until one has.
    @Published private(set) var updatedAt: Date?
    /// True while answers are arriving. False when the Mac is out of reach or
    /// does not serve live readings.
    @Published private(set) var isLive = false
    /// Where the readings are coming from.
    @Published private(set) var source: LiveSnapshot.Source?
    /// When the Mac last reported, for a relayed answer.
    @Published private(set) var reportedAt: Date?

    /// A relayed snapshot older than this is not live: the Mac has stopped
    /// publishing (asleep, closed, off the network) and the cloud is holding
    /// its last word. The PWA draws the same line at two minutes.
    static let staleAfter: TimeInterval = 120

    /// How often to ask while it is answering, and how long to wait before
    /// asking again once it has not.
    private let interval: Duration
    private let backoff: Duration
    /// Through the cloud the Mac publishes at most every two seconds and
    /// usually far less, so asking every four would mostly fetch the same
    /// snapshot twice.
    private let cloudInterval: Duration

    private let fetch: () async throws -> LiveSnapshot
    private var watchers = 0
    private var active = true
    private var loop: Task<Void, Never>?

    init(interval: Duration = .seconds(4), cloudInterval: Duration = .seconds(10),
         backoff: Duration = .seconds(30), fetch: @escaping () async throws -> LiveSnapshot) {
        self.interval = interval
        self.cloudInterval = cloudInterval
        self.backoff = backoff
        self.fetch = fetch
    }

    /// A printer not heard from in this long is not live, whatever the
    /// answer around it says: the computer's `FRESH_MS` (lib/live-snapshot.js).
    static let rowStaleAfter: TimeInterval = 3 * 60

    /// The reading for the machine a job is on, when it has one worth drawing.
    /// Nil when the printer itself has not answered lately (`isHeard`): a
    /// computer whose polling froze kept answering with hours-old rows, drawn
    /// as LIVE (Dec 18).
    func reading(for machineId: String?, now: Date = Date()) -> MachineLiveStatus? {
        guard isLive, let machineId, let row = byMachine[machineId], row.isHeard(now: now) else { return nil }
        return row
    }

    /// The readings that may move a Live Activity: only printers heard lately.
    /// A stale row must neither start a card nor end one.
    static func heard(_ readings: [String: MachineLiveStatus], now: Date = Date()) -> [String: MachineLiveStatus] {
        readings.filter { $0.value.isHeard(now: now) }
    }

    func watch() {
        watchers += 1
        startIfNeeded()
    }

    func unwatch() {
        watchers = max(0, watchers - 1)
        if watchers == 0 { stop() }
    }

    /// Follows the app in and out of the foreground.
    func setActive(_ isActive: Bool) {
        active = isActive
        if isActive { startIfNeeded() } else { stop() }
    }

    /// Whether Khayt Cloud's live stream is open. While it is, a relayed
    /// snapshot ARRIVES as an event (`ingest`), so asking the cloud for it
    /// every ten seconds would fetch what the stream already delivered — the
    /// poll drops to a once-a-minute fallback.
    var streamOpen = false
    private let streamFallback: Duration = .seconds(60)

    /// One answer, now — for pull-to-refresh, and for tests.
    func refresh() async {
        // An answer that comes after signing out is the old shop's printers:
        // not drawn, and no Lock Screen card starts from it.
        let shop = ShopGate.generation, cloud = ShopGate.cloudGeneration
        do {
            let snap = try await fetch()
            guard ShopGate.isCurrent(shop), ShopGate.cloudIsCurrent(cloud) else { return }
            take(snap)
        } catch {
            isLive = false
        }
    }

    /// A snapshot pushed by the live stream.
    ///
    /// Never over the shop's own answer: straight from the Mac on this Wi-Fi
    /// is fresher than anything relayed, so a relayed snapshot is taken only
    /// when the shop has not answered in the last poll or two.
    func ingest(_ snap: LiveSnapshot, now: Date = Date()) {
        if source == .shop, isLive, let at = updatedAt, now.timeIntervalSince(at) < 12 {
            // The shop answered a moment ago; a printer the relay heard from
            // more recently is still taken, row by row (`newer`).
            byMachine = Self.newer(byMachine, snap.printers, provenOnly: true)
            return
        }
        take(snap, now: now)
    }

    /// Row by row, the reading heard from MORE RECENTLY wins, whichever
    /// answer it came in. The shop's Wi-Fi answer used to win outright: one
    /// from a computer whose polling had frozen (Big U1 still on yesterday's
    /// job at 7 %, Baby U1 at 67 % of a print done minutes before) replaced
    /// the relay's true picture every few seconds, the screen flipped between
    /// the two, and a Live Activity was started from the stale one (Dec 18).
    /// A row that says nothing about when it was heard is taken as before.
    /// `provenOnly`: over the shop's own fresh answer, a relayed row is taken
    /// only when it says it was heard later; without times, the shop's stands.
    static func newer(_ old: [String: MachineLiveStatus], _ incoming: [MachineLiveStatus],
                      provenOnly: Bool = false) -> [String: MachineLiveStatus] {
        var out = old
        for row in incoming {
            if let kept = old[row.id] {
                if provenOnly {
                    guard let was = kept.heardAt, let now = row.heardAt, now > was else { continue }
                } else if let was = kept.heardAt, let now = row.heardAt, was > now {
                    continue
                }
            }
            out[row.id] = row
        }
        return out
    }

    private func take(_ snap: LiveSnapshot, now: Date = Date()) {
        let ids = Set(snap.printers.map(\.id))
        // Machines the answer still lists; a removed machine goes.
        byMachine = Self.newer(byMachine, snap.printers).filter { ids.contains($0.key) }
        updatedAt = now
        source = snap.source
        reportedAt = snap.reportedAt
        if let reported = snap.reportedAt {
            isLive = now.timeIntervalSince(reported) <= Self.staleAfter
        } else {
            isLive = true
        }
    }

    private func startIfNeeded() {
        guard loop == nil, watchers > 0, active else { return }
        loop = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                await self.refresh()
                let wait = !self.isLive ? self.backoff
                    : (self.source == .cloud ? (self.streamOpen ? self.streamFallback : self.cloudInterval)
                                             : self.interval)
                try? await Task.sleep(for: wait)
            }
        }
    }

    private func stop() {
        loop?.cancel()
        loop = nil
    }
}

extension MachineLiveStatus {
    /// When the printer last ANSWERED: `lastOkAt`, else `lastUpdated` on a
    /// reading with no error (an older computer's), else unknown.
    var heardAt: Date? {
        func parse(_ text: String?) -> Date? {
            guard let text, !text.isEmpty else { return nil }
            let f = ISO8601DateFormatter()
            if let d = f.date(from: text) { return d }
            f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            return f.date(from: text)
        }
        if let ok = parse(lastOkAt) { return ok }
        return error == nil ? parse(lastUpdated) : nil
    }

    /// Heard lately enough to be drawn as live. Unknown counts as heard, as
    /// it always did; a time a minute ahead (two clocks) counts too.
    func isHeard(now: Date = Date()) -> Bool {
        guard let at = heardAt else { return true }
        return now.timeIntervalSince(at) <= LivePrinters.rowStaleAfter
    }

    /// "2 hr, 14 min" / "45 min", in the reader's language — the desktop's
    /// `2h 14m` was English letters on an Arabic screen.
    var etaLocalized: String? { eta(in: L10n.locale) }

    func eta(in locale: Locale) -> String? {
        guard let secs = timeRemaining, secs > 0 else { return nil }
        let f = DateComponentsFormatter()
        f.allowedUnits = secs >= 3600 ? [.hour, .minute] : [.minute]
        f.unitsStyle = .abbreviated
        var calendar = Calendar.current
        calendar.locale = locale
        f.calendar = calendar
        return f.string(from: TimeInterval(max(60, secs)))
    }

    /// When it will finish, as a clock time — what a shop actually plans by.
    func finishesAt(from now: Date = Date()) -> Date? {
        guard let secs = timeRemaining, secs > 0 else { return nil }
        return now.addingTimeInterval(TimeInterval(secs))
    }
}

/// Watches the printers while this view is on screen AND `needed` is true —
/// for Home and Orders, which have something to draw only when a job on them
/// is printing on a machine the shop can name.
private struct WatchesPrinters: ViewModifier {
    let needed: Bool
    @EnvironmentObject private var printers: LivePrinters
    @State private var visible = false
    @State private var watching = false

    func body(content: Content) -> some View {
        content
            .onAppear { visible = true; sync() }
            .onDisappear { visible = false; sync() }
            .onChange(of: needed) { _, _ in sync() }
    }

    private func sync() {
        let want = visible && needed
        guard want != watching else { return }
        watching = want
        if want { printers.watch() } else { printers.unwatch() }
    }
}

extension View {
    func watchesPrinters(when needed: Bool) -> some View {
        modifier(WatchesPrinters(needed: needed))
    }
}
