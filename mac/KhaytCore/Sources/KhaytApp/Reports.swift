import SwiftUI
import KhaytCore

/// The shop's quarters: what it earned, what it spent, what it kept.
///
/// The figures are `lib/pnl-report.js`'s `pnlByPeriod` — which orders count,
/// which are voided, how the tax is worked out, and how a quarter in progress
/// is charged its share of the overhead. All of it was inline in the Electron
/// analytics screen, so this app had no P&L and no way to have one without a
/// second opinion about the shop's money.
///
/// A table and not a chart, deliberately: this is the screen a shop reads at
/// the end of a quarter to decide something, and a bar it cannot read a figure
/// off is decoration.
struct Reports: View {
    @Bindable var shop: Shop
    @State private var rows: [PnlPeriod] = []
    @State private var owed: Receivables?
    @State private var best: KhaytEngine.TopLists?
    @State private var machinePL: KhaytEngine.MachineProfitReport?
    @State private var success: [KhaytEngine.SuccessRow] = []
    @State private var successPercent: [String: Int] = [:]
    @State private var successTone: [String: KhaytEngine.SuccessTone] = [:]
    /// What the shop must bill this month to cover what it pays anyway.
    /// Beside the quarters rather than on a page of its own: a shop reading
    /// what it made is the shop that wants to know whether it was enough.
    @State private var floor: KhaytEngine.BreakEven?
    /// What reached the bank rather than what was earned. Beside the quarters
    /// because a shop can be profitable and unable to pay the rent, and the
    /// P&L alone cannot say which it is.
    @State private var flow: KhaytEngine.CashFlow?
    /// A year of what an hour earned and what a gram cost. See `TrendsChart`.
    @State private var trends: KhaytEngine.CostTrends?
    /// What each customer has been worth over its whole life with the shop —
    /// beside the top lists, which answer "who is biggest this period".
    @State private var worth: KhaytEngine.ClientValue?
    /// How many quotes turn into work, beside how accurate they are.
    @State private var funnel: KhaytEngine.QuoteFunnel?
    /// Which products actually earn — beside the list of what sells most,
    /// which is a different question and often a different order.
    @State private var earns: KhaytEngine.ProductProfit?
    /// Whether the shop is growing or serving the same people.
    @State private var mix: KhaytEngine.CustomerMix?
    /// When work actually finishes — which day, which hour, and how much of it
    /// on days the shop is shut.
    @State private var when: KhaytEngine.Throughput?
    /// How long a job takes, by month and by product. See `CycleTimeCard`.
    @State private var cycle: KhaytEngine.CycleTime?
    @State private var lead: KhaytEngine.LeadTime?
    /// Whether the shop keeps its promises. See `OnTimeCard`.
    @State private var promises: KhaytEngine.OnTime?
    /// How much passes inspection, and how much first time.
    @State private var quality: KhaytEngine.QcMetrics?
    /// What customers said, over the same six months the card draws — see
    /// `RatingTrendCard` for why the caption used to cover a different span
    /// from the chart under it.
    @State private var ratings: KhaytEngine.RatingTrend?
    /// Every rating in the book: average, star spread and NPS — the other
    /// app's "Customer Satisfaction" card (`lib/rating-trend.js summary`).
    @State private var surveys: KhaytCore.RatingTrend.Summary?
    /// Where the shop's customers came from. Beside the customer mix, which
    /// says whether it is finding new ones at all.
    @State private var sources: KhaytEngine.ClientSources?
    /// Whether customers come back, and how soon. See `ClientRetentionCard`.
    @State private var retention: KhaytEngine.ClientRetention?
    /// Who did the work, and the hours they logged. Nil for a book with no
    /// operators / no time logged, and then nothing is drawn.
    @State private var staff: KhaytEngine.OperatorPerformance?
    @State private var labour: KhaytEngine.OperatorTime?
    /// The P&L's expense figure, broken up. NOT the Expenses screen's panel —
    /// `ExpenseCategoriesCard` has the argument for why they differ.
    @State private var spending: KhaytEngine.Spending?
    /// What servicing each machine cost this year. The book already held this
    /// list — it is what the machine P&L subtracts — and nothing drew it.
    @State private var maintenance: [KhaytEngine.MaintenanceCostRow] = []
    /// How long each machine was out of action, over three months. The rule
    /// has been bundled since the scheduler started using it; nothing drew it.
    @State private var downtime: [KhaytEngine.DowntimeRow] = []
    @State private var downtimeMonths: [String] = []
    /// How far each machine runs from its quote, and the shop's own figure.
    /// Not filtered to the chosen period: a machine's calibration is not a
    /// property of this quarter, and the measured-only filter already thins the
    /// readings enough without also throwing away last month's.
    @State private var accuracy: [KhaytEngine.MachineAccuracy] = []
    /// The P&L by site, over the chosen period. Nil for a book with no
    /// locations, and then nothing is drawn.
    @State private var sites: KhaytEngine.LocationPl?
    @State private var shopAccuracy: KhaytEngine.MachineAccuracy?
    @State private var power: [KhaytEngine.MachinePower] = []
    @State private var variance: [KhaytEngine.ModelVariance] = []
    /// The sentence each row earned, keyed by model. Worked out here rather
    /// than in the row's body: it is an engine call, and a body runs whenever
    /// anything near it changes.
    @State private var advice: [String: KhaytEngine.VarianceAdvice] = [:]
    @State private var order: [KeyPathComparator<PnlPeriod>] = [.init(\.period, order: .reverse)]
    @SceneStorage("reports.columns") private var columns: TableColumnCustomization<PnlPeriod>
    /// The VAT for the chosen period — `lib/vat-summary.js` over the same rows
    /// the table draws. Nil until worked out; `applies` false for a shop with
    /// no tax set, and then nothing is drawn.
    @State private var vat: VatSummary?
    /// The period the P&L covers, remembered per window like the columns
    /// beside it (`PnlRange.stored`). Restored into the shop when the page
    /// opens, written back whenever the shop picks another.
    @SceneStorage("reports.pnlRange") private var storedRange = ""

    var body: some View {
        VStack(spacing: 0) {
            Picker("", selection: $shop.reportPage) {
                ForEach(ReportPage.allCases) { p in Text(shop.words.callIt(p.key)).tag(p) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .fixedSize()
            .padding(.vertical, 8)

            // The custom range's two days, above everything the page draws —
            // including the empty state, or a range that matched nothing
            // would leave no way to change it.
            if shop.reportPage == .profit && shop.pnlRange.kind == .custom {
                PnlCustomRange(shop: shop)
            }

            if shop.reportPage == .owing {
                Owing(shop: shop, owed: owed)
            } else if shop.reportPage == .best {
                Best(shop: shop, best: best, worth: worth, earns: earns, mix: mix,
                     when: when, quality: quality, cycle: cycle, lead: lead,
                     promises: promises, ratings: ratings, surveys: surveys, sources: sources,
                     retention: retention, staff: staff, labour: labour)
            } else if shop.reportPage == .quoting {
                Quoting(shop: shop, rows: variance, said: advice, funnel: funnel)
            } else if shop.reportPage == .machines {
                MachineProfitPage(shop: shop, report: machinePL,
                                  accuracy: accuracy, shopAccuracy: shopAccuracy,
                                  power: power,
                                  maintenance: maintenance,
                                  downtime: downtime, downtimeMonths: downtimeMonths,
                                  sites: sites, success: success, successPercent: successPercent,
                                  successTone: successTone)
            } else if shop.reportPage == .custom {
                CustomReportPage(shop: shop)
            } else if rows.isEmpty {
                // Three different empties: dates that cannot be read, a period
                // with nothing in it, and a book with nothing finished at all.
                EmptyHere(title: shop.words.callIt(emptyKey), mark: .reports)
                    .frame(maxHeight: .infinity)
            } else {
                HSplitView {
                    // ── THE ARITHMETIC, THEN THE TABLE ────────────────────
                    //
                    // This page was the one screen in the app with no drawing
                    // on it at all: a table and a panel of totals. It printed
                    // a quarter's net in a cell, and a number in a cell is a
                    // number a shop either trusts or does not.
                    //
                    // The chart is the same arithmetic `lib/pnl-report.js`
                    // already did, laid out so it can be checked by eye. The
                    // table stays underneath — a chart is not a replacement
                    // for the figures, and the lightest bar on it is only
                    // legible BECAUSE the figures are there.
                    // ── AND IT HAS TO SCROLL ──────────────────────────
                    //
                    // Five sections — a waterfall, the table and three charts
                    // — stacked in a column with nothing to scroll. The stack
                    // is far taller than any window, so the page rendered as
                    // an arbitrary slice of itself: no tabs at the top, an
                    // empty column, and "Cash flow" clipped at the bottom
                    // edge. This is the DEFAULT report page, so it was the
                    // first thing the screen showed.
                    //
                    // Every other page here already scrolls — `Best` does,
                    // and so does the `Totals` panel on the right of this very
                    // split. This one was the exception.
                    ScrollView {
                    VStack(spacing: 0) {
                        if let latest = rows.first { QuarterDrawn(shop: shop, row: latest) }
                        // A DEFINITE HEIGHT, because `Table` is greedy: given
                        // an unbounded column it takes everything and leaves
                        // the charts below it nowhere to be.
                        //
                        // Sized to what it HOLDS rather than to a constant. A
                        // flat 340 left a shop with two quarters staring at a
                        // hand's depth of empty table between its figures and
                        // the cash-flow chart — which reads as a screen that
                        // failed to draw, not as a table with room to grow.
                        // Capped so a shop with three years of quarters gets a
                        // table that scrolls rather than a page that does.
                        table
                            .frame(height: Self.tableHeight(rows.count, lines: Self.expenseLines(rows)))
                        // WHY A MARGIN CAN READ −400%. Finished jobs charged
                        // nothing still cost their material, and the margin
                        // counts it. Said, with the way to leave them out,
                        // rather than left as a number that looks like a fault.
                        // LOGGED LABOUR BESIDE PAY BOOKED AS A COST. The rule
                        // cannot know whether a salary and the hours are the
                        // same money, so it says so and subtracts nothing.
                        if rows.contains(where: { $0.labourOverlap == true }) {
                            Text(shop.words.callIt("pnl.labour_overlap"))
                                .font(TypeScale.body()).foregroundStyle(Khayt.attention)
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, Metric.screen)
                                .padding(.top, 8)
                        }
                        if let note = unpricedNote {
                            Text(note)
                                .font(TypeScale.body()).foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                // The screen's own margin, like the chart under
                                // it — flush to the edge it read as overflow.
                                .padding(.horizontal, Metric.screen)
                                .padding(.top, 8)
                        }
                        // Under the table rather than beside it: the quarters
                        // are what the shop earned, and this is the follow-up
                        // question — did any of it arrive.
                        CashFlowChart(shop: shop, flow: flow)
                            .padding(Metric.screen)
                        // And the two figures behind both: what an hour of
                        // printing earned and what a gram of material cost.
                        TrendsChart(shop: shop, trends: trends)
                            .padding(Metric.screen)
                        // And where the money went. Under the two charts of
                        // what came in, because that is the order the table
                        // above reads in — revenue, then what it cost.
                        ExpenseCategoriesCard(shop: shop, report: spending,
                                              period: shop.pnlPeriodTitle())
                            .padding(Metric.screen)
                        // The other app's six-month trend charts — revenue
                        // against spending, and the margin — and which
                        // filament earns and how much of each is used.
                        // Shared rules: lib/pnl-trend.js, lib/filament-report.js.
                        RevenueTrendCards(shop: shop)
                            .padding(Metric.screen)
                        FilamentReportCards(shop: shop)
                            .padding(Metric.screen)
                    }
                    }
                    Totals(shop: shop, rows: rows, floor: floor, vat: vat,
                           period: shop.pnlRange.kind == .all ? nil : shop.pnlPeriodTitle())
                        // At most 300: at the default window the split gave
                        // the totals ~345pt of a 360 maximum and the table
                        // lost its last column. The totals wrap; a Table
                        // column cannot.
                        .frame(minWidth: 240, idealWidth: 280, maxWidth: 300)
                }
            }
        }
        .background(Khayt.ground)
        // Only the Best page reads the period, so only it offers the control.
        // A picker on a screen it does not move is a control that teaches a
        // shop it does nothing.
        .screenToolbar {
            if shop.reportPage == .best {
                ToolbarItem { PeriodMenu(shop: shop) }
            }
            // Quarter or month, on the one page that has a grain to choose.
            if shop.reportPage == .profit {
                ToolbarItem { PnlPeriodMenu(shop: shop) }
                ToolbarItem { PnlExportMenu(shop: shop) }
                ToolbarItem {
                    Picker("", selection: $shop.pnlByMonth) {
                        Text(shop.words.callIt("mac.by_quarter")).tag(false)
                        Text(shop.words.callIt("mac.by_month")).tag(true)
                    }
                    .pickerStyle(.segmented).labelsHidden().fixedSize()
                }
            }
        }
        // Once per time the page is opened — no id, so a recompute or a
        // redraw does not count again.
        .task { Telemetry.feature(.reportOpened, in: shop) }
        // The time log too, and the rows rather than a count: logged labour is
        // a line of the P&L, and logging an hour, changing one or ⌘Z on one
        // moves no count above — the net stayed stale until the page reopened.
        .task(id: LedgerKey(books: shop.orderRows.count + shop.expenseRows.count,
                            entries: shop.timeEntryRows)) { await recompute() }
        // The P&L's grain is a view preference; only the rows it draws move.
        .task(id: shop.pnlByMonth) { await recompute() }
        // And the period: every figure on the page follows it.
        .task(id: shop.pnlRange) { await recomputePnl() }
        .onAppear {
            if let remembered = PnlRange(stored: storedRange), remembered != shop.pnlRange {
                shop.pnlRange = remembered
            }
        }
        .onChange(of: shop.pnlRange) { _, range in storedRange = range.stored }
        // The period is the Best page's alone — the P&L reports every quarter
        // at once and the receivables age themselves — so recomputing all three
        // when it changes would be three answers to a question one asked.
        .task(id: shop.period) { await recomputeBest() }
        // Every finished job in the book, not the chosen period: four prints of
        // one model across a year is the evidence, and a quarter that happened
        // to contain one of them is not.
        .task(id: shop.orderRows.count) { await recomputeVariance() }
        // With the PERIOD, unlike the variance: "which machine earned" is a
        // question about a stretch of time, and the same machine can be the
        // best one quarter and the worst the next. That is the point of asking.
        .task(id: MachinesKey(period: shop.period, entries: shop.timeEntryRows)) {
            await recomputeMachinePL()
        }
        // And when a site is added, renamed or deleted, or a machine moved to
        // another — none of which changes the period or the counts above.
        .task(id: SitesKey(locations: shop.locationRows, placed: shop.machines.map { $0.locationId ?? "" },
                           books: shop.orderRows.count + shop.expenseRows.count + shop.wasteRows.count,
                           entries: shop.timeEntryRows)) {
            if let engine = shop.engine { await recomputeSites(engine) }
        }
        // And when an operator is added or changed, a job is put on somebody,
        // or time is logged — none of which moves a count above.
        .task(id: StaffKey(operators: shop.operatorRows, entries: shop.timeEntryRows,
                           assigned: shop.orders.map { $0.operatorId ?? "" },
                           books: shop.orderRows.count + shop.wasteRows.count)) {
            await recomputeStaff()
        }
        // And NOT with the period, beside it on the same screen. "Which machine
        // earned" is a question about a stretch of time; "is this machine
        // slower than its slicer thinks" is a question about the machine, and
        // answering it from one quarter's prints would throw away most of the
        // little evidence the measured-only filter leaves.
        .task(id: shop.orderRows.count) { await recomputeAccuracy() }
    }

    /// Header, then a row each, within reason.
    ///
    /// 44pt per row, not the 28 an ordinary one-line row takes: the Expenses
    /// column carries TWO lines — the figure and the overhead charged to the
    /// period underneath it — because the shop is owed the number it can
    /// check. Measured off a capture after the first guess clipped the second
    /// quarter's overhead line behind the cash-flow heading.
    ///
    /// Floor of ONE row, not two: the shop's real book has one quarter, and
    /// the second, empty row pushed the cash-flow totals (Collected / Expenses /
    /// Net) under the bottom edge of the window (alpha.51 review). The first
    /// version floored at two so a shop with one quarter still got a table that
    /// looks like one; ceiling of ten so three years of quarters scroll inside
    /// the table rather than making the page itself enormous.
    ///
    /// THREE lines when a quarter carries machine depreciation as well as
    /// overhead: the expenses cell then stacks the figure and two captions,
    /// and at 44 a row cut the depreciation caption in half.
    static func tableHeight(_ count: Int, lines: Int = 2) -> CGFloat {
        let rows = CGFloat(max(1, min(count, 10)))
        return 46 + rows * (lines > 3 ? 76 : lines > 2 ? 60 : 44)
    }

    /// How many lines the tallest expenses cell stacks: the figure, and a
    /// caption each for overhead, depreciation and logged labour. Two is the
    /// floor the row was always given.
    static func expenseLines(_ rows: [PnlPeriod]) -> Int {
        let tallest = rows.map { r in
            1 + (r.fixed > 0 ? 1 : 0) + (r.depreciationValue > 0 ? 1 : 0) + (r.labourValue > 0 ? 1 : 0)
        }.max() ?? 1
        return max(2, tallest)
    }

    /// What the page says when the P&L has no rows.
    private var emptyKey: String {
        if shop.pnlRange.resolve() == .invalid { return "pnl.custom_invalid" }
        return shop.pnlRange.kind == .all ? "an.pnl_empty" : "pnl.no_data_period"
    }

    /// "2026-10-01 – 2026-10-31": the days a row cut short by the span holds.
    static func days(_ row: PnlPeriod) -> String {
        guard let from = row.from, let to = row.to else { return row.period }
        return Figure.isolated(from) + " – " + Figure.isolated(to)
    }

    /// The sentence under the table when some finished work was charged
    /// nothing, or nil when none was.
    private var unpricedNote: String? {
        let n = rows.reduce(0) { $0 + ($1.unpriced ?? 0) }
        guard n > 0 else { return nil }
        return shop.words.callIt("mac.pnl_unpriced", ["n": .number(Double(n))])
    }

    // IDEAL = MINIMUM on every column: a `Table` never shrinks a column below
    // its ideal (measured on Jobs, see `OrdersTable`), so the ideals are the
    // row's floor and the waste column made it wider still. It grows into
    // whatever room the split gives it.
    //
    // PLAIN FIGURES, the currency said once (the statement beside it and the
    // waterfall above carry the mark). With the mark on every cell the nine
    // columns needed ~880pt of ideals and the default window gives the table
    // ~800: "Filament wast…", and VAT and Net cut off the trailing edge — in
    // Arabic the leading one. `CustomersTable` made the same trade. The
    // headers are short labels (`mac.pnl_col_*`); the statement keeps the
    // lines' full names.
    /// The parts of a quarter's Expenses figure, for its tooltip.
    private func expenseParts(_ r: PnlPeriod) -> String {
        var parts: [String] = []
        if r.fixed > 0 { parts.append(shop.words.callIt("mac.pnl_cap_monthly") + " " + Money.figure(r.fixed)) }
        if r.depreciationValue > 0 {
            parts.append(shop.words.callIt("mac.pnl_cap_depreciation") + " " + Money.figure(r.depreciationValue))
        }
        if r.labourValue > 0 { parts.append(shop.words.callIt("mac.pnl_col_labour") + " " + Money.figure(r.labourValue)) }
        return parts.joined(separator: "\n")
    }

    private var table: some View {
        Table(rows.sorted(using: order), sortOrder: $order, columnCustomization: $columns) {
            TableColumn(shop.words.callIt("an.pnl_period"), value: \.period) { r in
                // A row the chosen span cuts short — this month under the
                // quarter view — is marked, and says which days it holds.
                let said = MonthLabel.period(r.period, words: shop.words)
                // Wraps rather than widening the column: "الربع الثالث 2026"
                // at 96 pushed Net Income off the edge (`ColumnWidthsTests`).
                Text(verbatim: r.isPartial ? said + "*" : said)
                    .font(TypeScale.body(weight: .semibold)).monospacedDigit()
                    .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                    .help(r.isPartial ? Self.days(r) : "")
            }
            .width(min: 64, ideal: 64, max: 160)
            TableColumn(shop.words.callIt("an.pnl_orders"), value: \.orders) { r in
                Text("\(r.orders)").monospacedDigit()
            }
            .width(min: 44, ideal: 44, max: 120)
            TableColumn(shop.words.callIt("an.revenue"), value: \.revenue) { r in
                Text(Money.figure(r.revenue)).monospacedDigit()
            }
            .width(min: 70, ideal: 70, max: 220)
            // WHAT THE WORK COST TO MAKE, the figure the margin and the net
            // both take off. Without it on the row the net could not be worked
            // out from the columns beside it, and a -495.8% margin sat next to
            // a positive net income with nothing to say how.
            TableColumn(shop.words.callIt("mac.pnl_col_cogs"), value: \.cogsValue) { r in
                Text(r.cogsValue > 0 ? Money.figure(-r.cogsValue) : "—")
                    .monospacedDigit()
                    .foregroundStyle(r.cogsValue > 0 ? AnyShapeStyle(.secondary) : AnyShapeStyle(Khayt.faint))
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
            .width(min: 84, ideal: 84, max: 220)
            // FILAMENT LOST TO FAILED PRINTS — its own line in the rule since
            // the waste log reached the P&L, signed like every cost here.
            // Only for a shop that has logged any: a column of dashes teaches
            // people to stop reading the ones next to it.
            if rows.contains(where: { $0.wasteValue > 0 }) {
                TableColumn(shop.words.callIt("mac.pnl_col_waste"), value: \.wasteValue) { r in
                    Text(r.wasteValue > 0 ? Money.figure(-r.wasteValue) : "—")
                        .monospacedDigit()
                        .foregroundStyle(r.wasteValue > 0 ? AnyShapeStyle(.secondary) : AnyShapeStyle(Khayt.faint))
                        .frame(maxWidth: .infinity, alignment: .trailing)
                }
                .width(min: 56, ideal: 56, max: 200)
            }
            // "OPERATING COSTS", not "Expenses": this column is expenses AND
            // the monthly overhead AND depreciation AND labour, while the
            // waterfall above names expenses alone "Expenses" — one word, two
            // figures, on one screen.
            TableColumn(shop.words.callIt("mac.pnl_col_operating"), value: \.expenses) { r in
                // What was spent AND the overhead charged to the period, which
                // is the figure the net is worked out from. Two numbers in one
                // column, because the shop is owed the one it can check.
                VStack(alignment: .trailing, spacing: 1) {
                    // Machine depreciation and logged LABOUR ride in this
                    // figure too: the table is at the ten columns a `Table`
                    // builder takes. Their parts are in the tooltip, and the
                    // waterfall and the statement name each as its own line.
                    let spent = r.expenses + r.fixed + r.depreciationValue + r.labourValue
                    // A quarter that spent nothing shows nothing, rather than
                    // "−0.00", which reads as a figure somebody worked out.
                    // Negated rather than prefixed with a minus glyph: the
                    // formatter's own sign is the one the net column uses, and
                    // two different minus signs in one table is a typo.
                    Text(spent > 0 ? Money.figure(-spent) : "—")
                        .monospacedDigit()
                        .foregroundStyle(spent > 0 ? AnyShapeStyle(Khayt.attention) : AnyShapeStyle(Khayt.faint))
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
                // ITS PARTS IN A TOOLTIP, NOT UNDER IT. Three captions here
                // widened the column to 170 and the table's ideals past the
                // room beside the totals; a `Table` never shrinks below its
                // ideals, so Net Income — the column that matters most — went
                // off the edge (alpha.61 review). The same parts are drawn,
                // per quarter, in the waterfall right above the table.
                .help(expenseParts(r))
            }
            .width(min: 92, ideal: 92, max: 260)
            // The margin on what the shop kept. Blended by the rule, so one
            // small job at a high margin cannot colour a month green.
            TableColumn(shop.words.callIt("mac.pnl_col_margin"), value: \.marginSort) { r in
                if let pct = r.marginPct {
                    Text(Money.quantity(pct, decimals: pct == pct.rounded() ? 0 : 1) + "%")
                        .monospacedDigit()
                        .foregroundStyle(pct < 10 ? Khayt.late : pct < 25 ? Khayt.attention : .primary)
                } else {
                    Text("—").foregroundStyle(Khayt.faint)
                }
            }
            // The table's last 10pt of slack, so the header is never cut.
            .width(min: 64, ideal: 64, max: 120)
            TableColumn(shop.words.callIt("mac.pnl_col_vat"), value: \.vatCollected) { r in
                Text(Money.figure(r.vatCollected))
                    .monospacedDigit().foregroundStyle(.secondary)
            }
            .width(min: 64, ideal: 64, max: 200)
            // WHAT IS ACTUALLY OWED, in its own column beside what was charged.
            // The tax a shop paid on its purchases comes off the tax it
            // charged, and the difference is the figure a return is filed on.
            //
            // Shown only to a shop that reclaims anything: a column of zeros
            // teaches people to stop reading the ones next to it. A conditional
            // TableColumn needs macOS 14.4, which is why this was a second line
            // squeezed into the column before — the app's floor is 26 now.
            if shop.reclaimsTax {
                TableColumn(shop.words.callIt("exp.vat_due"), value: \.vatDue) { r in
                    VStack(alignment: .trailing, spacing: 1) {
                        Text(Money.figure(r.vatDue))
                            .monospacedDigit()
                        if r.vatReclaimable > 0 {
                            Text(Money.figure(-r.vatReclaimable))
                                .font(TypeScale.caption()).foregroundStyle(Khayt.faint)
                                .help(shop.words.callIt("exp.vat_reclaimed"))
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .trailing)
                }
                .width(min: 72, ideal: 72, max: 220)
            }
            TableColumn(shop.words.callIt("an.pnl_net"), value: \.net) { r in
                Text(Money.figure(r.net))
                    .font(TypeScale.body(weight: .semibold)).monospacedDigit()
                    .foregroundStyle(r.net >= 0 ? AnyShapeStyle(.primary) : AnyShapeStyle(Khayt.late))
            }
            .width(min: 80, ideal: 80, max: 220)
        }
        // NO ZEBRA. This table has one row per quarter — two of them on the
        // shop's own book — and the stripes are drawn down the whole window
        // whether there are rows in them or not, so a shop with a young book
        // read two figures above a dozen empty grey bands and reasonably
        // wondered what had failed to load. The same thing made the filament
        // shelf look broken.
        //
        // Striping earns its keep across forty rows of similar numbers. It
        // cannot here, because there will never be forty quarters, and the
        // separators already carry the eye across a row this short.
        // EVERY COLUMN HAS A CEILING, and this is the one table that needs
        // one.
        //
        // A `Table` spreads its spare width across its columns, which on a
        // 2560-point display put a quarter's name and its net income fifteen
        // hundred points apart — the two ends of a row somebody has to read as
        // one line. The other three tables in this app can afford that: they
        // stripe their rows, and zebra is what carries an eye across a wide
        // row. This is the only one with striping switched OFF — deliberately,
        // because it holds one row per quarter and stripes down an empty
        // window looked like a screen that had failed to load — so it has
        // nothing to carry the eye and must not spread in the first place.
        //
        // The slack goes nowhere and the table simply ends. That is the right
        // answer for six columns of money: a figure is as readable at 140
        // points as at 400, and the space is better spent as nothing.
        .tableStyle(.inset(alternatesRowBackgrounds: false))
        // The app's ground shows through rather than the system's white.
        //
        // A `Table` paints an opaque background of its own, and beside a pane
        // on `Khayt.ground` that drew a hard seam down the middle of the
        // window — two halves of one screen looking like two documents.
        .scrollContentBackground(.hidden)
    }

    private func recompute() async {
        guard let engine = shop.engine else { rows = []; vat = nil; owed = nil; return }
        await recomputePnl()
        await recomputeBreakEven()
        await recomputeCashFlow()
        await recomputeTrends()
        await recomputeClientValue()
        await recomputeFunnel()
        await recomputeProductProfit()
        await recomputeCustomerMix()
        await recomputeThroughput()
        await recomputeCycleTime()
        await recomputeQuality()
        await recomputeRatings()
        await recomputeSources()
        await recomputeRetention()
        await recomputeMaintenance()
        await recomputeDowntime()
        owed = try? await engine.receivables(
            orders: shop.orderRows, settings: shop.settingsDict, clients: shop.clientRows,
            currencies: Invoice.currencyTable(shop), language: shop.words.language, now: Date())
        await recomputeBest()
    }

    /// Only what the chosen period moves: the rows, the VAT and the expense
    /// breakdown. Apart from `recompute` so a custom day typed a key at a
    /// time does not redraw cash flow, trends and the rest on every key.
    ///
    /// Over the chosen period, through the same `pnlInputs` the export asks
    /// with — so the file a shop sends is the page it is reading.
    private func recomputePnl() async {
        let statement = await shop.pnlStatement()
        rows = statement?.rows ?? []
        vat = VatSummaryCard.pretendSummary ?? statement?.vat
        await recomputeSpending()
    }

    /// The jobs a break-even margin is learned from: finished, unvoided and
    /// BUSINESS (`BusinessScope.countsForBusiness`), as the other app's
    /// `renderBreakEvenCard` filters them. A test print or a gift earns nothing
    /// (`orderEarnedBase`) but its plastic was still counted as a cost, so
    /// every one of them dragged the margin down and pushed the target up.
    static func breakEvenJobs(_ rows: [JSONValue]) -> [JSONValue] {
        rows.filter { row in
            guard case .object(let o) = row else { return false }
            guard case .string(let status)? = o["status"],
                  Shop.finishedStatuses.contains(status) else { return false }
            if case .string(let voided)? = o["voidedAt"], !voided.isEmpty { return false }
            return BusinessScope.countsForBusiness(row)
        }
    }

    private func recomputeBreakEven() async {
        guard let engine = shop.engine else { return }
        // NINETY DAYS, and the same window the other app uses. Long enough that
        // one unusual job does not move the margin, short enough that last
        // year's prices do not set this month's target.
        let since = Calendar.book.date(byAdding: .day, value: -90, to: Date()) ?? Date()
        let day = DateFormatter()
        day.locale = Locale(identifier: "en_US_POSIX")
        day.calendar = .book
        day.dateFormat = "yyyy-MM-dd"
        let month = DateFormatter()
        month.locale = Locale(identifier: "en_US_POSIX")
        month.calendar = .book
        month.dateFormat = "yyyy-MM"

        // Finished, unvoided, and business — the same set the quarters count,
        // because a target derived from one set of jobs and drawn beside a
        // figure derived from another is two answers pretending to be one.
        let completed = Self.breakEvenJobs(shop.orderRows)
        var costs: [JSONValue] = []
        if case .array(let stored)? = shop.settingsDict["fixedCosts"] { costs = stored }

        floor = try? await engine.breakEven(
            fixedCosts: costs, completed: completed,
            since: day.string(from: since), month: month.string(from: Date()),
            settings: shop.settingsDict, clients: shop.clientRows)
    }

    private func recomputeCashFlow() async {
        guard let engine = shop.engine else { return }
        let month = DateFormatter()
        month.locale = Locale(identifier: "en_US_POSIX")
        month.calendar = .book
        month.dateFormat = "yyyy-MM"
        // SIX MONTHS, the same window the other app draws. Long enough to show
        // a season and short enough that each column is still readable at the
        // width this panel gets.
        //
        // The orders are handed over WHOLE: which of them are cash — unvoided,
        // in the shop's trade, and scaled by what was actually paid — is the
        // module's rule and not a filter applied out here, because getting it
        // wrong out here is precisely what the module was written to stop.
        flow = try? await engine.cashFlow(
            orders: shop.orderRows, expenses: shop.expenseRows,
            endMonth: month.string(from: Date()), months: 6,
            settings: shop.settingsDict, clients: shop.clientRows)
    }

    private func recomputeTrends() async {
        guard let engine = shop.engine else { return }
        // TWELVE MONTHS, the other app's window: a year shows a supplier's
        // price rise as a step and a season as a shape. The orders and the
        // shelf are handed over whole; which jobs count and how a gram is
        // priced is the module's rule, for the reason `recomputeCashFlow`
        // gives.
        trends = try? await engine.costTrends(
            orders: shop.orderRows, spools: shop.inventoryRows,
            settings: shop.settingsDict, clients: shop.clientRows,
            now: Date(), months: 12)
    }

    /// The shop's P&L split by site, for the same period as the machine P&L
    /// beside it. Narrowed HERE — the module takes a range only as a callback
    /// — with the same `inPeriod` every other figure on the page is narrowed
    /// by; the P&L rule inside it decides which jobs are finished and count.
    private func recomputeSites(_ engine: KhaytEngine) async {
        guard !shop.locationRows.isEmpty else { sites = nil; return }
        func dated(_ rows: [JSONValue]) -> [JSONValue] {
            rows.filter { row in
                guard case .object(let r) = row, case .string(let d)? = r["date"] else { return false }
                return shop.inPeriod(d)
            }
        }
        let report = try? await engine.locationPl(
            orders: dated(shop.orderRows), expenses: dated(shop.expenseRows),
            wasteLog: dated(shop.wasteRows), machines: shop.machineRows,
            locations: shop.locationRows, settings: shop.settingsDict,
            clients: shop.clientRows, currencies: Invoice.currencyTable(shop),
            inventory: shop.inventoryRows, now: Date(),
            recentMonthlyHours: shop.recentMonthlyHours,
            // Labour by the day it was worked, and the whole book to find
            // each stretch's job in — the job may sit outside the period.
            timeEntries: dated(shop.timeEntryRows), jobs: shop.orderRows,
            // Depreciation over the same span the machine P&L beside this
            // charges it over, so one printer reads the same on both cards.
            range: Shop.periodSpan(shop.period, dates: shop.orderRows.compactMap { row in
                if case .object(let o) = row, case .string(let d)? = o["date"] { return d }
                return nil
            }))
        sites = (report?.located ?? false) ? report : nil
    }

    private func recomputeClientValue() async {
        guard let engine = shop.engine else { return }
        // NOT filtered to the chosen period. Lifetime value is a lifetime — a
        // customer's whole history with the shop is the point of it, and
        // narrowing it to a quarter would make it the top-clients list above
        // with a different heading.
        worth = try? await engine.clientValue(
            clients: shop.clientRows, orders: shop.orderRows, now: Date(),
            quietDays: 90, limit: 10,
            settings: shop.settingsDict, language: shop.words.language)
    }

    private func recomputeFunnel() async {
        guard let engine = shop.engine else { return }
        // NOT filtered to the chosen period. A win rate over one quarter of a
        // small shop is a handful of decisions, and the figure moves twenty
        // points on one job — which makes it noise rather than a rate.
        funnel = try? await engine.quoteFunnel(
            orders: shop.orderRows, now: Date(),
            settings: shop.settingsDict, clients: shop.clientRows)
    }

    private func recomputeProductProfit() async {
        guard let engine = shop.engine else { return }
        earns = try? await engine.productProfit(
            orders: shop.orderRows, products: shop.productRows,
            expenses: shop.expenseRows, untagged: shop.words.callIt("an.untagged"),
            settings: shop.settingsDict, clients: shop.clientRows,
            language: shop.words.language)
    }

    private func recomputeCustomerMix() async {
        guard let engine = shop.engine else { return }
        // The whole book, and no window. Who is NEW cannot be decided from a
        // slice of history, and over a quarter a small shop's split is a
        // handful of decisions rather than a proportion.
        mix = try? await engine.customerMix(
            orders: shop.orderRows, from: "", to: "",
            settings: shop.settingsDict, clients: shop.clientRows)
    }

    private func recomputeThroughput() async {
        guard let engine = shop.engine else { return }
        let open = (try? await engine.openDays(settings: shop.settingsDict))
            ?? Array(repeating: true, count: 7)
        when = try? await engine.throughput(
            orders: shop.orderRows, openDays: open, minimum: 10)
    }

    private func recomputeCycleTime() async {
        guard let engine = shop.engine else { return }
        // Six months, the other app's window, and NOT the chosen period: how
        // long a job takes is a property of the shop, not of a quarter. The
        // table is every finished job — four prints of one product across a
        // year is the evidence that it always runs late.
        cycle = try? await engine.cycleTime(orders: shop.orderRows, now: Date(), months: 6)
        lead = try? await engine.leadTimeByProduct(orders: shop.orderRows, top: 10)
        // Every promise the shop has made, not the chosen period: a delivery
        // record is a record.
        promises = try? await engine.onTime(orders: shop.orderRows)
    }

    private func recomputeQuality() async {
        guard let engine = shop.engine else { return }
        // The whole book. A first-pass yield over one quarter of a small shop
        // is four or five inspections, and one bad week would move it thirty
        // points — which makes it noise rather than a rate.
        quality = try? await engine.qcMetrics(orders: shop.orderRows)
    }

    private func recomputeRatings() async {
        guard let engine = shop.engine else { ratings = nil; return }
        // SIX MONTHS, the window the other app's chart drew — and now the
        // window its caption counts too. Built here rather than in the rule so
        // the caller owns "which months", which is the thing that was wrong.
        var months: [String] = []
        let calendar = Calendar.book
        let now = Date()
        for back in stride(from: 5, through: 0, by: -1) {
            guard let month = calendar.date(byAdding: .month, value: -back, to: now)
            else { continue }
            let parts = calendar.dateComponents([.year, .month], from: month)
            guard let year = parts.year, let m = parts.month else { continue }
            months.append(String(format: "%04d-%02d", year, m))
        }
        ratings = try? await engine.ratingTrend(orders: shop.orderRows, months: months)
        // The whole book, as the other app's card counts it: the trend above
        // is the window, this is the standing.
        surveys = KhaytCore.RatingTrend.summary(orders: shop.orderRows)
    }

    /// The two staff cards. The whole book, NOT the chosen period: an
    /// operator's record is a record, and over a quarter a small shop's
    /// figures for one person are three jobs — which reads as a verdict and is
    /// not one. The other app draws both over the whole book too.
    private func recomputeStaff() async {
        guard let engine = shop.engine, !shop.operatorRows.isEmpty || !shop.timeEntryRows.isEmpty else {
            staff = nil; labour = nil; return
        }
        let perf = try? await engine.operatorPerformance(
            operators: shop.operatorRows, orders: shop.orderRows, wasteLog: shop.wasteRows,
            settings: shop.settingsDict, clients: shop.clientRows)
        staff = (perf?.hasOperators ?? false) && !(perf?.rows.isEmpty ?? true) ? perf : nil
        let time = try? await engine.operatorTime(
            timeEntries: shop.timeEntryRows, orders: shop.orderRows, operators: shop.operatorRows,
            settings: shop.settingsDict, clients: shop.clientRows)
        labour = (time?.entries ?? 0) > 0 ? time : nil
    }

    private func recomputeRetention() async {
        guard let engine = shop.engine else { retention = nil; return }
        // The whole book, NOT the chosen period, for the reason
        // `recomputeCustomerMix` gives: whether a customer came back is
        // decided by their whole history, and a quarter would cut a first
        // order off from the return that answers it.
        retention = try? await engine.clientRetention(
            clients: shop.clientRows, orders: shop.orderRows, today: Shop.today(),
            settings: shop.settingsDict, language: shop.words.language)
    }

    private func recomputeSources() async {
        guard let engine = shop.engine else { sources = nil; return }
        // NOT filtered to the chosen period, for the reason `recomputeClientValue`
        // gives: where a customer came from is a fact about the customer, not
        // about the quarter, and a source is worth judging on everything it has
        // ever brought in.
        sources = try? await engine.clientSources(
            clients: shop.clientRows, orders: shop.orderRows,
            settings: shop.settingsDict)
    }

    private func recomputeSpending() async {
        guard let engine = shop.engine else { spending = nil; return }
        // The expenses of the chosen period, matching the P&L table beside it.
        // A breakdown of every period under a table covering one of them, or
        // the other way round, is two questions on one screen.
        let span = shop.pnlRange.resolve()
        let spent = shop.expenseRows.filter { row in
            guard case .object(let e) = row, case .string(let d)? = e["date"] else { return span == .everything }
            return span.contains(d)
        }
        spending = try? await engine.expenseCategories(spent, reclaimsTax: shop.reclaimsTax)
    }

    private func recomputeMaintenance() async {
        guard let engine = shop.engine else { maintenance = []; return }
        // THIS CALENDAR YEAR, which is the rule's own bucket and the period a
        // shop budgets servicing over — not the chosen range, which the
        // machine P&L beside it uses for a different question.
        maintenance = (try? await engine.maintenanceCost(
            machines: shop.machineRows, entries: shop.maintenanceRows,
            year: MachineProfitPage.thisYear())) ?? []
    }

    private func recomputeDowntime() async {
        guard let engine = shop.engine else { downtime = []; downtimeMonths = []; return }
        // THREE MONTHS, the window the other app draws. Long enough to show a
        // machine that keeps going down and short enough that a repair last
        // spring is not still being counted against a printer.
        let calendar = Calendar.book
        var periods: [(from: Date, to: Date)] = []
        var keys: [String] = []
        for back in stride(from: 2, through: 0, by: -1) {
            guard let day = calendar.date(byAdding: .month, value: -back, to: Date()),
                  let month = calendar.dateInterval(of: .month, for: day)
            else { continue }
            periods.append((from: month.start, to: month.end))
            let parts = calendar.dateComponents([.year, .month], from: day)
            if let y = parts.year, let m = parts.month {
                keys.append(String(format: "%04d-%02d", y, m))
            }
        }
        downtimeMonths = keys
        downtime = (try? await engine.downtimeHours(machines: shop.machineRows,
                                                    months: periods)) ?? []
    }

    private func recomputeMachinePL() async {
        guard let engine = shop.engine else { return }
        await recomputeSites(engine)
        // ── ALL FOUR FILTERED THE SAME WAY ────────────────────────────────
        //
        // The module does not know what a range is, and the bug this code
        // already carries a note about is exactly this asymmetry: maintenance
        // was once filtered by calendar year while revenue was filtered by the
        // chosen range, so "This month" charged January's belt overhaul against
        // July's revenue and a profitable printer read as loss-making.
        let done = await shop.completedInPeriod()
        // How often each printer's prints came out right, over the same
        // range, by the day each run was SENT (a reprint is its own run):
        // every job's runs, finished or not, because a failed print belongs
        // to a job that may still be open.
        //
        // THE DAY IS THE SHOP'S OWN, picked here, and the rule is asked with
        // no dates. Its own `from`/`to` slice a run's timestamp to ten
        // characters, which is the UTC day: a print sent at 01:00 in Riyadh
        // would count on the day before, and at a month's edge in the month
        // before. The Windows/Linux app's table does the same
        // (`renderer/analytics.js`, "the run's LOCAL day").
        let period = shop.period, clock = shop.now
        let sent = Shop.runsSent(shop.orderRows) { Shop.inPeriod($0, period: period, now: clock) }
        success = (try? await engine.successRates(orders: sent, machines: shop.machineRows)) ?? []
        var percents: [String: Int] = [:]
        var tones: [String: KhaytEngine.SuccessTone] = [:]
        for row in success {
            if let p = try? await engine.successPercent(row.rate) { percents[row.machineId] = p }
            if let t = try? await engine.successTone(row.rate, enough: row.enough) { tones[row.machineId] = t }
        }
        successPercent = percents
        successTone = tones
        machinePL = try? await engine.machineProfit(
            machines: shop.machineRows,
            completed: done.orders,
            expenses: done.expenses,
            maintenance: done.maintenance,
            settings: shop.settingsDict, clients: shop.clientRows,
            unassigned: shop.words.callIt("dash.unassigned"),
            // What a straight-line machine's depreciation is pro-rated over:
            // the same period the four collections were filtered by.
            range: Shop.periodSpan(shop.period, dates: shop.orderRows.compactMap { row in
                if case .object(let o) = row, case .string(let d)? = o["date"] { return d }
                return nil
            }),
            recentMonthlyHours: shop.recentMonthlyHours,
            // The denominator for utilisation. Taken from the same period the
            // four collections above were filtered by, and spanning the data
            // itself on "All time" — the other app's answer, so the same
            // machine cannot read at two utilisations depending on which app
            // is open.
            days: shop.periodDays(dates: done.orders.compactMap { row in
                if case .object(let o) = row, case .string(let d)? = o["date"] { return d }
                return nil
            }),
            // The shelf, so what was stocked splits as the shop P&L splits it.
            inventory: shop.inventoryRows,
            // The whole book, so a perHour machine's depreciation is the shop
            // P&L's: hours before its purchase and past its life are not charged.
            orders: shop.orderRows,
            // The time log, filtered as the four are: a job's logged labour is
            // charged to its machine.
            timeEntries: shop.timeEntryRows.filter { row in
                guard case .object(let r) = row, case .string(let d)? = r["date"] else { return false }
                return shop.inPeriod(d)
            })
    }

    private func recomputeAccuracy() async {
        guard let engine = shop.engine else { return }
        // `minSamples: 1`, like the model panel: one measured print IS evidence,
        // and the row carries its own count and confidence so it can say how
        // much. Hiding it until there are two means a shop that has just started
        // measuring sees nothing and concludes the screen is broken.
        accuracy = (try? await engine.machineAccuracy(orders: shop.orderRows, minSamples: 1)) ?? []
        shopAccuracy = try? await engine.shopAccuracy(orders: shop.orderRows, minSamples: 1)
        // Electricity, quoted and metered — beside the time, off the same book.
        power = (try? await engine.powerByMachine(orders: shop.orderRows, machines: shop.machineRows,
                                                  settings: shop.settingsDict)) ?? []
    }

    private func recomputeVariance() async {
        guard let engine = shop.engine else { return }
        // `minSamples: 1` — a single print IS evidence, and the row says so by
        // carrying its own count and confidence. Hiding it until there are two
        // would mean a shop that has just started measuring sees nothing and
        // concludes the screen is broken.
        let rows = (try? await engine.estimateVariance(orders: shop.orderRows, minSamples: 1)) ?? []
        var said: [String: KhaytEngine.VarianceAdvice] = [:]
        for row in rows {
            if let one = try? await engine.varianceAdvice(row) { said[row.printFileId] = one }
        }
        variance = rows
        advice = said
    }

    private func recomputeBest() async {
        guard let engine = shop.engine else { best = nil; return }
        best = try? await engine.topLists(
            orders: shop.orderRows, products: shop.productRows, clients: shop.clientRows,
            settings: shop.settingsDict, currencies: Invoice.currencyTable(shop),
            language: shop.words.language, period: shop.period.rawValue, now: Date())
    }

    /// Who the shop's money came from, and what it is asked for.
    ///
    /// Two lists rather than one, because they answer different questions and
    /// are counted differently: customers are ranked over what completed and
    /// was billed, products over every order in the period whatever became of
    /// it. A part quoted twenty times and made twice belongs at the top of the
    /// second list and nowhere on the first.
    private struct Best: View {
        let shop: Shop
        let best: KhaytEngine.TopLists?
        let worth: KhaytEngine.ClientValue?
        let earns: KhaytEngine.ProductProfit?
        let mix: KhaytEngine.CustomerMix?
        let when: KhaytEngine.Throughput?
        let quality: KhaytEngine.QcMetrics?
        let cycle: KhaytEngine.CycleTime?
        let lead: KhaytEngine.LeadTime?
        let promises: KhaytEngine.OnTime?
        let ratings: KhaytEngine.RatingTrend?
        let surveys: KhaytCore.RatingTrend.Summary?
        let sources: KhaytEngine.ClientSources?
        let retention: KhaytEngine.ClientRetention?
        let staff: KhaytEngine.OperatorPerformance?
        let labour: KhaytEngine.OperatorTime?

        var body: some View {
            // Two cards rather than two halves of one pane divided by a rule.
            // The rule was doing the work a gap and two edges do better, and it
            // left both lists sitting directly on the window with nothing to
            // say where either began.
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    HStack(alignment: .top, spacing: 14) {
                        Ranking(title: shop.words.callIt("an.top_clients"),
                                rows: best?.clients ?? [], empty: "an.no_top_clients",
                                shop: shop, showing: .revenue)
                        Ranking(title: shop.words.callIt("an.top_products"),
                                rows: best?.products ?? [], empty: "an.no_top_products",
                                shop: shop, showing: .count)
                    }
                    // ── AND WHO IS WORTH KEEPING ──────────────────────────
                    //
                    // The lists above answer "who was biggest THIS period",
                    // which is the question a shop asks monthly. This answers
                    // "who has been worth the most, ever, and who has stopped
                    // coming back" — the question it should ask before it
                    // decides who to chase.
                    // Above the lifetime table, because it is the question
                    // that frames it: a shop reading who its best customers are
                    // should know first whether it is finding new ones.
                    CustomerMixCard(shop: shop, report: mix)
                        .card(padding: 14)
                    // Directly under the mix, because they are halves of one
                    // question: that card says whether new customers are
                    // arriving, this one says where from. A shop deciding
                    // where to spend needs both, and neither alone.
                    ClientSourcesCard(shop: shop, report: sources)
                        .card(padding: 14)
                    // And whether the people found that way stay. Above the
                    // lifetime table, which ranks them by what they spent;
                    // this says how many come back at all.
                    ClientRetentionCard(shop: shop, report: retention)
                        .card(padding: 14)
                    ClientValueTable(shop: shop, report: worth)
                        .card(padding: 14)
                    // ── AND WHICH OF THEM EARNS ───────────────────────────
                    //
                    // The list above is what sells MOST. This is what makes
                    // money, and the two are routinely in a different order —
                    // which is the finding, and why they sit on one screen.
                    ProductProfitTable(shop: shop, report: earns)
                        .card(padding: 14)
                    // What sold, above; what the printer's hours are best
                    // spent on, here — the whole catalogue, made or not.
                    BestUseOfPrinterCard(shop: shop, report: shop.profitPerHour)
                        .card(padding: 14)
                    ThroughputCard(shop: shop, report: when)
                        .card(padding: 14)
                    // Which days, over the last twelve weeks — the other
                    // app's production heatmap (lib/completion-heatmap.js).
                    CompletionHeatmapCard(shop: shop)
                        .card(padding: 14)
                    // WHEN work finishes, above; how LONG it took, here.
                    CycleTimeCard(shop: shop, cycle: cycle, lead: lead)
                        .card(padding: 14)
                    // How long it took, above; whether that was in time, here.
                    OnTimeCard(shop: shop, report: promises)
                        .card(rail: (promises?.rate ?? 100) < 70 ? Khayt.attention : nil,
                              padding: 14)
                    // Beside what the shop MADE, because work done twice was
                    // billed once — the gap between the two figures on this
                    // card is time the shop was not paid for.
                    QualityCard(shop: shop, report: quality)
                        .card(rail: (quality?.firstPassYield ?? 1) < 0.75
                                    ? Khayt.attention : nil,
                              padding: 14)
                    // Who did that work, under how well it was done: the
                    // jobs, the waste and the estimates are the same three
                    // questions asked of each person. Only for a shop with
                    // staff on the book.
                    if let staff {
                        OperatorPerformanceCard(shop: shop, report: staff)
                            .card(padding: 14)
                    }
                    if let labour {
                        OperatorTimeCard(shop: shop, report: labour)
                            .card(padding: 14)
                    }
                    // Under quality, and last, because it is the only figure on
                    // this screen the shop did not work out for itself: whether
                    // the work passed inspection is the shop's own opinion of
                    // it, and this is the customer's.
                    RatingTrendCard(shop: shop, trend: ratings)
                        .card(rail: (ratings?.average ?? 5) < 3
                                    ? Khayt.attention : nil,
                              padding: 14)
                    // The line above is the last six months; this is every
                    // rating the shop has, with the spread and the NPS.
                    if let surveys, surveys.responses > 0 {
                        SurveySummaryCard(shop: shop, summary: surveys)
                            .card(rail: (surveys.nps ?? 0) < 0 ? Khayt.attention : nil,
                                  padding: 14)
                    }
                }
                .padding(Metric.screen)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }

        /// Which number the list is ranked by — the one that gets the emphasis,
        /// because a column of bold figures in an order nobody can see is a
        /// table that has to be read twice.
        enum Ranked { case revenue, count }

        struct Ranking: View {
            let title: String
            let rows: [KhaytEngine.TopRow]
            let empty: String
            let shop: Shop
            let showing: Ranked

            var body: some View {
                DetailSection(title) {
                    if rows.isEmpty {
                        Text(shop.words.callIt(empty))
                            .foregroundStyle(.secondary)
                            .card()
                    } else {
                        ScrollView {
                            VStack(spacing: 0) {
                                ForEach(Array(rows.enumerated()), id: \.element.id) { place, row in
                                    Row(place: place + 1, row: row, shop: shop, showing: showing)
                                    if place < rows.count - 1 { Divider().padding(.leading, 40) }
                                }
                            }
                            .card(padding: 0)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }

        struct Row: View {
            let place: Int
            let row: KhaytEngine.TopRow
            let shop: Shop
            let showing: Ranked

            /// The ranked column is the emphasised one; a figure that is not
            /// there is fainter than one that is merely secondary.
            private var revenueTint: AnyShapeStyle {
                if row.revenue <= 0 { return AnyShapeStyle(Khayt.faint) }
                return showing == .revenue ? AnyShapeStyle(.primary) : AnyShapeStyle(.secondary)
            }

            var body: some View {
                HStack(spacing: 10) {
                    Text("\(place)")
                        .font(TypeScale.body().monospacedDigit())
                        .foregroundStyle(Khayt.faint)
                        .frame(width: 18, alignment: .trailing)
                    // A record with no name filled in reads as blank in Khayt's
                    // own lists. Here it says so, because a blank line in a
                    // ranked list looks like the app lost the row.
                    Text(row.name.isEmpty ? shop.words.callIt("mac.unnamed") : row.name)
                        .foregroundStyle(row.name.isEmpty ? AnyShapeStyle(.secondary) : AnyShapeStyle(.primary))
                        .lineLimit(1)
                    Spacer(minLength: 12)
                    // "0.00 SAR" beside "3×" is a lie the arithmetic did not
                    // tell. `topProducts` counts EVERY order and takes revenue
                    // only from the ones that completed, so a part quoted three
                    // times and never made has three and nothing — and nothing
                    // is not zero. The P&L column beside this one already
                    // refuses to print "−0.00" for the same reason.
                    Text(row.revenue > 0 ? Money.text(row.revenue, shop.currency) : "—")
                        .monospacedDigit()
                        .font(showing == .revenue ? TypeScale.body(weight: .semibold) : TypeScale.body())
                        .foregroundStyle(revenueTint)
                    Text("\(row.count)×")
                        .monospacedDigit()
                        .font(showing == .count ? TypeScale.body(weight: .semibold) : TypeScale.body())
                        .foregroundStyle(showing == .count ? AnyShapeStyle(.primary) : AnyShapeStyle(Khayt.faint))
                        .frame(width: 46, alignment: .trailing)
                }
                .padding(.horizontal, 14).padding(.vertical, 7)
            }
        }
    }

    /// What the shop is still owed, and since when.
    ///
    /// Oldest first, because what a shop chases is the top of this list — and
    /// the four ages across the top, because "how much of this is really old"
    /// is the question the totals cannot answer.
    private struct Owing: View {
        let shop: Shop
        let owed: Receivables?
        @State private var order: [KeyPathComparator<Receivables.Row>] = [.init(\.days, order: .reverse)]
        /// What is owed BACK, in the shop's currency (`Shop.owedBackTotal`).
        @State private var owedBack: Double?

        var body: some View {
            VStack(spacing: 0) {
                OwedBack(shop: shop, total: owedBack)
                owing
            }
            // Asked again whenever the jobs change: a refund recorded takes
            // the figure down, and the row goes at nothing.
            .task(id: shop.owedBackJobs.map { "\($0.id):\($0.paidAfterVoid ?? 0)" }) {
                owedBack = await shop.owedBackTotal()
            }
        }

        @ViewBuilder private var owing: some View {
            if let owed, !owed.rows.isEmpty {
                VStack(spacing: 0) {
                    HStack(spacing: 10) {
                        ForEach(owed.buckets) { bucket in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(shop.words.callIt("an.aged_bucket_days", ["label": .string(bucket.label)]))
                                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                                Text(Money.text(bucket.total, shop.currency))
                                    .font(TypeScale.title(weight: .semibold)).monospacedDigit()
                                    .foregroundStyle(Self.tint(bucket.label))
                                Text(shop.words.callIt("an.aged_orders_n", ["n": .number(Double(bucket.count))]))
                                    .font(TypeScale.caption()).foregroundStyle(Khayt.faint)
                            }
                            .card(rail: bucket.count == 0 ? nil : Self.rail(bucket.label), padding: 10)
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.bottom, 8)

                    Table(owed.rows.sorted(using: order), sortOrder: $order) {
                        TableColumn(shop.words.callIt("an.aged_col_order"), value: \.id) { row in
                            Text(shop.reference(ofJob: row.id)).monospacedDigit().foregroundStyle(.secondary)
                        }
                        .width(min: 90, ideal: 120)
                        TableColumn(shop.words.callIt("an.aged_col_project"), value: \.project) { row in
                            HStack(spacing: 5) {
                                Text(row.project.isEmpty ? "—" : row.project).lineLimit(1)
                                // An instalment is one payment of a plan, not
                                // the whole order — the row is aged by its own
                                // due date and shows only its own amount.
                                if row.instalment {
                                    Image(systemName: "calendar.badge.clock")
                                        .font(TypeScale.caption()).foregroundStyle(Khayt.faint)
                                }
                            }
                        }
                        .width(min: 120, ideal: 200)
                        TableColumn(shop.words.callIt("mac.customer"), value: \.client) { row in
                            Text(row.client.isEmpty ? "—" : row.client)
                                .foregroundStyle(row.client.isEmpty ? AnyShapeStyle(Khayt.faint) : AnyShapeStyle(.primary))
                                .lineLimit(1)
                        }
                        .width(min: 110, ideal: 170)
                        TableColumn(shop.words.callIt("an.aged_col_owed"), value: \.owed) { row in
                            Text(Money.text(row.owed, shop.currency))
                                .monospacedDigit().foregroundStyle(Khayt.attention)
                        }
                        .width(min: 100, ideal: 130)
                        // The day it falls due: invoice date + the customer's
                        // payment terms (`lib/payment-terms.js`). A row on
                        // terms whose day has not come is owed, not overdue.
                        TableColumn(shop.words.callIt("mac.aged_due"), value: \.dueSortKey) { row in
                            VStack(alignment: .leading, spacing: 1) {
                                Text(row.due?.isEmpty == false ? row.due! : "—").monospacedDigit()
                                    .foregroundStyle(.secondary)
                                if row.notYetDue {
                                    Text(shop.words.callIt("mac.not_yet_due"))
                                        .font(TypeScale.caption()).foregroundStyle(Khayt.faint)
                                }
                            }
                        }
                        .width(min: 90, ideal: 110)
                        TableColumn(shop.words.callIt("an.aged_col_days"), value: \.days) { row in
                            Text("\(row.days)").monospacedDigit()
                                .foregroundStyle(row.notYetDue ? AnyShapeStyle(Khayt.faint)
                                                               : AnyShapeStyle(Self.tint(row.bucket)))
                        }
                        .width(min: 60, ideal: 80)
                    }
                    // As the P&L table above: the bucket cards over it sit on
                    // the app's ground, and an opaque white table under them
                    // cut the screen in half.
                    .scrollContentBackground(.hidden)
                }
            } else {
                EmptyHere(title: shop.words.callIt("an.aged_none"), mark: .reports)
                    .frame(maxHeight: .infinity)
            }
        }

        /// "Owed back to customers" (Figma 220:151 C, the desktop's Owing
        /// row): money in after a void, not yet refunded — the total in the
        /// shop's currency, then each job in its own. Nothing when none is.
        private struct OwedBack: View {
            let shop: Shop
            let total: Double?

            var body: some View {
                let jobs = shop.owedBackJobs
                if !jobs.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(shop.words.callIt("an.owed_back"))
                            Spacer()
                            Text(total.map { Money.text($0, shop.currency) } ?? "—")
                                .monospacedDigit().fontWeight(.semibold)
                                .foregroundStyle(Khayt.late)
                        }
                        ForEach(jobs) { job in
                            Text([job.reference, shop.shownTitle(of: job),
                                  Money.text(job.paidAfterVoid ?? 0, job.currency),
                                  JobPage.dayText(job.paidAfterVoidAt, words: shop.words) ?? ""]
                                .filter { !$0.isEmpty }.joined(separator: " · "))
                                .font(TypeScale.caption()).foregroundStyle(.secondary).lineLimit(1)
                        }
                    }
                    .card(rail: Khayt.late, padding: 10)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 8)
                }
            }
        }

        /// Older is louder. The oldest bucket is the one a shop acts on.
        /// How old a debt is, in the palette's own colours.
        ///
        /// `.yellow` was here for the 31-60 bucket — picked at the call site,
        /// which is the exact habit `Palette.swift` was written to stop, and it
        /// was measurably wrong rather than merely off-brand: SwiftUI's yellow
        /// is `#FFCC00`, which is **1.51:1 on white**. Text needs 4.5. That
        /// figure has been all but invisible in light appearance; the palette's
        /// amber is 5.29:1.
        ///
        /// Two buckets share the amber and that is deliberate. Both are "wants
        /// a person, and will keep working if it does not get one", which is
        /// what the colour means; a fourth hue invented to keep them apart
        /// would be a colour standing for nothing. The buckets are already told
        /// apart by their labels, and the table sorts by age.
        /// The rail on a bucket's card. Nil for the youngest, which is the
        /// bucket a healthy book keeps most of its money in — a rail on every
        /// tile would say all four are equally worth acting on. The caller also
        /// passes nil for an EMPTY bucket: nothing owed for 31-60 days is not a
        /// thing to chase, and the board applies the same rule to a column with
        /// no cards in it.
        static func rail(_ bucket: String) -> Color? {
            switch bucket {
            case "90+": Khayt.late
            case "61-90", "31-60": Khayt.attention
            default: nil
            }
        }

        static func tint(_ bucket: String) -> AnyShapeStyle {
            switch bucket {
            case "90+": AnyShapeStyle(Khayt.late)
            case "61-90", "31-60": AnyShapeStyle(Khayt.attention)
            default: AnyShapeStyle(.secondary)
            }
        }
    }

    /// The most recent quarter, drawn.
    ///
    /// Only ONE quarter. A waterfall reads left to right as one running total,
    /// so two quarters side by side on one axis would draw a sum nobody is
    /// asking for — the table below is where quarters are compared.
    struct QuarterDrawn: View {
        let shop: Shop
        let row: PnlPeriod

        /// Revenue, everything that took a piece out of it, and what was left.
        ///
        /// `revenue` is already net of tax and `fixed` is not inside
        /// `expenses` — the panel beside this adds them, and so does
        /// `lib/pnl-report.js` when it works out `net`. So these four bars are
        /// the whole of the arithmetic and nothing here re-derives it.
        private var steps: [WaterfallStep] {
            var out: [WaterfallStep] = [
                WaterfallStep(label: shop.words.callIt("an.revenue"),
                              amount: row.revenue, anchored: true),
            ]
            // The cost of making the work comes off first, as it does in the
            // rule's `net`.
            if row.cogsValue != 0 {
                out.append(WaterfallStep(label: shop.words.callIt("pnl.cogs"), amount: -row.cogsValue))
            }
            // Failed prints, where there were any — the rule takes them off
            // the net, so the chart has to show the step or it does not add up.
            if row.wasteValue != 0 {
                out.append(WaterfallStep(label: shop.words.callIt("mac.waterfall_waste"), amount: -row.wasteValue))
            }
            if row.depreciationValue != 0 {
                out.append(WaterfallStep(label: shop.words.callIt("mac.pnl_depreciation"),
                                         amount: -row.depreciationValue))
            }
            // Logged labour, where there was any — the rule takes it off too.
            if row.labourValue != 0 {
                out.append(WaterfallStep(label: shop.words.callIt("mac.pnl_col_labour"),
                                         amount: -row.labourValue))
            }
            // Only when there is any, like the monthly costs below: a 0.00 bar
            // labelled Expenses beside the side panel's −300 Expenses read as
            // two answers to one question (beta.19 review).
            if row.expenses != 0 {
                out.append(WaterfallStep(label: shop.words.callIt("an.pnl_expenses"), amount: -row.expenses))
            }
            // Only when there is any. A bar of zero height under a label is a
            // row of the table that wandered onto the chart.
            if row.fixed != 0 {
                out.append(WaterfallStep(label: shop.words.callIt("mac.waterfall_fixed"),
                                         amount: -row.fixed))
            }
            out.append(WaterfallStep(label: shop.words.callIt("an.pnl_net"),
                                     amount: row.net, anchored: true))
            return out
        }

        var body: some View {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Drawn(mark: .reports, size: 13).foregroundStyle(Khayt.faint)
                    // The days it holds as well, when the chosen period cuts
                    // the row short: "2026-Q4" over this month's figures
                    // would name a quarter they do not cover.
                    Text(shop.words.callIt("mac.quarter_drawn", ["q": .string(
                        row.isPartial ? MonthLabel.period(row.period, words: shop.words) + " · " + Reports.days(row)
                                      : MonthLabel.period(row.period, words: shop.words))]))
                        .font(TypeScale.caption(weight: .semibold))
                        .textCase(.uppercase).tracking(Words.spaced(0.5))
                        .foregroundStyle(.secondary)
                    Spacer()
                    Text(shop.words.callIt("an.pnl_orders") + " \(row.orders)")
                        .font(TypeScale.caption()).foregroundStyle(Khayt.faint).monospacedDigit()
                }
                Waterfall(steps: steps, currency: shop.currency, height: 220)
            }
            .card(padding: 14)
            .padding(Metric.screen)
            .padding(.bottom, 0)
        }
    }

    /// Every quarter added up, and the last one on its own.
    struct Totals: View {
        let shop: Shop
        let rows: [PnlPeriod]
        let floor: KhaytEngine.BreakEven?
        /// The VAT for the same rows; drawn only when the shop has a tax set.
        var vat: VatSummary? = nil
        /// The chosen period's name, or nil for every period ("all time").
        var period: String? = nil

        var body: some View {
            ScrollView { statement }
        }

        /// "revenue − cogs − waste − depreciation − labour − expenses": the
        /// net's own arithmetic, each cost only where there is any. Built term
        /// by term — as one `+` chain inside the view it outran the type
        /// checker on CI once the labour term joined it.
        static func arithmetic(_ rows: [PnlPeriod]) -> String {
            func sum(_ value: (PnlPeriod) -> Double) -> Double { rows.reduce(0) { $0 + value($1) } }
            var terms: [String] = [Money.figure(sum { $0.revenue }), Money.figure(sum { $0.cogsValue })]
            let optional: [(PnlPeriod) -> Double] = [{ $0.wasteValue }, { $0.depreciationValue }, { $0.labourValue }]
            for value in optional where rows.contains(where: { value($0) > 0 }) {
                terms.append(Money.figure(sum(value)))
            }
            terms.append(Money.figure(sum { $0.expenses + $0.fixed }))
            return terms.joined(separator: " − ")
        }

        /// "Net income · all time": the card's heading, with the period it
        /// adds up — the one the shop chose, or every period in the book.
        static func netHeading(_ words: Words, period: String? = nil) -> String {
            words.callIt("an.pnl_net") + " · " + (period ?? words.callIt("mac.pnl_all_time"))
        }

        /// The panel without its scroll view — what a photograph can see
        /// (`ImageRenderer` draws nothing inside a `ScrollView`).
        @ViewBuilder var statement: some View {
            let net = rows.reduce(0) { $0 + $1.net }
                VStack(alignment: .leading, spacing: 14) {
                    // ── THE ANSWER, FIRST AND LARGEST ─────────────────────
                    //
                    // What a shop opens this screen to find out is whether it
                    // made money, and that figure was the fourth line of a
                    // four-line list, set at the same size as the VAT it is
                    // not. It is the one number on the page worth reading from
                    // across a desk.
                    //
                    // Red when it is negative and otherwise uncoloured —
                    // NOT green for a profit. A shop that made money knows
                    // that is the ordinary case; a shop that lost money is
                    // being told something, and if both states were coloured
                    // neither would be news. The table beside this already
                    // colours a negative quarter the same red.
                    VStack(alignment: .leading, spacing: 4) {
                        // OVER WHAT. Every period in the book, summed — the
                        // card said "Net income" beside a table of quarters and
                        // a waterfall of one, and nothing said which.
                        Text(Self.netHeading(shop.words, period: period))
                            .font(TypeScale.label(weight: .semibold))
                            .textCase(.uppercase).tracking(Words.spaced(0.6))
                            .foregroundStyle(.secondary)
                        BigFigure(value: Money.figure(net), unit: Money.mark(shop.currency),
                                  tint: net < 0 ? Khayt.late : nil)
                        // ── AND THE SUM THAT MADE IT ─────────────────────
                        //
                        // The panel below lists Revenue, Expenses AND VAT, so a
                        // reader subtracts all three and gets a figure four
                        // thousand short of the one above. Net income is
                        // revenue LESS EXPENSES: revenue is already net of the
                        // tax, because tax collected on a sale is money held
                        // for ZATCA and never income. The VAT line is what the
                        // shop owes, sitting beside the arithmetic rather than
                        // inside it — and a figure printed next to numbers it
                        // does not come from is a figure that looks wrong.
                        HStack(spacing: 5) {
                            Rectangle().fill(Khayt.hairline).frame(width: 1, height: 9)
                            Text(Self.arithmetic(rows))
                                .font(TypeScale.caption()).monospacedDigit().foregroundStyle(.secondary)
                        }
                        Text(shop.words.callIt("mac.pnl_title"))
                            .font(TypeScale.caption()).foregroundStyle(.secondary)
                    }
                    .card(rail: net < 0 ? Khayt.late : nil, padding: 14)

                    // ── AND WHETHER IT WAS ENOUGH ─────────────────────────
                    //
                    // Directly under the net, because the two answer halves of
                    // one question. "I made 12,000" is only good news against
                    // what the shop had to bill to cover the rent, and that
                    // figure lived nowhere in this app at all.
                    BreakEvenCard(shop: shop, report: floor)
                        .card(rail: (floor?.surplus ?? 0) < 0 ? Khayt.late : nil,
                              padding: 14)

                    // The components it is made of. Net is deliberately NOT
                    // repeated here — it is the card above, and one figure
                    // under one word twice on one pane is how two answers to
                    // the same question get to disagree.
                    DetailSection(shop.words.callIt("mac.pnl_title")) {
                        VStack(spacing: 6) {
                            DetailLine(shop.words.callIt("an.revenue"),
                                       Money.text(rows.reduce(0) { $0 + $1.revenue }, shop.currency))
                            DetailLine(shop.words.callIt("pnl.cogs"),
                                       Money.cost(rows.reduce(0) { $0 + $1.cogsValue }, shop.currency))
                            if rows.contains(where: { $0.wasteValue > 0 }) {
                                DetailLine(shop.words.callIt("pnl.waste"),
                                           Money.cost(rows.reduce(0) { $0 + $1.wasteValue }, shop.currency))
                            }
                            if rows.contains(where: { $0.depreciationValue > 0 }) {
                                DetailLine(shop.words.callIt("mac.pnl_depreciation"),
                                           Money.cost(rows.reduce(0) { $0 + $1.depreciationValue }, shop.currency))
                            }
                            if rows.contains(where: { $0.labourValue > 0 }) {
                                DetailLine(shop.words.callIt("pnl.labour"),
                                           Money.cost(rows.reduce(0) { $0 + $1.labourValue }, shop.currency))
                            }
                            // The two the chart draws apart, drawn apart here:
                            // this said "Expenses −300" for a shop whose 300 was
                            // its monthly overhead and whose Expenses screen was
                            // empty.
                            if rows.contains(where: { $0.expenses != 0 }) || !rows.contains(where: { $0.fixed != 0 }) {
                                DetailLine(shop.words.callIt("an.pnl_expenses"),
                                           Money.cost(rows.reduce(0) { $0 + $1.expenses }, shop.currency))
                            }
                            if rows.contains(where: { $0.fixed != 0 }) {
                                DetailLine(shop.words.callIt("mac.waterfall_fixed"),
                                           Money.cost(rows.reduce(0) { $0 + $1.fixed }, shop.currency))
                            }
                            // Ruled off from the two above it, because it is
                            // NOT a third subtraction — it is what the shop
                            // owes ZATCA, and revenue above is already net of
                            // tax. It is the tax on every invoice ISSUED in
                            // the span, open ones included (the invoice is the
                            // tax point), so it can exceed the tax inside the
                            // finished revenue. Listed flush with the others it read as
                            // a cost, and the obvious arithmetic came out four
                            // thousand short of the net income beside it.
                            LayerRule()
                            DetailLine(shop.words.callIt("an.pnl_vat"),
                                       Money.text(rows.reduce(0) { $0 + $1.vatCollected }, shop.currency), dim: true)
                            // FILAMENT BOUGHT, beside the arithmetic and not in
                            // it: it is stock, and reaches net only as cost of
                            // goods when a job uses it. Shown so a purchase is
                            // not simply missing from the report.
                            let bought = rows.reduce(0) { $0 + ($1.inventory ?? 0) }
                            if bought > 0 {
                                DetailLine(shop.words.callIt("pnl.inventory"),
                                           Money.text(bought, shop.currency), dim: true)
                            }
                            // EQUIPMENT BOUGHT, the same way: a machine the
                            // depreciation line already spreads out, so it is
                            // not an expense as well. Paid for once.
                            let kit = rows.reduce(0) { $0 + ($1.capital ?? 0) }
                            if kit > 0 {
                                DetailLine(shop.words.callIt("pnl.capital"),
                                           Money.text(kit, shop.currency), dim: true)
                            }
                        }
                        .card()
                    }

                    // ── WHAT IS OWED FOR THE PERIOD ───────────────────────
                    //
                    // Output VAT, input VAT and the difference, over exactly
                    // the rows above. Hidden for a shop with no tax set.
                    if let vat, vat.applies {
                        VatSummaryCard(shop: shop, vat: vat,
                                       period: period ?? shop.words.callIt("mac.pnl_all_time"))
                    }

                    if let latest = rows.first {
                        DetailSection(latest.isPartial
                                      ? MonthLabel.period(latest.period, words: shop.words) + " · " + Reports.days(latest)
                                      : MonthLabel.period(latest.period, words: shop.words)) {
                            VStack(spacing: 6) {
                                DetailLine(shop.words.callIt("an.pnl_orders"), "\(latest.orders)")
                                DetailLine(shop.words.callIt("an.revenue"),
                                           Money.text(latest.revenue, shop.currency))
                                DetailLine(shop.words.callIt("an.pnl_net"),
                                           Money.text(latest.net, shop.currency), strong: true,
                                           tint: latest.net < 0 ? Khayt.late : nil)
                                // The quarter in progress is charged only the part
                                // of its overhead that has elapsed, so its net is
                                // comparable with the finished ones beside it.
                                if latest.fixed > 0 {
                                    Text(shop.words.callIt("mac.quarter_in_progress"))
                                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                                        .fixedSize(horizontal: false, vertical: true)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                }
                            }
                            .card()
                        }
                    }
                }
                .padding(Metric.pane)
        }
    }
}
