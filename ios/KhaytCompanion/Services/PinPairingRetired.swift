import Foundation
import KhaytCore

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
        UserDefaults.standard.bool(forKey: Self.offerKey) && (pairsByNumberOnly || pairByDate != nil)
            && device == nil && !pin.isEmpty
            && isPaired && !isSampleShop
    }

    /// From the background enrolment only (review item 3): a fresh pairing that
    /// met the 410 never leaves an offer behind.
    func offerPairingByNumberOnce() {
        let d = UserDefaults.standard
        guard pairsByNumberOnly || pairByDate != nil, device == nil, !pin.isEmpty,
              !d.bool(forKey: Self.offeredKey) else { return }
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
        for k in [Self.byNumberOnlyKey, Self.offerKey, Self.offeredKey, Self.pairByKey, Self.pinHeldKey] {
            UserDefaults.standard.removeObject(forKey: k)
        }
    }

    // MARK: Item 67: the date phones on the PIN have until

    private static let pairByKey = "khayt.pair.pairByDate"

    /// The Mac's date (`x-khayt-pair-by`) after which it lets this phone in
    /// only paired by number. Nil when no Mac has said one.
    var pairByDate: Date? {
        let t = UserDefaults.standard.double(forKey: Self.pairByKey)
        return t > 0 ? Date(timeIntervalSince1970: t) : nil
    }

    /// The Mac's date for phones on the PIN (`x-khayt-pair-by`, unsigned).
    /// It sets the date and offers the strip, nothing else (Dev Hub's review
    /// of #3114, item 1): a header anything on the Wi-Fi can add must not take
    /// PIN pairing away for good from a phone whose desktop is older. The
    /// strip is offered once, when this phone first learns there is a date; a
    /// later, different value updates the date but does not show it again.
    /// Only a phone still on the PIN learns it.
    func learnPairBy(_ date: Date) {
        guard !isSampleShop, device == nil, !pin.isEmpty else { return }
        let d = UserDefaults.standard
        if pairByDate != date {
            objectWillChange.send()
            if pairByDate == nil { d.removeObject(forKey: Self.offeredKey) }
            d.set(date.timeIntervalSince1970, forKey: Self.pairByKey)
        }
        offerPairingByNumberOnce()
    }

    /// The Mac's `401 pair-by-number-required`: the PIN is held on the phone
    /// instead of crossing the Wi-Fi in the clear on every poll (review item
    /// 2). One request an hour goes through to see whether that is still so;
    /// one let in releases the PIN again. It does NOT set `pairsByNumberOnly`
    /// (release review, Dec 7): the 401 is as unsigned as the header, so
    /// anything on the Wi-Fi could send it and take PIN pairing away for good
    /// from a phone whose desktop is older. The Mac's own pair route says so
    /// (its 410) when pairing by PIN really is over.
    func pinRefusedForPairByNumber(_ date: Date?, now: Date = Date()) {
        guard device == nil, !pin.isEmpty, !isSampleShop else { return }
        if let date { learnPairBy(date) }
        UserDefaults.standard.set(now.timeIntervalSince1970, forKey: Self.pinHeldKey)
    }

    private static let pinHeldKey = "khayt.pair.pinHeldSince"
    /// How often a held PIN is tried again.
    static let pinProbeInterval: TimeInterval = 3600

    /// Is the PIN held now (a request would not be sent)? Not within the hour
    /// after the last refusal: then one request goes, as the probe.
    func pinHeld(now: Date = Date()) -> Bool {
        let t = UserDefaults.standard.double(forKey: Self.pinHeldKey)
        guard t > 0, device == nil else { return false }
        return now.timeIntervalSince1970 - t < Self.pinProbeInterval
    }

    /// A PIN request let in: whatever said pair by number is not so (any more).
    func pinLetIn() {
        guard UserDefaults.standard.double(forKey: Self.pinHeldKey) > 0 else { return }
        UserDefaults.standard.removeObject(forKey: Self.pinHeldKey)
    }

    #if DEBUG
    /// Tests: forget the flag, the offer and the date.
    static func resetPinPairingRetired() {
        for k in [byNumberOnlyKey, offerKey, offeredKey, pairByKey, pinHeldKey] { UserDefaults.standard.removeObject(forKey: k) }
    }
    #endif
}

/// Seven days' grace for phones that send the PIN on every request (item 67,
/// Dec 7 2026). A Mac with pairing by number on stamps a date once. Until then
/// every answer to this phone's PIN requests carries `x-khayt-pair-by: <date>`;
/// from then on it answers them, before reading the PIN, with
/// `401 {"reason":"pair-by-number-required","pairBy":<date>}`. The Mac knows
/// this app by its User-Agent prefix "KhaytCompanion/" (URLSession's default).
/// test/fixtures/pin-phone-grace-vectors.json pins both answers; the Mac and
/// the desktop hold to it too.
enum PinPhoneGrace {
    static let header = "x-khayt-pair-by"
    static let reason = "pair-by-number-required"

    /// The date an answer gives: the header, or the 401's `pairBy`.
    nonisolated static func pairBy(_ http: HTTPURLResponse, body: Data) -> Date? {
        if let raw = http.value(forHTTPHeaderField: header), let date = parse(raw) { return date }
        guard http.statusCode == 401, KhaytAPIClient.pairingReason(body) == reason,
              case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: body),
              case .string(let raw)? = o["pairBy"] else { return nil }
        return parse(raw)
    }

    nonisolated static func parse(_ raw: String) -> Date? {
        let s = raw.trimmingCharacters(in: .whitespaces)
        return ISO8601DateFormatter.withFractions.date(from: s) ?? ISO8601DateFormatter().date(from: s)
    }
}
