import Foundation

/// Phones pair by number only (Turki, item 48 option B, Dec 7 2026). The owner PIN crossed the
/// Wi-Fi in the clear to pair, so a Mac or desktop that pairs by number now answers the PIN
/// enrolment (`POST /api/devices`) with `410 {"reason":"pin-pairing-retired"}`, before the PIN is
/// looked at — it says nothing about whether the PIN was right. The body is pinned in
/// test/fixtures/pin-pairing-retired-vectors.json, which the Mac and the desktop hold to as well.
///
/// What the phone does with it:
/// - never falls back to the PIN for that pairing again (`pairsByNumberOnly`, a flag of the
///   pairing, not of an address): the PIN link is hidden, and a "no such route" later is refused,
///   not taken as an older Mac (that is how something on the Wi-Fi would ask for the PIN);
/// - a recognisable answer from `/api/devices/pair` sets the same flag;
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
    private static let byNumberOnlyKey = "khayt.pair.byNumberOnlyFlag"
    private static let offerKey = "khayt.pair.offerByNumber"
    private static let offeredKey = "khayt.pair.offeredByNumber"

    /// Has THIS pairing's Mac shown it pairs by number? Then the PIN is never
    /// sent to pair, wherever the Mac seems to be: the flag belongs to the
    /// pairing, not to an address, so it is carried through a move (an
    /// unproved one included: a spoofed Bonjour name gets no PIN) and is
    /// cleared only by `unpair()`. While the phone is not paired yet, it is
    /// about the Mac being paired with, and choosing another one starts it
    /// afresh (`newPairingTarget()`). Security review of #3104, item 1.
    var pairsByNumberOnly: Bool { UserDefaults.standard.bool(forKey: Self.byNumberOnlyKey) }

    /// Only on an answer that is recognisably the pair route's (review item 2):
    /// a signed offer that checks out, `pairing-closed`, `pairing-busy`, or the
    /// 410. A desktop before v4.12.0 answers the route from its PIN gate (401/403)
    /// and must keep its PIN link.
    func markPairsByNumberOnly() {
        guard !pairsByNumberOnly else { return }
        objectWillChange.send()
        UserDefaults.standard.set(true, forKey: Self.byNumberOnlyKey)
    }

    /// The person chose another Mac on the pairing screen, before this phone is
    /// paired: what the last one answered says nothing about this one.
    func newPairingTarget() {
        guard !isPaired, pairsByNumberOnly else { return }
        objectWillChange.send()
        UserDefaults.standard.set(false, forKey: Self.byNumberOnlyKey)
    }

    /// The "Pair this phone again by number" strip: shown once, to a paired phone
    /// still signing in with the PIN (no device key), after its own Mac said it
    /// pairs by number. Dismissed, it does not come back.
    var offerPairByNumber: Bool {
        UserDefaults.standard.bool(forKey: Self.offerKey) && pairsByNumberOnly && device == nil && !pin.isEmpty
            && isPaired && !isSampleShop
    }

    /// From the background enrolment only (review item 3): a fresh pairing that
    /// met the 410 never leaves an offer behind.
    func offerPairingByNumberOnce() {
        let d = UserDefaults.standard
        guard pairsByNumberOnly, device == nil, !pin.isEmpty, !d.bool(forKey: Self.offeredKey) else { return }
        objectWillChange.send()
        d.set(true, forKey: Self.offeredKey)
        d.set(true, forKey: Self.offerKey)
    }

    func dismissPairByNumberOffer() {
        objectWillChange.send()
        UserDefaults.standard.set(false, forKey: Self.offerKey)
    }

    /// `unpair()`: the pairing is over, and so is what its Mac said. The way out
    /// for a phone that met a newer Mac and is now pairing an older one.
    func forgetPinPairingRetired() {
        for k in [Self.byNumberOnlyKey, Self.offerKey, Self.offeredKey] { UserDefaults.standard.removeObject(forKey: k) }
    }

    #if DEBUG
    /// Tests: forget the flag and the offer.
    static func resetPinPairingRetired() {
        for k in [byNumberOnlyKey, offerKey, offeredKey] { UserDefaults.standard.removeObject(forKey: k) }
    }
    #endif
}
