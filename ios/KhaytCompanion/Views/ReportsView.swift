import SwiftUI
import KhaytCore

/// Reports (signed frame 281:3): Profit, Cash and Outlook, read-only, on
/// the shared rules (`Services/Reports.swift`). A period the phone cannot
/// see whole says "On the Mac" rather than a figure.
struct ReportsView: View {
    @EnvironmentObject private var api: KhaytAPIClient

    enum Page: String, CaseIterable, Identifiable {
        case profit, cash, outlook
        var id: String { rawValue }
        var titleKey: String { "reports.page.\(rawValue)" }
    }

    /// The pages shown: Profit only once the phone holds what the Mac takes
    /// off net (`ReportsData.profit`).
    static func pages(profit: Bool) -> [Page] { profit ? Page.allCases : [.cash, .outlook] }
    private var pages: [Page] { Self.pages(profit: data?.profit ?? api.reportsShowProfit) }

    @State private var chosen: Page?
    private var page: Page { chosen.flatMap { pages.contains($0) ? $0 : nil } ?? pages[0] }
    @State private var byMonth = false
    @State private var data: ReportsData?
    @State private var loaded = false
    @State private var sharing = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Picker(L10n.tr("reports.title"), selection: Binding(get: { page }, set: { chosen = $0 })) {
                    ForEach(pages) { Text(L10n.tr($0.titleKey)).tag($0) }
                }
                .pickerStyle(.segmented)
                if let data {
                    if !data.anything {
                        empty
                    } else {
                        if data.partial { partialNote }
                        switch page {
                        case .profit: if data.profit { profit(data) }
                        case .cash: cash(data)
                        case .outlook: outlook(data)
                        }
                    }
                } else if loaded {
                    ContentUnavailableView(L10n.tr("reports.title"), systemImage: "chart.bar.xaxis",
                                           description: Text(L10n.tr("reports.needs_book")))
                } else {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                }
            }
            .padding(16)
        }
        .background(KhaytDesign.ground.ignoresSafeArea())
        .navigationTitle(L10n.tr("reports.title"))
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(isPresented: $sharing) {
            PaperPage(title: L10n.tr("reports.paper.title"), failure: L10n.tr("reports.paper.failed")) {
                await api.profitPaper(byMonth: byMonth, periodLabel: L10n.tr(byMonth ? "reports.by_month" : "reports.by_quarter"))
            }
        }
        .task(id: byMonth) {
            data = await api.reports(byMonth: byMonth)
            loaded = true
            #if DEBUG
            // `-KhaytReports profit|cash|outlook|months`: a page, for screenshots.
            if let v = UserDefaults.standard.string(forKey: "KhaytReports") {
                if v == "months", !byMonth { byMonth = true }
                if let p = Page(rawValue: v), pages.contains(p) { chosen = p }
                if v == "paper", data?.profit == true { sharing = true }
            }
            #endif
        }
    }

    // MARK: - Profit

    @ViewBuilder
    private func profit(_ data: ReportsData) -> some View {
        Picker(L10n.tr("reports.by_quarter"), selection: $byMonth) {
            Text(L10n.tr("reports.by_quarter")).tag(false)
            Text(L10n.tr("reports.by_month")).tag(true)
        }
        .pickerStyle(.segmented)
        if let latest = data.periods.first, let row = latest.row {
            VStack(alignment: .leading, spacing: 0) {
                Text(Self.periodName(latest.key).uppercased())
                    .font(.khayt(10.5, .bold, relativeTo: .caption2)).khaytTracking(1.05)
                    .foregroundStyle(KhaytDesign.note)
                    .padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 4)
                line(data.word("an.revenue"), money(row.revenue, data))
                if let cogs = row.cogs, cogs > 0 { line(data.word("pnl.cogs"), "− " + money(cogs, data), tone: KhaytDesign.late) }
                if row.expenses > 0 { line(data.word("an.pnl_expenses"), "− " + money(row.expenses, data), tone: KhaytDesign.late) }
                if row.fixed > 0 { line(data.word("pnl.fixed"), "− " + money(row.fixed, data), tone: KhaytDesign.late) }
                if let w = row.waste, w > 0 { line(data.word("pnl.waste"), "− " + money(w, data), tone: KhaytDesign.late) }
                if let d = row.depreciation, d > 0 { line(data.word("pnl.depreciation"), "− " + money(d, data), tone: KhaytDesign.late) }
                // The hours the shop's people logged (`lib/pnl-report.js`, Labour).
                if let l = row.labour, l > 0 { line(data.word("pnl.labour"), "− " + money(l, data), tone: KhaytDesign.late) }
                line(data.word("an.pnl_net"), money(row.net, data), tone: row.net < 0 ? KhaytDesign.late : KhaytDesign.done, bold: true)
            }
            .card()
        }
        VStack(spacing: 0) {
            ForEach(Array(data.periods.dropFirst().enumerated()), id: \.element.id) { index, period in
                if index > 0 { Divider().overlay(KhaytDesign.hairline) }
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(Self.periodName(period.key)).font(.khayt(15, .medium, relativeTo: .body)).foregroundStyle(KhaytDesign.ink)
                        Text(period.row.map { L10n.count("reports.jobs", $0.orders) } ?? L10n.tr("pulse.on_the_mac"))
                            .font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
                    }
                    Spacer(minLength: 8)
                    Text(period.row.map { money($0.net, data) } ?? "—")
                        .font(.khayt(14.5, .semibold, relativeTo: .subheadline).monospacedDigit())
                        .foregroundStyle(period.row == nil ? KhaytDesign.note : KhaytDesign.ink)
                }
                .padding(.horizontal, 14).frame(minHeight: 54)
                .accessibilityElement(children: .combine)
            }
        }
        .card()
        Button { sharing = true } label: {
            Label(L10n.tr("reports.share"), systemImage: "square.and.arrow.up")
                .font(.khayt(15, .semibold, relativeTo: .body))
        }
        .padding(.top, 2)
        V2Note(text: L10n.tr("reports.profit.foot"))
    }

    // MARK: - Cash

    @ViewBuilder
    private func cash(_ data: ReportsData) -> some View {
        if let months = data.cash, let totals = data.cashTotals {
            let top = max(1, months.map { max($0.collected, $0.paidOut) }.max() ?? 1)
            HStack(alignment: .bottom, spacing: 8) {
                ForEach(months) { m in
                    VStack(spacing: 4) {
                        HStack(alignment: .bottom, spacing: 2) {
                            RoundedRectangle(cornerRadius: 3).fill(KhaytDesign.done)
                                .frame(width: 12, height: max(3, 90 * m.collected / top))
                            RoundedRectangle(cornerRadius: 3).fill(KhaytDesign.late.opacity(0.7))
                                .frame(width: 12, height: max(3, 90 * m.paidOut / top))
                        }
                        Text(Self.monthShort(m.key)).font(.khayt(10.5, relativeTo: .caption2)).foregroundStyle(KhaytDesign.note)
                    }
                    .frame(maxWidth: .infinity)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Self.periodName(m.key) + ": " + L10n.format("reports.cash.line", money(m.collected, data), money(m.paidOut, data)))
                }
            }
            .frame(height: 118, alignment: .bottom)
            .padding(14)
            .card()
            VStack(spacing: 0) {
                ForEach(Array(months.reversed().enumerated()), id: \.element.id) { index, m in
                    if index > 0 { Divider().overlay(KhaytDesign.hairline) }
                    line(Self.periodName(m.key), signed(m.net, data), tone: m.net < 0 ? KhaytDesign.late : KhaytDesign.done,
                         sub: L10n.format("reports.cash.line", money(m.collected, data), money(m.paidOut, data)))
                }
                Divider().overlay(KhaytDesign.hairline)
                line(L10n.count("reports.cash.total", months.count), signed(totals.net, data), bold: true,
                     sub: L10n.format("reports.cash.line", money(totals.collected, data), money(totals.paidOut, data)))
                if totals.undated > 0.005 {
                    Divider().overlay(KhaytDesign.hairline)
                    line(L10n.tr("reports.cash.undated"), money(totals.undated, data), tone: KhaytDesign.note,
                         sub: L10n.tr("reports.cash.undated.sub"))
                }
            }
            .card()
            V2Note(text: L10n.tr("reports.cash.foot"))
        } else {
            V2Note(text: L10n.tr(data.partial ? "pulse.on_the_mac" : "reports.cash.none"))
        }
    }

    // MARK: - Outlook

    @ViewBuilder
    private func outlook(_ data: ReportsData) -> some View {
        if let o = data.outlook, let next = o.projection.first {
            VStack(alignment: .leading, spacing: 8) {
                Text(L10n.format("reports.outlook.eyebrow", Self.monthLong(next.label)).uppercased())
                    .font(.khayt(10.5, .bold, relativeTo: .caption2)).khaytTracking(1.05)
                    .foregroundStyle(KhaytDesign.note)
                Text(money(o.nextMonth, data))
                    .font(.khaytDisplay(30, .bold, relativeTo: .largeTitle).monospacedDigit())
                    .foregroundStyle(KhaytDesign.ink)
                if let pct = o.trendPct, let last = o.history.last {
                    Text(L10n.format(pct >= 0 ? "reports.outlook.up" : "reports.outlook.down",
                                     abs(pct).formatted(.number.precision(.fractionLength(0)).locale(L10n.locale)),
                                     Self.monthLong(last.label)))
                        .font(.khayt(13, .medium, relativeTo: .footnote))
                        .foregroundStyle(pct >= 0 ? KhaytDesign.done : KhaytDesign.late)
                }
                let top = max(1, (o.history.map(\.revenue) + [o.nextMonth]).max() ?? 1)
                HStack(alignment: .bottom, spacing: 8) {
                    ForEach(o.history, id: \.key) { m in
                        bar(value: m.revenue, top: top, label: Self.monthShort(m.label), projected: false)
                    }
                    bar(value: o.nextMonth, top: top, label: Self.monthShort(next.label), projected: true)
                }
                .frame(height: 118, alignment: .bottom)
                Text(L10n.tr(o.method == "trend" ? "reports.outlook.note.trend" : "reports.outlook.note.average"))
                    .font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .card()
        } else {
            V2Note(text: L10n.tr(data.partial ? "pulse.on_the_mac" : "reports.outlook.none"))
        }
    }

    private func bar(value: Double, top: Double, label: String, projected: Bool) -> some View {
        VStack(spacing: 4) {
            Group {
                if projected {
                    RoundedRectangle(cornerRadius: 4).strokeBorder(KhaytDesign.attention, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                } else {
                    RoundedRectangle(cornerRadius: 4).fill(KhaytDesign.attention.opacity(0.85))
                }
            }
            .frame(height: max(3, 90 * value / top))
            Text(label).font(.khayt(10.5, relativeTo: .caption2)).foregroundStyle(KhaytDesign.note)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label + ": " + value.formatted(.number.precision(.fractionLength(0)).locale(L10n.locale)))
    }

    // MARK: - Pieces

    private var empty: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(L10n.tr("reports.empty.title")).font(.khayt(16, .semibold, relativeTo: .headline)).foregroundStyle(KhaytDesign.ink)
            Text(L10n.tr("reports.empty.body")).font(.khayt(13.5, relativeTo: .subheadline)).foregroundStyle(KhaytDesign.note)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading).card()
    }

    private var partialNote: some View {
        V2Note(text: L10n.tr("reports.partial"), tone: KhaytDesign.attention)
    }

    private func line(_ label: String, _ value: String, tone: Color = KhaytDesign.ink, bold: Bool = false, sub: String? = nil) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(label).font(.khayt(14.5, bold ? .semibold : .regular, relativeTo: .subheadline)).foregroundStyle(KhaytDesign.ink)
                if let sub { Text(sub).font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.note).fixedSize(horizontal: false, vertical: true) }
            }
            Spacer(minLength: 8)
            Text(value).font(.khayt(14.5, bold ? .bold : .semibold, relativeTo: .subheadline).monospacedDigit()).foregroundStyle(tone)
        }
        .padding(.horizontal, 14).frame(minHeight: 46)
        .accessibilityElement(children: .combine)
    }

    private func money(_ v: Double, _ data: ReportsData) -> String { Money.text(v, data.currency) }
    private func signed(_ v: Double, _ data: ReportsData) -> String { (v >= 0 ? "+ " : "− ") + Money.text(abs(v), data.currency) }

    // MARK: - Period names (the book's Gregorian calendar)

    /// "2026-Q3" → "Q3 2026"; "2026-09" → "Sep 2026".
    nonisolated static func periodName(_ key: String) -> String {
        let parts = key.split(separator: "-")
        guard parts.count == 2 else { return key }
        if parts[1].hasPrefix("Q") { return L10n.format("reports.quarter", String(parts[1].dropFirst()), String(parts[0])) }
        return monthDate(key).map { $0.formatted(Date.FormatStyle(calendar: OwnerViews.bookCalendar).month(.abbreviated).year().locale(L10n.locale)) } ?? key
    }

    nonisolated static func monthShort(_ key: String) -> String {
        monthDate(key).map { $0.formatted(Date.FormatStyle(calendar: OwnerViews.bookCalendar).month(.abbreviated).locale(L10n.locale)) } ?? key
    }

    /// The engine's own month label ("2026-09", `Forecast.label`) → "September".
    nonisolated static func monthLong(_ label: String) -> String {
        monthDate(label).map { $0.formatted(Date.FormatStyle(calendar: OwnerViews.bookCalendar).month(.wide).locale(L10n.locale)) } ?? label
    }

    nonisolated static func monthDate(_ key: String) -> Date? {
        BookReader.periodStart(key, calendar: OwnerViews.bookCalendar).map { $0.addingTimeInterval(12 * 3600) }
    }
}
