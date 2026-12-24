import SwiftUI

struct ContentView: View {
    @EnvironmentObject private var settings: ConnectionSettings
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var ordersNav: OrdersNavigationState
    @Environment(\.scenePhase) private var scenePhase
    @State private var selectedTab = 0

    private let tabs: [KhaytTabItem] = [
        KhaytTabItem(id: 0, title: L10n.tr("tab.home"), icon: "house.fill"),
        KhaytTabItem(id: 1, title: L10n.tr("tab.orders"), icon: "rectangle.stack.fill"),
        // Printers before spools, as the redesign orders the floor: what is
        // running, then what it runs on. The ids stay, so every link and
        // pending-tab key still lands where it did.
        KhaytTabItem(id: 3, title: L10n.tr("tab.machines"), icon: "printer.fill"),
        KhaytTabItem(id: 2, title: L10n.tr("tab.inventory"), icon: "shippingbox.fill"),
        KhaytTabItem(id: MainTabView.libraryTab, title: L10n.tr("library.title"), icon: "books.vertical.fill"),
        KhaytTabItem(id: MainTabView.clientsTab, title: L10n.tr("tab.clients"), icon: "person.2.fill"),
        KhaytTabItem(id: MainTabView.calculatorTab, title: L10n.tr("tab.calculator"), icon: "function"),
        KhaytTabItem(id: 5, title: L10n.tr("tab.settings"), icon: "gearshape.fill")
    ]

    var body: some View {
        Group {
            if Self.hasAShop(settings: settings, signedInToCloud: api.cloud != nil) {
                MainTabView(selectedTab: $selectedTab, tabs: tabs)
            } else {
                PairingView()
            }
        }
        .onAppear { applyPendingTab() }
        // "Open in Khayt" from WhatsApp, Mail or Files: a model to quote.
        .onOpenURL { url in
            // A widget, a Live Activity or a shared link: khayt://, the Mac's shapes.
            if let link = OrdersNavigationState.link(url) { follow(link); return }
            guard url.isFileURL, KhaytAPIClient.modelExtensions.contains(url.pathExtension.lowercased()),
                  let copy = QuotedFile.copy(url) else { return }
            selectedTab = 0
            ordersNav.quoteFileRequest = copy
        }
        // A spool tag's universal link, tapped with the app closed. Arrives
        // only once the app has Associated Domains for khaytapp.com.
        .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
            if let url = activity.webpageURL, let link = OrdersNavigationState.link(url) { follow(link) }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { applyPendingTab() }
        }
    }

    private func follow(_ link: OrdersNavigationState.Link) {
        switch link {
        case .job(let id): ordersNav.openOrder(id: id)
        case .spool(let id): selectedTab = 2; ordersNav.openSpool(id: id)
        case .tab(let tab): selectedTab = tab
        case .orders(let stage): ordersNav.openOrders(filter: stage)
        }
    }

    /// Paired with a Mac, set up from Khayt Cloud alone, or opened on the
    /// sample shop — each is a shop to show. The sample shop has neither an
    /// address nor a sign-in by design, and before it was named here the
    /// "Explore with a sample shop" button wrote its book and then left the
    /// phone on the pairing screen, which is where beta review is sent in.
    static func hasAShop(settings: ConnectionSettings, signedInToCloud: Bool) -> Bool {
        settings.isPaired && (settings.isConfigured || signedInToCloud || settings.isSampleShop)
    }

    private func applyPendingTab() {
        guard let key = UserDefaults.standard.string(forKey: "khayt.pending.tab") else { return }
        UserDefaults.standard.removeObject(forKey: "khayt.pending.tab")
        switch key {
        case "orders": selectedTab = 1
        case "inventory": selectedTab = 2
        case "machines": selectedTab = 3
        case "clients": selectedTab = MainTabView.clientsTab
        case "library": selectedTab = MainTabView.libraryTab
        case "settings": selectedTab = 5
        case "calculator": selectedTab = MainTabView.calculatorTab
        default: break
        }
    }
}

struct MainTabView: View {
    static let settingsTab = 5
    /// A tab where there is room for one (iPad, iPhone Duo unfolded); on a
    /// compact iPhone the bar is full, and Home's header opens it instead.
    static let calculatorTab = 6
    /// Customers gave its place in the iPhone's bar to the library (Turki, Dec
    /// 24 2026; frames 611:2, A): a button at the top of Today opens it, and
    /// everything that asked for its tab gets it over Today (`keepSelectionShown`).
    static let clientsTab = 4
    static let libraryTab = 7
    @Binding var selectedTab: Int
    let tabs: [KhaytTabItem]
    @EnvironmentObject private var health: ConnectionHealth
    @EnvironmentObject private var ordersNav: OrdersNavigationState
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var settings: ConnectionSettings
    /// A job a tapped alert asked for, shown over whichever tab is open.
    @State private var alertOrder: QueueOrder?
    @State private var alertIntake = false
    @State private var showClients = false

    var body: some View {
        // The system's TabView, not a bar of our own: on iPhone Duo only
        // TabView (and UITabBarController) move to the trailing edge of the
        // outer display and can become a sidebar on the inner one — Apple's
        // iPhone Duo Q&A, "custom bars won't auto-adapt". `sidebarAdaptable`
        // is a bottom bar on iPhone and a sidebar where there is room.
        TabView(selection: $selectedTab) {
            // Five in the bar — an iPhone tab bar holds five, and a sixth put
            // the last two behind "More". `.sidebarOnly` alone does
            // not prevent that on iPhone (measured), so in compact width the
            // Settings tab is not there at all and Home's gear opens it; in
            // regular width (iPad, iPhone Duo's inner display) it is a
            // sidebar-only tab.
            ForEach(shownTabs) { item in
                Tab(item.title, systemImage: item.icon, value: item.id) {
                    page(item.id)
                }
                .tabPlacement(item.id == Self.settingsTab ? .sidebarOnly : .automatic)
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .tint(KhaytDesign.accent)
        .onAppear { health.startPolling(); keepSelectionShown() }
        .onDisappear { health.stopPolling() }
        .onChange(of: ordersNav.lowStockRequest) { _, _ in
            selectedTab = 2
        }
        .onChange(of: ordersNav.ordersTabRequest) { _, _ in
            selectedTab = 1
        }
        .onChange(of: ordersNav.machinesTabRequest) { _, _ in
            selectedTab = 3
        }
        .onChange(of: ordersNav.clientsRequest) { _, _ in openClients() }
        // A tapped alert: its job, or the requests waiting. Checked on appear
        // too — an alert that launched the app asked before this view existed.
        .onChange(of: ordersNav.orderToOpen) { _, _ in openAskedOrder() }
        .onChange(of: ordersNav.intakeAsked) { _, _ in openAskedIntake() }
        .task {
            openAskedOrder()
            openAskedIntake()
            // The late list or the low shelf, asked for before this view was here.
            if UserDefaults.standard.string(forKey: "khayt.orders.filter") == "orders_overdue" { selectedTab = 1 }
            if ordersNav.pendingLowStock { selectedTab = 2 }
        }
        .sheet(item: $alertOrder) { order in
            NavigationStack {
                OrderDetailPage(order: order, facts: nil) {}
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(L10n.tr("common.close")) { alertOrder = nil }
                        }
                    }
            }
        }
        .sheet(isPresented: $alertIntake) { IntakeView() }
        .sheet(isPresented: $showClients) { ClientsView(showsClose: true) }
        .sheet(isPresented: $health.pairingAgain) { PairAgainSheet() }
        .sheet(isPresented: $health.pairingByNumber) {
            PairingView(onDone: { health.pairingByNumber = false })
        }
        // After every sheet, so a job opened from an alert or a link hides the
        // customer too (a modifier reaches only what is inside it).
        .environment(\.hidesClients, settings.isFloorPhone)
        // Folding iPhone Duo with Settings open takes that tab away, and so
        // does asking for it in compact width: Home, rather than a blank page.
        .onChange(of: widthClass) { _, _ in keepSelectionShown() }
        .onChange(of: selectedTab) { _, _ in keepSelectionShown() }
        .onChange(of: settings.effectiveRole) { _, _ in keepSelectionShown() }
    }

    private func openAskedIntake() {
        guard ordersNav.intakeAsked else { return }
        ordersNav.intakeAsked = false
        // Customer requests are clients: not a floor phone's.
        guard !settings.isFloorPhone else { return }
        alertIntake = true
    }

    private func openAskedOrder() {
        guard let id = ordersNav.orderToOpen else { return }
        ordersNav.orderToOpen = nil
        Task { alertOrder = await api.findOrder(id: id) }
    }

    private func keepSelectionShown() {
        guard !shownTabs.contains(where: { $0.id == selectedTab }) else { return }
        let asked = selectedTab
        selectedTab = 0
        // A link, an alert or Siri asked for Customers where it is no tab.
        if asked == Self.clientsTab { openClients() }
    }

    /// Customers: its tab where there is one, over Today on an iPhone; never
    /// on a floor phone.
    private func openClients() {
        guard !settings.isFloorPhone else { return }
        if shownTabs.contains(where: { $0.id == Self.clientsTab }) { selectedTab = Self.clientsTab } else { showClients = true }
    }

    @Environment(\.horizontalSizeClass) private var widthClass

    /// A floor phone (operator or viewer, D-P6 a) has Today, Jobs, Printers
    /// and Stock (frames 255:2–255:55): no Clients, no Calculator and no
    /// Library, which are prices and customers. Settings stays, to unpair.
    private var shownTabs: [KhaytTabItem] {
        let all = Self.shown(tabs, regularWidth: widthClass == .regular)
        return settings.isFloorPhone ? all.filter { ![Self.clientsTab, Self.calculatorTab, Self.libraryTab].contains($0.id) } : all
    }

    static func shown(_ tabs: [KhaytTabItem], regularWidth: Bool) -> [KhaytTabItem] {
        regularWidth ? tabs : tabs.filter { ![settingsTab, calculatorTab, clientsTab].contains($0.id) }
    }

    /// One tab's page: the screen background, the connection banner, the screen.
    /// Per tab rather than around the TabView, so the banner sits over the
    /// content column when the tabs are a sidebar.
    private func page(_ id: Int) -> some View {
        ZStack {
            KhaytScreenBackground()
            // In regular width the tabs float over the top of the page
            // (iPad, iPhone Duo unfolded) and covered the banner, so there
            // it sits at the foot of the page instead.
            VStack(spacing: 0) {
                if widthClass != .regular { ConnectionBanner() }
                tabContent(id)
                if widthClass == .regular { ConnectionBanner() }
            }
        }
    }

    @ViewBuilder
    private func tabContent(_ id: Int) -> some View {
        switch id {
        case 0: if settings.isFloorPhone { FloorTodayView() } else { DashboardView() }
        case 1: OrdersView()
        case 2: InventoryView()
        case 3: MachinesView()
        case Self.clientsTab: ClientsView()
        case Self.libraryTab: LibraryView(asTab: true)
        case 5: SettingsView()
        case Self.calculatorTab: CalculatorScreen()
        default: DashboardView()
        }
    }
}
