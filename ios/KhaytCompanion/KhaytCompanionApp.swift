import ActivityKit
import Combine
import SwiftUI

/// For the one thing SwiftUI has no hook for: the APNs device token.
final class PushTokenDelegate: NSObject, UIApplicationDelegate {
    static var api: KhaytAPIClient?

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        application.registerForRemoteNotifications()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { @MainActor in await Self.api?.didReceivePushToken(deviceToken) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        // No push on this build — the simulator, or a build signed without
        // the `aps-environment` entitlement. Alerts still come from the live
        // readings and the stream while the app is open. Logged, and a
        // signed-in phone says so quietly in Settings.
        Task { @MainActor in Self.api?.pushTokenFailed(error) }
    }
}

@main
struct KhaytCompanionApp: App {
    @UIApplicationDelegateAdaptor(PushTokenDelegate.self) private var pushDelegate
    @StateObject private var settings: ConnectionSettings
    /// The lock when Khayt opens, and "Hide job names on the lock screen".
    @StateObject private var lock = AppLock()
    @StateObject private var lockScreenNames = LockScreenNames()
    @StateObject private var api: KhaytAPIClient
    @StateObject private var health: ConnectionHealth
    @StateObject private var nfc = NFCReader()
    @StateObject private var ordersNav: OrdersNavigationState
    @StateObject private var live: LivePrinters
    @StateObject private var channel: LiveChannel
    @Environment(\.scenePhase) private var scenePhase
    /// Held for the life of the app: it is the notification centre's delegate,
    /// which must be in place before a tapped alert launches the app.
    private let alerts: PrintAlertCenter
    /// Held for the life of the app, like `alerts`: it follows the readings.
    private let activities: PrintActivities
    /// The anonymous daily install count.
    private let activeCount: ActiveCountSender

    init() {
        // First, before anything touches the cookie store: a phone signed out of everything keeps no
        // shop cookie on disk, whatever moment a past run was killed at (Dev Hub, Dec 10).
        ShopTraces.forgetLeftCookies(signedOut: ShopTraces.signedOutOfEverything)
        // Next, before anything touches the shared HTTP cache or `URLSession.shared` (the guard above
        // reads cookie files only): memory only, the store an older build kept on disk deleted
        // unopened (Dec 15).
        ShopTraces.keepHTTPCacheInMemory()
        // A Sign out that could not delete everything: tried again first.
        ShopTraces.retryOwedRemovals()
        let s = ConnectionSettings()
        let apiClient = KhaytAPIClient(settings: s)
        // Before anything can call out: the shop's internet switch, from the
        // book on disk (P8).
        PhoneOutbound.start(book: apiClient.book, countInstall: s.countInstall,
                            paired: { ConnectionSettings.storedIsPaired },
                            // H1: an operator or viewer phone keeps no book, so
                            // until its Mac's signed status says, it holds
                            // everything but `lan` (`.unread`), never "online".
                            // Both read storage, safe from any thread (#2717).
                            floor: { ConnectionSettings.storedIsFloorPhone })
        let healthMonitor = ConnectionHealth(api: apiClient, settings: s)
        _settings = StateObject(wrappedValue: s)
        _api = StateObject(wrappedValue: apiClient)
        _health = StateObject(wrappedValue: healthMonitor)
        let printers = LivePrinters { try await apiClient.fetchLivePrinters() }
        _live = StateObject(wrappedValue: printers)
        let channel = LiveChannel(api: apiClient, printers: printers)
        _channel = StateObject(wrappedValue: channel)
        let center = PrintAlertCenter(api: apiClient, settings: s, printers: printers)
        let nav = OrdersNavigationState()
        _ordersNav = StateObject(wrappedValue: nav)
        center.navigation = nav
        PrintActivityActions.handler = { machineId, move in
            await center.perform(move: move, machineId: machineId)
        }
        JobSearch.open = { id in nav.openOrder(id: id) }
        JobSearch.floorPhone = { ConnectionSettings.storedIsFloorPhone }
        Task { await JobSearch.reindexIfUpdated() }
        alerts = center
        let printActivities = PrintActivities(printers: printers, settings: s, api: apiClient)
        activities = printActivities
        LockScreenNames.changed = { Task { await printActivities.redraw() } }
        activeCount = ActiveCountSender(settings: s)
        channel.onEvent = { kind, at, ciphertext, session, ref in
            if kind == "cmd-result" {
                await PrinterReplies.shared.receive(ciphertext, dek: session.dek)
                return
            }
            await center.receive(kind: kind, ciphertext: ciphertext, dek: session.dek, at: at, ref: ref)
        }
        PushTokenDelegate.api = apiClient
        ShopBadge.shared.start(api: apiClient)
        OutboxDelivery.shared.start(api: apiClient)
        KhaytType.applyNavigationBarAppearance()
        #if DEBUG
        Self.openForScreenshots(apiClient, settings: s)
        #endif
    }

    #if DEBUG
    /// `-KhaytOpen <what>` on the launch line: one screen opened once, so the
    /// detail pages and sheets can be photographed too. Home takes `quote`,
    /// `waste`, `expense`, `addspool`, `intake`, `settings`, `new`, `order:<id>` and
    /// `library` (or `library:<model id>`, opened on that model), and
    /// `order:<id>` opens a finished job too, from the recent jobs;
    /// Inventory takes `spool:<id>`, `shopping` and `receive:<order id>`; Orders takes `neworder`
    /// and `pick:<id>`; Machines takes `care:<machine id>` and `parts`.
    enum ScreenshotOpen {
        private static var used = false
        /// The request, if it starts with `prefix` and nobody has taken it yet.
        @MainActor static func take(_ prefix: String) -> String? {
            guard !used, let v = UserDefaults.standard.string(forKey: "KhaytOpen"), v.hasPrefix(prefix) else { return nil }
            used = true
            return String(v.dropFirst(prefix.count))
        }
    }

    /// `-KhaytSampleShop YES -KhaytTab orders` on the launch line: the sample
    /// shop, opened on that tab, so every screen can be photographed from the
    /// command line (`simctl launch`) without a tap. Debug builds only.
    /// `-KhaytReadOnly YES` (with the sample shop) shows a viewer's read-only
    /// sign-in, and `-KhaytPairAgain YES` the "Pair this phone again" strip.
    private static func seedWaitingEdits(_ book: CompanionBook) {
        guard case .array(let rows)? = try? book.read()["printLog"] else { return }
        let ids: [String] = rows.compactMap {
            guard case .object(let o) = $0, case .string(let id)? = o["id"], o["status"] != .string("quote") else { return nil }
            return id
        }
        guard ids.count >= 3 else { return }
        try? book.updateRecord(BookEdit(.logWaste), collection: "printLog", id: ids[2]) { $0["wasteG"] = .number(42) }
        try? book.updateRecord(BookEdit(.payment, ids[1]), collection: "printLog", id: ids[1]) { $0["paidAmount"] = .number(120) }
        try? book.updateRecord(BookEdit(.moveJob, ids[0]), collection: "printLog", id: ids[0]) { $0["status"] = .string("qc") }
        try? book.updateRecord(BookEdit(.editJob, ids[0]), collection: "printLog", id: ids[0]) { $0["dueDate"] = .string("2026-12-31") }
        try? book.updateRecord(BookEdit(.moveJob, ids[1]), collection: "printLog", id: ids[1]) { $0["status"] = .string("post") }
    }

    private static func openForScreenshots(_ api: KhaytAPIClient, settings: ConnectionSettings) {
        let defaults = UserDefaults.standard
        if defaults.bool(forKey: "KhaytSampleShop") { try? api.openSampleShop() }
        // `-KhaytSendShot idle|busy|bed|away` (with the sample shop): Send to printer
        // answered by a stub (frame 563:3); `-KhaytOpen order:<id>` then
        // `-KhaytSendStep open|start|ask|askbed|sent|printing|refused`.
        if let scene = defaults.string(forKey: "KhaytSendShot") {
            KhaytAPIClient.debugSendRoad = SampleSendRoad(scene: scene)
            KhaytAPIClient.debugSendPrinters = SampleSendRoad.printers
        }
        // `-KhaytGrants cancel-job,decline-quote,mark-delivered` (with the
        // sample shop): a manager's phone without the book, the Mac listing
        // these in `can` (J11 B2 screenshots).
        if let grants = defaults.string(forKey: "KhaytGrants") {
            KhaytAPIClient.debugGrants = Set(grants.split(separator: ",").map { String($0) }.filter { !$0.isEmpty })
        }
        KhaytAPIClient.debugDuplicateShot = defaults.string(forKey: "KhaytDuplicateShot")
        if let mode = defaults.string(forKey: "KhaytQcFailShot") {
            KhaytAPIClient.debugQcFailShot = mode
            api.seedQcFailShot(mode)
        }
        // Both take the sample shop off (its own banner would cover theirs)
        // and give it an address, so the phone still has a shop to show.
        if defaults.bool(forKey: "KhaytReadOnly") {
            KhaytAPIClient.debugReadOnly = true
            settings.isSampleShop = false
            settings.host = "192.168.1.42"
        }
        if defaults.bool(forKey: "KhaytPairAgain") {
            settings.isSampleShop = false
            settings.host = "192.168.1.42"
            settings.needsPairAgain = true
        }
        // `-KhaytImportShot waiting|decided|other` (with the sample shop): the
        // item-12 strips, edits with the owner (frames 339:3, 339:21, 339:40).
        if let shot = defaults.string(forKey: "KhaytImportShot") {
            settings.isSampleShop = false
            settings.host = "192.168.1.42"
            KhaytAPIClient.debugImportShot = true
            switch shot {
            case "decided":
                api.ownerDecided = L10n.format("import.decided.some", 3, 1, "Sara’s lamp shade")
            case "other": api.heldForAnotherMac = 4
            default: api.heldForOwnerCount = 4
            }
        }
        // `-KhaytPinOffer YES` (with the sample shop): a phone still on the
        // PIN, its Mac pairing by number now: the offer strip (item 48 B).
        if defaults.bool(forKey: "KhaytPinOffer") {
            settings.isSampleShop = false
            settings.host = "192.168.1.42"
            settings.pin = "00000000"   // a made-up PIN: the strip is for phones still on one
            settings.device = nil
            settings.markPairsByNumberOnly()
            settings.offerPairingByNumberOnce()
            // `-KhaytPinGrace before|after` too (item 67): the Mac's date three
            // days ahead (the strip says by when), or passed (refused until paired).
            switch defaults.string(forKey: "KhaytPinGrace") {
            case "before": settings.learnPairBy(Date().addingTimeInterval(3 * 86_400))
            case "after":
                settings.learnPairBy(Date().addingTimeInterval(-86_400))
                ConnectionHealth.debugHeld = .pairByNumber
            default: break
            }
        }
        // `-KhaytAwayShot N` (with the sample shop): the phone working from
        // its book, the Mac out of reach, N changes waiting (help: iphone-away).
        let away = defaults.integer(forKey: "KhaytAwayShot")
        if away > 0 {
            settings.isSampleShop = false
            settings.host = "192.0.2.1"
            KhaytAPIClient.debugPendingShot = away
            Task { await api.refreshPendingCount() }
        }
        // `-KhaytNotSavedShot YES` (with the sample shop): a payment and a
        // refund the computer's copy took the place of (`MoneyNotKept`).
        if defaults.bool(forKey: "KhaytNotSavedShot") {
            settings.isSampleShop = false
            settings.host = "192.168.1.42"
            api.seedMoneyNotKeptShot()
        }
        // `-KhaytWaitingShot YES` (with the sample shop and `-KhaytAwayShot`):
        // real edits waiting to send, journalled, for the Sync sheet's list (B2,
        // frame 491:3): two on one job (the older waits for the newer), a
        // payment (money, no Undo), a waste entry.
        if defaults.bool(forKey: "KhaytWaitingShot"), let book = api.book { seedWaitingEdits(book) }
        // `-KhaytRole operator|viewer` (with the sample shop): the floor
        // screens of a phone paired by number with that role (frames 255:*).
        if let role = defaults.string(forKey: "KhaytRole"), DeviceRole.ladder.contains(role) {
            settings.pairedByCode = true
            settings.deviceRole = role
        }
        if let tab = defaults.string(forKey: "KhaytTab") {
            defaults.set(tab, forKey: "khayt.pending.tab")
        }
        if let phase = defaults.string(forKey: "KhaytLiveDemo") { startDemoActivity(phase) }
    }

    /// `-KhaytLiveDemo printing|paused|finished|failed`: one sample print on
    /// the Lock Screen and in the Dynamic Island, so the Live Activity can be
    /// photographed in the simulator without a printer. Debug builds only.
    /// `-KhaytLiveDemoMinutes N` sets the time left (72 by default).
    private static func startDemoActivity(_ phase: String) {
        let now = Date()
        let minutes = max(UserDefaults.standard.integer(forKey: "KhaytLiveDemoMinutes"), 0)
        let state = PrintActivityAttributes.ContentState(
            phase: PrintActivityAttributes.ContentState.Phase(rawValue: phase) ?? .printing,
            job: "Dragon_0.2mm_PLA_3h12m.gcode", progress: 62,
            startedAt: now.addingTimeInterval(-2 * 3600), endsAt: now.addingTimeInterval(Double(minutes > 0 ? minutes : 72) * 60))
        Task { @MainActor in
            for a in Activity<PrintActivityAttributes>.activities { await a.end(nil, dismissalPolicy: .immediate) }
            _ = try? Activity.request(attributes: PrintActivityAttributes(machineId: "demo", machineName: "Snapmaker U1"),
                                      content: ActivityContent(state: state, staleDate: nil))
        }
    }
    #endif

    var body: some Scene {
        WindowGroup {
            ContentView()
                // The lock: its own window above sheets and alerts
                // (`AppLockCurtain`), locked or on its way to the app
                // switcher with the lock on.
                .modifier(AppLockGate(
                    enabled: AppLockRule.enabled(
                        choice: lock.choice,
                        hasShop: ContentView.hasAShop(settings: settings, signedInToCloud: api.cloud != nil),
                        sampleShop: settings.isSampleShop, holdsBook: settings.mayHoldBook),
                    shopName: settings.shopLabel))
                .environmentObject(lock)
                .environmentObject(lockScreenNames)
                .environmentObject(settings)
                .environmentObject(api)
                .environmentObject(health)
                .environmentObject(nfc)
                .environmentObject(ordersNav)
                .environmentObject(live)
                .companionLocale(settings)
                .tint(KhaytDesign.accent)
                // The design's face for everything that does not choose its own.
                .font(.khayt(17, relativeTo: .body))
                // Asked once a real shop is open — paired, or signed in from
                // the cloud — not on a first launch before anything is set
                // up, and not for the sample shop, which sends no alerts.
                .task(id: settings.isPaired && !settings.isSampleShop) {
                    guard settings.isPaired, !settings.isSampleShop else { return }
                    await CompanionNotifications.shared.requestAuthorizationIfNeeded()
                }
                // Nothing is polled for a screen nobody can see.
                .onChange(of: scenePhase) { _, phase in
                    // Jobs turn late at midnight with the app closed.
                    if phase == .background {
                        ShopBadge.scheduleRefresh()
                        // Edits waiting go now, and later without the app.
                        OutboxDelivery.shared.enteredBackground()
                    }
                    live.setActive(phase == .active)
                    channel.setActive(phase == .active)
                    // A token registration is fire-and-forget: one lost to a
                    // dropped connection left the Mac's pushes reaching nobody
                    // for the rest of the print. Each opening hands them over again.
                    if phase == .active {
                        // A book made or deleted while away (the share
                        // extension, a background round) shows on return.
                        api.refreshHoldsBook()
                        Task { await activities.push.sendAll() }
                        Task { await activeCount.tick() }
                        // The APNs token too, unless the cloud took it in the
                        // last few minutes; and whether alerts are still allowed.
                        Task {
                            await ShopBadge.shared.recompute()
                            await api.refreshPushRegistration()
                            await CompanionNotifications.shared.refreshAuthorization()
                        }
                    }
                }
                // Signing in or out of the cloud opens or closes the stream.
                .onChange(of: api.cloud) { _, _ in channel.setActive(scenePhase == .active) }
                // Alerts turned on or off in iOS Settings: tell the cloud at once.
                .onReceive(CompanionNotifications.shared.$isAuthorized.removeDuplicates().dropFirst()) { _ in
                    Task { await api.refreshPushRegistration(force: true) }
                }
                // A Notifications switch changed: the cloud is told at once.
                .onReceive(NotificationCenter.default.publisher(for: .khaytNotifySwitchesChanged)) { _ in
                    Task { await api.refreshPushRegistration(force: true) }
                }
                .task { channel.setActive(true) }
                .task { await activeCount.tick() }
        }
        // The badge's midnight refresh: Home's count from the book, no network.
        .backgroundTask(.appRefresh(ShopBadge.refreshTask)) {
            await ShopBadge.shared.backgroundRefresh()
        }
        // Edits made here that are still waiting: sent without the app open.
        .backgroundTask(.appRefresh(OutboxDelivery.refreshTask)) {
            await OutboxDelivery.shared.backgroundRefresh()
        }
    }
}
