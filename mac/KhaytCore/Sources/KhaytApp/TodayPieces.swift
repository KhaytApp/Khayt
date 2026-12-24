import SwiftUI
import KhaytCore

// The pieces of the Today screen (`Dashboard.swift`).
//
// Everything here is drawing. Every figure it draws is handed in by the caller,
// from the same sources the dashboard has always used.

/// A job's stage, as the Today screen colours it.
///
/// The dot and the 14% tint carry the colour; the LABEL is always primary ink,
/// because a coloured word on a tint of itself fails contrast in half the
/// palette.
enum TodayStage {
    case printing, pending, quote, hold, collect, late, done, unpaid

    var color: Color {
        switch self {
        case .printing: Khayt.thread
        case .pending, .quote: Khayt.note
        case .hold: Khayt.hold
        case .collect: Khayt.collect
        case .late: Khayt.late
        case .done: Khayt.done
        case .unpaid: Khayt.attention
        }
    }
}

/// A capsule: the stage colour's tint, a dot in the stage colour, the label in
/// primary ink.
struct StatusPill: View {
    let label: String
    let stage: TodayStage
    var alive = false
    /// A job stage's own colour (`Stage.dot`), over the Today family's.
    var tint: Color? = nil

    private var color: Color { tint ?? stage.color }

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 6, height: 6)
                .alive(alive)
            Text(verbatim: label)
                .font(TypeScale.caption(weight: .medium))
                .foregroundStyle(.primary)
                .lineLimit(1)
        }
        .padding(.horizontal, 9).padding(.vertical, 3)
        // The thread has a wash of its own (the design's #FDF1DE / #3A2C14):
        // amber at 14% on a white card is not a pill at all.
        .background(color == Khayt.thread ? AnyShapeStyle(Khayt.threadWash)
                                          : AnyShapeStyle(color.opacity(0.14)), in: Capsule())
        .fixedSize()
    }
}

extension Stage {
    /// The redesign's colour for each stage, as the Board's column dots and
    /// the Jobs table's pills draw it: one per stage family.
    var dot: Color {
        switch self {
        case .quote, .pending: Khayt.note
        case .on_hold, .post, .qc: Khayt.hold
        case .printing: Khayt.thread
        case .completed: Khayt.collect
        case .shipped, .delivered: Khayt.done
        case .cancelled: Khayt.late
        }
    }
}

/// The small mono caps line that opens the header and every section: a thread
/// dash, then the words. The dash is a graphic and never text.
struct TodayEyebrow: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        HStack(spacing: 8) {
            Rectangle().fill(Khayt.thread).frame(width: 24, height: 2)
            Text(verbatim: text)
                .font(TypeScale.eyebrow(.caption))
                .textCase(.uppercase).tracking(Words.spaced(1.0))
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
    }
}

/// A section of the Today screen. Takes the arguments `DetailSection` takes so
/// the sections that were written for it did not have to change; the colour
/// arguments are accepted and ignored, because a header is now always the same
/// eyebrow and what is wrong is said by the rows.
struct TodaySection<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content

    init(_ title: String, accent: Color? = nil, symbol: String? = nil,
         lead: Bool = false,
         @ViewBuilder content: () -> Content) {
        self.title = title; self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            TodayEyebrow(title)
            content
        }
    }
}

extension View {
    /// The Today card: rounded 14, the surface colour, a hairline.
    func todayCard(padding: CGFloat = 16) -> some View {
        self.padding(padding)
            .background(Khayt.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(Khayt.hairline, lineWidth: 1))
    }
}

/// A 36 pt rounded tile holding a symbol on the wash of its own colour.
struct TodayTile: View {
    let symbol: String
    let tint: Color

    var body: some View {
        Image(systemName: symbol)
            .font(TypeScale.glyph(16, weight: .medium))
            .foregroundStyle(tint)
            .frame(width: 36, height: 36)
            .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// A progress bar: amber thread on a recessed track. Amber means progress.
struct ThreadBar: View {
    let progress: Double

    var body: some View {
        Capsule().fill(Khayt.recessed)
            .frame(height: 6)
            .overlay(alignment: .leading) {
                GeometryReader { geo in
                    Capsule().fill(Khayt.thread)
                        .frame(width: geo.size.width * min(1, max(0, progress)))
                        .growsToItsReading(progress, from: .leading)
                }
            }
            .accessibilityHidden(true)
    }
}

extension Color {
    /// `#RRGGBB` as the shop typed it for a loaded spool; nil when it is not one.
    init?(todayHex raw: String?) {
        guard var hex = raw?.trimmingCharacters(in: .whitespaces), !hex.isEmpty else { return nil }
        if hex.hasPrefix("#") { hex.removeFirst() }
        guard hex.count == 6, let v = Int(hex, radix: 16) else { return nil }
        self.init(red: Double((v >> 16) & 0xFF) / 255,
                  green: Double((v >> 8) & 0xFF) / 255,
                  blue: Double(v & 0xFF) / 255)
    }
}

/// The jobs due in the next seven days, worked out once per draw of the screen.
@MainActor
struct TodayDue {
    let week: [Order]
    let today: Int

    /// Stages a job is no longer due in. `shipped` and `delivered` are date
    /// stamps on a completed job, but an older book can carry them as the status.
    static let closed: Set<String> = ["completed", "shipped", "delivered", "cancelled"]

    /// Open jobs only: a finished, cancelled or voided one is not due.
    init(shop: Shop, now: Date = Date()) {
        let cal = Calendar.book
        let start = cal.startOfDay(for: now)
        let end = cal.date(byAdding: .day, value: 7, to: start) ?? start
        var picked: [(Date, Order)] = []
        var dueToday = 0
        for order in shop.orders {
            guard !Self.closed.contains(order.status), !order.voided,
                  let due = Order.day(order.dueDate), due >= start, due < end,
                  shop.inSite(order) else { continue }
            picked.append((due, order))
            if due == start, order.status != "quote" { dueToday += 1 }
        }
        week = picked.sorted { $0.0 < $1.0 }.map(\.1)
        today = dueToday
    }
}

/// The right-hand column's list.
struct DueThisWeek: View {
    let shop: Shop
    let due: TodayDue

    private static let most = 8

    var body: some View {
        let shown = due.week.prefix(Self.most)
        let late = RunningOut(shop: shop)
        TodaySection(shop.words.callIt("mac.due_this_week")) {
            VStack(spacing: 0) {
                if due.week.isEmpty {
                    Text(shop.words.callIt("mac.due_none"))
                        .font(TypeScale.body()).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 4)
                } else {
                    ForEach(shown) { order in
                        Row(order: order, shop: shop)
                        if order.id != shown.last?.id || due.week.count > Self.most { LayerRule() }
                    }
                    if due.week.count > Self.most {
                        Text(shop.words.callIt("mac.attn_more",
                                               ["n": .number(Double(due.week.count - Self.most))]))
                            .font(TypeScale.body()).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, 8)
                    }
                }
                // Expected to miss their due date: the card's last group, not
                // a third full-width block (UI review C3).
                if late.hasRows {
                    LayerRule().padding(.bottom, 10)
                    late
                }
            }
            .todayCard(padding: 12)
        }
    }

    private struct Row: View {
        let order: Order
        let shop: Shop

        private var date: Date? { Order.day(order.dueDate) }
        private var isToday: Bool { date.map { Calendar.book.isDateInToday($0) } ?? false }

        private var stage: (TodayStage, String) {
            let w = shop.words
            if order.isLateResolved == true { return (.late, w.callIt("mac.late_tile")) }
            switch order.status {
            case "printing": return (.printing, w.callIt("queue.printing"))
            case "quote": return (.quote, w.callIt("queue.quote"))
            case "on_hold": return (.hold, w.callIt("queue.on_hold"))
            case "post": return (.pending, w.callIt("queue.post"))
            case "qc": return (.pending, w.callIt("queue.qc"))
            default: return (.pending, w.callIt("queue.pending"))
            }
        }

        var body: some View {
            HStack(spacing: 10) {
                chip
                VStack(alignment: .leading, spacing: 2) {
                    Text(order.project.isEmpty ? order.reference : order.project)
                        .font(TypeScale.body(weight: .medium)).lineLimit(1)
                    Text(order.client).font(TypeScale.caption()).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 6)
                VStack(alignment: .trailing, spacing: 4) {
                    Text(verbatim: order.needsPrice ? shop.words.callIt("job.price_tbd") : Money.short(order.price, order.currency))
                        .font(TypeScale.body(weight: .medium)).monospacedDigit()
                    StatusPill(label: stage.1, stage: stage.0, alive: stage.0 == .printing)
                }
            }
            .padding(.vertical, 8)
            .contentShape(Rectangle())
            .onTapGesture { shop.openJobPage(order.id) }
        }

        private var chip: some View {
            let words = shop.words
            return VStack(spacing: 1) {
                if isToday {
                    Text(words.callIt("mac.today_chip"))
                } else if let date {
                    Text(words.say(date, .dateTime.weekday(.abbreviated)))
                    Text(words.say(date, .dateTime.day()))
                }
            }
            .font(TypeScale.eyebrow(.label))
            .textCase(.uppercase).foregroundStyle(.primary)
            .frame(width: 46, height: 36)
            .background(isToday ? Khayt.threadWash : Khayt.recessed,
                        in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
    }
}
