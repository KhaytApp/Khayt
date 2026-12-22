import CryptoKit
import Foundation
import KhaytCore

/// "A camera answers on this printer" (Figma p43, Dev Hub Dec 8): a printer
/// in service whose card shows no camera is asked, once per launch, whether a
/// camera answers on it — the same read-only discovery as the machine sheet's
/// Find (`MachineSheet.discoverCamera`). What answers is OFFERED on the card;
/// nothing is switched on until the shop presses Turn on, which saves through
/// the same machine edit as the sheet (#3158). Not now is not asked again for
/// that camera address on this Mac.
extension Shop {
    static let cameraNotNowKey = "mac.cameraNotNow"

    /// The declined entries, each a hash (Mac audit LOW, Dec 9): a camera's URL can carry its address and
    /// a password, and UserDefaults is a plain file. An entry an earlier build stored in the clear
    /// (`id|url`) is read as its hash, so nothing declined is asked again; the next Not now rewrites them.
    static var cameraNotNow: Set<String> {
        Set((UserDefaults.standard.stringArray(forKey: cameraNotNowKey) ?? []).map { $0.contains("|") ? hashed($0) : $0 })
    }

    nonisolated static func cameraNotNowEntry(_ id: Machine.ID, _ url: String) -> String { hashed("\(id)|\(url)") }

    nonisolated static func hashed(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// Whether a printer's card should ask at all: in service, no camera on,
    /// a printer connection to ask through, not asked yet this launch.
    func wantsCameraLook(_ machine: Machine) -> Bool {
        // The PURE checks: `permittedPrinter` would put a "sign in / not
        // allowed" banner up from every camera-less card at launch (#3161 review).
        Self.shouldLookForCamera(machine, looked: cameraLooked.contains(machine.id))
            && source.build != nil && mayTurnOnCamera
    }

    /// The machine's half of `wantsCameraLook`, pure for tests.
    nonisolated static func shouldLookForCamera(_ machine: Machine, looked: Bool) -> Bool {
        guard !looked, machine.inService, !machine.hasCamera,
              let api = machine.printerApi, let type = api.type, !type.isEmpty, type != "none",
              let host = api.host, !host.isEmpty else { return false }
        return true
    }

    /// What may be offered: a camera that answered, that is not the one saved,
    /// and that the shop has not said Not now to for this printer.
    nonisolated static func offerable(_ found: CameraOffer?, machineId: Machine.ID,
                                      notNow: Set<String>) -> CameraOffer? {
        guard let found, found.kind != "same",
              !notNow.contains(cameraNotNowEntry(machineId, found.url)) else { return nil }
        return found
    }

    /// Ask once, quietly. `discover` is a seam for tests.
    func lookForCamera(_ machine: Machine,
                       discover: ((JSONValue, JSONValue, String, String) async -> CameraOffer?)? = nil) async {
        guard wantsCameraLook(machine), let engine else { return }
        // Marked BEFORE the first await: the card is drawn on two screens, and
        // both would otherwise start a look.
        cameraLooked.insert(machine.id)
        guard let row = await printerApiRow(machine) else { return }
        var saved: [String: JSONValue] = ["enabled": .bool(false)]
        if let url = machine.webcam?.snapshotUrl, !url.isEmpty { saved["snapshotUrl"] = .string(url) }
        let key = Self.plainString(Self.asObject(row)?["apiKey"]) ?? ""
        let type = machine.printerApi?.type ?? ""
        let found: CameraOffer?
        if let discover { found = await discover(row, .object(saved), key, type) }
        else { found = await MachineSheet.discoverCamera(printerApi: row, saved: .object(saved), key: key,
                                                         type: type, engine: engine, ownHostOnly: true) }
        // A look the card cancelled (scrolled away) did not look: asked again.
        if Task.isCancelled { cameraLooked.remove(machine.id); return }
        guard let offer = Self.offerable(found, machineId: machine.id, notNow: Self.cameraNotNow) else { return }
        cameraFound[machine.id] = offer
    }

    /// What Turn on's save needs: the machine edit (inventory) and the
    /// connection (`connectionChanged` in `saveMachine`). Pure — no banner.
    var mayTurnOnCamera: Bool { lockAllows("inventory", "edit") && printerAllows("connection") }

    /// Turn on: the camera found is saved through the machine sheet's own
    /// input, exactly as taking "Found a camera" and pressing Save would.
    @discardableResult
    func turnOnFoundCamera(_ machine: Machine) async -> Bool {
        guard let offer = cameraFound[machine.id] else { return false }
        let kindOf = kind(of: machine)?.kind ?? "fdm"
        let opening = MachineSheet.Form.opening(machine, kind: kindOf)
        var taken = opening
        taken.camSnapshot = offer.url
        taken.camEnabled = true
        let saved = await saveMachine(taken.input(), id: machine.id, catalogId: nil, opened: opening.input())
        if saved { cameraFound[machine.id] = nil }
        return saved
    }

    /// Not now: this camera address is not offered again for this printer.
    func declineFoundCamera(_ machine: Machine) {
        guard let offer = cameraFound[machine.id] else { return }
        var declined = Self.cameraNotNow
        declined.insert(Self.cameraNotNowEntry(machine.id, offer.url))
        UserDefaults.standard.set(Array(declined).sorted(), forKey: Self.cameraNotNowKey)
        cameraFound[machine.id] = nil
    }
}
