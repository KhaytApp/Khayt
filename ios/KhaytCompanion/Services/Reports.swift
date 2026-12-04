import Foundation
import KhaytCore

// ── REPORTS: PROFIT, CASH, OUTLOOK (iPhone parity phase 3) ───────────────
//
// The phone-sized form of the Mac's Reports › Profit and its cash flow and
// revenue outlook, signed off by Turki in Figma (frame 281:3). Every figure
// is the shared rules': `lib/pnl-report.js pnlByPeriod` (and `periodsToHtml`
// for the PDF), KhaytCore `CashFlow` and `Forecast`, through `KhaytEngine`.
// Nothing is added up here.
//
// ── A PERIOD THE PHONE CANNOT SEE WHOLE IS ON THE MAC ─────────────────────
//
// The phone holds open work, the newest finished jobs and the newest
// expenses (`BookScope.workingSet`). A quarter that starts before the cut
// would be reported short, so it is not reported: "On the Mac", the rule
// Home's This year already follows (`BookReader.pulse`).

struct ReportsData: Equatable {
    struct Period: Equatable, Identifiable {
        let key: String
        /// Nil when the phone cannot see the period whole.
        let row: PnlPeriod?
        var id: String { key }
    }
    struct CashMonth: Equatable, Identifiable {
        let key: String
        let collected: Double
        let paidOut: Double
        let net: Double
        var id: String { key }
    }
    /// Newest first.
    let periods: [Period]
    /// Oldest first, the months the phone sees whole; nil when none.
    let cash: [CashMonth]?
    let cashTotals: (collected: Double, paidOut: Double, net: Double, undated: Double)?
    /// Nil when the outlook's window is not on the phone whole.
    let outlook: KhaytEngine.RevenueOutlook?
    /// Some period, month or the outlook was left out for being partial.
    let partial: Bool
    /// The shop's currency code.
    let currency: String?
    /// Anything finished at all (the empty state's question).
    let anything: Bool
    /// The shared catalogue's words for the P&L lines, in the app's language.
    let words: [String: String]

    static func == (a: ReportsData, b: ReportsData) -> Bool {
        a.periods == b.periods && a.cash == b.cash && a.outlook == b.outlook && a.partial == b.partial
            && a.currency == b.currency && a.anything == b.anything && a.profit == b.profit
            && a.cashTotals?.net == b.cashTotals?.net && a.cashTotals?.undated == b.cashTotals?.undated
    }

    func word(_ key: String) -> String { words[key] ?? key }

    /// Whether Profit is shown. It needs what the Mac takes off net: waste
    /// and labour (both in the working set since Dec 2026) and each machine's
    /// recent hours, which only the Mac can work out (`CompanionBook.macHours`).
    /// A phone paired with a Mac that does not send them keeps Profit on the
    /// Mac (release review Dec 2, H1); Cash and the outlook need none of it.
    let profit: Bool
}

extension BookReader {

    /// The statement's line names, the keys `lib/pnl-report.js` labels with
    /// (`STATEMENT_LABELS`), as the Mac passes them.
    nonisolated static let statementKeys: [String: String] = [
        "title": "mac.pnl_title", "period": "an.pnl_period", "from": "rb.from", "to": "rb.to",
        "currency": "pnl.currency", "orders": "an.pnl_orders", "revenue": "an.revenue", "cogs": "pnl.cogs",
        "waste": "pnl.waste", "depreciation": "pnl.depreciation", "labour": "pnl.labour",
        "expenses": "an.pnl_expenses", "fixed": "pnl.fixed", "costs": "pnl.costs", "net": "an.pnl_net",
        "margin": "pnl.gross_margin", "vatCollected": "pnl.vat_output", "vatReclaimable": "exp.vat_reclaimed",
        "vatDue": "exp.vat_due", "total": "common.total", "inventory": "pnl.inventory", "capital": "pnl.capital",
        "vatTitle": "pnl.vat_title", "vatSales": "pnl.vat_sales", "vatOutput": "pnl.vat_output",
        "vatInput": "pnl.vat_input", "vatAdjustment": "pnl.vat_adjustment",
    ]

    /// The statement's line names in `language`, English where the catalogue
    /// has none, by `statementKeys`' labels. The screen and the PDF both read
    /// these: the PDF once printed a raw key ("pnl.cogs") for a missing word
    /// (review Dec 2, L16).
    nonisolated static func statementWords(_ engine: KhaytEngine, language: String) async -> [String: String] {
        let catalogue = (try? await engine.translations(language: language)) ?? [:]
        let english = language == "en" ? catalogue : ((try? await engine.translations(language: "en")) ?? [:])
        return statementKeys.mapValues { catalogue[$0] ?? english[$0] ?? $0 }
    }

    /// Whether the phone holds `collections` whole from `start` on: whole,
    /// or cut on a day before it (a day of margin for a UTC stamp, as Home).
    func reaches(_ start: Date, collections: [String], calendar: Calendar) -> Bool {
        guard let scope = scope() else { return false }
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian); f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = calendar.timeZone; f.dateFormat = "yyyy-MM-dd"
        for c in collections where !scope.isWhole(c) {
            guard let cut = scope.collections[c]?.keptAfter.map({ String($0.prefix(10)) }),
                  let dayBefore = calendar.date(byAdding: .day, value: -1, to: start),
                  cut < f.string(from: dayBefore) else { return false }
        }
        return true
    }

    /// "2026-Q3" or "2026-09" → the first day of that period, in the book's calendar.
    nonisolated static func periodStart(_ key: String, calendar: Calendar) -> Date? {
        let parts = key.split(separator: "-")
        guard parts.count == 2, let year = Int(parts[0]) else { return nil }
        if parts[1].hasPrefix("Q"), let q = Int(parts[1].dropFirst()), (1...4).contains(q) {
            return calendar.date(from: DateComponents(year: year, month: (q - 1) * 3 + 1, day: 1))
        }
        guard let month = Int(parts[1]), (1...12).contains(month) else { return nil }
        return calendar.date(from: DateComponents(year: year, month: month, day: 1))
    }

    /// Whether the book holds the time log at all, whole or cut. Only an
    /// owner phone is sent it (staff hours and pay); a book with no scope is
    /// a whole one (the sample shop's).
    nonisolated static func holdsLabour(_ scope: BookScope.Taken?) -> Bool {
        guard let scope else { return true }
        return scope.collections["timeEntries"] != nil
    }

    /// The collections a P&L period reads, each of which must reach back to
    /// its first day for the period to be reported (waste and labour are
    /// charged on their own days, not the job's).
    nonisolated static let profitCollections = ["printLog", "expenses", "wasteLog", "timeEntries"]

    /// `macHours`: the Mac's recent hours per machine; nil keeps Profit off.
    func reports(byMonth: Bool, language: String, now: Date = Date(), calendar callers: Calendar = .current,
                 macHours: [String: Double]? = nil) async throws -> ReportsData {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = callers.timeZone
        let store = try wholeBook()
        func rows(_ k: String) -> [JSONValue] { if case .array(let r)? = store[k] { return r }; return [] }
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        let engine = try sharedEngine()
        let currencies: [String: JSONValue] = ((try? await engine.currencies()) ?? [:]).mapValues {
            .object(["symbol": .string($0.symbol), "label": .string($0.label), "pos": .string($0.pos)])
        }
        let orders = rows("printLog"), expenses = rows("expenses"), clients = rows("clients")
        let input = PnlInputs(orders: orders, expenses: expenses, settings: settings, clients: clients,
                              currencies: currencies, now: now, granularity: byMonth ? "month" : "quarter",
                              wasteLog: rows("wasteLog"), inventory: rows("inventory"), machines: rows("machines"),
                              recentMonthlyHours: macHours ?? [:], timeEntries: rows("timeEntries"))
        let statement = try await engine.pnlStatement(input)
        // The Mac's hours, and the time log at all (an owner phone's: a
        // manager's book is sent none), or Profit stays on the Mac.
        let profit = macHours != nil && Self.holdsLabour(scope())
        let both = ["printLog", "expenses"]
        var partial = false
        let periods: [ReportsData.Period] = statement.rows.sorted { $0.period > $1.period }.map { row in
            let whole = Self.periodStart(row.period, calendar: calendar)
                .map { reaches($0, collections: Self.profitCollections, calendar: calendar) } ?? false
            // A Profit the phone does not show is not what makes the page partial.
            if !whole, profit { partial = true }
            return ReportsData.Period(key: row.period, row: whole ? row : nil)
        }

        // Six months of cash, the months the phone sees whole.
        let monthKey = String(format: "%04d-%02d", calendar.component(.year, from: now), calendar.component(.month, from: now))
        var cash: [ReportsData.CashMonth]?
        var cashTotals: (Double, Double, Double, Double)?
        if let flow = try? await engine.cashFlow(orders: orders, expenses: expenses, endMonth: monthKey, months: 6,
                                                 settings: settings, clients: clients), flow.totals.anyMovement {
            let seen = flow.rows.filter { m in
                Self.periodStart(m.month, calendar: calendar).map { reaches($0, collections: both, calendar: calendar) } ?? false
            }
            if seen.count < flow.rows.count { partial = true }
            if !seen.isEmpty {
                cash = seen.map { .init(key: $0.month, collected: $0.collected, paidOut: $0.paidOut, net: $0.net) }
                // The totals are the rule's when every month is seen; otherwise
                // the seen months' own sum, and no undated figure (it is
                // book-wide, and a cut book cannot say it).
                if seen.count == flow.rows.count {
                    cashTotals = (flow.totals.collected, flow.totals.paidOut, flow.totals.net, flow.totals.undated)
                } else {
                    cashTotals = (seen.reduce(0) { $0 + $1.collected }, seen.reduce(0) { $0 + $1.paidOut },
                                  seen.reduce(0) { $0 + $1.net }, 0)
                }
            }
        }

        // The outlook: its six whole months must all be on the phone.
        var outlook: KhaytEngine.RevenueOutlook?
        if let o = try? await engine.revenueOutlook(orders: orders, clients: clients, settings: settings,
                                                    now: now.timeIntervalSince1970 * 1000, months: 6, periods: 1),
           o.method != "none" {
            let firstMonth = calendar.date(byAdding: .month, value: -6,
                                           to: calendar.date(from: calendar.dateComponents([.year, .month], from: now)) ?? now) ?? now
            if reaches(firstMonth, collections: ["printLog"], calendar: calendar) { outlook = o } else { partial = true }
        }

        let anything = orders.contains { if case .object(let o) = $0, o["status"] == .string("completed") { return true }; return false }
        var currency: String?
        if case .string(let c)? = settings["currency"], !c.isEmpty { currency = c }
        var words: [String: String] = [:]
        for (label, word) in await Self.statementWords(engine, language: language) { words[Self.statementKeys[label] ?? label] = word }
        return ReportsData(periods: periods, cash: cash,
                           cashTotals: cashTotals.map { (collected: $0.0, paidOut: $0.1, net: $0.2, undated: $0.3) },
                           outlook: outlook, partial: partial, currency: currency, anything: anything, words: words,
                           profit: profit)
    }

    /// The statement the Mac exports (`periodsToHtml`), for Share as PDF.
    func profitPaper(byMonth: Bool, language: String, rightToLeft: Bool, periodLabel: String,
                     now: Date = Date(), macHours: [String: Double] = [:]) async throws -> InvoiceDocument? {
        let store = try wholeBook()
        func rows(_ k: String) -> [JSONValue] { if case .array(let r)? = store[k] { return r }; return [] }
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        let engine = try sharedEngine()
        let currencies: [String: JSONValue] = ((try? await engine.currencies()) ?? [:]).mapValues {
            .object(["symbol": .string($0.symbol), "label": .string($0.label), "pos": .string($0.pos)])
        }
        let input = PnlInputs(orders: rows("printLog"), expenses: rows("expenses"), settings: settings, clients: rows("clients"),
                              currencies: currencies, now: now, granularity: byMonth ? "month" : "quarter",
                              wasteLog: rows("wasteLog"), inventory: rows("inventory"), machines: rows("machines"),
                              recentMonthlyHours: macHours, timeEntries: rows("timeEntries"))
        var labels = await Self.statementWords(engine, language: language)
        // The title is a Mac word (`Words.swift`), not in the shared catalogue.
        labels["title"] = L10n.tr("reports.paper.title")
        var currency = ""
        if case .string(let c)? = settings["currency"] { currency = c }
        let docs = try await engine.pnlDocuments(input, labels: labels, periodLabel: periodLabel, currency: currency,
                                                 rightToLeft: rightToLeft, language: language,
                                                 shopName: await Self.shopName(settings, engine: engine, language: language))
        return InvoiceDocument(html: docs.html, arabicNumerals: false, selector: "")
    }
}

extension KhaytAPIClient {
    func reports(byMonth: Bool) async -> ReportsData? {
        guard let reader, holdsBookOnDisk else { return nil }
        return try? await reader.reports(byMonth: byMonth, language: L10n.engineLanguage, macHours: profitHours)
    }

    func profitPaper(byMonth: Bool, periodLabel: String) async -> PaperPage.Loaded {
        guard let reader, holdsBookOnDisk,
              let hours = profitHours,
              let doc = try? await reader.profitPaper(byMonth: byMonth, language: L10n.contentLanguage,
                                                      rightToLeft: L10n.usesArabicLayout, periodLabel: periodLabel,
                                                      macHours: hours)
        else { return .refused(L10n.tr("reports.paper.failed")) }
        let partialWarning: String? = holdsAllForReports ? nil : L10n.tr("reports.paper.partial")
        return .paper(doc, filename: "P&L.pdf", wholePage: true, warning: partialWarning)
    }

    /// The whole P&L is on the phone: every collection it reads held whole.
    var holdsAllForReports: Bool {
        guard let scope = book?.scope() else { return isSampleShop }
        return BookReader.profitCollections.allSatisfy { scope.isWhole($0) }
    }

    /// The Mac's recent hours per machine, or nil when this phone has none
    /// (an older Mac): Profit is then not shown. The sample shop's machines
    /// have typed hours, so it needs none.
    var profitHours: [String: Double]? {
        if isSampleShop { return [:] }
        return book?.macHours()
    }

    /// Whether Reports shows Profit (`ReportsData.profit`), before it loads.
    var reportsShowProfit: Bool { profitHours != nil && BookReader.holdsLabour(book?.scope()) }
}
