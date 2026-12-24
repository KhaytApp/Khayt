import SwiftUI

/// The shop's orders, as `design/ios-v2/` draws them: Active and History as a
/// segmented pair, stage chips beneath, and the jobs — each swiped forward to
/// move the job on, and tapped to open its page.
///
/// Active is in the one order every app works jobs in (Figma page 630:2): late,
/// due today, next and no date, each a card of rows. The sort menu groups them
/// by machine or customer instead, or lists the newest first.
///
/// Quotes are a third segment, between the two. A quote is in neither of the
/// others — it is not work yet, so the queue leaves it out, and it is not
/// finished — and a chip on Active would have mixed the queue's rule with the
/// book's. They are read from the book, so a phone that holds none (paired
/// over Wi-Fi to an older desktop) says the quotes are on the Mac instead.
///
/// History is WINDOWED. The phone holds every unfinished order and the newest
/// finished ones, so the list ends with a line saying how many of how many it
/// shows, and where the rest are. Without it the list simply stops, and a shop
/// that scrolls to the bottom concludes it has done two hundred jobs in its
/// life.
struct OrdersView: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    /// Customers hidden from this phone (`JobCard` shows none): the search
    /// must not find a job by them either.
    @Environment(\.hidesClients) private var hidesClients
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var printers: LivePrinters
    @EnvironmentObject private var ordersNav: OrdersNavigationState
    @EnvironmentObject private var settings: ConnectionSettings

    enum Segment: String, CaseIterable, Identifiable {
        case active
        case quotes
        case history
        var id: String { rawValue }
        var title: String {
            switch self {
            case .active: return L10n.tr("orders.active")
            case .quotes: return L10n.tr("orders.quotes")
            case .history: return L10n.tr("orders.history")
            }
        }
    }

    /// A chip. `.overdue` is not one of the design's: it appears only when Home's
    /// late alert sent you here, so the list you land on is the one it named.
    enum Chip: Hashable {
        case all
        case stage(OrderStatus)
        case overdue
        /// Urgent and high priority jobs together.
        case rush
        /// One of Simple's four stages (`SimpleBoard`).
        case column(SimpleBoard.Column)
    }

    @State private var segment: Segment = .active
    @State private var chip: Chip = .all
    /// The system search field's words (C4, Figma 455:249).
    @State private var query = ""
    @State private var queue: [QueueOrder] = []
    /// Where each open job stands in the one order; nil when this phone can't know (`OpenJobs`).
    @State private var places: [String: OpenJobs.Place]?
    @AppStorage("khayt.jobs.sort") private var storedSort = JobSort.due.rawValue
    @State private var history: [OrderLogEntry] = []
    @State private var quotes: [OrderLogEntry] = []
    /// False when this phone holds no book, so has no quotes to list.
    @State private var quotesHeld = true
    @State private var currency: String?
    @State private var facts: [String: OrderFacts] = [:]
    @State private var loaded = false
    @State private var errorMessage: String?
    @State private var updatingId: String?
    /// A swiped move waits under its Undo toast (UI review J4/H10).
    @StateObject private var moves = DeferredMove()
    @State private var moveNotes: [String] = []
    @State private var openOrder: QueueOrder?
    @State private var showIntake = false
    /// Portfolio (signed frame 289:3 · A), from History's toolbar.
    @State private var showPortfolio = false
    #if DEBUG
    private static var portfolioShown = false
    #endif
    @State private var showNewOrder = false
    @State private var machines: [MachineInfo] = []
    @State private var loadGeneration = 0
    /// Simple's Active list: every job filed under Pending, Printing or
    /// Ready, each with where it is filed. Empty in Professional.
    @State private var board: [SimpleBoard.Row] = []

    /// The shop is Simple (SIMPLE_MAP `queue` reduced), so Active's chips are
    /// the four stages. Quotes and History stay as segments in both modes:
    /// the map keeps the jobs log (`jobsLog` show) and quoting (`quote`
    /// reduced), and the Quotes segment is the phone's only list of open
    /// quotes — so Simple's Quote stage IS that segment, not a second chip.
    private var simpleBoard: Bool { api.shopMode.isReduced("queue") }

    /// Active's stages in Simple: the four, less Quote (its own segment).
    static let simpleActiveColumns: [SimpleBoard.Column] = SimpleBoard.Column.allCases.filter { $0 != .quote }

    private var chips: [Chip] {
        switch segment {
        case .active where simpleBoard:
            var ids: [Chip] = [.all] + Self.simpleActiveColumns.map(Chip.column)
            if chip == .overdue { ids.append(.overdue) }
            if chip == .rush || board.contains(where: { $0.order.isRush }) { ids.append(.rush) }
            return ids
        case .active:
            var ids: [Chip] = [.all] + [OrderStatus.pending, .printing, .post, .qc].map(Chip.stage)
            // Only when a job is held: most shops hold none.
            if chip == .stage(.on_hold) || queue.contains(where: { Self.isAt($0, .on_hold) }) { ids.append(.stage(.on_hold)) }
            if chip == .overdue { ids.append(.overdue) }
            // Only when there is a rush job to find.
            if chip == .rush || queue.contains(where: \.isRush) { ids.append(.rush) }
            return ids
        case .history:
            return [.all, .stage(.completed)]
        case .quotes:
            // A quote has one stage; a lone "All" chip would filter nothing.
            return []
        }
    }

    private static let finished: Set<String> = ["completed", "delivered", "shipped", "cancelled"]

    private var rows: [QueueOrder] {
        // History is finished work. The book's list holds every order, open
        // ones included, and those are on the Active side already.
        let pool = segment == .active ? queue
            : history.filter { Self.finished.contains($0.status) }.map(QueueOrder.init(entry:))
        let picked: [QueueOrder]
        switch chip {
        case .all: picked = pool
        case .stage(let st): picked = pool.filter { Self.isAt($0, st) }
        case .overdue: picked = pool.filter(\.isOverdue)
        case .rush: picked = pool.filter(\.isRush)
        case .column: picked = []
        }
        return picked.filter { Self.found($0, query, hidesClients: hidesClients) }
    }

    /// At that stage. "queued" is an older word for pending.
    nonisolated static func isAt(_ order: QueueOrder, _ stage: OrderStatus) -> Bool {
        order.status == stage.rawValue || (stage == .pending && order.status == "queued")
    }

    /// The sorts this phone offers: none by customer where customers are hidden.
    private var sorts: [JobSort] { JobSort.allCases.filter { $0 != .customer || !hidesClients } }
    private var sort: JobSort {
        JobSort(rawValue: storedSort).flatMap { sorts.contains($0) ? $0 : nil } ?? .due
    }

    /// Simple's cards under the chosen chip.
    private var boardRows: [SimpleBoard.Row] {
        board.filter { matches($0, chip) && Self.found($0.order, query, hidesClients: hidesClients) }
    }

    /// The open quotes the search leaves.
    private var shownQuotes: [OrderLogEntry] {
        quotes.filter { Self.found(QueueOrder(entry: $0), query, hidesClients: hidesClients) }
    }

    /// Whether a job answers the search: its reference, its title or, when
    /// the phone may show customers, who it is for. Every word must be found,
    /// ignoring case, accents and Arabic marks, so "acme drone" finds the
    /// Acme Robotics job called Drone arm set.
    nonisolated static func found(_ order: QueueOrder, _ query: String, hidesClients: Bool) -> Bool {
        let words = query.split(whereSeparator: \.isWhitespace)
        guard !words.isEmpty else { return true }
        var fields = [order.reference, order.displayTitle]
        if !hidesClients { fields.append(order.displayClient) }
        let haystack = fields.joined(separator: " ")
        return words.allSatisfy {
            haystack.range(of: $0, options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive]) != nil
        }
    }

    private func matches(_ row: SimpleBoard.Row, _ c: Chip) -> Bool {
        switch c {
        case .all: return true
        case .column(let column): return row.filing.column == column
        case .stage(let st): return Self.isAt(row.order, st)
        case .overdue: return row.order.isOverdue
        case .rush: return row.order.isRush
        }
    }

    /// Regular width — iPhone Duo's inner display, an iPad — shows the list and
    /// the open order side by side, as Apple's iPhone Duo design talk
    /// recommends ("split views are a great option"). Compact width keeps the
    /// pushed page it always had. The open order is one piece of state, so
    /// folding or unfolding keeps it open in whichever form fits.
    @Environment(\.horizontalSizeClass) private var widthClass
    private var isSplit: Bool { widthClass == .regular }

    var body: some View {
        if isSplit {
            ListBesidePage {
                listPage
            } page: {
                NavigationStack {
                    if let order = openOrder {
                        detailPage(order)
                    } else {
                        ContentUnavailableView(L10n.tr("orders.pick"), systemImage: "rectangle.stack",
                                               description: Text(L10n.tr("orders.pick.sub")))
                            .background(KhaytDesign.ground.ignoresSafeArea())
                    }
                }
            }
        } else {
            NavigationStack {
                listPage
                    .navigationDestination(item: $openOrder) { detailPage($0) }
            }
        }
    }

    /// `.id`: the page keeps the order it was opened with in its own state, so
    /// picking another row in the split view must make a new page.
    private func detailPage(_ order: QueueOrder) -> some View {
        OrderDetailPage(order: order, facts: facts[order.id],
                        quote: quotes.first { $0.id == order.id && $0.status == order.status }) { await load() }
            .id(order.id)
    }

    /// A system List (C4, Figma 455:249), so the rows take the system's
    /// swipe actions and context menus and the title collapses into a glass
    /// bar; each row is still the C2 card on the ground.
    private var listPage: some View {
        List {
            segmentPicker.cardRow(top: 14, bottom: 14)
            if !chips.isEmpty { chipRow.cardRow(edges: 0, bottom: 14) }
            if segment == .quotes { quoteList } else { list }
            if segment == .history, let window = api.historyWindow, query.isEmpty {
                windowLine(window).cardRow(edges: 0, bottom: 18)
            }
        }
        .listStyle(.plain)
        // A heading is shorter than the system's 44 pt row.
        .environment(\.defaultMinListRowHeight, 1)
        .scrollIndicators(.hidden)
        // The system field, under the large title until the list is pulled
        // down, as Mail and Settings have it. `.always` collapsed the English
        // title to the inline one from the first frame (iOS 27 simulator).
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .automatic),
                    prompt: L10n.tr(hidesClients ? "portfolio.search.jobs" : "portfolio.search"))
        .khaytScreen(title: L10n.tr("tab.orders"))
        .background(KhaytDesign.ground.ignoresSafeArea())
        .toolbar {
            // A floor phone takes no customer requests and makes no jobs:
            // both are customers and prices (D-P6 a).
            if !settings.isFloorPhone {
                ToolbarItem(placement: .topBarLeading) {
                    Button { showIntake = true } label: { Image(systemName: "tray.and.arrow.down") }
                        .accessibilityLabel(L10n.tr("intake.title"))
                }
                if segment == .active, places != nil { ToolbarItem(placement: .topBarTrailing) { sortMenu } }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showNewOrder = true } label: { Image(systemName: "plus") }
                        .accessibilityLabel(L10n.tr("order.new.title"))
                }
                if segment == .history, api.holdsBook {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { showPortfolio = true } label: { Image(systemName: "square.grid.3x3") }
                            .accessibilityLabel(L10n.tr("portfolio.title"))
                    }
                }
            } else if segment == .active, places != nil {
                ToolbarItem(placement: .topBarTrailing) { sortMenu }
            }
        }
        .navigationDestination(isPresented: $showPortfolio) { PortfolioView() }
        .sheet(isPresented: $showIntake) { IntakeView() }
        .sheet(isPresented: $showNewOrder) {
            NewOrderSheet(machines: machines) { Task { await load() } }
        }
        .moveNotes($moveNotes)
        .defersMoves(moves)
        .refreshable { await load() }
        .task(id: "\(segment.rawValue)|\(simpleBoard)") { await load() }
        // The mode is the Mac's: when it changes, Active's chips change with
        // it without a relaunch.
        .onChange(of: simpleBoard) { _, _ in chip = .all }
        .watchesPrinters(when: segment == .active
                         && queue.contains { $0.status == "printing" && $0.machineId != nil })
        .onAppear {
            applyExternalFilters()
            #if DEBUG
            // `-KhaytSearch words`: the list as that search leaves it, for screenshots.
            if let q = UserDefaults.standard.string(forKey: "KhaytSearch"), query.isEmpty { query = q }
            // `-KhaytPortfolio grid|open|history`: History, and the portfolio, for screenshots.
            if let v = UserDefaults.standard.string(forKey: "KhaytPortfolio"), !Self.portfolioShown {
                segment = .history
                // After the first frame, as a tap is, and only by a view that
                // is still on screen: the tab switch rebuilds this view, and a
                // push from the first one was lost.
                if v == "history" { Self.portfolioShown = true } else {
                    Task {
                        try? await Task.sleep(for: .milliseconds(900))
                        guard !Self.portfolioShown else { return }
                        Self.portfolioShown = true
                        showPortfolio = true
                    }
                }
            }
            #endif
        }
        .onChange(of: ordersNav.pendingStatusFilter) { _, _ in applyExternalFilters() }
        .onChange(of: ordersNav.ordersTabRequest) { _, _ in applyExternalFilters() }
    }

    private func applyExternalFilters() {
        #if DEBUG
        // `-KhaytOpen orders-quotes` (or `orders-quote:<id>`): the Quotes list.
        if UserDefaults.standard.string(forKey: "KhaytOpen")?.hasPrefix("orders-quote") == true,
           segment != .quotes {
            segment = .quotes
            chip = .all
        }
        #endif
        if ordersNav.pendingAllJobs {
            ordersNav.pendingAllJobs = false
            segment = .active
            chip = .all
            query = ""
            Task { await load() }
        } else if let pending = ordersNav.pendingStatusFilter, pending == .quote {
            // Home's "quotes waiting" row: the Quotes list, not a chip, in
            // either mode (Quotes is a segment in both).
            segment = .quotes
            chip = .all
            ordersNav.pendingStatusFilter = nil
            Task { await load() }
        } else if let pending = ordersNav.pendingStatusFilter, simpleBoard {
            // Home's "printing" or "QC" lands on the stage it is filed under;
            // a finished job is History's, as in Professional.
            if pending == .completed {
                segment = .history
                chip = .stage(.completed)
            } else {
                segment = .active
                chip = SimpleBoard.filing(status: pending.rawValue)
                    .flatMap { Self.simpleActiveColumns.contains($0.column) ? .column($0.column) : nil } ?? .all
            }
            ordersNav.pendingStatusFilter = nil
            Task { await load() }
        } else if let pending = ordersNav.pendingStatusFilter {
            if pending == .completed {
                segment = .history
                chip = .stage(.completed)
            } else {
                segment = .active
                chip = .stage(pending)
            }
            ordersNav.pendingStatusFilter = nil
            Task { await load() }
        } else if UserDefaults.standard.string(forKey: "khayt.orders.filter") == "orders_overdue" {
            segment = .active
            chip = .overdue
            UserDefaults.standard.removeObject(forKey: "khayt.orders.filter")
        }
    }

    // MARK: - Parts

    /// The system segmented control (C4, Figma 455:249). At the
    /// accessibility text sizes three segments cut their words ("Quote/s",
    /// "Histor/y"; a11y audit, Dec 1 2026), so there it is a menu.
    @ViewBuilder
    private var segmentPicker: some View {
        // A tap clears the chip; Home's links set both, so not `onChange`.
        let picked = Binding(get: { segment }, set: { segment = $0; chip = .all })
        let picker = Picker(L10n.tr("tab.orders"), selection: picked) {
            // Quotes are prices: not a floor phone's (frame 255:28).
            ForEach(Segment.allCases.filter { !settings.isFloorPhone || $0 != .quotes }) { s in
                Text(s.title).tag(s)
            }
        }
        if typeSize.isAccessibilitySize {
            picker.pickerStyle(.menu).labelsHidden().frame(maxWidth: .infinity, alignment: .leading)
        } else {
            picker.pickerStyle(.segmented)
        }
    }

    private var sortMenu: some View {
        Menu {
            Picker(L10n.tr("orders.sort"), selection: Binding(get: { sort }, set: { storedSort = $0.rawValue })) {
                ForEach(sorts, id: \.self) { Text($0.title).tag($0) }
            }
            .pickerStyle(.inline)
        } label: {
            Image(systemName: "arrow.up.arrow.down")
        }
        .accessibilityLabel(L10n.tr("orders.sort"))
        .accessibilityValue(sort.title)
    }

    private var chipRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 7) {
                ForEach(chips, id: \.self) { c in
                    let on = c == chip
                    let tone = self.tone(c)
                    Button { chip = c } label: {
                        // The redesign's filter pill: a dot in the stage's
                        // colour, the words and the count in ink.
                        HStack(spacing: 6) {
                            Circle().fill(tone).frame(width: 7, height: 7)
                            Text(title(c))
                                .font(.khayt(13.5, .semibold, relativeTo: .subheadline))
                                .lineLimit(1)
                            Text(count(c).formatted(.number.locale(L10n.locale)))
                                .font(.khaytMono(12, .medium, relativeTo: .subheadline))
                                .foregroundStyle(KhaytDesign.note)
                        }
                        .foregroundStyle(KhaytDesign.ink)
                        .padding(.horizontal, 14)
                        .frame(minHeight: 44)
                        .background(on ? tone.opacity(0.18) : KhaytDesign.surface, in: Capsule())
                        .overlay(Capsule().strokeBorder(on ? tone.opacity(0.55) : KhaytDesign.hairline, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
            .padding(.horizontal, 16)
        }
        .clipShape(Rectangle())
    }

    /// How many rows a chip would show, from the same pool `rows` filters.
    private func count(_ c: Chip) -> Int {
        let hides = hidesClients
        if simpleBoard && segment == .active {
            return board.filter { matches($0, c) && Self.found($0.order, query, hidesClients: hides) }.count
        }
        let pool = (segment == .active ? queue
            : history.filter { Self.finished.contains($0.status) }.map(QueueOrder.init(entry:)))
            .filter { Self.found($0, query, hidesClients: hides) }
        switch c {
        case .all: return pool.count
        case .stage(let st): return pool.filter { Self.isAt($0, st) }.count
        case .overdue: return pool.filter(\.isOverdue).count
        case .rush: return pool.filter(\.isRush).count
        case .column: return 0
        }
    }

    private func title(_ c: Chip) -> String {
        switch c {
        case .all: return L10n.tr("orders.filter.all")
        case .stage(let st): return st.localizedLabel
        case .overdue: return L10n.tr("orders.overdue")
        case .rush: return L10n.tr("edit.priority")
        case .column(let column): return SimpleBoard.title(column)
        }
    }

    private func tone(_ c: Chip) -> Color {
        switch c {
        case .all: return KhaytDesign.brand
        case .stage(let st): return KhaytDesign.statusColor(for: st.rawValue)
        case .overdue: return KhaytDesign.late
        case .rush: return KhaytDesign.attention
        case .column(let column): return KhaytDesign.statusColor(for: SimpleBoard.toneStatus(column))
        }
    }

    @ViewBuilder
    private var list: some View {
        if !loaded && errorMessage == nil {
            ProgressView().frame(maxWidth: .infinity).padding(.vertical, 44).cardRow()
        } else if listIsEmpty, let errorMessage {
            LoadFailedView(message: errorMessage) { await load() }.cardRow()
        } else if listIsEmpty, !query.isEmpty {
            // "No results for …" in the app's language (the system's own
            // reads the phone's, not the one chosen in Settings).
            SearchNoMatch(query: query).cardRow()
        } else if listIsEmpty {
            VStack(spacing: 5) {
                Text(emptyTitle)
                    .font(.khayt(15, .semibold, relativeTo: .headline))
                    .foregroundStyle(KhaytDesign.ink)
                Text(emptyBody)
                    .font(.khayt(13, relativeTo: .footnote))
                    .foregroundStyle(KhaytDesign.note)
            }
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 44)
            .cardRow()
        } else if simpleBoard && segment == .active {
            if api.canWrite { SwipeHint().cardRow(edges: 0, bottom: 8) }
            let shown = boardRows
            sections(Self.boardSections(shown, places: places, sort: sort), of: shown.map(\.order),
                     filings: Dictionary(shown.map { ($0.id, $0.filing) }, uniquingKeysWith: { a, _ in a }))
        } else if segment == .active {
            if api.canWrite { SwipeHint().cardRow(edges: 0, bottom: 8) }
            let shown = rows
            sections(JobSection.make(shown, places: places, sort: sort), of: shown, filings: [:])
        } else {
            ForEach(rows) { order in
                moving(order) { busy in
                    JobCard(order: order, facts: facts[order.id], live: nil, layout: .full,
                            isUpdating: busy, swipes: false) {
                        Task { await advance(order) }
                    } onOpen: {
                        openOrder = order
                    }
                    .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusCard, style: .continuous)
                        .strokeBorder(KhaytDesign.brand, lineWidth: 2)
                        .opacity(isSplit && openOrder?.id == order.id ? 1 : 0))
                }
                .cardRow(top: 4, bottom: 4)
            }
        }
    }

    /// Simple's list: the open jobs in the one order, as Professional has them, then the finished
    /// ones, newest first, under "Ready".
    static func boardSections(_ rows: [SimpleBoard.Row], places: [String: OpenJobs.Place]?, sort: JobSort) -> [JobSection] {
        let ready = rows.filter { $0.filing.column == .ready }.map(\.id)
        let open = rows.filter { $0.filing.column != .ready }.map(\.order)
        return JobSection.make(open, places: places, sort: sort)
            + (ready.isEmpty ? [] : [JobSection(id: "ready", title: SimpleBoard.title(.ready), isLate: false, ids: ready)])
    }

    /// The cards of the Active list, each under its heading.
    @ViewBuilder
    private func sections(_ sections: [JobSection], of orders: [QueueOrder],
                          filings: [String: SimpleBoard.Filing]) -> some View {
        let byId = Dictionary(orders.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        ForEach(sections) { section in
            if section.title != nil {
                JobSectionHeader(section: section).cardRow(top: 2, bottom: 10)
            }
            ForEach(section.ids, id: \.self) { id in
                if let order = byId[id] {
                    let last = id == section.ids.last
                    jobRow(order, filing: filings[id],
                           piece: JobCardPiece(isFirst: id == section.ids.first, isLast: last, isLate: section.isLate))
                        .cardRow(bottom: last ? 14 : 0)
                }
            }
        }
    }

    /// One open job, a row of its card. A finished one in Simple says no day.
    private func jobRow(_ order: QueueOrder, filing: SimpleBoard.Filing?, piece: JobCardPiece) -> some View {
        let place = places?[order.id]
        let finished = filing?.column == .ready
        return moving(order) { busy in
            Button { openOrder = order } label: {
                JobRow(order: order, facts: facts[order.id], live: printers.reading(for: order.machineId),
                       liveIsEstimate: !printers.isLive,
                       day: finished ? nil : JobDay.say(due: order.dueDate, place: place),
                       isLate: !finished && (place.map { $0.group == .late } ?? order.isOverdue),
                       filing: filing, isUpdating: busy)
                    // In the split view the open order is beside the list; say which.
                    .background(isSplit && openOrder?.id == order.id ? KhaytDesign.accentSoft : .clear)
                    .modifier(piece)
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
        }
    }

    /// The system swipe that moves a job on, and the same move in its
    /// long-press menu (C4, Figma 455:249).
    private func moving(_ order: QueueOrder, @ViewBuilder row: (Bool) -> some View) -> some View {
        let next = OrderStatus(rawValue: order.status)?.nextInQueue
        let busy = updatingId == order.id || moves.pending?.orderId == order.id
        return row(busy)
        // FORWARD, as the card's own drag was: trailing in English, leading
        // in Arabic, so the swipe hint stays true.
        // Only a phone that may write moves a job (week-52 review: a viewer
        // saw "moves to Printing · Undo", then a refusal).
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            if let next, !busy, api.canWrite {
                Button { Task { await advance(order) } } label: {
                    Label(L10n.format("order.detail.move_to", next.localizedLabel), systemImage: "arrow.forward")
                }
                .tint(KhaytDesign.brand)
            }
        }
        .contextMenu {
            if let next, !busy, api.canWrite {
                Button { Task { await advance(order) } } label: {
                    Label(L10n.format("order.detail.move_to", next.localizedLabel), systemImage: "arrow.forward")
                }
            }
            Button { openOrder = order } label: {
                Label(order.displayTitle, systemImage: "doc.text")
            }
            // C4 C (Figma 455:372): the reference, to paste into a message.
            Button { LocalPasteboard.copy(order.reference) } label: {
                Label(L10n.tr("job.copy_reference"), systemImage: "doc.on.doc")
            }
        }
    }

    /// The Quotes segment: the book's open quotes, newest first.
    @ViewBuilder
    private var quoteList: some View {
        if !loaded && errorMessage == nil {
            ProgressView().frame(maxWidth: .infinity).padding(.vertical, 44).cardRow()
        } else if quotes.isEmpty, let errorMessage {
            LoadFailedView(message: errorMessage) { await load() }.cardRow()
        } else if shownQuotes.isEmpty, !query.isEmpty {
            SearchNoMatch(query: query).cardRow()
        } else if quotes.isEmpty {
            VStack(spacing: 5) {
                Text(L10n.tr(quotesHeld ? "orders.no_quotes" : "orders.quotes_on_mac"))
                    .font(.khayt(15, .semibold, relativeTo: .headline))
                    .foregroundStyle(KhaytDesign.ink)
                Text(L10n.tr(quotesHeld ? "orders.no_quotes.sub" : "orders.quotes_on_mac.sub"))
                    .font(.khayt(13, relativeTo: .footnote))
                    .foregroundStyle(KhaytDesign.note)
            }
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 44)
            .cardRow()
        } else {
            ForEach(shownQuotes) { quote in
                QuoteCard(quote: quote, currency: currency) {
                    openOrder = QueueOrder(entry: quote)
                }
                .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusCard, style: .continuous)
                    .strokeBorder(KhaytDesign.brand, lineWidth: 2)
                    .opacity(isSplit && openOrder?.id == quote.id ? 1 : 0))
                .cardRow(top: 4, bottom: 4)
            }
        }
    }

    private var listIsEmpty: Bool { simpleBoard && segment == .active ? boardRows.isEmpty : rows.isEmpty }

    private var emptyTitle: String {
        L10n.tr(segment == .history ? "orders.no_completed" : "orders.queue_clear")
    }

    private var emptyBody: String {
        L10n.tr(segment == .history ? "orders.no_completed.sub" : "orders.queue_clear.sub")
    }

    /// The design's window line: a count, then where the rest of it is.
    private func windowLine(_ window: HeldWindow) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(L10n.format("orders.window.count", window.sent, window.available))
                .font(.khayt(12.5, .semibold, relativeTo: .footnote).monospacedDigit())
                .foregroundStyle(KhaytDesign.ink)
            Text(L10n.format("orders.window.body", window.sent.formatted(.number.locale(L10n.locale))))
                .font(.khayt(12, relativeTo: .caption))
                .foregroundStyle(KhaytDesign.note)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 14)
        .overlay(alignment: .top) { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
        .padding(.horizontal, 16)
        .padding(.top, 18)
    }

    // MARK: - Loading and writing

    private func load() async {
        let generation = loadGeneration + 1
        loadGeneration = generation
        errorMessage = nil
        if machines.isEmpty {
            machines = (try? await api.fetchMachines()) ?? []
        }
        async let factsTask = api.fetchOrderFacts()
        do {
            switch segment {
            case .active where simpleBoard:
                // Active in Simple: the queue's live work, and from the book the
                // jobs on hold and the finished ones. Quotes are their segment's.
                let open = try await api.fetchOpenJobs()
                let data = open.jobs
                let held = try await api.fetchRecentOrders(limit: 100_000)
                currency = await api.shopCurrency()
                guard generation == loadGeneration else { return }
                queue = data
                places = open.places
                quotes = QuoteList.select(held)
                board = SimpleBoard.rows(queue: data, book: held).filter { $0.filing.column != .quote }
                #if DEBUG
                if KhaytCompanionApp.ScreenshotOpen.take("neworder") != nil { showNewOrder = true }
                if let id = KhaytCompanionApp.ScreenshotOpen.take("pick:") { openOrder = board.first { $0.id == id }?.order }
                #endif
            case .active:
                let open = try await api.fetchOpenJobs()
                let data = open.jobs
                guard generation == loadGeneration else { return }
                queue = data
                places = open.places
                board = []
                #if DEBUG
                if KhaytCompanionApp.ScreenshotOpen.take("neworder") != nil { showNewOrder = true }
                if let id = KhaytCompanionApp.ScreenshotOpen.take("pick:") { openOrder = data.first { $0.id == id } }
                #endif
            case .history:
                let data = try await api.fetchRecentOrders(limit: 200)
                guard generation == loadGeneration else { return }
                history = data
            case .quotes:
                // From the book only. `/api/queue` leaves quotes out, and the
                // native Mac serves no `/api/orders` to ask instead.
                guard api.holdsBook else {
                    quotes = []
                    quotesHeld = false
                    break
                }
                let data = try await api.fetchRecentOrders(limit: 200, status: OrderStatus.quote.rawValue)
                currency = await api.shopCurrency()
                guard generation == loadGeneration else { return }
                quotes = QuoteList.select(data)
                quotesHeld = true
                #if DEBUG
                // `-KhaytOpen orders-quote:<id>`: that quote's page, for screenshots.
                if let id = KhaytCompanionApp.ScreenshotOpen.take("orders-quote:") {
                    openOrder = quotes.first { $0.id == id }.map(QueueOrder.init(entry:))
                }
                #endif
            }
        } catch {
            guard generation == loadGeneration else { return }
            switch segment {
            case .active: queue = []; board = []
            case .history: history = []
            case .quotes: quotes = []
            }
            errorMessage = ErrorWords.say(error)
        }
        facts = await factsTask
        loaded = true
    }

    /// A swipe: the move waits 5 s under Undo, then is written (`DeferredMove`).
    private func advance(_ order: QueueOrder) async {
        guard api.canWrite, let next = OrderStatus(rawValue: order.status)?.nextInQueue else { return }
        SwipeHint.swiped()
        await moves.start(.init(orderId: order.id, reference: order.reference, to: next.rawValue)) {
            await move(order, to: next)
        }
    }

    private func move(_ order: QueueOrder, to next: OrderStatus) async {
        updatingId = order.id
        defer { updatingId = nil }
        do {
            moveNotes = try await api.updateOrderStatus(orderId: order.id, status: next.rawValue)
            CompanionHaptics.success()
            await load()
        } catch {
            // Said where the move was made, not in the empty state (which a
            // list with rows never draws): F4.
            moveNotes = [ErrorWords.say(error)]
            CompanionHaptics.warning()
            // No answer to the move: show the list as the Mac has it now.
            if error is MoveUnconfirmed { await load() }
        }
    }
}

/// The red "late" tag beside a job.
/// "Rush", beside a job that has to jump the queue.
struct RushBadge: View {
    var body: some View {
        Label(L10n.tr("orders.rush"), systemImage: "bolt.fill")
            .labelStyle(.titleAndIcon)
            .font(.khayt(10.5, .bold, relativeTo: .caption2))
            .khaytTracking(0.6)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .foregroundStyle(KhaytDesign.attention)
            .background(KhaytDesign.attention.opacity(0.14), in: Capsule())
    }
}

struct LateBadge: View {
    var body: some View {
        Text(L10n.tr("orders.late"))
            .font(.khayt(10.5, .bold, relativeTo: .caption2))
            .khaytTracking(0.6)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .foregroundStyle(KhaytDesign.late)
            .background(KhaytDesign.late.opacity(0.14), in: Capsule())
    }
}

extension View {
    /// A List row that draws like the page around it: no separator, no
    /// background of its own, and the page's 16pt edges (C4).
    func cardRow(edges: CGFloat = 16, top: CGFloat = 0, bottom: CGFloat = 0) -> some View {
        self
            .listRowInsets(EdgeInsets(top: top, leading: edges, bottom: bottom, trailing: edges))
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
    }
}

