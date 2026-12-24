import SwiftUI
import KhaytCore

// C3 (Figma 455:101): the pieces of Today. The owner's Today and the floor
// phone's share them: a list card with its eyebrow inside, one 44pt row per
// thing, and two cards side by side (Money or Next up, then Machines).

/// "NEEDS YOU · 4": mono caps; Arabic keeps its own face, uncased.
struct TodayEyebrow: View {
    let text: String
    var body: some View {
        Text(L10n.usesArabicLayout ? text : text.uppercased())
            .font(L10n.usesArabicLayout ? .khayt(12, .bold, relativeTo: .caption2) : .khayt(.eyebrow))
            .khaytTracking(0.9)
            .foregroundStyle(KhaytDesign.note)
            .lineLimit(1)
            .accessibilityAddTraits(.isHeader)
    }
}

/// One row of a Today list: a dot, what it is, a short detail and a chevron.
struct TodayRow: Identifiable {
    let id: String
    var dot: Color = KhaytDesign.note
    let title: String
    var detail: String = ""
    var hint: String?
    let open: () -> Void
}

/// A Today list: its eyebrow, then rows split by hairlines, then an optional
/// last row ("All jobs ›", "2 more").
struct TodayListCard: View {
    let title: String
    let rows: [TodayRow]
    var footer: TodayRow?
    /// Needs you (Figma iPhone 627:41): the detail under its title at every
    /// size, so neither is cut. A day of the week always fits beside one.
    var detailBelow = false
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            TodayEyebrow(text: title)
                .padding(.horizontal, 16).padding(.vertical, 12)
            ForEach(rows) { row in
                Rectangle().fill(KhaytDesign.hairline).frame(height: 1)
                line(row, plain: false)
            }
            if let footer {
                Rectangle().fill(KhaytDesign.hairline).frame(height: 1)
                line(footer, plain: true)
            }
        }
        .khaytCardChrome()
    }

    private func line(_ row: TodayRow, plain: Bool) -> some View {
        Button(action: row.open) {
            HStack(spacing: 10) {
                if !plain {
                    Circle().fill(row.dot).frame(width: 8, height: 8).accessibilityHidden(true)
                }
                // At the accessibility sizes the detail goes under the
                // title: beside it, both were cut to a word.
                let large = typeSize.isAccessibilitySize
                let stacked = large || detailBelow
                AnyLayout(stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
                                  : AnyLayout(HStackLayout(spacing: 8))) {
                    Text(row.title)
                        .font(plain ? Font.khayt(.footnote) : Font.khayt(.body).weight(.semibold))
                        .foregroundStyle(plain ? KhaytDesign.brand : KhaytDesign.ink)
                        .lineLimit(large ? 3 : stacked ? 2 : 1)
                        .layoutPriority(1)   // the detail gives way first
                    if !stacked { Spacer(minLength: 8) }
                    if !row.detail.isEmpty {
                        Text(row.detail)
                            .font(.khayt(.footnote))
                            .foregroundStyle(KhaytDesign.note)
                            .lineLimit(stacked ? 2 : 1)
                    }
                }
                if stacked { Spacer(minLength: 0) }
                Image(systemName: "chevron.forward")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(KhaytDesign.note)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, typeSize.isAccessibilitySize ? 8 : detailBelow ? 9 : 0)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint(row.hint ?? "")
    }
}

/// A job on a machine now: "X1C · Drone arm", its end time, how far along.
struct TodayRunningJob: Identifiable, Equatable {
    let id: String
    let machine: String
    let job: String
    /// 0…1, nil when the printer has not said.
    var progress: Double?
    /// "12:32", "tomorrow 09:10": the shared finish clock, without "Ends".
    var ends: String?

    /// `EndsAtWords` in the app's language, the time alone (the card's
    /// column says what it is).
    static func ends(secondsLeft: Int?, estimate: Bool = false, now: Date = Date()) -> String? {
        EndsAtWords.line(left: secondsLeft.map(Double.init), paused: false, estimate: estimate, now: now,
                         locale: L10n.locale) { $0 == "ends_at.when" ? "%@" : L10n.tr($0) }
    }

    /// Up to `limit`, the machines' own order.
    static let limit = 3
}

/// Machines: "3 of 5 ›", then each running job with its end time and an
/// amber progress bar. Opens Machines.
struct TodayMachinesCard: View {
    /// (busy, of): nil when this phone cannot say.
    let count: (busy: Int, of: Int)?
    let jobs: [TodayRunningJob]
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 6) {
                    TodayEyebrow(text: L10n.tr("tab.machines"))
                    Spacer(minLength: 4)
                    if let count {
                        Text(L10n.format("tile.machines.value", count.busy, count.of))
                            .font(.khayt(.eyebrow)).monospacedDigit()
                            .foregroundStyle(KhaytDesign.note)
                    }
                    Image(systemName: "chevron.forward")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(KhaytDesign.note)
                        .accessibilityHidden(true)
                }
                if jobs.isEmpty {
                    Text(L10n.tr("floor.today.printing.none"))
                        .font(.khayt(.footnote))
                        .foregroundStyle(KhaytDesign.note)
                } else {
                    ForEach(jobs.prefix(TodayRunningJob.limit)) { job in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 6) {
                                Text([job.machine, job.job].joinedLine())
                                    .font(Font.khayt(.footnote))
                                    .foregroundStyle(KhaytDesign.ink)
                                    // Two lines: a long printer name must
                                    // not hide the job ("Bambu X1C · …").
                                    .lineLimit(2).truncationMode(.tail)
                                    .fixedSize(horizontal: false, vertical: true)
                                Spacer(minLength: 4)
                                if let ends = job.ends {
                                    Text(ends)
                                        .font(.khayt(.footnote)).monospacedDigit()
                                        .foregroundStyle(KhaytDesign.note)
                                        .lineLimit(1).fixedSize()
                                }
                            }
                            ProgressBar(value: job.progress ?? 0)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(14)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .khaytCardChrome()
        }
        .buttonStyle(.plain)
    }

    private struct ProgressBar: View {
        let value: Double
        var body: some View {
            GeometryReader { g in
                ZStack(alignment: .leading) {
                    Capsule().fill(KhaytDesign.hairline)
                    Capsule().fill(KhaytDesign.thread)
                        .frame(width: g.size.width * min(max(value, 0), 1))
                }
            }
            .frame(height: 3)
            .accessibilityHidden(true)
        }
    }
}

/// A figure card: eyebrow, the figure, a line that opens more, and an
/// optional red line (Owed's "2 payments overdue"; hidden at zero).
struct TodayFigureCard: View {
    let title: String
    let figure: String
    var sub: String = ""
    var alert: String?

    /// No action of its own: the caller wraps it (a NavigationLink, a Button).
    var body: some View {
            VStack(alignment: .leading, spacing: 6) {
                TodayEyebrow(text: title)
                Text(figure)
                    .font(Font.khayt(.figure).monospacedDigit())
                    .foregroundStyle(KhaytDesign.ink)
                    .lineLimit(2).minimumScaleFactor(0.6)
                if !sub.isEmpty {
                    HStack(spacing: 3) {
                        Text(sub).font(.khayt(.footnote)).foregroundStyle(KhaytDesign.note).lineLimit(2)
                        Image(systemName: "chevron.forward")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(KhaytDesign.note)
                            .accessibilityHidden(true)
                    }
                }
                if let alert {
                    Text(alert).font(.khayt(.footnote)).foregroundStyle(KhaytDesign.late).lineLimit(2)
                }
                Spacer(minLength: 0)
            }
            .padding(14)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .khaytCardChrome()
            .accessibilityElement(children: .combine)
    }
}

/// Two Today cards side by side; stacked at the accessibility text sizes.
struct TodayCardPair<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @ViewBuilder let content: Content
    var body: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 10))
                                                  : AnyLayout(HStackLayout(alignment: .top, spacing: 10))
        layout { content }.fixedSize(horizontal: false, vertical: true)
    }
}

/// One group of the owner's Today: its heading, and a card of rows.
struct TodayGroup<Rows: View>: View {
    let title: String
    var count: Int? = nil
    var isLate = false
    @ViewBuilder let rows: Rows

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            CardHeading(title: title, count: count, isLate: isLate)
            VStack(alignment: .leading, spacing: 0) { rows }.card()
        }
        .padding(.horizontal, 16)
        .padding(.top, 14)
    }
}

/// One row of a `TodayGroup`: what it is, a line under it, and a chevron, or the button that deals
/// with it on the spot.
struct TodayLine: View {
    let title: String
    var detail: String = ""
    /// The line under it in red: money past its day, or why a tap did not work.
    var isAlert = false
    var dot: Color?
    var mark: JobOrder.Level = .normal
    var hint: String?
    var action: String?
    var isWorking = false
    let isFirst: Bool
    var act: () -> Void = {}
    let open: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            if !isFirst { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
            SideOrStacked(alignment: .center) {
                Button(action: open) {
                    HStack(spacing: 10) {
                        if let dot { Circle().fill(dot).frame(width: 8, height: 8).accessibilityHidden(true) }
                        CardLines(title: title, line: detail, isLate: isAlert)
                        Spacer(minLength: 0)
                        PriorityMark(level: mark)
                        if action == nil {
                            Image(systemName: "chevron.forward").font(.caption).foregroundStyle(KhaytDesign.note)
                                .accessibilityHidden(true)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint(hint ?? "")
            } value: {
                if let action {
                    if isWorking { ProgressView().frame(minWidth: 44, minHeight: 44) } else { CardAction(title: action, action: act) }
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .frame(minHeight: 44)
        }
    }
}
