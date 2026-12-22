import SwiftUI
import KhaytCore

/// Which stretch of the book the profit and loss covers.
///
/// A Menu and not a Picker, for the reason `PeriodMenu` gives: a toolbar
/// Picker drew as an empty chevron, and which period a page is showing is the
/// one thing a period control has to say. Its own control rather than
/// `PeriodMenu`, because the P&L has periods the lists do not (last quarter,
/// last year, a custom range) and the Best page's choice is a different
/// question that should not move when this one does.
struct PnlPeriodMenu: View {
    let shop: Shop

    /// Nearest first, then the shop's own pair of days, then everything.
    static let order: [PnlRange.Kind] = [.month, .last_month, .quarter, .last_quarter,
                                         .year, .last_year, .custom, .all]

    var body: some View {
        Menu {
            ForEach(Self.order) { kind in
                if kind == .custom || kind == .all { Divider() }
                Button {
                    shop.pnlRange.kind = kind
                } label: {
                    if shop.pnlRange.kind == kind {
                        Label(shop.words.callIt(kind.key), systemImage: "checkmark")
                    } else {
                        Text(shop.words.callIt(kind.key))
                    }
                }
            }
        } label: {
            Text(shop.pnlPeriodTitle())
        }
        .menuStyle(.borderlessButton)
        .help(shop.words.callIt("an.pnl_period"))
        .accessibilityLabel(shop.words.callIt("an.pnl_period"))
    }
}

/// The P&L as a file: CSV for a spreadsheet, PDF for a person. The same two
/// items are in the Book menu, so a shop can export from anywhere.
struct PnlExportMenu: View {
    let shop: Shop

    var body: some View {
        Menu {
            Button(shop.words.callIt("pnl.export_csv")) { Task { await shop.exportPnl(.csv) } }
            Button(shop.words.callIt("pnl.export_pdf")) { Task { await shop.exportPnl(.pdf) } }
        } label: {
            Image(systemName: "square.and.arrow.up")
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .help(shop.words.callIt("pnl.export"))
        .accessibilityLabel(shop.words.callIt("pnl.export"))
    }
}

/// The custom range's two days, under the page's tabs while it is chosen.
///
/// Typed, as the custom report's are (`DayField`), rather than a date picker:
/// a picker draws in the Mac's calendar, which for a Saudi shop may be Umm
/// al-Qura, while the book is written in Gregorian days.
struct PnlCustomRange: View {
    @Bindable var shop: Shop

    var body: some View {
        let words = shop.words
        HStack(alignment: .bottom, spacing: 14) {
            DayField(title: words.callIt("rb.from"), hint: words.callIt("mac.date_hint"),
                     text: $shop.pnlRange.from)
            DayField(title: words.callIt("rb.to"), hint: words.callIt("mac.date_hint"),
                     text: $shop.pnlRange.to)
            if shop.pnlRange.resolve() == .invalid {
                Text(words.callIt("pnl.custom_invalid"))
                    .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, Metric.screen)
        .padding(.bottom, 8)
    }
}

/// What the shop owes the authority for the period: the tax on its sales, the
/// tax it paid on its purchases, and the difference.
///
/// `lib/vat-summary.js` sums the P&L's own rows, so this and the table beside
/// it are one answer. Drawn only for a shop with a tax set; a summary of three
/// zeros reads like a filed return.
struct VatSummaryCard: View {
    let shop: Shop
    let vat: VatSummary
    let period: String
    /// A summary the snapshot runner puts in place when the sample cannot
    /// produce one (a filed period with a reversal). Nil outside it.
    static var pretendSummary: VatSummary?

    /// The return periods in the chosen span that can be marked filed.
    @State private var returns: [KhaytEngine.VatFilingPeriod] = []
    /// The period the shop asked to un-file, awaiting its confirmation.
    @State private var unfiling: KhaytEngine.VatFilingPeriod?
    /// The period being filed again over a kept snapshot, awaiting the choice
    /// between restoring it and recording the book as it is now.
    @State private var refiling: KhaytEngine.VatFilingPeriod?

    /// What the list of returns is asked again for: the span, the settings
    /// (a mark just written, a frequency just changed).
    private struct ReturnsKey: Equatable {
        let range: PnlRange
        let settings: JSONValue
    }

    /// The snapshot runner's dialog, opened on the newest filed return.
    private func askForSnapshot() {
        switch shop.pretendVatDialog {
        case "unfile": unfiling = returns.first(where: { $0.filed && ($0.partOf ?? "").isEmpty })
        case "refile": refiling = returns.first(where: { $0.filed && ($0.partOf ?? "").isEmpty })
        default: unfiling = nil; refiling = nil
        }
    }

    var body: some View {
        let words = shop.words
        DetailSection(words.callIt("pnl.vat_title") + " · " + period) {
            VStack(alignment: .leading, spacing: 6) {
                // This span's own invoices; a reversal of a FILED period's
                // invoice is the line below, as the return has it.
                DetailLine(words.callIt("pnl.vat_sales"), Money.text(vat.salesOnInvoices, shop.currency), dim: true)
                LayerRule()
                DetailLine(words.callIt("pnl.vat_output"), Money.text(vat.outputOnSales, shop.currency))
                // ── A FILED RETURN IS NOT REWRITTEN ─────────────────────
                // An invoice from a return the shop marked filed, undone
                // after filing, is reversed HERE — the first open period —
                // never in the filed one (lib/vat-periods.js). Its own line,
                // signed: a reversal comes off what is owed.
                if vat.hasAdjustment {
                    DetailLine(words.callIt("pnl.vat_adjustment"),
                               Money.text(vat.adjustment ?? 0, shop.currency))
                }
                // Paid, and coming off what is owed: signed as a cost, as
                // every line that comes off a figure on this page is.
                DetailLine(words.callIt("pnl.vat_input"), Money.cost(vat.input, shop.currency))
                DetailLine(words.callIt(vat.net < 0 ? "pnl.vat_refund" : "pnl.vat_net"),
                           Money.text(abs(vat.net), shop.currency), strong: true,
                           tint: vat.net < 0 ? Khayt.done : nil)
                if vat.hasAdjustment {
                    Text(words.callIt("pnl.vat_adjustment_note", ["n": .number(Double(vat.adjustments ?? 0))]))
                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                // How revenue relates to the tax — mode-aware, because an
                // inclusive shop's revenue had it taken out and an exclusive
                // shop's never held it.
                Text(words.callIt(vat.mode == "exclusive" ? "pnl.vat_exclusive" : "pnl.vat_inclusive"))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                // Input VAT is only what the expenses RECORDED. Said, so a low
                // figure is not mistaken for the rule getting it wrong.
                if vat.expensesWithoutVat > 0 {
                    Text(words.callIt("pnl.vat_missing", ["n": .number(Double(vat.expensesWithoutVat))]))
                        .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .card()
        }
        DetailSection(words.callIt("pnl.vat_returns")) {
            VStack(alignment: .leading, spacing: 6) {
                if returns.isEmpty {
                    Text(words.callIt("pnl.vat_returns_none"))
                        .font(TypeScale.body()).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                // One toggle per return period that has ended. ONLY THIS MARK
                // makes a period filed: a deadline passing marks nothing.
                ForEach(returns) { r in
                    let partOf = r.partOf ?? ""
                    Toggle(isOn: Binding(
                        get: { r.filed },
                        set: { on in
                            // Un-filing forgets what was filed in the screen's
                            // eyes: asked first, never on one click.
                            if !on { unfiling = r }
                            else if r.archived == true { refiling = r }
                            else { Task { await shop.setVatPeriodFiled(r.period, filed: true) } }
                        })) {
                        HStack {
                            Text(MonthLabel.period(r.period, words: words))
                            Spacer(minLength: 8)
                            if !partOf.isEmpty {
                                Text(words.callIt("mac.vat_filed_part_of",
                                                  ["period": .string(MonthLabel.period(partOf, words: words))]))
                                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                            } else if r.filed {
                                Text(words.callIt("pnl.vat_filed"))
                                    .font(TypeScale.caption()).foregroundStyle(Khayt.done)
                            }
                        }
                    }
                    .toggleStyle(.switch)
                    // Filed as part of another return: switched there, not here.
                    .disabled(!partOf.isEmpty)
                    .accessibilityLabel(MonthLabel.period(r.period, words: words) + " · " + words.callIt("pnl.vat_filed"))
                }
                if let problem = shop.vatFiledProblem {
                    Text(problem).font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Text(words.callIt("pnl.vat_filed_hint"))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                // ── THE BOX-FORM RETURN, TO PRINT ───────────────────────
                // The desktop's "Export VAT Return": the figures to copy onto
                // the return the shop files (`lib/vat-return.js`), for this
                // year or one of the periods above. Printed, or saved as a PDF
                // from the print panel.
                Divider()
                Menu(words.callIt("exportVatReturn")) {
                    Button(words.callIt("analytics.this_year")) {
                        let year = Shop.bookYear()
                        Task { await shop.askForVatReturn(title: words.callIt("analytics.this_year"),
                                                          from: year.from, to: year.to) }
                    }
                    if !returns.isEmpty { Divider() }
                    ForEach(returns) { r in
                        Button(MonthLabel.period(r.period, words: words)) {
                            Task { await shop.askForVatReturn(title: MonthLabel.period(r.period, words: words),
                                                              from: r.from, to: r.to) }
                        }
                    }
                }
                .menuStyle(.borderlessButton)
                .fixedSize()
                .disabled(!shop.lockAllows("analytics", "view"))
                Text(words.callIt("mac.vat_return_print_hint"))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .card()
        }
        .task(id: ReturnsKey(range: shop.pnlRange, settings: shop.settingsValue)) {
            returns = await shop.vatFilingPeriods()
            askForSnapshot()
        }
        .onChange(of: shop.pretendVatDialog) { _, _ in askForSnapshot() }
        .confirmationDialog(
            words.callIt("mac.vat_unfile_title",
                         ["period": .string(MonthLabel.period(unfiling?.period ?? "", words: words))]),
            isPresented: Binding(get: { unfiling != nil }, set: { if !$0 { unfiling = nil } }),
            titleVisibility: .visible
        ) {
            Button(words.callIt("mac.vat_unfile_confirm"), role: .destructive) {
                if let r = unfiling { Task { await shop.setVatPeriodFiled(r.period, filed: false) } }
                unfiling = nil
            }
            Button(words.callIt("common.cancel"), role: .cancel) { unfiling = nil }
        } message: {
            Text(words.callIt("mac.vat_unfile_message",
                              ["period": .string(MonthLabel.period(unfiling?.period ?? "", words: words))]))
        }
        .confirmationDialog(
            words.callIt("mac.vat_refile_title",
                         ["period": .string(MonthLabel.period(refiling?.period ?? "", words: words))]),
            isPresented: Binding(get: { refiling != nil }, set: { if !$0 { refiling = nil } }),
            titleVisibility: .visible
        ) {
            // Restoring is the default: what was sent to the authority.
            Button(words.callIt("mac.vat_refile_restore")) {
                if let r = refiling { Task { await shop.setVatPeriodFiled(r.period, filed: true) } }
                refiling = nil
            }
            .keyboardShortcut(.defaultAction)
            Button(words.callIt("mac.vat_refile_fresh")) {
                if let r = refiling { Task { await shop.setVatPeriodFiled(r.period, filed: true, fresh: true) } }
                refiling = nil
            }
            Button(words.callIt("common.cancel"), role: .cancel) { refiling = nil }
        } message: {
            Text(words.callIt("mac.vat_refile_message"))
        }
    }
}
