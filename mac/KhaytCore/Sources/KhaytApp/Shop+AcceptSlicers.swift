import Foundation
import KhaytCore

/// ── "ACCEPT FILES FROM SLICERS": ONE SWITCH ───────────────────────────────
///
/// Signed off by Turki, Nov 30 (Figma MA6, 131:151 node 155:267; the
/// desktop's CA5/CA6, #2822):
///   - one switch for both the OctoPrint upload and Pair a slicer;
///   - ON starts Khayt's LAN server listening on the network if it was not,
///     and makes an 8-digit owner PIN if the shop has none;
///   - OFF stops the server again ONLY when this switch started it and
///     nothing else uses it: a paired phone, online quote requests, a store
///     or carrier webhook secret, an API token (`lanServerStillNeeded`).
/// `lanApi.startedBySlicers` remembers whether the switch started it, as
/// the desktop does, so a server the shop ran before is never stopped by it.
/// Both places the switch is shown — Connected apps and Settings ▸ Online —
/// go through `setAcceptSlicers`.
extension Shop {

    /// Whether the LAN server serves something besides slicers, so "off"
    /// must leave it running — the desktop's `serverStillNeeded`
    /// (renderer/connected-apps.js), case for case. `devices`: the paired
    /// devices, or nil when they cannot be read (then: needed).
    nonisolated static func lanServerStillNeeded(settings: [String: JSONValue], devices: [LanDevices.Listed]?) -> Bool {
        let lan: [String: JSONValue] = { if case .object(let o)? = settings["lanApi"] { return o }; return [:] }()
        if lan["startedBySlicers"] != .bool(true) { return true }
        if settings["onlineEnabled"] == .bool(true) { return true }
        for key in ["sallaWebhookSecret", "zidWebhookSecret"] {
            if case .string(let s)? = lan[key], !s.isEmpty { return true }
        }
        if case .array(let tokens)? = lan["apiTokens"], !tokens.isEmpty { return true }
        if case .object(let ship)? = settings["shipping"] {
            for case .object(let carrier) in ship.values {
                if case .string(let s)? = carrier["webhookSecret"], !s.isEmpty { return true }
            }
        }
        guard let devices else { return true }
        return devices.contains { $0.kind != "connector" }
    }

    /// An 8-digit owner PIN (the desktop's `mintPin`): pairing is refused
    /// without one.
    nonisolated static func mintLanPin() -> String { String(Int.random(in: 10_000_000...99_999_999)) }

    /// What the switch writes to `lanApi`, worked out apart from the book so
    /// the tests can drive it (the desktop's `setAccepting`, case for case).
    /// nil: nothing to write. `mintPin`: seal a new PIN in, there being none.
    nonisolated static func acceptPlan(on: Bool, settings: [String: JSONValue],
                                       devices: [LanDevices.Listed]?) -> (lan: [String: JSONValue], mintPin: Bool)? {
        var lan: [String: JSONValue] = { if case .object(let o)? = settings["lanApi"] { return o }; return [:] }()
        if on {
            let mint = (Shop.plainString(lan["pin"]) ?? "").isEmpty
            // Did THIS switch start the server? Off only ever stops one it did.
            let startedHere = lan["enabled"] != .bool(true) || lan["startedBySlicers"] == .bool(true)
            lan["enabled"] = .bool(true)
            lan["bindLan"] = .bool(true)
            lan["startedBySlicers"] = .bool(startedHere)
            return (lan, mint)
        }
        guard !lanServerStillNeeded(settings: settings, devices: devices) else { return nil }
        lan["enabled"] = .bool(false)
        lan["startedBySlicers"] = .bool(false)
        return (lan, false)
    }

    /// The switch. Who may: whoever may change security settings, as the
    /// desktop checks (`ca.accept_owner_only`). On: the server first, then
    /// the switch, so a failed save leaves it off.
    func setAcceptSlicers(_ on: Bool) async {
        guard lockAllows("security", "edit") else {
            settingsProblem = words.callIt("ca.accept_owner_only"); return
        }
        let opened: [String: JSONValue] = { if case .object(let o)? = settingsDict["lanApi"] { return o }; return [:] }()
        if !on {
            acceptDefaults.set(false, forKey: SlicerKey.acceptKey)
            slicersAccepting = false
        }
        let store = lanDeviceStore
        // A store that could not be read (or refused the Keychain) is unknown: needed.
        guard var plan = Self.acceptPlan(on: on, settings: settingsDict, devices: store.keeps ? store.list() : nil) else { return }
        if plan.mintPin {
            guard let build = source.build else { return }
            do { plan.lan["pin"] = .string(try await Secrets.seal(Self.mintLanPin(), for: build)) }
            catch { settingsProblem = ErrorText.plain(error); return }
        }
        await saveSettings(["lanApi": .object(plan.lan)], opened: ["lanApi": .object(opened)])
        guard on, settingsProblem == nil else { return }
        acceptDefaults.set(true, forKey: SlicerKey.acceptKey)
        slicersAccepting = true
        if plan.mintPin { settingsNote = words.callIt("ca.accept_pin_made") }
    }
}
