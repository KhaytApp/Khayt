import SwiftUI
import KhaytCore

/// One open job in the Jobs list (Figma page 630:2, "1 Jobs in order"): its name with the day it is
/// due across from it, then its number and who it is for, then the stage and the machine, and while
/// it prints how far along it is and when it ends.
struct JobRow: View {
    let order: QueueOrder
    var facts: OrderFacts? = nil
    /// The live reading of the machine this job is on, when it is printing.
    var live: MachineLiveStatus? = nil
    /// The reading is not live: its finish clock is an estimate, drawn with "~".
    var liveIsEstimate = false
    /// What the row says about its day (`JobDay.say`).
    let day: String?
    let isLate: Bool
    /// Simple's board: the stage the job is filed under, and the finer one as a note.
    var filing: SimpleBoard.Filing? = nil
    let isUpdating: Bool

    @Environment(\.hidesClients) private var hidesClients
    @Environment(\.dynamicTypeSize) private var typeSize
    private var ax: Bool { typeSize.isAccessibilitySize }

    /// A job named after its part already says how many: "Lantern × 5".
    static func says(_ order: QueueOrder, _ quantity: Int) -> Bool { order.displayTitle.hasSuffix(" × \(quantity)") }

    /// "S-1041 · Acme Robotics · ×4"
    static func subtitle(_ order: QueueOrder, quantity: Int?, hidesClients: Bool) -> String {
        var parts = [order.reference]
        if !hidesClients, let client = order.client?.trimmingCharacters(in: .whitespacesAndNewlines), !client.isEmpty {
            parts.append(client)
        }
        if let quantity, quantity > 1, !says(order, quantity) { parts.append("×" + quantity.formatted(.number.locale(L10n.locale))) }
        return parts.joinedLine()
    }

    private var running: MachineLiveStatus? {
        guard order.status == OrderStatus.printing.rawValue, let live, live.isPrinting else { return nil }
        return live
    }

    private func line(spacing: CGFloat) -> AnyLayout {
        ax ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
           : AnyLayout(HStackLayout(alignment: .center, spacing: spacing))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            (line(spacing: 8)) {
                Text(order.displayTitle)
                    .font(.khayt(16, .semibold, relativeTo: .body))
                    .foregroundStyle(KhaytDesign.ink)
                    .lineLimit(ax ? nil : 1)
                if !ax { Spacer(minLength: 0) }
                PriorityMark(level: order.level).layoutPriority(1)
                if let day {
                    Text(day)
                        .font(.khayt(13, .semibold, relativeTo: .footnote).monospacedDigit())
                        .foregroundStyle(isLate ? KhaytDesign.late : KhaytDesign.ink)
                        .lineLimit(ax ? nil : 1)
                        .layoutPriority(1)   // a long name gives way, never the day
                }
            }
            Text(Self.subtitle(order, quantity: facts?.quantity, hidesClients: hidesClients))
                .font(.khayt(13, .medium, relativeTo: .footnote))
                .foregroundStyle(KhaytDesign.note)
                .lineLimit(ax ? nil : 1)
            (line(spacing: 8)) {
                if isUpdating {
                    ProgressView().controlSize(.mini)
                } else {
                    JobStagePill(status: order.status, filing: filing, progress: running?.progress)
                }
                if let note = filing?.note { SimpleNoteTag(text: SimpleBoard.noteText(note)) }
                Text(machine ?? L10n.tr("orders.no_machine"))
                    .font(.khayt(13, .medium, relativeTo: .footnote))
                    .foregroundStyle(machine == nil ? KhaytDesign.textMuted : KhaytDesign.note)
                    .lineLimit(ax ? nil : 1)
                if !ax { Spacer(minLength: 0) }
                if let running, let ends = EndsAtWords.line(running, estimate: liveIsEstimate) {
                    Text(ends)
                        .font(.khayt(12.5, .medium, relativeTo: .footnote).monospacedDigit())
                        .foregroundStyle(KhaytDesign.note)
                        .lineLimit(ax ? nil : 1)
                        .layoutPriority(1)
                }
            }
            if let progress = running?.progress {
                LevelBar(fraction: Double(min(100, max(0, progress))) / 100, color: KhaytDesign.thread)
                    .padding(.vertical, 4)
                    .animation(.easeOut(duration: 0.45), value: progress)
                    .accessibilityHidden(true)   // the stage says the same figure
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var machine: String? {
        let name = order.machine?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return name.isEmpty ? nil : name
    }
}

/// The stage as a pill: a dot in its colour and the word, "Printing 47%" while the printer says so.
struct JobStagePill: View {
    let status: String
    var filing: SimpleBoard.Filing? = nil
    var progress: Int? = nil

    static func word(_ status: String) -> String {
        switch status {
        case "queued": return L10n.tr("stage.short.pending")   // waits like a pending one
        case OrderStatus.on_hold.rawValue: return L10n.tr("status.on_hold")
        case "pending", "printing", "post", "qc", "completed", "quote", "cancelled": return L10n.tr("stage.short.\(status)")
        // Shown, so the job is not lost from sight; nothing moves it (`JobOrder`).
        default: return OrderStatus(rawValue: status)?.localizedLabel ?? L10n.tr("stage.short.unknown")
        }
    }

    var body: some View {
        let shown = filing.map { SimpleBoard.toneStatus($0.column) } ?? (status == "queued" ? "pending" : status)
        let tone = KhaytDesign.statusColor(for: shown)
        let word = filing.map { SimpleBoard.title($0.column) } ?? Self.word(status)
        HStack(spacing: 5) {
            Circle().fill(tone).frame(width: 6, height: 6)
            Text(progress.map { word + " " + $0.formatted(.number.locale(L10n.locale)) + "%" } ?? word)
                .font(.khayt(11.5, .semibold, relativeTo: .caption2))
                .foregroundStyle(KhaytDesign.ink)
                .fixedSize(horizontal: true, vertical: false)
        }
        .padding(.horizontal, 8).padding(.vertical, 3)
        .background(tone.opacity(0.16), in: Capsule())
    }
}

/// "Urgent", filled, or "High priority", outlined. A normal job says nothing.
struct PriorityMark: View {
    let level: JobOrder.Level

    var body: some View {
        switch level {
        case .urgent:
            word("orders.mark.urgent")
                .foregroundStyle(KhaytDesign.onBrand)
                .background(KhaytDesign.attention, in: Capsule())
        case .high:
            word("orders.mark.high")
                .foregroundStyle(KhaytDesign.ink)
                .overlay(Capsule().strokeBorder(KhaytDesign.note, lineWidth: 1))
        case .normal:
            EmptyView()
        }
    }

    private func word(_ key: String) -> some View {
        Text(L10n.tr(key))
            .font(.khayt(11.5, .semibold, relativeTo: .caption2))
            .fixedSize(horizontal: true, vertical: false)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
    }
}

/// "LATE · 1" above a card.
struct JobSectionHeader: View {
    let section: JobSection

    var body: some View {
        if let title = section.title { CardHeading(title: title, count: section.ids.count, isLate: section.isLate) }
    }
}

/// The small heading above a card, with how many are in it when that says something.
struct CardHeading: View {
    let title: String
    var count: Int? = nil
    var isLate = false

    var body: some View {
        HStack(spacing: 7) {
            if isLate {
                Circle().fill(KhaytDesign.late).frame(width: 8, height: 8).accessibilityHidden(true)
            }
            Text([L10n.usesArabicLayout ? title : title.uppercased(with: L10n.locale),
                  count?.formatted(.number.locale(L10n.locale))].compactMap { $0 }.joinedLine())
                .font(L10n.usesArabicLayout ? .khayt(12, .bold, relativeTo: .caption2) : .khayt(.eyebrow))
                .khaytTracking(0.9)
                .foregroundStyle(isLate ? KhaytDesign.late : KhaytDesign.note)
        }
        .padding(.horizontal, 4)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

/// A row's piece of the card it shares with its neighbours. Each is a list row of its own, so that
/// it keeps the system's swipe and menu; together they draw one card.
struct JobCardPiece: ViewModifier {
    let isFirst: Bool
    let isLast: Bool
    let isLate: Bool

    func body(content: Content) -> some View {
        let r = KhaytDesign.radiusCard
        let shape = UnevenRoundedRectangle(topLeadingRadius: isFirst ? r : 0, bottomLeadingRadius: isLast ? r : 0,
                                           bottomTrailingRadius: isLast ? r : 0, topTrailingRadius: isFirst ? r : 0,
                                           style: .continuous)
        content
            .background(KhaytDesign.surface, in: shape)
            .overlay { JobCardEdge(isFirst: isFirst, isLast: isLast, radius: r)
                .stroke(isLate ? KhaytDesign.late.opacity(0.7) : KhaytDesign.hairline, lineWidth: 1) }
            .overlay(alignment: .bottom) {
                if !isLast { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
            }
            .contentShape(shape)
    }
}

/// The card's outline around one piece: the sides always, the top and the bottom only at the ends.
struct JobCardEdge: Shape {
    let isFirst: Bool
    let isLast: Bool
    let radius: CGFloat

    func path(in rect: CGRect) -> Path {
        let b = rect.insetBy(dx: 0.5, dy: 0)
        let top = isFirst ? b.minY + 0.5 : b.minY, bottom = isLast ? b.maxY - 0.5 : b.maxY
        let r = min(radius, b.width / 2, max(0, bottom - top) / (isFirst && isLast ? 2 : 1))
        var p = Path()
        // Up the left side, over the top, down the right side, and back along the bottom.
        p.move(to: CGPoint(x: b.minX, y: isLast ? bottom - r : bottom))
        p.addLine(to: CGPoint(x: b.minX, y: isFirst ? top + r : top))
        if isFirst {
            p.addArc(tangent1End: CGPoint(x: b.minX, y: top), tangent2End: CGPoint(x: b.minX + r, y: top), radius: r)
            p.addLine(to: CGPoint(x: b.maxX - r, y: top))
            p.addArc(tangent1End: CGPoint(x: b.maxX, y: top), tangent2End: CGPoint(x: b.maxX, y: top + r), radius: r)
        } else {
            p.move(to: CGPoint(x: b.maxX, y: top))
        }
        p.addLine(to: CGPoint(x: b.maxX, y: isLast ? bottom - r : bottom))
        if isLast {
            p.addArc(tangent1End: CGPoint(x: b.maxX, y: bottom), tangent2End: CGPoint(x: b.maxX - r, y: bottom), radius: r)
            p.addLine(to: CGPoint(x: b.minX + r, y: bottom))
            p.addArc(tangent1End: CGPoint(x: b.minX, y: bottom), tangent2End: CGPoint(x: b.minX, y: bottom - r), radius: r)
        }
        return p
    }
}
