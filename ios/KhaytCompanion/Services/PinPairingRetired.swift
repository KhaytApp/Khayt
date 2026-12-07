import Foundation

/// Phones pair by number only (Turki, item 48 option B, Dec 7 2026). The owner PIN crossed the
/// Wi-Fi in the clear to pair, so a Mac or desktop that pairs by number now answers the PIN
/// enrolment (`POST /api/devices`) with `410 {"reason":"pin-pairing-retired"}`, before the PIN is
/// looked at — it says nothing about whether the PIN was right. The body is pinned in
/// test/fixtures/pin-pairing-retired-vectors.json, which the Mac and the desktop hold to as well.
///
/// What the phone does with it:
/// - never falls back to the PIN for that Mac again: the address is remembered
///   (`pairsByNumberOnly`), the PIN link is hidden, and a "no such route" from it later is
///   refused, not taken as an older Mac (that is how something on the Wi-Fi would ask for the PIN);
/// - a Mac that answers `/api/devices/pair` with anything but 404 is remembered the same way;
/// - a phone with no device key, still signing in with the PIN, is OFFERED to pair again by number,
///   once (`offerPairByNumber`). Its PIN keeps working until the shop changes it.
/// Phones already paired change nothing: a PIN-paired phone with a device key keeps signing.
enum PinPairingRetired {
    static let reason = "pin-pairing-retired"

    /// Is this answer to `POST /api/devices` the retirement?
    nonisolated static func answered(status: Int, body: Data) -> Bool {
        status == 410 && KhaytAPIClient.pairingReason(body) == reason
    }
}

extension ConnectionSettings {
    private static let byNumberOnlyKey = "khayt.pair.byNumberOnly"
    private static let offerKey = "khayt.pair.offerByNumber"
    private static let offeredKey = "khayt.pair.offeredByNumber"

    /// The Mac at `host:port`, as the phone addresses it.
    nonisolated static func macAddress(host: String, port: Int) -> String {
        "\(host.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()):\(port)"
    }

    private var address: String { Self.macAddress(host: host, port: port) }

    /// Has the Mac at this address shown it pairs by number? Then the PIN is never offered for it.
    /// Kept across unpairing: it is a fact about that Mac, not about this pairing.
    var pairsByNumberOnly: Bool {
        guard !host.isEmpty else { return false }
        return (UserDefaults.standard.stringArray(forKey: Self.byNumberOnlyKey) ?? []).contains(address)
    }

    func markPairsByNumberOnly() {
        guard !host.isEmpty, !pairsByNumberOnly else { return }
        objectWillChange.send()
        var all = UserDefaults.standard.stringArray(forKey: Self.byNumberOnlyKey) ?? []
        all.append(address)
        // A handful of Macs at most; a phone that moved between many networks keeps the newest.
        UserDefaults.standard.set(Array(all.suffix(32)), forKey: Self.byNumberOnlyKey)
    }

    /// The "Pair this phone again by number" strip: shown once, to a phone with no device key, after
    /// its Mac said it pairs by number. Dismissed, it does not come back.
    var offerPairByNumber: Bool {
        UserDefaults.standard.bool(forKey: Self.offerKey) && device == nil && isPaired && !isSampleShop
    }

    func offerPairingByNumberOnce() {
        let d = UserDefaults.standard
        guard device == nil, !d.bool(forKey: Self.offeredKey) else { return }
        objectWillChange.send()
        d.set(true, forKey: Self.offeredKey)
        d.set(true, forKey: Self.offerKey)
    }

    func dismissPairByNumberOffer() {
        objectWillChange.send()
        UserDefaults.standard.set(false, forKey: Self.offerKey)
    }

    #if DEBUG
    /// Tests: forget every Mac and the offer.
    static func resetPinPairingRetired() {
        for k in [byNumberOnlyKey, offerKey, offeredKey] { UserDefaults.standard.removeObject(forKey: k) }
    }
    #endif
}
