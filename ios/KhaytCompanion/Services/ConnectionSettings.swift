import Foundation
import Security

/// Validates desktop LAN host strings before building HTTP URLs (blocks userinfo / path injection).
enum LANHostValidator {
    private static let maxHostLength = 253

    /// Parses host field; if user pasted `192.168.1.5:3219`, updates `effectivePort` when valid.
    static func normalizeHost(_ raw: String, effectivePort: inout Int) -> String? {
        var h = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !h.isEmpty, h.count <= maxHostLength else { return nil }

        if h.hasPrefix("http://") { h = String(h.dropFirst(7)) }
        if h.hasPrefix("https://") { h = String(h.dropFirst(8)) }
        if let slash = h.firstIndex(of: "/") { h = String(h[..<slash]) }
        if let q = h.firstIndex(of: "?") { h = String(h[..<q]) }
        if let hash = h.firstIndex(of: "#") { h = String(h[..<hash]) }

        if h.contains("@") || h.contains("\\") || h.contains(" ") || h.contains("\t") { return nil }

        // Allow `192.168.1.42:3219` or `hostname.local:3219` in the host field.
        if !h.hasPrefix("["), let colon = h.lastIndex(of: ":") {
            let portPart = h[h.index(after: colon)...]
            if let parsed = Int(portPart), (1024...65535).contains(parsed) {
                effectivePort = parsed
                h = String(h[..<colon])
            }
        }

        // An IPv6 literal, bracketed — and possibly SCOPED. A Mac found by
        // Bonjour often resolves to a link-local address, which only means
        // something with the interface it was found on: `fe80::1%en0`, written
        // in a URL as `[fe80::1%25en0]`. The zone used to be refused here, so
        // the address the phone had just found was "not configured" and
        // pairing could not continue. It comes back BRACKETED, zone encoded,
        // for `baseURL` to set as an already-encoded host.
        if h.hasPrefix("[") {
            guard h.hasSuffix("]"), h.count > 2 else { return nil }
            let inner = String(h.dropFirst().dropLast())
            return scopedIPv6(inner).map { "[\($0)]" }
        }

        // An IPv4 address with an interface on it — `192.168.68.75%en0`, which
        // is what the resolver used to hand back and a phone may have saved —
        // is the same address without one.
        if let percent = h.firstIndex(of: "%"), isValidIPv4(String(h[..<percent])) {
            h = String(h[..<percent])
        }

        // `Turkis-MacBook-Air.local.` — a resolver's fully-qualified name ends
        // in a dot, and it names the same host without one.
        if h.hasSuffix("."), !h.hasSuffix("..") { h.removeLast() }

        guard isValidIPv4(h) || isValidHostname(h) else { return nil }
        return h
    }

    /// `fe80::1`, `fe80::1%25en0` or `fe80::1%en0` → the literal with its zone
    /// percent-encoded, or nil. A zone is an interface name: letters and digits.
    private static func scopedIPv6(_ inner: String) -> String? {
        var address = inner
        var zone: String?
        if let range = inner.range(of: "%25") ?? inner.range(of: "%") {
            address = String(inner[..<range.lowerBound])
            zone = String(inner[range.upperBound...])
        }
        guard isValidIPv6Literal(address) else { return nil }
        guard let zone else { return address }
        guard !zone.isEmpty, zone.count <= 16,
              zone.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) && $0.isASCII }) else { return nil }
        return address + "%25" + zone
    }

    private static func isValidIPv4(_ host: String) -> Bool {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return false }
        for part in parts {
            guard let n = Int(part), n >= 0, n <= 255, part.count <= 3 else { return false }
            if part.count > 1 && part.hasPrefix("0") { return false }
        }
        return true
    }

    private static func isValidIPv6Literal(_ host: String) -> Bool {
        guard !host.isEmpty, host.count <= 45 else { return false }
        return host.unicodeScalars.allSatisfy {
            CharacterSet(charactersIn: "0123456789abcdefABCDEF:").contains($0)
        }
    }

    private static func isValidHostname(_ host: String) -> Bool {
        guard !host.isEmpty, host.count <= maxHostLength else { return false }
        if host.hasPrefix(".") || host.hasSuffix(".") || host.contains("..") { return false }
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-")
        return host.unicodeScalars.allSatisfy { allowed.contains($0) }
    }
}

enum InputLimits {
    static let maxTextField = 200
    static let maxMaterial = 120

    static func clamp(_ value: String, max: Int = maxTextField) -> String {
        String(value.prefix(max))
    }
}

/// Here and not beside the draft: `scripts/ios-contract.sh` compiles the
/// models file alone.
extension NewOrderDraft {
    /// The name of a quote whose price is for several pieces: "Lantern × 5",
    /// or just the name for one. A long name is shortened, not the count, to
    /// what `createOrder` sends a computer.
    static func project(_ name: String, pieces: Int) -> String {
        guard pieces > 1 else { return name }
        let count = " × \(pieces)"
        return name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(InputLimits.maxMaterial - count.count) + count
    }

    /// The part's material, else the one that came with the draft.
    var materialText: String {
        let own = (part?.material ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return own.isEmpty ? material.trimmingCharacters(in: .whitespacesAndNewlines) : own
    }

    /// The part as chosen. A project not yet named takes the part's name with the count, as a quote
    /// from the library does, and keeps following both until the owner types a name.
    mutating func setPart(_ new: Part?) {
        let typed = project.trimmingCharacters(in: .whitespacesAndNewlines)
        let follows = typed.isEmpty || part.map { Self.project($0.name, pieces: $0.qty) == typed } ?? false
        part = new
        guard follows, let new else { return }
        let name = new.name.trimmingCharacters(in: .whitespacesAndNewlines)
        project = name.isEmpty ? "" : Self.project(name, pieces: new.qty)
    }

    /// "Drone arm × 4": the part for a computer whose new-job route takes no parts, as the job's
    /// note. Nil when the project already says it.
    var partNote: String? {
        guard let part else { return nil }
        let name = part.name.trimmingCharacters(in: .whitespacesAndNewlines)
        let job = project.trimmingCharacters(in: .whitespacesAndNewlines)
        let said = Self.project(name.isEmpty ? job : name, pieces: part.qty)
        return said == job ? nil : said
    }
}

@MainActor
final class ConnectionSettings: ObservableObject {
    @Published var host: String {
        didSet { UserDefaults.standard.set(host, forKey: Keys.host) }
    }
    @Published var port: Int {
        didSet { UserDefaults.standard.set(port, forKey: Keys.port) }
    }
    @Published var pin: String {
        didSet {
            KeychainHelper.set(pin, for: Keys.pinKeychain)
            // A new PIN may be a new Mac: pin its key again from there. Not
            // when the PIN is let go BECAUSE the phone enrolled — see
            // `dropPinAfterEnrolment`.
            // Never while a move waits on its proof (#3149 Fable, 1): letting
            // the key and device go would clear `moveUnproven` and let the
            // next poll pin an impostor's key and send it this PIN.
            if pin != oldValue, !droppingPin, !moveUnproven { macIdentityKey = ""; device = nil }
            if !pin.isEmpty { signedOutByMac = false; needsPairAgain = false }
        }
    }
    private var droppingPin = false

    /// The phone enrolled, so its requests are signed from now on: the PIN
    /// has nothing left to do here, and a PIN kept on the phone is one a
    /// forged reply could ask for. Gone from the Keychain, the enrolment kept.
    func dropPinAfterEnrolment() {
        droppingPin = true
        defer { droppingPin = false }
        pin = ""
        KeychainHelper.delete(Keys.pinKeychain)
    }

    /// The Mac no longer knows this phone (`device-unknown`), or the person
    /// moved it to an address that could not prove it is their Mac. The
    /// phone never answers that with a PIN by itself: it waits here until the
    /// person types the PIN again ("Pair again").
    @Published var needsPairAgain: Bool {
        didSet { UserDefaults.standard.set(needsPairAgain, forKey: Keys.needsPairAgain) }
    }
    /// The paired Mac's Ed25519 public key, base64 — pinned while the phone
    /// talks to it with the PIN, so a moved Mac can prove itself without the
    /// PIN being sent anywhere new. See `MacIdentity`. Empty until pinned.
    @Published var macIdentityKey: String {
        didSet {
            UserDefaults.standard.set(macIdentityKey, forKey: Keys.macIdentity)
            // A device key is only as good as the identity that signed it.
            if macIdentityKey != oldValue { device = nil }
        }
    }
    /// This phone's enrolment with the Mac (`DeviceKey`): with it, requests
    /// are signed and the PIN stays on the phone. Nil until enrolled, and
    /// whenever the PIN or the pinned identity changes.
    @Published var device: DeviceKey.Credential? {
        didSet {
            guard device != oldValue else { return }
            // A new enrolment (or none) is not the kept one the move waits on.
            if moveUnproven { moveUnproven = false }
            // A role is the Mac's grant to THIS enrolment: gone with it.
            if device == nil, deviceRole != nil { deviceRole = nil }
            if let device, let json = try? JSONEncoder().encode(device) {
                KeychainHelper.set(String(decoding: json, as: UTF8.self), for: Keys.deviceKeychain)
            } else {
                KeychainHelper.delete(Keys.deviceKeychain)
            }
        }
    }
    @Published var isPaired: Bool {
        didSet { UserDefaults.standard.set(isPaired, forKey: Keys.paired) }
    }
    /// The role the Mac gave this phone when it approved the pairing (C9), as
    /// `GET /api/devices/self` reports it. Text, never an enum: a role this
    /// build does not know reads as viewer (`DeviceRole.effective`). A UI
    /// convenience: the Mac checks the role on every request regardless.
    @Published var deviceRole: String? {
        didSet { UserDefaults.standard.set(deviceRole, forKey: Keys.deviceRole) }
    }
    /// Paired by a number approved on the Mac rather than the owner PIN. Such a
    /// phone is never the owner by default: no role reads as viewer.
    @Published var pairedByCode: Bool {
        didSet { UserDefaults.standard.set(pairedByCode, forKey: Keys.pairedByCode) }
    }
    /// The role this phone acts on (`lib/device-roles.js` `roleOf`), for what
    /// only a role may do: the owner's switches and the scopes a screen offers.
    /// A Khayt Cloud member never paired with a Mac acts on their cloud role,
    /// and an unknown role is a viewer (`DeviceRole.acting`).
    var effectiveRole: String {
        let cloud = CloudSession.savedRole()
        return DeviceRole.acting(role: deviceRole, pairedByCode: pairedByCode,
                                 heldByMac: device != nil || !pin.isEmpty,
                                 cloudSignedIn: cloud.signedIn, cloudRole: cloud.role, sampleShop: isSampleShop)
    }
    /// The role that decides whether this phone keeps the book and which
    /// screens it shows: the Mac pairing's (`DeviceRole.effective`), unchanged.
    /// Kept apart from `effectiveRole` on purpose: a cloud member's phone holds
    /// the book the cloud gave it, and a stricter role here would make it
    /// forget that book (floor mode).
    private var bookRole: String { DeviceRole.effective(role: deviceRole, pairedByCode: pairedByCode) }
    /// Whether this phone may keep the shop's book (`book:read`): manager and
    /// owner. Below that it is a floor phone with no local book (D-P6 a).
    var mayHoldBook: Bool { DeviceRole.mayHoldBook(bookRole) }
    /// Whether this phone's role holds `scope` (what to show; the Mac checks).
    func can(_ scope: String) -> Bool { DeviceRole.allows(effectiveRole, scope) }
    /// Operator or viewer: the floor screens (no book, prices or clients).
    var isFloorPhone: Bool { DeviceRole.isFloor(bookRole) }
    /// The Mac signed this phone out (`device-revoked`). The pairing screen
    /// says so, until a PIN is typed again.
    @Published var signedOutByMac: Bool {
        didSet { UserDefaults.standard.set(signedOutByMac, forKey: Keys.signedOutByMac) }
    }
    /// What this phone is called in the Mac's list of paired phones.
    /// `UIDevice.current.name` is only "iPhone" without a restricted
    /// entitlement, so every phone read "iPhone" there; the person names it
    /// at pairing instead. See `nameToSend`.
    @Published var phoneName: String {
        didSet { UserDefaults.standard.set(phoneName, forKey: Keys.phoneName) }
    }

    nonisolated static let defaultPhoneName = "iPhone"

    /// The name sent when the phone enrols: the one typed, or "iPhone".
    var nameToSend: String {
        let typed = phoneName.trimmingCharacters(in: .whitespacesAndNewlines)
        return typed.isEmpty ? Self.defaultPhoneName : String(typed.prefix(60))
    }

    @Published var shopLabel: String {
        didSet { UserDefaults.standard.set(shopLabel, forKey: Keys.shopLabel) }
    }
    /// The Mac's Bonjour name, as pairing found it — kept apart from
    /// `shopLabel`, which the person can rename, because this is what the
    /// phone looks the Mac up by when its address changes. Empty for a Mac
    /// typed in by address, which has no name to look up.
    @Published var serviceName: String {
        didSet { UserDefaults.standard.set(serviceName, forKey: Keys.serviceName) }
    }

    /// The name to look the Mac up by. A phone paired before `serviceName`
    /// existed set `shopLabel` from the Bonjour name, so that is the fallback.
    var bonjourName: String? {
        let own = serviceName.trimmingCharacters(in: .whitespaces)
        if !own.isEmpty { return own }
        let label = shopLabel.trimmingCharacters(in: .whitespaces)
        return label.isEmpty || label == "My Shop" || label == host ? nil : label
    }
    @Published var appLanguage: AppLanguage {
        didSet {
            UserDefaults.standard.set(appLanguage.rawValue, forKey: Keys.language)
            L10n.setLanguage(appLanguage)
        }
    }
    @Published var notifyQueueChanges: Bool {
        didSet { UserDefaults.standard.set(notifyQueueChanges, forKey: Keys.notifyQueue); mirrorNotifySwitches() }
    }
    @Published var notifyConnection: Bool {
        didSet { UserDefaults.standard.set(notifyConnection, forKey: Keys.notifyConnection) }
    }
    @Published var notifyOverdue: Bool {
        didSet { UserDefaults.standard.set(notifyOverdue, forKey: Keys.notifyOverdue); mirrorNotifySwitches() }
    }
    @Published var notifyLowStock: Bool {
        didSet { UserDefaults.standard.set(notifyLowStock, forKey: Keys.notifyLowStock); mirrorNotifySwitches() }
    }
    /// This phone is showing the built-in sample shop (`SampleShop`), not a
    /// real one: nothing is sent anywhere, and the connection strip says so.
    @Published var isSampleShop: Bool {
        didSet { UserDefaults.standard.set(isSampleShop, forKey: Keys.sampleShop) }
    }
    @Published var notifyPrintDone: Bool {
        didSet { UserDefaults.standard.set(notifyPrintDone, forKey: Keys.notifyPrintDone); mirrorNotifySwitches() }
    }
    /// Prints in progress as Live Activities (Lock Screen, Dynamic Island).
    /// The anonymous once-a-day install count (`ActiveCountSender`). On by
    /// default; off sends nothing and keeps the dates it counted on.
    @Published var countInstall: Bool {
        didSet { UserDefaults.standard.set(countInstall, forKey: Keys.countInstall) }
    }
    @Published var liveActivities: Bool {
        didSet { UserDefaults.standard.set(liveActivities, forKey: Keys.liveActivities) }
    }

    enum Keys {
        static let host = "khayt.host"
        static let port = "khayt.port"
        static let shopLabel = "khayt.shopLabel"
        static let serviceName = "khayt.serviceName"
        static let pinKeychain = "khayt.lanPin"
        static let paired = "khayt.paired"
        static let macIdentity = "khayt.macIdentity"
        static let deviceKeychain = "khayt.lanDevice"
        static let language = "khayt.language"
        static let notifyQueue = "khayt.notify.queue"
        static let notifyConnection = "khayt.notify.connection"
        static let notifyOverdue = "khayt.notify.overdue"
        static let notifyLowStock = "khayt.notify.lowstock"
        static let notifyPrintDone = "khayt.notify.printdone"
        static let liveActivities = "khayt.liveActivities"
        static let countInstall = "khayt.countInstall"
        static let sampleShop = "khayt.sampleShop"
        static let signedOutByMac = "khayt.signedOutByMac"
        static let needsPairAgain = "khayt.needsPairAgain"
        static let phoneName = "khayt.phoneName"
        static let deviceRole = "khayt.deviceRole"
        static let pairedByCode = "khayt.pairedByCode"
    }

    init() {
        let defaults = UserDefaults.standard
        host = defaults.string(forKey: Keys.host) ?? ""
        port = defaults.object(forKey: Keys.port) as? Int ?? 3219
        shopLabel = defaults.string(forKey: Keys.shopLabel) ?? "My Shop"
        phoneName = defaults.string(forKey: Keys.phoneName) ?? Self.defaultPhoneName
        serviceName = defaults.string(forKey: Keys.serviceName) ?? ""
        isPaired = defaults.bool(forKey: Keys.paired)
        deviceRole = defaults.string(forKey: Keys.deviceRole)
        pairedByCode = defaults.bool(forKey: Keys.pairedByCode)
        signedOutByMac = defaults.bool(forKey: Keys.signedOutByMac)
        needsPairAgain = defaults.bool(forKey: Keys.needsPairAgain)
        pin = KeychainHelper.get(Keys.pinKeychain) ?? ""
        macIdentityKey = defaults.string(forKey: Keys.macIdentity) ?? ""
        device = KeychainHelper.get(Keys.deviceKeychain).flatMap {
            try? JSONDecoder().decode(DeviceKey.Credential.self, from: Data($0.utf8))
        }
        let langRaw = defaults.string(forKey: Keys.language) ?? AppLanguage.system.rawValue
        appLanguage = AppLanguage(rawValue: langRaw) ?? .system
        notifyQueueChanges = defaults.object(forKey: Keys.notifyQueue) as? Bool ?? true
        notifyConnection = defaults.object(forKey: Keys.notifyConnection) as? Bool ?? true
        notifyOverdue = defaults.object(forKey: Keys.notifyOverdue) as? Bool ?? true
        notifyLowStock = defaults.object(forKey: Keys.notifyLowStock) as? Bool ?? true
        notifyPrintDone = defaults.object(forKey: Keys.notifyPrintDone) as? Bool ?? true
        liveActivities = defaults.object(forKey: Keys.liveActivities) as? Bool ?? true
        countInstall = defaults.object(forKey: Keys.countInstall) as? Bool ?? true
        isSampleShop = defaults.bool(forKey: Keys.sampleShop)
        L10n.setLanguage(appLanguage)
        // didSet does not run in init: the extension and the cloud learn the
        // switches as they are at launch too.
        NotifySwitches.write(notifyOff)
    }

    /// Human-readable endpoint for errors (e.g. `http://192.168.1.42:3219`).
    var displayURL: String {
        guard let base = baseURL else { return host.isEmpty ? "—" : host }
        return base.absoluteString
    }

    var hostValidationError: String? {
        guard !host.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return L10n.tr("settings.host_required")
        }
        if baseURL == nil { return L10n.tr("settings.host_invalid") }
        return nil
    }

    /// HTTP base URL built with `URLComponents` (no relative URL resolution).
    var baseURL: URL? { Self.baseURL(host: host, port: port) }

    /// The desktop's address as a URL, or nil when the host is not one this app
    /// will connect to. Static so the resolver's output can be tested against
    /// it directly — the two halves once disagreed about a scoped IPv6 address
    /// and nothing noticed, because each was tested on its own.
    nonisolated static func baseURL(host: String, port: Int) -> URL? {
        var effectivePort = port
        guard let hostPart = LANHostValidator.normalizeHost(host, effectivePort: &effectivePort) else { return nil }
        var components = URLComponents()
        components.scheme = "http"
        if hostPart.hasPrefix("[") {
            // Already bracketed and encoded — see `normalizeHost`.
            components.percentEncodedHost = hostPart
        } else {
            components.host = hostPart
        }
        components.port = effectivePort
        return components.url
    }

    var isConfigured: Bool { baseURL != nil }

    /// Paired with a Mac by a CREDENTIAL (a device key, or the owner PIN), not
    /// by an address: the address stays after the Mac signs the phone out with
    /// changes waiting (#3547 F1). And only once pairing succeeded: a PIN typed
    /// into the pairing field and abandoned is no link.
    var isMacLinked: Bool { isPaired && (device != nil || !pin.isEmpty) }

    /// The shop this phone removed by itself after its Mac signed it out ("" when
    /// it had no name), for the pairing screen to say once. Nil: nothing to say.
    @Published var removedShop: String? = UserDefaults.standard.string(forKey: "khayt.removedShop") {
        didSet { UserDefaults.standard.set(removedShop, forKey: "khayt.removedShop") }
    }

    /// The Mac signed this phone out. Its key and the PIN go, so nothing
    /// enrols again by itself: only a person who knows the PIN pairs it back.
    ///
    /// The book stays. A 401 on the shop's Wi-Fi is not signed, so a reply
    /// that only pretends to be the Mac must not be able to delete edits this
    /// phone has not delivered yet. Unpair, in Settings, still clears it.
    /// A phone set up from Khayt Cloud keeps that sign-in, which the Mac's
    /// sign-out does not reach, and stays on its shop; one paired with the
    /// Mac alone has no shop left and goes back to pairing.
    /// The kinds of push switched off here, for the alerts extension (App
    /// Group) and khayt-cloud (`notifyOff` with the push token).
    var notifyOff: [String] {
        NotifySwitches.off(printDone: notifyPrintDone, queue: notifyQueueChanges,
                           lowStock: notifyLowStock, overdue: notifyOverdue)
    }

    func mirrorNotifySwitches() {
        NotifySwitches.write(notifyOff)
        NotificationCenter.default.post(name: .khaytNotifySwitchesChanged, object: nil)
    }

    /// Set when a Mac is paired: nothing is sent until a pull from it has
    /// shown whose book it keeps (sync audit P1b). Kept across launches.
    @Published var pullBeforeSend: Bool = UserDefaults.standard.bool(forKey: "khayt.pullBeforeSend") {
        didSet { UserDefaults.standard.set(pullBeforeSend, forKey: "khayt.pullBeforeSend") }
    }
    /// The Mac (`macIdentityKey`) the book was last pulled from. A phone
    /// paired again with that same Mac may send without a new pull (a floor
    /// phone cannot pull at all).
    @Published var bookMacIdentity: String = UserDefaults.standard.string(forKey: "khayt.bookMacIdentity") ?? "" {
        didSet { UserDefaults.standard.set(bookMacIdentity, forKey: "khayt.bookMacIdentity") }
    }
    /// Moved by hand to an address that has not proved it holds the pinned
    /// Mac key (#3149 Fable, 1): nothing signed and nothing from the outbox
    /// goes there until `/api/proof` passes at it. A plain 200 proves nothing
    /// on the LAN's http. Cleared by that proof, or by any new enrolment.
    @Published var moveUnproven: Bool = UserDefaults.standard.bool(forKey: "khayt.moveUnproven") {
        didSet { UserDefaults.standard.set(moveUnproven, forKey: "khayt.moveUnproven") }
    }

    /// Whether a send may go to the Mac paired now (sync audit P1b).
    var maySendToThisMac: Bool {
        !moveUnproven && (!pullBeforeSend || (!macIdentityKey.isEmpty && macIdentityKey == bookMacIdentity))
    }

    /// `keepUnanswered`: the person has not been asked yet about what never
    /// reached the Mac, so a manager's unanswered actions stay too. They are
    /// kept under that Mac's own identity, so no other Mac is sent them.
    func forgetMac(keepShop: Bool, keepUnanswered: Bool = false) {
        // A manager's unanswered route actions were this Mac's.
        if !keepUnanswered { PendingRoutes.clearAll() }
        // The Mac's signed word ended this pairing, and what it said about
        // pairing with it: a cloud phone kept paired (`keepShop`) must not stay
        // held to it when it pairs another Mac (review of #3104, D).
        forgetPinPairingRetired()
        pin = ""
        macIdentityKey = ""
        device = nil
        UserDefaults.standard.removeObject(forKey: KhaytAPIClient.storeSealKey)
        UserDefaults.standard.removeObject(forKey: KhaytAPIClient.signsDeltasKey)
        KeychainHelper.delete(Keys.pinKeychain)
        signedOutByMac = true
        needsPairAgain = false
        if !keepShop { isPaired = false }
    }

    func unpair() {
        PendingRoutes.clearAll()
        forgetPinPairingRetired()
        // The book goes: where it came from, and the wait for a first pull, with it.
        pullBeforeSend = false
        bookMacIdentity = ""
        isPaired = false
        isSampleShop = false
        serviceName = ""
        pin = ""
        macIdentityKey = ""
        device = nil
        deviceRole = nil
        pairedByCode = false
        signedOutByMac = false
        removedShop = nil
        needsPairAgain = false
        KeychainHelper.delete(Keys.pinKeychain)
        // By hand too, not only through `device = nil`: that does nothing when
        // the credential was never read (stored by another build, or not
        // decodable), and the item alone still reads as paired (#3029 review).
        KeychainHelper.delete(Keys.deviceKeychain)
        // The offline cache holds the shop's client list, orders and inventory.
        // Dropping the PIN while leaving that on disk would mean "unpaired" only
        // stops new reads, and everything already fetched stays readable.
        Task { await CompanionCache.shared.clear() }
        // And the library's pictures, which are the shop's too.
        Task { await LibraryThumbs.shared.clear() }
        UserDefaults.standard.removeObject(forKey: KhaytAPIClient.picturesKeptAtKey)
        UserDefaults.standard.removeObject(forKey: KhaytAPIClient.macSettingsAtKey)
        UserDefaults.standard.removeObject(forKey: KhaytAPIClient.storeSealKey)
        UserDefaults.standard.removeObject(forKey: KhaytAPIClient.signsDeltasKey)
        SyncDiagnostics.forget()
        // And the book, which is the same argument with more in it: the cache
        // holds the answers this phone happened to ask for, the book holds the
        // shop. `forget` takes the `.prev` rollback copy too — it is the same
        // client list, one write behind.
        try? CompanionBook.inSharedContainer().forget()
        // And the cloud sign-in: a device token and the shop's data key are a
        // way back into everything the book held.
        CloudSession.forget()
        // And the connectors' keys and this phone's confirmations: a key is a
        // way into the shop's own services, and lives only on this phone.
        ConnectorTraces.forget()
        // And where the shop was and what it was called: its address on the
        // network, its name, and this phone's name in its list (privacy audit
        // Dec 2: these outlived Sign out until the app was deleted).
        host = ""
        port = 3219
        shopLabel = ""
        phoneName = ""
        for key in [Keys.host, Keys.port, Keys.shopLabel, Keys.phoneName] {
            UserDefaults.standard.removeObject(forKey: key)
        }
    }
}

/// The two facts the internet gate and Spotlight ask from ANY thread (#2717
/// review): read straight from what the published properties write
/// (UserDefaults, the Keychain), never through the main-actor object, so a
/// caller off the main thread can never trap on `MainActor.assumeIsolated`.
extension ConnectionSettings {
    /// `isFloorPhone`, from storage.
    nonisolated static var storedIsFloorPhone: Bool {
        let d = UserDefaults.standard
        return DeviceRole.isFloor(DeviceRole.effective(role: d.string(forKey: Keys.deviceRole),
                                                       pairedByCode: d.bool(forKey: Keys.pairedByCode)))
    }

    /// `isPaired || device != nil`, from storage.
    nonisolated static var storedIsPaired: Bool {
        UserDefaults.standard.bool(forKey: Keys.paired) || KeychainHelper.get(Keys.deviceKeychain) != nil
    }
}

enum KeychainHelper {
    private static let service = Bundle.main.bundleIdentifier ?? "com.khaytapp.companion"

    static func set(_ value: String, for key: String) {
        let data = Data(value.utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        SecItemDelete(query as CFDictionary)
        guard !value.isEmpty else { return }
        var add = query
        add[kSecValueData as String] = data
        let status = SecItemAdd(add as CFDictionary, nil)
        if status != errSecSuccess {
            // Best-effort; UI still holds PIN until next launch.
        }
    }

    static func get(_ key: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data,
              let str = String(data: data, encoding: .utf8) else { return nil }
        return str
    }

    static func delete(_ key: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key
        ]
        SecItemDelete(query as CFDictionary)
    }

    /// Every item whose account starts with `prefix` — the connectors' keys,
    /// at Unpair. Returns how many went.
    @discardableResult
    static func deleteAll(prefix: String) -> Int {
        let found = accounts(prefix: prefix)
        found.forEach(delete)
        return found.count
    }

    /// The names of every item whose account starts with `prefix`. Names
    /// only: no value is read.
    static func accounts(prefix: String) -> [String] {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll
        ]
        var items: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &items) == errSecSuccess,
              let rows = items as? [[String: Any]] else { return [] }
        return rows.compactMap { row in
            guard let account = row[kSecAttrAccount as String] as? String, account.hasPrefix(prefix) else { return nil }
            return account
        }
    }
}

extension Notification.Name {
    /// A Notifications switch changed: the push token is registered again
    /// with what is switched off (`notifyOff`).
    static let khaytNotifySwitchesChanged = Notification.Name("khayt.notifySwitchesChanged")
}
