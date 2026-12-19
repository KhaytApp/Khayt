import Foundation
import UIKit

enum ConnectionHealthState: String, Sendable {
    case unknown
    case connected
    case unreachable
    case unauthorized
    /// The Mac wants a longer owner PIN before it opens anything.
    case pinTooShort
    /// Item 67: past its grace date, the Mac wants this phone paired by number.
    case pairByNumber

    var label: String {
        switch self {
        case .unknown: return L10n.tr("connection.checking")
        case .connected: return L10n.tr("connection.connected")
        case .unreachable: return L10n.tr("connection.unreachable")
        case .unauthorized: return L10n.tr("connection.unauthorized")
        case .pinTooShort: return L10n.tr("connection.pin_too_short")
        case .pairByNumber: return L10n.tr("pair.by_number.title")
        }
    }

    var systemImage: String {
        switch self {
        case .unknown: return "wifi.exclamationmark"
        case .connected: return "wifi"
        case .unreachable: return "wifi.slash"
        case .unauthorized, .pinTooShort, .pairByNumber: return "lock.slash"
        }
    }
}

struct MacAddress: Equatable, Sendable {
    let host: String
    let port: Int
}

@MainActor
final class ConnectionHealth: ObservableObject {
    @Published private(set) var state: ConnectionHealthState = .unknown
    @Published private(set) var lastChecked: Date?

    #if DEBUG
    /// Screenshots: a state no Mac is there to answer with, held through the
    /// checks that would find no Mac at the made-up address.
    static var debugHeld: ConnectionHealthState?
    #endif
    @Published private(set) var lastStatus: ShopStatus?
    /// Whether the Mac ITSELF answered the last check. Not the same as `state`:
    /// with a book on the phone, the screens read the book and `state` reads
    /// connected whether the Mac is there or not. The strip needs the truth.
    @Published private(set) var macInReach = false
    /// "Pair by number" from the connection strip (item 48 option B): the
    /// number flow over the paired phone, presented by the tab view, which
    /// stays while the strip goes the moment the phone has its key.
    @Published var pairingByNumber = false
    /// "Pair again" from its strip, presented by the tab view for the same
    /// reason: the strip goes before the number pairing has finished.
    @Published var pairingAgain = false
    /// Where the paired Mac's name answers now, when that is not where the
    /// phone has it — waiting for the person to say it is their Mac.
    @Published private(set) var macMoved: MacAddress?
    /// A new address the person said no to, so the strip does not ask again
    /// every minute.
    private var declined: MacAddress?

    private let api: KhaytAPIClient
    private weak var settings: ConnectionSettings?
    private var task: Task<Void, Never>?

    init(api: KhaytAPIClient, settings: ConnectionSettings? = nil) {
        self.api = api
        self.settings = settings
        _ = signOutWatch
    }

    func bind(settings: ConnectionSettings) {
        self.settings = settings
    }

    func startPolling(intervalSeconds: UInt64 = 30) {
        interval = intervalSeconds
        task?.cancel()
        task = Task {
            while !Task.isCancelled {
                await refresh()
                try? await Task.sleep(nanoseconds: intervalSeconds * 1_000_000_000)
            }
        }
    }

    func stopPolling() {
        task?.cancel()
        task = nil
    }

    private var interval: UInt64 = 30
    /// Signed out: the round under way is dropped, and polling starts again
    /// fresh (for whatever this phone is connected to next).
    private lazy var signOutWatch: NSObjectProtocol = NotificationCenter.default.addObserver(
        forName: .khaytSignedOut, object: nil, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated {
            guard let self, self.task != nil else { return }
            self.startPolling(intervalSeconds: self.interval)
        }
    }

    /// Tagged with the sign-out generation it started in: a round that comes
    /// back after Sign out draws no widget and posts nothing (`ShopGate`).
    func refresh() async {
        await ShopGate.$startedUnder.withValue(ShopGate.generation) { await refreshTagged() }
    }

    private func refreshTagged() async {
        #if DEBUG
        if let held = Self.debugHeld { state = held; lastChecked = Date(); return }
        #endif
        macInReach = await api.macAnswers()
        if !macInReach, await followTheMac() {
            macInReach = await api.macAnswers()
        }
        guard api.canSync else {
            state = .unreachable
            lastStatus = nil
            lastChecked = Date()
            notifyConnectionChange()
            if let settings { CompanionNotifications.shared.saveDisconnectedSnapshot(shopName: settings.shopLabel, keepMoney: settings.isPaired) }
            return
        }
        do {
            let status = try await api.fetchStatus()
            lastStatus = status
            do {
                let queue = try await api.fetchQueue()
                // "Connected" is the Mac answering or the cloud having synced.
                // A queue read from the stored book alone is the book's age,
                // not a live link, so it must not read as connected.
                let reached = macInReach || Self.cloudSynced(api.lastSync)
                state = reached ? .connected : .unreachable
                if macInReach {
                    await pinMacIdentity(); await enrolThisPhone()
                    // On the shop's Wi-Fi: keep the library's pictures for later.
                    Task { await api.keepAllLibraryPictures() }
                }
                await refreshWidgetsAndAlerts(status: status, queue: queue, connected: reached)
            } catch let err as KhaytAPIError {
                lastStatus = nil
                if case .pinTooShort = err {
                    state = .pinTooShort
                } else if case .pairByNumberRequired = err {
                    // A phone on the PIN only (review, low): a signed phone
                    // is never told so by an unsigned 401.
                    state = settings?.device == nil ? .pairByNumber : .unreachable
                } else if case .unauthorized = err {
                    state = .unauthorized
                } else {
                    state = .unreachable
                    if let settings { CompanionNotifications.shared.saveDisconnectedSnapshot(shopName: settings.shopLabel) }
                }
            }
            lastChecked = Date()
            notifyConnectionChange()
        } catch let err as KhaytAPIError {
            lastStatus = nil
            if case .unauthorized = err { state = .unauthorized }
            else if case .pinTooShort = err { state = .pinTooShort }
            else if case .pairByNumberRequired = err { state = settings?.device == nil ? .pairByNumber : .unreachable }
            else { state = .unreachable }
            lastChecked = Date()
            notifyConnectionChange()
            if let settings { CompanionNotifications.shared.saveDisconnectedSnapshot(shopName: settings.shopLabel) }
        } catch {
            lastStatus = nil
            state = .unreachable
            lastChecked = Date()
            notifyConnectionChange()
            if let settings { CompanionNotifications.shared.saveDisconnectedSnapshot(shopName: settings.shopLabel) }
        }
    }

    /// How recent a cloud sync still counts as "the cloud answered".
    nonisolated static let cloudFreshness: TimeInterval = 600

    /// The cloud synced a moment ago (the Mac's own syncs are `macInReach`).
    static func cloudSynced(_ mark: KhaytAPIClient.SyncMark?, now: Date = Date()) -> Bool {
        guard let mark, mark.route == .cloud else { return false }
        return now.timeIntervalSince(mark.at) < cloudFreshness
    }

    private func notifyConnectionChange() {
        guard let settings else { return }
        CompanionNotifications.shared.handleHealthUpdate(state: state, status: lastStatus, settings: settings)
    }

    /// The Mac did not answer at its stored address. If it is on this network
    /// under the name it was paired with, somewhere else, offer to move there.
    ///
    /// ── ASKED, NOT DONE ──────────────────────────────────────────────────
    ///
    /// A Bonjour name is only a claim: while the Mac sleeps, any device on the
    /// network can advertise the same name, and every request after a move
    /// carries the PIN — which then opens the shop's book on the real Mac. So
    /// the phone moves by itself only when the new address proves it holds the
    /// Mac's pinned key (`MacIdentity`), which costs no PIN. Otherwise it stops
    /// at "your Mac answered at a new address" and moves when the person says so.
    ///
    /// At most once a minute: a Mac that is simply switched off answers no
    /// lookup either, and browsing every thirty seconds for a machine that is
    /// not there would be a phone doing work to be told nothing.
    private var lastLookup: Date?

    private func followTheMac(now: Date = Date()) async -> Bool {
        guard let settings, settings.isPaired, let name = settings.bonjourName else { return false }
        if let last = lastLookup, now.timeIntervalSince(last) < 60 { return false }
        lastLookup = now
        guard let found = await MacFinder.find(named: name) else { return false }
        guard found.host != settings.host || found.port != settings.port else { return false }
        let key = settings.macIdentityKey
        if !key.isEmpty, await api.proves(host: found.host, port: found.port, key: key) {
            settings.host = found.host
            settings.port = found.port
            if settings.serviceName.isEmpty { settings.serviceName = name }
            macMoved = nil
            return true
        }
        offerMove(to: MacAddress(host: found.host, port: found.port))
        return false
    }

    /// When the phone last asked the Mac for its key and got none — a desktop
    /// without the route asks again hourly, not every half-minute.
    private var lastIdentityTry: Date?

    /// Pin the Mac's key while the phone is talking to it, with the PIN, at the
    /// address it already trusts. Once pinned it is kept until the PIN changes,
    /// the phone unpairs, or the person moves it by hand.
    private func pinMacIdentity(now: Date = Date()) async {
        guard let settings, settings.isPaired, !settings.isSampleShop, settings.macIdentityKey.isEmpty else { return }
        if let last = lastIdentityTry, now.timeIntervalSince(last) < 3600 { return }
        lastIdentityTry = now
        if let key = await api.fetchIdentityKey() { settings.macIdentityKey = key }
    }

    /// Once the key is pinned: enrol, so the PIN stops crossing the Wi-Fi
    /// (`DeviceKey`). The client paces retries.
    private func enrolThisPhone() async {
        guard api.wantsEnrolment() else { return }
        await api.enrolDevice(name: settings?.nameToSend ?? ConnectionSettings.defaultPhoneName, background: true)
    }

    /// Ask about `address`, unless the person already said no to it.
    func offerMove(to address: MacAddress) {
        if address != declined { macMoved = address }
    }

    /// The person says the new address is their Mac: move there, and ask
    /// them for the PIN — it is never sent there by itself.
    func acceptMove() async {
        guard let settings, let address = macMoved else { return }
        settings.host = address.host
        settings.port = address.port
        if settings.serviceName.isEmpty, let name = settings.bonjourName { settings.serviceName = name }
        // The person vouched for this address, not for its key: pin again
        // from here rather than keep a key it could not prove. Except in a
        // pairing by number, or on a phone with a device key: the key is kept,
        // so only the same Mac can pair again there (review of #3104, B), and
        // with it the device key and its role (#3149). The phone carries on
        // once the new address proves that key; until then nothing signed
        // goes there (`moveUnproven`).
        // The pinned key is kept whatever the phone holds (#3149 Fable, 3):
        // a phone still on the PIN offers it only where that key is proved.
        let kept = settings.macIdentityKey
        let keptDevice = settings.device
        let keptRole = settings.deviceRole
        settings.macIdentityKey = ""
        // And no stored PIN goes there on trust: the address could not prove
        // it is the Mac, so the person types the PIN ("Pair again") or nothing
        // is sent. A phone that enrolled keeps no PIN anyway.
        settings.pin = ""
        // After the PIN: letting a PIN go lets the pinned key go too (its didSet).
        if !kept.isEmpty { settings.macIdentityKey = kept }
        if !kept.isEmpty, let keptDevice, keptDevice.identityKey == kept {
            settings.device = keptDevice
            settings.deviceRole = keptRole
            // Nothing signed goes to the new address until it proves the key.
            settings.moveUnproven = true
        }
        settings.needsPairAgain = true
        lastIdentityTry = nil
        macMoved = nil
        declined = nil
        await refresh()
    }

    /// The person does not recognise it: stay put, and do not ask about that
    /// address again.
    func declineMove() {
        declined = macMoved
        macMoved = nil
    }

    private func refreshWidgetsAndAlerts(status: ShopStatus, queue: [QueueOrder], connected: Bool) async {
        guard let settings else { return }
        var lowStock = 0
        if settings.notifyLowStock {
            lowStock = (try? await api.fetchInventory())?.filter(\.isLowStock).count ?? 0
        }
        // Keep the home-screen widget's live print progress fresh on each poll.
        let livePrints = ((try? await api.fetchMachinesLive()) ?? [])
            .filter { $0.isPrinting }
            .map { WidgetPrint(id: $0.id, name: $0.displayName, progress: $0.progress ?? 0, eta: $0.etaText,
                              endsAt: $0.finishesAt()) }
        // Not connected: the book's age, else the remembered answer's (a phone
        // with no book), never "now" for something the Mac said hours ago.
        let asOf = connected ? Date() : (api.bookAsOf ?? api.servingCachedSince ?? Date())
        CompanionNotifications.shared.handleDashboardSnapshot(
            status: status,
            queue: queue,
            lowStockCount: lowStock,
            settings: settings,
            livePrints: livePrints,
            connected: connected,
            asOf: asOf,
            money: await widgetMoney(settings: settings, asOf: asOf)
        )
    }

    /// The Money widget's figures (`WidgetFigures`), worked out at most once a
    /// minute: the health poll runs every half-minute and the figures run the
    /// shop's money rules over the whole book.
    private var lastMoney: (at: Date, shop: String, money: WidgetMoney?)?

    private func widgetMoney(settings: ConnectionSettings, asOf: Date, now: Date = Date()) async -> WidgetMoney? {
        let shop = settings.isSampleShop ? "" : settings.shopLabel
        if let last = lastMoney, last.shop == shop, now.timeIntervalSince(last.at) < 60 { return last.money }
        let money = await WidgetFigures.money(api: api, settings: settings, asOf: asOf)
        lastMoney = (now, shop, money)
        return money
    }
}
