import SwiftUI

/// Today — one list in the order the day needs it (Figma R9W19Jakt19nKs1yM5GEde
/// 631:161): jobs late or on hold, jobs due today, printers that wait
/// (`TodayWork`), then customers and money, then stock and machines, and
/// Reports. A group with nothing in it, and a figure the phone cannot work
/// out, is not drawn.
///
/// The header's **+** opens the redesign's New sheet (`NewSheet`): a new job,
/// a file to quote, a spool, the calculator, an expense, waste, and below them
/// the rest of what the old + menu held.
struct DashboardView: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @EnvironmentObject private var settings: ConnectionSettings
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var printers: LivePrinters
    @EnvironmentObject private var health: ConnectionHealth
    @EnvironmentObject private var ordersNav: OrdersNavigationState

    @State private var pulse: ShopPulse?
    /// Owed jobs past their payment date (C3: Owed's red line; 0 hides it).
    @State private var pastPayment = 0
    /// The open jobs in the one order, those on hold included.
    @State private var jobs = OpenJobs(asSent: [])
    /// The machine whose page is open, the one whose bed is being cleared, and why one was not.
    @State private var openMachine: String?
    @State private var clearing: String?
    @State private var clearProblem: [String: String] = [:]
    @State private var facts: [String: OrderFacts] = [:]
    @State private var openOrder: QueueOrder?
    /// Reports, pushed (signed frame 281:3 · A; `-KhaytOpen reports` in DEBUG).
    @State private var showReports = false
    /// Owed, pushed (its row; `-KhaytOpen owed` in DEBUG).
    @State private var showOwed = false
    @ObservedObject private var feed = ShopFeed.shared
    @State private var spools: [InventorySpool] = []
    @State private var waiting: [WaitingListItem] = []
    @State private var quotes: [OrderLogEntry]?
    /// Whether the first load has come back: until it has, the greeting says
    /// only hello, rather than "nothing needs you" about a book not yet read.
    @State private var loaded = false
    /// Why the queue could not be read, when it could not: Home said "Queue
    /// clear" for a failed read (F3). Nil once a read succeeds.
    @State private var queueError: String?
    @State private var showAddSpool = false
    @State private var showQuote = false
    @State private var showLibrary = false
    @State private var showCatalogue = false
    @State private var showEndOfDay = false
    @State private var showWaste = false
    @State private var showExpense = false
    @State private var showIntake = false
    @State private var pickingModel = false
    @State private var quotingFile: QuotedFile?
    @State private var scanningLabel = false
    @State private var scannedSpool: InventorySpool?
    @State private var labelProblem: String?
    @State private var showSettings = false
    /// The New sheet, and what was picked in it — presented once it closes.
    @State private var showNew = false
    @State private var newChoice: NewSheet.Choice?
    @State private var showNewOrder = false
    @State private var machines: [MachineInfo] = []
    /// Settings is a sidebar-only tab (see `MainTabView`). Where there is no
    /// sidebar — compact width: an iPhone, iPhone Duo's outer display — it
    /// opens from here.
    @Environment(\.horizontalSizeClass) private var widthClass
    @State private var fold: FoldGap?

    private var queue: [QueueOrder] { jobs.jobs }

    /// The kinds the icon's number counts, over the same jobs as `ShopBadge.recompute`.
    private var needs: NeedsYou.Summary {
        NeedsYou.summary(queue: NeedsYou.counted(queue), spools: spools, waiting: waiting, quotes: quotes)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    header
                    // Regular width — iPhone Duo's inner display — puts the
                    // shop's figures beside its work: the same sections, in the
                    // same order, rearranged into two columns where there is
                    // room (Apple's iPhone Duo design talk: a stacked layout
                    // "that rearranges itself into a two-column layout").
                    // Partly folded, the two columns meet at the fold rather
                    // than straddling it (see `FoldGap`).
                    if widthClass == .regular {
                        FoldColumns(fold: fold) {
                            VStack(alignment: .leading, spacing: 0) { attention }
                                .frame(maxWidth: .infinity, alignment: .top)
                            VStack(alignment: .leading, spacing: 0) { figures }
                                .frame(maxWidth: .infinity, alignment: .top)
                        }
                        .readsFold($fold)
                    } else {
                        attention
                        figures
                    }
                }
                .padding(.bottom, 18)
            }
            .scrollIndicators(.hidden)
            .background(KhaytDesign.ground.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
            .refreshable { await load() }
            .task { await load() }
            // A printer can wait for someone with no job on it, so any that answers is watched.
            .watchesPrinters(when: machines.contains { $0.hasPrinterApi == true && !$0.isRetired })
            .sheet(isPresented: $showSettings) { SettingsView(showsClose: true) }
            .sheet(isPresented: $showNew, onDismiss: openNewChoice) {
                NewSheet(holdsBook: api.holdsBook) { newChoice = $0 }
            }
            .sheet(isPresented: $showNewOrder) {
                NewOrderSheet(machines: machines) { Task { await load() } }
            }
            .sheet(isPresented: $showAddSpool) { AddSpoolSheet { Task { await load() } } }
            .sheet(isPresented: $showQuote) { CalculatorScreen(asSheet: true) }
            .sheet(isPresented: $showLibrary) { LibraryView() }
            .sheet(isPresented: $showCatalogue) { CatalogueView() }
            .sheet(isPresented: $showEndOfDay) { NavigationStack { EndOfDayView() } }
            .sheet(isPresented: $showWaste) { LogWasteSheet() }
            .sheet(isPresented: $showExpense) { ExpenseSheet() }
            .sheet(isPresented: $showIntake) { IntakeView() }
            .fileImporter(isPresented: $pickingModel, allowedContentTypes: QuoteFileSheet.types) { result in
                if case .success(let url) = result, let copy = QuotedFile.copy(url) { quotingFile = copy }
            }
            .sheet(item: $quotingFile) { QuoteFileSheet(file: $0.url) }
            .onChange(of: ordersNav.quoteFileRequest) { _, f in if let f { quotingFile = f; ordersNav.quoteFileRequest = nil } }
            .sheet(isPresented: $scanningLabel) {
                LabelScanner { code in Task { await follow(code) } }
            }
            .navigationDestination(item: $scannedSpool) { SpoolDetailPage(spool: $0) { await load() } }
            .navigationDestination(isPresented: $showReports) { ReportsView() }
            .navigationDestination(isPresented: $showOwed) { OwedView() }
            .navigationDestination(item: $openMachine) { id in
                if let machine = machines.first(where: { $0.id == id }) { PrinterPage(machine: machine) { await load() } }
            }
            .alert(labelProblem ?? "", isPresented: Binding(get: { labelProblem != nil }, set: { if !$0 { labelProblem = nil } })) {
                Button(L10n.tr("common.close"), role: .cancel) {}
            }
            .navigationDestination(item: $openOrder) { order in
                OrderDetailPage(order: order, facts: facts[order.id]) { await load() }
            }
        }
    }

    /// What the New sheet chose, once it has closed.
    private func openNewChoice() {
        guard let choice = newChoice else { return }
        newChoice = nil
        switch choice {
        case .job:
            Task {
                if machines.isEmpty { machines = (try? await api.fetchMachines()) ?? [] }
                showNewOrder = true
            }
        case .quoteFile: pickingModel = true
        case .spool: showAddSpool = true
        case .calculator: showQuote = true
        case .expense: showExpense = true
        case .waste: showWaste = true
        case .scanLabel: scanningLabel = true
        case .library: showLibrary = true
        case .catalogue: showCatalogue = true
        case .endOfDay: showEndOfDay = true
        }
    }

    // MARK: - The two halves of Home

    /// The day's jobs and the printers that wait, most pressing first; or one calm line.
    @ViewBuilder private var attention: some View {
        let work = work()
        if queue.isEmpty, let queueError {
            // The queue could not be read: that is not "nothing needs you".
            LoadFailedView(message: queueError) { await load() }
                .padding(.horizontal, 16)
        } else if loaded, work.isEmpty, needs.isCalm {
            Text(L10n.tr("needs.calm"))
                .font(.khayt(14, relativeTo: .subheadline))
                .foregroundStyle(KhaytDesign.note)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
                .padding(.top, 4)
        }
        jobs(L10n.tr("today.late_or_held"), work.lateOrHeld, isLate: work.late > 0) {
            // The Late filter leaves out the held ones, so only when there are none.
            if work.late == work.lateOrHeld.count { ordersNav.openOverdue() } else { ordersNav.openOrders() }
        }
        jobs(L10n.tr("orders.group.today"), work.dueToday) { ordersNav.openOrders() }
        atPrinters(work.atPrinters)
    }

    /// What waits on people and money, then the shelf and the machines, then Reports.
    @ViewBuilder private var figures: some View {
        group(L10n.tr("today.customers"), customerLines, counted: true)
        group(L10n.tr("today.stock"), stockLines, counted: false)
        reportsLink
    }

    // MARK: - Header

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            // At the accessibility text sizes the date cannot share a line
            // with three buttons ("TUESDAY, D…"): the buttons keep the line
            // and the date takes its own, whole.
            if typeSize.isAccessibilitySize {
                HStack { Spacer(minLength: 0); headerButtons }
                dateText.fixedSize(horizontal: false, vertical: true)
            } else {
                HStack(alignment: .center, spacing: 12) {
                    dateText.lineLimit(1).minimumScaleFactor(0.7)
                    Spacer(minLength: 8)
                    headerButtons
                }
            }
            // C3: "Today" is the title; the greeting is one line under it
            // and carries the count ("Good morning. 4 things need you.").
            Text(L10n.tr("tab.home"))
                .font(.khayt(.display))
                .foregroundStyle(KhaytDesign.ink)
                .padding(.top, 6)
                .accessibilityAddTraits(.isHeader)
            Text(greeting)
                .font(.khayt(.body))
                .foregroundStyle(KhaytDesign.note)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 4)
    }

    /// Today's date as a mono eyebrow, Gregorian.
    private var dateText: some View {
        Text(dateLine)
            .font(L10n.usesArabicLayout ? .khayt(12, .semibold, relativeTo: .caption) : .khaytMono(11, .medium))
            .khaytTracking(0.8)
            .foregroundStyle(KhaytDesign.note)
    }

    private var greeting: String {
        let hello = L10n.tr(NeedsYou.greetingKey(hour: Calendar(identifier: .gregorian).component(.hour, from: Date())))
        guard loaded, !(queue.isEmpty && queueError != nil) else { return hello }
        return hello + " " + (work().sentence ?? (needs.isCalm ? L10n.tr("needs.none") : L10n.count("needs.count", needs.total)))
    }

    @ViewBuilder private var headerButtons: some View {
        if widthClass == .compact {
            Button { showSettings = true } label: {
                Image(systemName: "gearshape")
                    .font(.system(size: 17, weight: .medium))
                    .foregroundStyle(KhaytDesign.ink)
                    .frame(width: 44, height: 44)
                    .background(KhaytDesign.surface, in: Circle())
                    .overlay(Circle().strokeBorder(KhaytDesign.hairline, lineWidth: 1))
            }
            .accessibilityLabel(L10n.tr("tab.settings"))
        }
        // The bell, with how many are unread.
        NavigationLink {
            NotificationsView()
        } label: {
            ZStack(alignment: .topTrailing) {
                Image(systemName: "bell")
                    .font(.system(size: 17, weight: .medium))
                    .foregroundStyle(KhaytDesign.ink)
                    .frame(width: 44, height: 44)
                    .background(KhaytDesign.surface, in: Circle())
                    .overlay(Circle().strokeBorder(KhaytDesign.hairline, lineWidth: 1))
                if feed.unreadCount > 0 {
                    Text("\(min(feed.unreadCount, 99))")
                        .font(.khayt(10, .bold, relativeTo: .caption2).monospacedDigit())
                        .foregroundStyle(KhaytDesign.ground)
                        .padding(.horizontal, 4)
                        .frame(minWidth: 17, minHeight: 17)
                        .background(KhaytDesign.late, in: Capsule())
                        .padding(.trailing, -2).offset(y: -2)  // trailing: mirrored in Arabic (an x offset is not)
                }
            }
        }
        .accessibilityLabel(L10n.tr("feed.title"))
        .accessibilityValue(feed.unreadCount > 0 ? L10n.format("feed.unread_count", feed.unreadCount) : "")
        Button { showNew = true } label: {
            Image(systemName: "plus")
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(KhaytDesign.onBrand)
                .frame(width: 44, height: 44)
                .background(KhaytDesign.brand, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
        }
        .accessibilityLabel(L10n.tr("new.title"))
    }

    /// "TUESDAY 3 NOVEMBER" — Gregorian whatever the phone's calendar, as the
    /// book is. The shop's name stays off it: beside three buttons it cut the
    /// date short.
    private var dateLine: String {
        var style = Date.FormatStyle(date: .omitted, time: .omitted, locale: L10n.locale,
                                     calendar: Calendar(identifier: .gregorian))
            .weekday(.wide).day().month(.wide)
        style.timeZone = .current
        let date = Date().formatted(style)
        return L10n.usesArabicLayout ? date : date.uppercased()
    }

    // MARK: - Jobs

    private func work(_ now: Date = Date()) -> TodayWork {
        TodayWork(jobs: jobs, machines: machines, reading: { printers.reading(for: $0) },
                  estimate: !printers.isLive, now: now)
    }

    /// The most jobs one card holds; the rest are one line that opens the Jobs list.
    private static let limit = 5

    @ViewBuilder private func jobs(_ title: String, _ all: [TodayWork.Job], isLate: Bool = false,
                                   rest: @escaping () -> Void) -> some View {
        if !all.isEmpty {
            TodayGroup(title: title, count: all.count, isLate: isLate) {
                ForEach(Array(all.prefix(Self.limit).enumerated()), id: \.element.id) { i, job in
                    TodayLine(title: job.order.displayTitle, detail: job.detail, dot: dot(job.why), mark: job.order.level,
                              isFirst: i == 0) { openOrder = job.order }
                }
                if all.count > Self.limit {
                    TodayLine(title: L10n.count("needs.more", all.count - Self.limit), isFirst: false, open: rest)
                }
            }
        }
    }

    private func dot(_ why: TodayWork.Job.Why) -> Color {
        switch why {
        case .late: return KhaytDesign.late
        case .onHold: return KhaytDesign.pending
        case .dueToday: return KhaytDesign.attention
        }
    }

    // MARK: - At the printers

    /// The bed can be cleared from here only as on the Machines list: a role that may control
    /// machines, with the computer in reach, never on the sample shop.
    private var mayClear: Bool {
        PrinterNeedsPanel.mayClear(canControl: settings.can("machines:control"), macInReach: health.macInReach,
                                   sampleShop: settings.isSampleShop)
    }

    @ViewBuilder private func atPrinters(_ rows: [TodayWork.AtPrinter]) -> some View {
        if !rows.isEmpty {
            TodayGroup(title: L10n.tr("today.at_printers"), count: rows.count) {
                ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                    TodayLine(title: row.title, detail: clearProblem[row.id] ?? row.detail,
                              isAlert: clearProblem[row.id] != nil, dot: KhaytDesign.done,
                              action: mayClear ? row.clear : nil, isWorking: clearing == row.id,
                              isFirst: i == 0, act: { Task { await clear(row.id) } }) { openMachine = row.id }
                }
            }
        }
    }

    private func clear(_ machineId: String) async {
        guard clearing == nil else { return }
        clearing = machineId
        clearProblem[machineId] = nil
        let reply = await api.clearBed(machineId: machineId)
        if reply.ok {
            CompanionHaptics.success()
            await printers.refresh()
        } else {
            clearProblem[machineId] = reply.bedClearSentence
            CompanionHaptics.warning()
        }
        clearing = nil
    }

    // MARK: - Customers and money, stock and machines

    private struct Line: Identifiable {
        let id: String
        let title: String
        var detail = ""
        var isAlert = false
        var hint: String?
        let open: () -> Void
    }

    private var customerLines: [Line] {
        var lines: [Line] = []
        if !waiting.isEmpty {
            lines.append(Line(id: "waiting", title: L10n.count("pulse.waiting", waiting.count),
                              detail: waiting.map(\.displayClient).joinedLine(), hint: L10n.tr("needs.waiting.action")) { showIntake = true })
        }
        let open = quotes.map { QuoteList.select($0) } ?? []
        if !open.isEmpty {
            lines.append(Line(id: "quotes", title: L10n.count("needs.quotes", open.count),
                              detail: open.map(\.displayTitle).joinedLine(), hint: L10n.tr("needs.quotes.action")) { ordersNav.openOrders(filter: .quote) })
        }
        if let pulse, pulse.unpaid > 0 {
            let owed = [amount(pulse.owed), currencyNote].filter { !$0.isEmpty }.joined(separator: " ")
            lines.append(Line(id: "owed", title: L10n.format("today.owed", NeedsYou.ownOrder(owed)),
                              detail: TodayWork.owedLine(unpaid: pulse.unpaid, past: pastPayment), isAlert: pastPayment > 0,
                              hint: L10n.tr("owed.open.hint")) { showOwed = true })
        }
        return lines
    }

    private var stockLines: [Line] {
        var lines: [Line] = []
        let low = spools.filter(\.isLowStock)
        if !low.isEmpty {
            lines.append(Line(id: "low", title: L10n.count("today.low", low.count), detail: TodayWork.lowLine(low),
                              hint: L10n.tr("needs.low.action")) { ordersNav.openLowStock() })
        }
        if let count = NeedsYou.onTheMachines(machines, queue: queue) {
            let left = machines.compactMap { m in printers.reading(for: m.id).flatMap { $0.isPrinting ? $0.timeRemaining : nil } }.min()
            let free = TodayRunningJob.ends(secondsLeft: left, estimate: !printers.isLive)
            lines.append(Line(id: "machines", title: L10n.format("today.machines", count.busy, count.of),
                              detail: free.map { L10n.format("today.next_free", $0) } ?? "") { ordersNav.openMachines() })
        }
        return lines
    }

    @ViewBuilder private func group(_ title: String, _ lines: [Line], counted: Bool) -> some View {
        if !lines.isEmpty {
            TodayGroup(title: title, count: counted ? lines.count : nil) {
                ForEach(Array(lines.enumerated()), id: \.element.id) { i, line in
                    TodayLine(title: line.title, detail: line.detail, isAlert: line.isAlert, hint: line.hint,
                              isFirst: i == 0, open: line.open)
                }
            }
        }
    }

    private func amount(_ value: Double) -> String {
        value.formatted(.number.precision(.fractionLength(0)).locale(L10n.locale))
    }

    private var currencyNote: String { pulse?.currency.map(Money.mark) ?? "" }

    /// Reports (signed frame 281:3 · A): profit, cash and the outlook, under
    /// the money it explains. Where the money card is, and never on a floor phone.
    @ViewBuilder private var reportsLink: some View {
        if pulse != nil, !settings.isFloorPhone {
            NavigationLink { ReportsView() } label: {
                HStack(spacing: 12) {
                    Image(systemName: "chart.bar.xaxis")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(KhaytDesign.brand)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(L10n.tr("reports.title"))
                            .font(.khayt(15, .semibold, relativeTo: .body))
                            .foregroundStyle(KhaytDesign.ink)
                        Text(L10n.tr(api.reportsShowProfit ? "reports.sub" : "reports.sub.no_profit"))
                            .font(.khayt(12.5, relativeTo: .caption))
                            .foregroundStyle(KhaytDesign.note)
                    }
                    Spacer(minLength: 8)
                    Image(systemName: "chevron.forward").font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(KhaytDesign.note).accessibilityHidden(true)
                }
                .padding(.horizontal, 16).padding(.vertical, 12)
                .khaytCardChrome()
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .padding(.horizontal, 16)
            .padding(.top, 10)
        }
    }

    // MARK: - Loading and advancing

    private func load() async {
        async let queueTask: Result<OpenJobs, Error> = {
            do { return .success(try await api.fetchOpenJobs()) } catch { return .failure(error) }
        }()
        async let inventoryTask = try? api.fetchInventory()
        async let waitingTask = try? api.fetchWaitingList()
        async let pulseTask = api.fetchPulse()
        async let factsTask = api.fetchOrderFacts()
        async let machinesTask = try? api.fetchMachines()
        // Quotes only where the phone can see them: the native Mac serves no
        // `/api/orders`, and an unknown is not "no quotes".
        async let quotesTask = openQuotes()
        switch await queueTask {
        case .success(let open):
            jobs = open
            queueError = nil
        case .failure(let error):
            // Keep what was last shown; say why it is not fresh.
            queueError = ErrorWords.say(error)
        }
        spools = await inventoryTask ?? []
        waiting = await waitingTask ?? []
        pulse = await pulseTask
        // Owed's red line counts what the Owed list marks (C1 · D).
        pastPayment = pulse == nil ? 0 : ((await api.fetchOwing())?.filter(\.overdue).count ?? 0)
        facts = await factsTask
        machines = await machinesTask ?? []
        quotes = await quotesTask
        loaded = true
        // The icon says what the greeting says. Only on a read that worked:
        // a failed one would put a stale or empty count up.
        if queueError == nil, !settings.isSampleShop { Task { await ShopBadge.shared.set(needs.total) } }
        // Spotlight and Siri find the jobs this phone holds.
        Task { await JobSearch.index() }
        // A sheet an App Intent asked for (Siri, Shortcuts, a Control).
        switch PendingAction.take() {
        case "waste": showWaste = true
        case "addspool": showAddSpool = true
        case "scan": scanningLabel = true
        case "calculator": showQuote = true
        default: break
        }
        #if DEBUG
        for (name, show) in [("quote", { showQuote = true }), ("waste", { showWaste = true }),
                             ("expense", { showExpense = true }), ("addspool", { showAddSpool = true }),
                             ("intake", { showIntake = true }), ("settings", { showSettings = true }), ("new", { showNew = true }),
                             ("library", { showLibrary = true }), ("catalogue", { showCatalogue = true }),
                             ("reports", { showReports = true }), ("owed", { showOwed = true })] as [(String, () -> Void)] {
            if KhaytCompanionApp.ScreenshotOpen.take(name) != nil { show() }
        }
        if let id = KhaytCompanionApp.ScreenshotOpen.take("order:") {
            // An open job from the queue; a finished one from the recent jobs.
            openOrder = queue.first { $0.id == id }
            if openOrder == nil, let done = (try? await api.fetchRecentOrders(limit: 200))?.first(where: { $0.id == id }) {
                openOrder = QueueOrder(entry: done)
            }
        }
        #endif
    }

    /// The open quotes, or nil where this phone cannot see them.
    private func openQuotes() async -> [OrderLogEntry]? {
        guard api.holdsBook else { return nil }
        return try? await api.fetchRecentOrders(limit: 200, status: OrderStatus.quote.rawValue)
    }

    /// A scanned label: open the job or the spool it names, or say why not.
    private func follow(_ code: String) async {
        switch await api.followLabel(code) {
        case .order(let o): openOrder = o
        case .spool(let s): scannedSpool = s
        case .refused(let why): labelProblem = why
        }
    }
}
