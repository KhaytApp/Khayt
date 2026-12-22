import WidgetKit
import SwiftUI

/// The redesign's palette (Nov 2026), from `PrintActivityLook` because the
/// extension cannot see the app's `KhaytDesign`. It was the 2025 indigo
/// (0x4F5BF2) until then, a brand the app no longer has.
private typealias Look = PrintActivityLook

struct KhaytQueueEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot?
}

struct KhaytQueueProvider: TimelineProvider {
    private var sample: WidgetSnapshot {
        WidgetSnapshot(
            shopName: "Tuwaiq 3D", queued: 8, printing: 2, post: 1, qc: 3,
            completedToday: 5, connected: true, updatedAt: Date(),
            prints: [
                WidgetPrint(id: "M1", name: "Bambu Lab X1C", progress: 62, eta: "1h 29m"),
                WidgetPrint(id: "M2", name: "Prusa MK4S", progress: 28, eta: "2h 33m")
            ]
        )
    }

    func placeholder(in context: Context) -> KhaytQueueEntry {
        KhaytQueueEntry(date: Date(), snapshot: sample)
    }

    func getSnapshot(in context: Context, completion: @escaping (KhaytQueueEntry) -> Void) {
        let snap = context.isPreview ? sample : (WidgetSnapshotStore.load() ?? sample)
        completion(KhaytQueueEntry(date: Date(), snapshot: snap))
    }

    /// Now, and again the moment the snapshot turns old (`WidgetFreshness`),
    /// so the counts grey on time with the app closed.
    func getTimeline(in context: Context, completion: @escaping (Timeline<KhaytQueueEntry>) -> Void) {
        let now = Date()
        let snapshot = WidgetSnapshotStore.load()
        let entries = WidgetFreshness.entryDates(asOf: snapshot.map(WidgetFreshness.asOf), now: now)
            .map { KhaytQueueEntry(date: $0, snapshot: snapshot) }
        let next = now.addingTimeInterval(WidgetFreshness.staleAfter)
        completion(Timeline(entries: entries, policy: .after(max(next, entries.last?.date ?? next))))
    }
}

struct KhaytQueueWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: KhaytQueueEntry

    var body: some View {
        Group {
            switch family {
            case .accessoryRectangular:
                accessory
            case .systemMedium:
                medium
            default:
                small
            }
        }
        .modifier(WidgetLatinDigits())
    }

    /// Older than `WidgetFreshness.staleAfter`: the figures grey out.
    private func stale(_ s: WidgetSnapshot) -> Bool {
        WidgetFreshness.isStale(WidgetFreshness.asOf(s), now: entry.date)
    }

    // MARK: small

    private var small: some View {
        Group {
            if let s = entry.snapshot {
                VStack(alignment: .leading, spacing: 6) {
                    header(s)
                    Spacer(minLength: 0)
                    Group {
                        if let top = s.prints?.first {
                            printRow(top, compact: true, stale: stale(s))
                        } else {
                            HStack(spacing: 12) {
                                metric("Queue", s.queued)
                                metric("Print", s.printing)
                                metric("Done", s.completedToday)
                            }
                        }
                    }
                    .opacity(WidgetFreshness.opacity(stale: stale(s)))
                    Spacer(minLength: 0)
                    HStack(spacing: 4) {
                        Text(statusLine(s))
                            .font(Look.text(10, .medium))
                            .foregroundStyle(Look.note)
                            .lineLimit(1)
                        Spacer(minLength: 2)
                        WidgetAgeLabel(asOf: WidgetFreshness.asOf(s), now: entry.date)
                    }
                }
            } else {
                empty
            }
        }
    }

    // MARK: medium

    private var medium: some View {
        Group {
            if let s = entry.snapshot {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .firstTextBaseline) {
                        header(s)
                        WidgetAgeLabel(asOf: WidgetFreshness.asOf(s), now: entry.date, size: 11)
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 16) {
                            metric("Queue", s.queued)
                            metric("Printing", s.printing)
                            metric("QC", s.qc)
                            metric("Done", s.completedToday)
                        }
                        Rectangle().fill(Look.track).frame(height: 1)
                        let prints = s.prints ?? []
                        if prints.isEmpty {
                            Text(s.connected ? "Nothing printing right now" : "Offline")
                                .font(Look.text(12))
                                .foregroundStyle(Look.note)
                        } else {
                            ForEach(prints.prefix(2)) { printRow($0, compact: false, stale: stale(s)) }
                        }
                    }
                    .opacity(WidgetFreshness.opacity(stale: stale(s)))
                    Spacer(minLength: 0)
                }
            } else {
                empty
            }
        }
    }

    // MARK: accessory (lock screen)

    private var accessory: some View {
        Group {
            if let s = entry.snapshot, let top = s.prints?.first {
                VStack(alignment: .leading, spacing: 2) {
                    Text(top.name).font(.headline).lineLimit(1)
                    ProgressView(value: Double(top.progress), total: 100)
                    HStack(spacing: 4) {
                        Text("\(top.progress)%" + (top.eta.map { " · \($0)" } ?? ""))
                        Spacer(minLength: 2)
                        Text(.currentDate, format: .reference(to: WidgetFreshness.asOf(s), allowedFields: [.day, .hour, .minute], maxFieldCount: 1))
                            .foregroundStyle(.secondary)
                    }
                    .font(.caption2)
                    .lineLimit(1)
                }
                .opacity(stale(s) ? 0.6 : 1)
            } else if let s = entry.snapshot {
                VStack(alignment: .leading) {
                    Text("Khayt").font(.headline)
                    Text("\(s.queued) queued · \(s.printing) printing").font(.caption2)
                    Text(.currentDate, format: .reference(to: WidgetFreshness.asOf(s), allowedFields: [.day, .hour, .minute], maxFieldCount: 1))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                .opacity(stale(s) ? 0.6 : 1)
            } else {
                Text("Khayt").font(.headline)
            }
        }
    }

    // MARK: pieces

    private func header(_ s: WidgetSnapshot) -> some View {
        HStack {
            Text(s.shopName).font(Look.text(12, .semibold)).foregroundStyle(Look.ink).lineLimit(1)
            Spacer()
            // The dot says it in a word too: colour alone is lost on a
            // colour-blind eye and on VoiceOver.
            HStack(spacing: 4) {
                Circle()
                    .fill(s.connected ? Look.live : Look.late)
                    .frame(width: 8, height: 8)
                Text(statusLine(s))
                    .font(Look.text(10, .medium))
                    .foregroundStyle(Look.note)
                    .lineLimit(1)
            }
        }
    }

    /// "Ends 2:04 PM" in the widget's language, from the entry's own now.
    private func endsLine(_ p: WidgetPrint, stale: Bool) -> String? {
        guard let end = p.endsAt, end > entry.date else { return nil }
        let bundle = Bundle.main
        return EndsAtWords.say(at: end, day: EndsAtWords.day(at: end, now: entry.date), approx: stale,
                               locale: Locale(identifier: bundle.preferredLocalizations.first ?? "en"),
                               words: { bundle.localizedString(forKey: $0, value: nil, table: nil) })
    }

    private func printRow(_ p: WidgetPrint, compact: Bool, stale: Bool) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text(p.name)
                    .font(Look.text(compact ? 11 : 12, .semibold))
                    .foregroundStyle(Look.ink)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text("\(p.progress)%")
                    .font(Look.mono(compact ? 11 : 12))
                    .foregroundStyle(Look.ink)
            }
            threadBar(p.progress)
            if !compact, let eta = p.eta {
                // "ETA 1h 29m · Ends 2:04 PM"; when that does not fit, the
                // clock gets its own line, as on the Mac's card. "~" when the
                // snapshot is old: the time left was the app's word back then.
                let ends = endsLine(p, stale: stale)
                ViewThatFits(in: .horizontal) {
                    // Looked up as "ETA %@", then the clock: a String built
                    // first would be shown as typed, in English.
                    Text(verbatim: String(localized: "ETA \(eta)") + (ends.map { " · " + $0 } ?? ""))
                    VStack(alignment: .leading, spacing: 1) {
                        Text("ETA \(eta)")
                        if let ends { Text(verbatim: ends) }
                    }
                }
                .font(Look.text(10, .medium).monospacedDigit())
                .foregroundStyle(Look.note)
                .lineLimit(1)
            }
        }
    }

    /// `LocalizedStringKey`, not `String`: a `Text(String)` is shown as written,
    /// and these labels were English on an Arabic phone.
    private func metric(_ label: LocalizedStringKey, _ value: Int) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("\(value)").font(Look.display(22)).foregroundStyle(Look.ink)
            // Words, so the text face: a mono one has no Arabic.
            Text(label)
                .font(Look.text(10, .semibold))
                .textCase(.uppercase)
                .tracking(0.4)
                .foregroundStyle(Look.note)
        }
    }

    /// The app's level bar: a hairline track and the amber thread, never
    /// the system's tinted ProgressView (which the lock screen keeps).
    private func threadBar(_ progress: Int) -> some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Look.track)
                Capsule().fill(Look.thread)
                    .frame(width: geo.size.width * CGFloat(min(100, max(0, progress))) / 100)
            }
        }
        .frame(height: 6)
    }

    private func statusLine(_ s: WidgetSnapshot) -> LocalizedStringKey {
        s.connected ? "LAN connected" : "Offline"
    }

    private var empty: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Khayt").font(Look.display(17))
            Text("Open app on shop Wi‑Fi")
                .font(Look.text(12))
                .foregroundStyle(Look.note)
        }
    }
}

struct KhaytQueueWidget: Widget {
    let kind = "KhaytQueueWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: KhaytQueueProvider()) { entry in
            KhaytQueueWidgetView(entry: entry)
                .containerBackground(for: .widget) { Look.surface }
                .widgetURL(URL(string: "khayt://screen/jobs"))
        }
        .configurationDisplayName("Khayt Queue")
        .description("Queue counts and live print progress from your shop.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}

@main
struct KhaytWidgetBundle: WidgetBundle {
    var body: some Widget {
        KhaytQueueWidget()
        KhaytMoneyWidget()
        PrintActivityWidget()
        LogWasteControl()
        ScanSpoolControl()
        CalculatorControl()
    }
}

/// Duplicate for the widget target — keep in sync with the app `WidgetSnapshotStore`.
enum WidgetSnapshotStore {
    static let appGroupID = "group.com.khaytapp.companion"
    private static let key = "khayt.widget.snapshot"

    static func load() -> WidgetSnapshot? {
        guard let data = UserDefaults(suiteName: appGroupID)?.data(forKey: key),
              let snap = try? JSONDecoder().decode(WidgetSnapshot.self, from: data) else { return nil }
        return snap
    }
}

struct WidgetPrint: Codable, Identifiable {
    var id: String
    var name: String
    var progress: Int
    var eta: String?
    /// When the print ends (now + time left, when the app read it): the Mac's
    /// finish clock (#3260), worked out at drawing time, so "tomorrow" is from
    /// the widget's own now. Optional: an older snapshot has none.
    var endsAt: Date? = nil
}

struct WidgetSnapshot: Codable {
    var shopName: String
    var queued: Int
    var printing: Int
    var post: Int
    var qc: Int
    var completedToday: Int
    var connected: Bool
    var updatedAt: Date
    var prints: [WidgetPrint]?
    var writtenAt: Date?
    var money: WidgetMoney?
}

struct WidgetMoney: Codable, Equatable {
    var takingsToday: Double
    var owed: Double
    var unpaid: Int
    var lowStock: Int
    var currency: String?
    var takingsText: String
    var owedText: String
    var mark: String
    var asOf: Date
}
