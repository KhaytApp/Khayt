import CryptoKit
import XCTest
@testable import KhaytCompanion

/// The phone's half of `POST /api/devices` and signed requests. The fixed
/// values come from `docs/lan-device-keys.vectors.json`, which the Mac's and
/// the desktop's tests reproduce too: if one side drifts, its own suite says so.
@MainActor
final class DeviceKeyTests: XCTestCase {
    private struct Vectors: Decodable {
        struct Request: Decodable { let body: String?; let canonical: String; let mac: String }
        struct Enrol: Decodable { let identitySeed, identityPublic, message, sig: String }
        let phonePrivate, phonePublic, macPrivate, macPublic, deviceId, key: String
        let patch, get: Request
        let enrol: Enrol
    }

    private func vectors() throws -> Vectors {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()      // KhaytCompanionTests
            .deletingLastPathComponent()      // ios
            .deletingLastPathComponent()      // repo root
            .appending(path: "docs/lan-device-keys.vectors.json")
        return try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: url))
    }

    private func phoneKey(_ v: Vectors) throws -> Curve25519.KeyAgreement.PrivateKey {
        try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: XCTUnwrap(Data(base64Encoded: v.phonePrivate)))
    }

    // MARK: - The shared values

    func testTheDerivedKeyMatchesTheVectors() throws {
        let v = try vectors()
        let phone = try phoneKey(v)
        XCTAssertEqual(phone.publicKey.rawRepresentation.base64EncodedString(), v.phonePublic)
        let key = try XCTUnwrap(DeviceKey.deriveKey(phonePrivate: phone, macPublic: v.macPublic, deviceId: v.deviceId))
        XCTAssertEqual(key.withUnsafeBytes { Data($0) }.base64EncodedString(), v.key)
    }

    func testTheSignedRequestsMatchTheVectors() throws {
        let v = try vectors()
        let patchURL = try XCTUnwrap(URL(string: "http://192.168.1.5:3219/api/orders/o_123?x=1%202"))
        XCTAssertEqual(DeviceKey.requestTarget(patchURL), "/api/orders/o_123?x=1%202", "still percent-encoded")
        let patch = DeviceKey.canonical(method: "patch", target: DeviceKey.requestTarget(patchURL), time: 1_792_396_800,
                                        nonce: "00112233445566778899aabbccddeeff",
                                        body: Data(try XCTUnwrap(v.patch.body).utf8))
        XCTAssertEqual(patch, v.patch.canonical)
        XCTAssertEqual(DeviceKey.mac(key: v.key, canonical: patch), v.patch.mac)

        let getURL = try XCTUnwrap(URL(string: "http://192.168.1.5:3219/api/store"))
        let get = DeviceKey.canonical(method: "GET", target: DeviceKey.requestTarget(getURL), time: 1_792_396_800,
                                      nonce: "ffeeddccbbaa99887766554433221100", body: nil)
        XCTAssertEqual(get, v.get.canonical, "no body hashes as the empty string")
        XCTAssertEqual(DeviceKey.mac(key: v.key, canonical: get), v.get.mac)
    }

    func testTheEnrolmentSignatureMatchesTheVectors() throws {
        let v = try vectors()
        XCTAssertEqual(String(decoding: DeviceKey.enrolmentMessage(deviceId: v.deviceId, macPublic: v.macPublic,
                                                                   phonePublic: v.phonePublic), as: UTF8.self),
                       v.enrol.message)
        let credential = try XCTUnwrap(DeviceKey.credential(deviceId: v.deviceId, macPublic: v.macPublic, sig: v.enrol.sig,
                                                            phonePrivate: phoneKey(v), identityKey: v.enrol.identityPublic))
        XCTAssertEqual(credential, .init(deviceId: v.deviceId, key: v.key, identityKey: v.enrol.identityPublic))
    }

    func testAnEnrolmentNotSignedByThePinnedKeyIsRefused() throws {
        let v = try vectors()
        let other = Curve25519.Signing.PrivateKey().publicKey.rawRepresentation.base64EncodedString()
        XCTAssertNil(DeviceKey.credential(deviceId: v.deviceId, macPublic: v.macPublic, sig: v.enrol.sig,
                                          phonePrivate: try phoneKey(v), identityKey: other))
        // Someone in the middle swapping in their own X25519 key.
        let swapped = Curve25519.KeyAgreement.PrivateKey().publicKey.rawRepresentation.base64EncodedString()
        XCTAssertNil(DeviceKey.credential(deviceId: v.deviceId, macPublic: swapped, sig: v.enrol.sig,
                                          phonePrivate: try phoneKey(v), identityKey: v.enrol.identityPublic))
        XCTAssertNil(DeviceKey.credential(deviceId: "dev_x", macPublic: v.macPublic, sig: v.enrol.sig,
                                          phonePrivate: try phoneKey(v), identityKey: v.enrol.identityPublic))
    }

    func testDeviceIds() {
        XCTAssertTrue(DeviceKey.isDeviceId("dev_k7Qm2xLp9Rt4"))
        XCTAssertTrue(DeviceKey.isDeviceId("dev_" + String(repeating: "a", count: 40)))
        XCTAssertFalse(DeviceKey.isDeviceId("dev_" + String(repeating: "a", count: 41)))
        XCTAssertFalse(DeviceKey.isDeviceId("dev_short"))
        XCTAssertFalse(DeviceKey.isDeviceId("k7Qm2xLp9Rt4abcd"))
        XCTAssertFalse(DeviceKey.isDeviceId("dev_k7Qm2xLp9Rt4/../x"))
    }

    func testRefusals() {
        func r(_ s: String) -> DeviceKey.Refusal? { DeviceKey.refusal(Data(s.utf8)) }
        XCTAssertEqual(r(#"{"reason":"device-unknown"}"#), .unknown)
        XCTAssertEqual(r(#"{"reason":"device-auth"}"#), .unknown, "keys that disagree will not agree on a retry")
        XCTAssertEqual(r(#"{"reason":"device-clock","now":1792396800}"#), .clock(now: 1_792_396_800))
        XCTAssertNil(r(#"{"reason":"device-clock"}"#))
        XCTAssertEqual(r(#"{"reason":"device-replay"}"#), .replay)
        XCTAssertEqual(r(#"{"reason":"device-revoked"}"#), .revoked)
        XCTAssertNil(r(#"{"reason":"pin-too-short"}"#), "a PIN refusal is not a device one")
        XCTAssertNil(r("not json"))
    }

    // MARK: - End to end, against a stand-in Mac

    private var saved: (host: String, port: Int, pin: String, paired: Bool, sample: Bool, identity: String, device: DeviceKey.Credential?)?

    override func setUp() {
        let s = ConnectionSettings()
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.macIdentityKey, s.device)
        StubMac.reset()
        ConnectionSettings.resetPinPairingRetired()
        s.moveUnproven = false
    }

    override func tearDown() {
        guard let saved else { return }
        let s = ConnectionSettings()
        s.host = saved.host; s.port = saved.port; s.pin = saved.pin; s.isPaired = saved.paired; s.isSampleShop = saved.sample
        s.macIdentityKey = saved.identity; s.device = saved.device; s.signedOutByMac = false; s.needsPairAgain = false
        s.moveUnproven = false; s.deviceRole = nil
        StubMac.reset()
        ConnectionSettings.resetPinPairingRetired()
    }

    private func pairedSettings() -> ConnectionSettings {
        let s = ConnectionSettings()
        s.host = "khayt-stub.invalid"; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.macIdentityKey = StubMac.identity.publicKey.rawRepresentation.base64EncodedString()
        return s
    }

    func testThePhoneEnrolsOnceThenSignsInsteadOfSendingThePin() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        XCTAssertTrue(api.wantsEnrolment())
        let result = await api.enrolDevice(name: "Test iPhone")
        XCTAssertEqual(result, .enrolled)
        XCTAssertEqual(s.device?.deviceId, StubMac.deviceId)
        XCTAssertFalse(api.wantsEnrolment())
        XCTAssertEqual(StubMac.seen.last?.pin, "12345678", "the enrolment itself carries the PIN")

        let key = await api.fetchIdentityKey()
        XCTAssertNotNil(key)
        let signed = try XCTUnwrap(StubMac.seen.last)
        XCTAssertNil(signed.pin, "a signed request carries no PIN")
        XCTAssertTrue(signed.signedOK)
        XCTAssertEqual(ConnectionSettings().device, s.device, "kept in the Keychain across launches")
    }

    func testAMacWithNoPairingWindowIsNotAskedAgainWithinTheHourAndKeepsNothing() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        StubMac.pairingClosed = true
        let now = Date()
        let result = await api.enrolDevice(name: "Test iPhone", now: now)
        XCTAssertEqual(result, .closed)
        XCTAssertNil(s.device)
        XCTAssertEqual(api.lastEnrolment, .closed, "Settings offers to secure it")
        XCTAssertFalse(api.wantsEnrolment(now: now.addingTimeInterval(600)),
                       "every try sends the PIN: not again within the hour")
        XCTAssertTrue(api.wantsEnrolment(now: now.addingTimeInterval(3601)))
        StubMac.pairingClosed = false
        let again = await api.secureThisPhone(name: "Test iPhone")
        XCTAssertEqual(again, .enrolled, "the owner opened the window: at once, whatever the wait")
        XCTAssertNotNil(s.device)
        XCTAssertFalse(L10n.tr("pair.window_closed").isEmpty)
    }

    func testAPhoneLockedOutOfTheWindowWaitsForTheNextOne() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        StubMac.pairingLocked = true
        let now = Date()
        let result = await api.enrolDevice(name: "Test iPhone", now: now)
        XCTAssertEqual(result, .locked)
        XCTAssertNil(s.device)
        XCTAssertEqual(api.lastEnrolment, .locked)
        XCTAssertFalse(api.wantsEnrolment(now: now.addingTimeInterval(600)), "each try carries the PIN")
        // Any PIN-checked route says so in this app's words.
        do { _ = try await api.fetchQueue(); XCTFail("a locked phone was let in") }
        catch { XCTAssertEqual(error.localizedDescription, L10n.tr("pair.window_locked")) }
    }

    /// Item 48 option B: the Mac pairs phones by number only. The PIN is
    /// never tried again in this pairing, and a paired phone still on the PIN
    /// is offered, once, to pair again by number.
    func testAMacThatRetiredPinPairingIsNeverSentThePinToEnrolAgain() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        StubMac.pinRetired = true
        XCTAssertFalse(s.pairsByNumberOnly)
        let now = Date()
        let result = await api.enrolDevice(name: "Test iPhone", now: now, background: true)
        XCTAssertEqual(result, .retired)
        XCTAssertNil(s.device, "nothing enrolled")
        XCTAssertTrue(s.pairsByNumberOnly, "this pairing's Mac pairs by number")
        XCTAssertFalse(api.wantsEnrolment(now: now.addingTimeInterval(400 * 86_400)), "never the PIN again")
        XCTAssertTrue(s.offerPairByNumber, "a paired phone on the PIN is offered to pair by number")
        XCTAssertEqual(s.pin, "12345678", "offered, not forced: its PIN still works until the shop changes it")
        s.dismissPairByNumberOffer()
        XCTAssertFalse(s.offerPairByNumber)
        s.offerPairingByNumberOnce()
        XCTAssertFalse(s.offerPairByNumber, "once: Not now is for good")
        // Every PIN pairing path now refuses before anything is sent.
        let before = StubMac.seen.count
        let typed = await api.enrolWithTypedPin(name: "Test iPhone")
        XCTAssertEqual(typed, .retired)
        let secured = await api.secureThisPhone(name: "Test iPhone")
        XCTAssertEqual(secured, .retired)
        let again = try await api.pairAgain(pin: "12345678", name: "Test iPhone")
        XCTAssertEqual(again, .retired)
        XCTAssertEqual(StubMac.seen.count, before, "nothing went to the Mac")
    }

    /// A fresh pairing that meets the 410 (typed PIN) leaves no offer behind
    /// (review of #3104, item 3).
    func testATypedPinMeetingTheRetirementLeavesNoOffer() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        StubMac.pinRetired = true
        let result = await api.enrolDevice(name: "Test iPhone")
        XCTAssertEqual(result, .retired)
        XCTAssertTrue(s.pairsByNumberOnly)
        XCTAssertFalse(s.offerPairByNumber)
    }

    /// A keyed phone moved by hand keeps its device key and role (#3149),
    /// but sends nothing signed, and nothing from its outbox, until the new
    /// address proves the pinned key (#3149 Fable, 1): an impostor's plain 200
    /// never clears "Pair again".
    func testAKeyedPhoneMovedByHandSendsNothingSignedUntilTheAddressProvesTheKey() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolDevice(name: "Test iPhone")
        let device = try XCTUnwrap(s.device)
        s.deviceRole = "manager"
        let health = ConnectionHealth(api: api, settings: s)
        StubMac.proof = .forged
        StubMac.seen = []
        health.offerMove(to: MacAddress(host: "khayt-stub.invalid", port: 3300))
        await health.acceptMove()
        XCTAssertEqual(s.device, device, "the device key survives the move")
        XCTAssertEqual(s.deviceRole, "manager", "and its role (Fable, 4)")
        XCTAssertTrue(s.moveUnproven)
        XCTAssertFalse(s.maySendToThisMac, "the outbox waits for the proof")
        _ = try? await api.lanRequest(path: "/api/queue", method: "GET")
        XCTAssertFalse(StubMac.seen.isEmpty)
        XCTAssertTrue(StubMac.seen.allSatisfy { !$0.signedOK && $0.pin == nil },
                      "nothing signed, no PIN: \(StubMac.seen.map(\.path))")
        XCTAssertTrue(StubMac.seen.contains { $0.path == "/api/proof" }, "the key was asked for")
        XCTAssertFalse(StubMac.seen.contains { $0.path == "/api/queue" }, "no credentialed route was asked")
        XCTAssertTrue(s.needsPairAgain, "an impostor cannot clear Pair again")
        XCTAssertFalse(PairAgainSheet.asksForPin(pairsByNumberOnly: false, noNumberRoute: false), "the number first")
        XCTAssertFalse(PairAgainSheet.mayFallBackToPin(hasDeviceKey: true), "a keyed phone never falls back to the PIN")

        // The real Mac at the new address: proved, signed again, Pair again cleared.
        StubMac.proof = .genuine
        let proved = await api.proveTheMove(now: Date().addingTimeInterval(60))
        XCTAssertTrue(proved)
        XCTAssertFalse(s.moveUnproven)
        XCTAssertFalse(s.needsPairAgain)
        XCTAssertTrue(s.maySendToThisMac || s.pullBeforeSend)
        StubMac.seen = []
        _ = try await api.lanRequest(path: "/api/queue", method: "GET")
        XCTAssertEqual(StubMac.seen.first?.signedOK, true, "signed again once proved")
    }

    /// A PIN typed in Settings while a move waits on its proof (#3149 Fable
    /// re-check, 1): it lets go of nothing, clears no flag, and goes nowhere.
    /// And the Settings field is not shown then at all.
    func testAPinTypedDuringAnUnprovenMoveChangesNothingAndIsNotSent() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolDevice(name: "Test iPhone")
        let device = try XCTUnwrap(s.device)
        let key = s.macIdentityKey
        let health = ConnectionHealth(api: api, settings: s)
        StubMac.proof = .forged
        health.offerMove(to: MacAddress(host: "khayt-stub.invalid", port: 3300))
        await health.acceptMove()
        XCTAssertFalse(SettingsMacPage.showsPinField(keyPinned: !s.macIdentityKey.isEmpty,
                                                    moveUnproven: s.moveUnproven, needsPairAgain: s.needsPairAgain))
        StubMac.seen = []
        s.pin = "87654321"
        XCTAssertEqual(s.macIdentityKey, key, "the pinned key stays")
        XCTAssertEqual(s.device, device, "the device stays")
        XCTAssertTrue(s.moveUnproven, "the move still waits on its proof")
        _ = try? await api.lanRequest(path: "/api/queue", method: "GET")
        await health.refresh()
        XCTAssertTrue(StubMac.seen.allSatisfy { $0.pin == nil && !$0.signedOK },
                      "no PIN and nothing signed: \(StubMac.seen.map(\.path))")
        XCTAssertEqual(s.macIdentityKey, key, "no impostor key pinned")
        s.pin = ""
    }

    /// The Settings PIN field: only before any Mac key is pinned, and never
    /// while a move or "Pair again" waits.
    func testTheSettingsPinFieldOnlyBeforeAKeyIsPinned() {
        XCTAssertTrue(SettingsMacPage.showsPinField(keyPinned: false, moveUnproven: false, needsPairAgain: false))
        XCTAssertFalse(SettingsMacPage.showsPinField(keyPinned: true, moveUnproven: false, needsPairAgain: false))
        XCTAssertFalse(SettingsMacPage.showsPinField(keyPinned: false, moveUnproven: true, needsPairAgain: false))
        XCTAssertFalse(SettingsMacPage.showsPinField(keyPinned: false, moveUnproven: false, needsPairAgain: true))
        XCTAssertEqual(SettingsState.mac(paired: true, inReach: true, unproven: true), .unproven)
        XCTAssertEqual(SettingsState.unproven.tone, .waiting)
    }

    /// The PIN form: only for a Mac with no number route, in a pairing never
    /// told it pairs by number, and only for a phone with no device key.
    func testPairAgainAsksForThePinOnlyForAnOlderMac() {
        XCTAssertFalse(PairAgainSheet.asksForPin(pairsByNumberOnly: false, noNumberRoute: false))
        XCTAssertTrue(PairAgainSheet.asksForPin(pairsByNumberOnly: false, noNumberRoute: true))
        XCTAssertFalse(PairAgainSheet.asksForPin(pairsByNumberOnly: true, noNumberRoute: true))
        XCTAssertTrue(PairAgainSheet.mayFallBackToPin(hasDeviceKey: false))
    }

    /// The flag belongs to the pairing, not to an address (review item 1): a
    /// move nobody proved, to an address that may be spoofed, gets no PIN.
    func testAMoveKeepsThePairingByNumberAndNoPinGoesToTheNewAddress() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        let health = ConnectionHealth(api: api, settings: s)
        s.markPairsByNumberOnly()
        health.offerMove(to: MacAddress(host: "khayt-stub.invalid", port: 3300))
        await health.acceptMove()
        XCTAssertEqual(s.port, 3300)
        XCTAssertTrue(s.needsPairAgain)
        XCTAssertTrue(s.pairsByNumberOnly, "carried through the move")
        XCTAssertEqual(s.macIdentityKey, StubMac.identity.publicKey.rawRepresentation.base64EncodedString(),
                       "the key kept: only the same Mac can pair again there (review B)")
        StubMac.seen = []
        let again = try await api.pairAgain(pin: "12345678", name: "Test iPhone")
        XCTAssertEqual(again, .retired)
        _ = await api.enrolWithTypedPin(name: "Test iPhone")
        _ = await api.secureThisPhone(name: "Test iPhone")
        XCTAssertFalse(api.wantsEnrolment())
        XCTAssertEqual(StubMac.seen.filter { $0.pin != nil }.count, 0, "no request carries x-khayt-pin")
        // Unpairing ends the pairing, and what its Mac said with it.
        s.unpair()
        XCTAssertFalse(s.pairsByNumberOnly)
    }

    /// Review D: the Mac's signed word ends the pairing. A cloud phone kept
    /// paired (`keepShop`) is not held to that Mac when it pairs another.
    func testASignedOutPhoneIsNotHeldToItsOldMac() {
        let s = pairedSettings()
        s.markPairsByNumberOnly()
        s.forgetMac(keepShop: true)
        XCTAssertTrue(s.isPaired, "the cloud keeps the shop")
        XCTAssertFalse(s.pairsByNumberOnly)
    }

    func testChoosingAnotherMacBeforePairingStartsAfresh() {
        let s = pairedSettings()
        s.markPairsByNumberOnly()
        s.newPairingTarget()
        XCTAssertTrue(s.pairsByNumberOnly, "a paired phone keeps it: only unpair clears it")
        s.isPaired = false
        s.newPairingTarget()
        XCTAssertFalse(s.pairsByNumberOnly, "another Mac on the pairing screen: what the last one said does not carry")
        XCTAssertTrue(ConnectionSettings().pairsByNumberOnly == false)
    }

    /// #3103: a signed request with a body carries its hash in the head, so
    /// the Mac can check the MAC before reading the body and refuse a forged
    /// one unread. The signed string is unchanged (khayt-req-v1).
    func testASignedBodyCarriesItsHashInTheHead() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolDevice(name: "Test iPhone")
        XCTAssertNotNil(s.device)
        let body = Data(#"{"part":"Bracket","grams":42}"#.utf8)
        _ = try await api.request(path: "/api/queue", method: "POST", body: body, requiresPin: true)
        let post = try XCTUnwrap(StubMac.seen.last)
        XCTAssertEqual(post.method, "POST")
        XCTAssertEqual(post.contentHash, DeviceKey.sha256Hex(body), "lowercase hex SHA-256 of the exact bytes")
        XCTAssertTrue(post.signedOK, "the MAC checks out over the hash in the head")
        _ = try await api.request(path: "/api/queue", method: "GET", body: nil, requiresPin: true)
        XCTAssertNil(StubMac.seen.last?.contentHash, "nothing to protect on a GET")
        XCTAssertEqual(StubMac.seen.last?.signedOK, true)
    }

    func testTheContentHashIsTheSignedStringsLastLine() {
        XCTAssertNil(DeviceKey.contentHash(nil))
        XCTAssertNil(DeviceKey.contentHash(Data()), "an empty body sends no header")
        // SHA-256("abc"), the FIPS 180-2 vector.
        XCTAssertEqual(DeviceKey.contentHash(Data("abc".utf8)),
                       "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        let canonical = DeviceKey.canonical(method: "post", target: "/api/expense", time: 1, nonce: "n", body: Data("abc".utf8))
        XCTAssertEqual(canonical.split(separator: "\n").last.map(String.init), DeviceKey.contentHash(Data("abc".utf8)))
        XCTAssertTrue(canonical.hasPrefix("khayt-req-v1\n"), "the signed string's version is unchanged")
    }

    func testThePinIsGoneOnceThePhoneEnrols() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        let enrolled = await api.enrolDevice(name: "Test iPhone")
        XCTAssertEqual(enrolled, .enrolled)
        XCTAssertEqual(s.pin, "", "signed from here on: no PIN kept for a reply to ask for")
        XCTAssertEqual(ConnectionSettings().pin, "", "gone from the Keychain too")
        XCTAssertNotNil(s.device, "letting the PIN go keeps the enrolment")
        XCTAssertFalse(s.macIdentityKey.isEmpty, "and the pinned key")
        XCTAssertFalse(api.wantsEnrolment())
        let key = await api.fetchIdentityKey()
        XCTAssertNotNil(key, "and the phone still talks to its Mac, signed")
    }

    /// "Pair again" with a typed PIN proves the pinned key again right
    /// before the PIN goes (#3149 Fable follow-up): an address that cannot
    /// prove it gets no PIN, and the pinned key stays.
    func testPairAgainProvesThePinnedKeyRightBeforeSendingThePin() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        s.macIdentityKey = StubMac.identity.publicKey.rawRepresentation.base64EncodedString()
        let key = s.macIdentityKey
        s.pin = ""
        s.macIdentityKey = key
        StubMac.proof = .forged
        StubMac.seen = []
        do { _ = try await api.pairAgain(pin: "12345678", name: "Test iPhone"); XCTFail("paired with an unproved address") }
        catch {}
        XCTAssertEqual(StubMac.seen.map(\.path), ["/api/proof"], "only the proof was asked")
        XCTAssertTrue(StubMac.seen.allSatisfy { $0.pin == nil }, "no PIN went out")
        XCTAssertEqual(s.macIdentityKey, key, "the pinned key stays")
        XCTAssertEqual(s.pin, "", "the typed PIN was not kept")

        StubMac.proof = .genuine
        let again = try await api.pairAgain(pin: "12345678", name: "Test iPhone")
        XCTAssertEqual(again, .enrolled, "the proved Mac pairs")
    }

    func testAProvenMacThatForgotThePhoneAsksThePersonNeverSendsThePin() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolDevice(name: "Test iPhone")
        StubMac.knowsDevice = false
        let fetched = await api.fetchIdentityKey()
        XCTAssertNil(fetched, "the request fails rather than fall back to the PIN")
        XCTAssertTrue(StubMac.seen.allSatisfy { $0.path == "/api/devices" || $0.pin == nil },
                      "no x-khayt-pin after enrolment, on any request")
        XCTAssertEqual(StubMac.seen.last?.path, "/api/proof", "the refusal was checked against the pinned key")
        XCTAssertTrue(s.needsPairAgain, "the person is asked to pair again")
        XCTAssertNotNil(s.device)
        do { _ = try await api.lanRequest(path: "/api/queue", method: "GET"); XCTFail("an unknown phone was let in") }
        catch { guard case .unauthorized? = error as? KhaytAPIError else { return XCTFail("\(error)") } }

        // "Pair again": the PIN the person types, then a fresh enrolment.
        StubMac.knowsDevice = true
        let again = try await api.pairAgain(pin: "12345678", name: "Test iPhone")
        XCTAssertEqual(again, .enrolled)
        XCTAssertFalse(s.needsPairAgain)
        XCTAssertEqual(s.pin, "", "let go again once enrolled")
    }

    func testAnUnprovenDeviceUnknownChangesNothingAndSendsNoPin() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolDevice(name: "Test iPhone")
        let device = s.device
        StubMac.knowsDevice = false
        for proof in [StubMac.Proof.forged, .missing] {
            StubMac.proof = proof
            let fetched = await api.fetchIdentityKey()
            XCTAssertNil(fetched)
            XCTAssertFalse(s.needsPairAgain, "\(proof): an impostor or a network fault is not a reason to re-pair")
            XCTAssertEqual(s.device, device, "\(proof): the enrolment is kept")
            XCTAssertTrue(StubMac.seen.allSatisfy { $0.path == "/api/devices" || $0.pin == nil }, "\(proof): no PIN sent")
            do { _ = try await api.lanRequest(path: "/api/queue", method: "GET"); XCTFail("\(proof): answered") }
            catch {
                guard case .transport? = error as? KhaytAPIError else { return XCTFail("\(proof): \(error)") }
            }
        }
        StubMac.knowsDevice = true
        StubMac.proof = .genuine
        let key = await api.fetchIdentityKey()
        XCTAssertNotNil(key, "the real Mac takes the kept enrolment")
    }

    /// The Mac lists phones by the name they enrol with; `UIDevice.name` is
    /// "iPhone" on every phone, so the person names it.
    func testThePhoneEnrolsUnderTheNameThePersonGaveIt() async {
        let s = pairedSettings()
        let had = s.phoneName
        defer { s.phoneName = had }
        s.phoneName = "  Front desk  "
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolWithTypedPin(name: s.nameToSend)
        XCTAssertEqual(StubMac.enrolledName, "Front desk")
        s.phoneName = " "
        XCTAssertEqual(s.nameToSend, "iPhone", "blank is the default, not nothing")
        s.phoneName = String(repeating: "x", count: 80)
        XCTAssertEqual(s.nameToSend.count, 60)
    }

    func testAPairAgainWithAWrongPinIsRefused() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolDevice(name: "Test iPhone")
        s.needsPairAgain = true
        do { _ = try await api.pairAgain(pin: "00000000", name: "Test iPhone"); XCTFail("a wrong PIN paired") }
        catch { guard case .unauthorized? = error as? KhaytAPIError else { return XCTFail("\(error)") } }
        XCTAssertNil(s.device)
    }

    func testAPhoneSignedOutOnTheMacForgetsThePinAndDoesNotComeBackByItself() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolDevice(name: "Test iPhone")
        StubMac.revoked = true
        StubMac.revokeSignature = .genuine   // a Mac with #2643 signs its refusal
        let before = StubMac.seen.count
        let fetched = await api.fetchIdentityKey()
        XCTAssertNil(fetched)
        XCTAssertEqual(StubMac.seen.count, before + 1, "signed and verified: no proof, no second try with the PIN")
        XCTAssertNil(StubMac.seen.last?.pin)
        XCTAssertEqual(s.pin, "")
        XCTAssertNil(s.device)
        XCTAssertEqual(s.macIdentityKey, "")
        XCTAssertTrue(s.signedOutByMac)
        XCTAssertEqual(s.isPaired, api.cloud != nil, "without a cloud sign-in there is no shop left")
        XCTAssertEqual(ConnectionSettings().pin, "", "gone from the Keychain too")
        XCTAssertFalse(api.wantsEnrolment(), "nothing enrols without a PIN")
        s.pin = "12345678"
        XCTAssertFalse(s.signedOutByMac, "typing the PIN again clears the note")
    }

    /// `device-revoked` is an unsigned 401: anything on the Wi-Fi can send
    /// it. Unless whatever sent it proves the pinned Mac key, the phone keeps
    /// its PIN, its enrolment and its pinned key, and sends no PIN.
    func testAnUnprovenDeviceRevokedSignsNothingOut() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolDevice(name: "Test iPhone")
        let device = try XCTUnwrap(s.device)
        let identity = s.macIdentityKey
        StubMac.revoked = true
        for proof in [StubMac.Proof.forged, .missing] {
            StubMac.proof = proof
            StubMac.seen = []
            do { _ = try await api.lanRequest(path: "/api/queue", method: "GET"); XCTFail("\(proof): answered") }
            catch {
                guard case .transport? = error as? KhaytAPIError else { return XCTFail("\(proof): \(error)") }
            }
            XCTAssertEqual(StubMac.seen.last?.path, "/api/proof", "\(proof): the refusal was checked")
            XCTAssertTrue(StubMac.seen.allSatisfy { $0.pin == nil }, "\(proof): no PIN sent")
            XCTAssertEqual(s.device, device, "\(proof): the enrolment is kept")
            XCTAssertEqual(s.macIdentityKey, identity, "\(proof): the pinned key is kept")
            XCTAssertFalse(s.signedOutByMac, "\(proof): not signed out")
            XCTAssertTrue(s.isPaired, "\(proof): still paired")
        }
        // An older Mac (it never signs), proving its key: the phone stops
        // showing the book as live and asks to pair again, but unsigned words
        // never wipe it (Dev Hub, from #2643's review).
        StubMac.proof = .genuine
        StubMac.seen = []
        do { _ = try await api.lanRequest(path: "/api/queue", method: "GET"); XCTFail("a revoked phone was let in") }
        catch {
            guard case .unauthorized? = error as? KhaytAPIError else { return XCTFail("\(error)") }
        }
        XCTAssertEqual(StubMac.seen.map(\.path), ["/api/queue", "/api/devices/self", "/api/proof"],
                       "the small signed route was asked first, then the key proven")
        XCTAssertTrue(s.needsPairAgain, "asked to pair again")
        XCTAssertEqual(s.device, device, "never wiped on unsigned words")
        XCTAssertEqual(s.macIdentityKey, identity)
        XCTAssertFalse(s.signedOutByMac)
    }

    /// A large upload is refused from its headers, so its `device-revoked`
    /// is unsigned even from a Mac with #2643. The phone asks the small
    /// signed route and acts on that: signed and verified, it signs out.
    func testAnUnsignedRefusalIsSettledBySignedDevicesSelf() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolDevice(name: "Test iPhone")
        StubMac.revoked = true
        StubMac.revokeSignature = .genuine
        StubMac.signedRevokePaths = ["/api/devices/self"]   // the upload's refusal is unsigned
        StubMac.proof = .missing
        StubMac.seen = []
        do { _ = try await api.lanRequest(path: "/api/queue", method: "GET"); XCTFail("a revoked phone was let in") }
        catch { guard case .server? = error as? KhaytAPIError else { return XCTFail("\(error)") } }
        XCTAssertEqual(StubMac.seen.map(\.path), ["/api/queue", "/api/devices/self"], "no proof needed")
        XCTAssertNil(s.device)
        XCTAssertTrue(s.signedOutByMac)

        // A forged signature on the signed route settles nothing either way.
        let t = pairedSettings()
        let api2 = KhaytAPIClient(settings: t, protocols: [StubMac.self], withBook: false)
        StubMac.revoked = false
        _ = await api2.enrolDevice(name: "Test iPhone")
        let device = try XCTUnwrap(t.device)
        StubMac.revoked = true
        StubMac.revokeSignature = .forged
        StubMac.signedRevokePaths = ["/api/devices/self"]   // set again, not inherited: the queue's refusal unsigned
        StubMac.proof = .forged
        StubMac.seen = []
        do { _ = try await api2.lanRequest(path: "/api/queue", method: "GET"); XCTFail("answered") }
        catch { guard case .transport? = error as? KhaytAPIError else { return XCTFail("\(error)") } }
        XCTAssertEqual(StubMac.seen.map(\.path), ["/api/queue", "/api/devices/self", "/api/proof"],
                       "unsigned refusal, then the signed route (forged: no answer), then the proof (forged)")
        XCTAssertTrue(StubMac.seen.allSatisfy { $0.pin == nil })
        XCTAssertEqual(t.device, device)
        XCTAssertFalse(t.needsPairAgain)
        XCTAssertFalse(t.signedOutByMac)
    }

    /// An unsigned refusal, but the Mac takes the signed /api/devices/self
    /// (2xx): the refusal was not the Mac's word about this phone. Nothing
    /// changes, no proof is asked, no PIN is sent.
    func testAnUnsignedRefusalTheSignedRouteContradictsChangesNothing() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolDevice(name: "Test iPhone")
        let device = try XCTUnwrap(s.device)
        let identity = s.macIdentityKey
        StubMac.revoked = true
        StubMac.revokedPaths = ["/api/queue"]       // only the queue is refused, unsigned
        StubMac.revokeSignature = .none
        StubMac.proof = .genuine
        StubMac.seen = []
        do { _ = try await api.lanRequest(path: "/api/queue", method: "GET"); XCTFail("answered") }
        catch { guard case .transport? = error as? KhaytAPIError else { return XCTFail("\(error)") } }
        XCTAssertEqual(StubMac.seen.map(\.path), ["/api/queue", "/api/devices/self"], "settled by the signed route: no proof")
        XCTAssertTrue(StubMac.seen.allSatisfy { $0.pin == nil })
        XCTAssertEqual(s.device, device)
        XCTAssertEqual(s.macIdentityKey, identity)
        XCTAssertFalse(s.needsPairAgain)
        XCTAssertFalse(s.signedOutByMac)
    }

    /// An older Mac has no /api/devices/self (404). Proven, the phone asks to
    /// pair again and keeps its PIN, enrolment and key: never a wipe on
    /// unsigned words.
    func testAnOlderMacWithoutTheSignedRouteOnlyAsksToPairAgain() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolDevice(name: "Test iPhone")
        let device = try XCTUnwrap(s.device)
        let identity = s.macIdentityKey
        StubMac.revoked = true
        StubMac.revokedPaths = ["/api/queue"]
        StubMac.hasSelfRoute = false                // 404 on /api/devices/self
        StubMac.revokeSignature = .none
        StubMac.proof = .genuine
        StubMac.seen = []
        do { _ = try await api.lanRequest(path: "/api/queue", method: "GET"); XCTFail("answered") }
        catch { guard case .unauthorized? = error as? KhaytAPIError else { return XCTFail("\(error)") } }
        XCTAssertEqual(StubMac.seen.map(\.path), ["/api/queue", "/api/devices/self", "/api/proof"])
        XCTAssertTrue(StubMac.seen.allSatisfy { $0.pin == nil })
        XCTAssertTrue(s.needsPairAgain, "asked to pair again")
        XCTAssertEqual(s.device, device, "not wiped")
        XCTAssertEqual(s.macIdentityKey, identity)
        XCTAssertFalse(s.signedOutByMac)
    }

    /// The Mac's genuine key, but over another request's nonce (a signed
    /// refusal replayed from elsewhere): it does not verify for THIS
    /// request, so nothing changes and the proof is not asked to repair it.
    func testAGenuineSignatureOverAnotherNonceSignsNothingOut() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolDevice(name: "Test iPhone")
        let device = try XCTUnwrap(s.device)
        let identity = s.macIdentityKey
        StubMac.revoked = true
        StubMac.revokeSignature = .otherNonce
        StubMac.proof = .genuine
        StubMac.seen = []
        do { _ = try await api.lanRequest(path: "/api/queue", method: "GET"); XCTFail("answered") }
        catch { guard case .transport? = error as? KhaytAPIError else { return XCTFail("\(error)") } }
        XCTAssertEqual(StubMac.seen.map(\.path), ["/api/queue"], "a present signature must verify; no proof, no signed route")
        XCTAssertEqual(s.device, device)
        XCTAssertEqual(s.macIdentityKey, identity)
        XCTAssertFalse(s.needsPairAgain)
        XCTAssertFalse(s.signedOutByMac)
    }

    /// A Mac with #2643 signs `device-revoked` over this request's nonce.
    /// Verified: the phone is signed out with no /api/proof round trip. A
    /// signature under any other key changes nothing, and the proof never
    /// "repairs" it, even when the real Mac would prove its key.
    func testASignedDeviceRevokedIsBelievedOnlyWhenItVerifies() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolDevice(name: "Test iPhone")
        let device = try XCTUnwrap(s.device)
        StubMac.revoked = true

        StubMac.revokeSignature = .forged
        StubMac.proof = .genuine
        StubMac.seen = []
        do { _ = try await api.lanRequest(path: "/api/queue", method: "GET"); XCTFail("answered") }
        catch { guard case .transport? = error as? KhaytAPIError else { return XCTFail("\(error)") } }
        XCTAssertFalse(StubMac.seen.contains { $0.path == "/api/proof" }, "a bad signature is not repaired by the proof")
        XCTAssertEqual(s.device, device, "a forged signature signs nothing out")
        XCTAssertFalse(s.signedOutByMac)

        StubMac.revokeSignature = .genuine
        StubMac.proof = .missing
        StubMac.seen = []
        do { _ = try await api.lanRequest(path: "/api/queue", method: "GET"); XCTFail("a revoked phone was let in") }
        catch { guard case .server? = error as? KhaytAPIError else { return XCTFail("\(error)") } }
        XCTAssertEqual(StubMac.seen.map(\.path), ["/api/queue"], "signed: no proof needed")
        XCTAssertTrue(StubMac.seen.allSatisfy { $0.pin == nil })
        XCTAssertNil(s.device)
        XCTAssertEqual(s.macIdentityKey, "")
        XCTAssertTrue(s.signedOutByMac)
    }

    /// The owner removes the phone on the Mac, and the shop stays on it (by
    /// Khayt Cloud, or because a lost payment is listed): the line stays in
    /// sight until its Done (#3597 D1).
    func testALostPaymentStaysListedWhenTheMacRemovesThePhone() async throws {
        for cloud in [true, false] {
            StubMac.revoked = false
            let s = pairedSettings()
            let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
            defer { api.setCloudForTesting(nil); api.forgetNotSaved() }
            api.forgetNotSaved()
            api.setCloudForTesting(cloud ? CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok",
                                                        dek: Data(repeating: 7, count: 32), role: "owner", seenRev: nil) : nil)
            _ = await api.enrolDevice(name: "Test iPhone")
            XCTAssertNotEqual(s.macIdentityKey, "")
            let made = MoneyMade(id: "m1", key: "printLog/J-1", refund: false, list: "paymentLog", index: 0, amount: 65,
                                 currency: "SAR", places: 2, day: "2026-12-24", method: "cash", project: "Signage", number: "1042")
            api.addNotSaved([.init(line: made.line, record: nil, shop: s.macIdentityKey, money: made)])
            XCTAssertEqual(api.moneyNotKept, made.line)
            StubMac.revoked = true
            StubMac.revokeSignature = .genuine
            do { _ = try await api.lanRequest(path: "/api/queue", method: "GET"); XCTFail("a revoked phone was let in") } catch {}
            XCTAssertEqual(s.macIdentityKey, "", "cloud \(cloud)")
            XCTAssertEqual(api.moneyNotKept, made.line, "cloud \(cloud)")
            api.dismissMoneyNotKept()
            XCTAssertEqual(api.moneyListed, 0)
        }
    }

    /// The owner signed this phone out, and it has no Khayt Cloud: the shop
    /// leaves the phone as Sign out takes it, unless changes here never
    /// reached the Mac (review of Dec 22, M7).
    func testAVerifiedSignOutTakesTheShopOffThePhoneUnlessChangesWait() async throws {
        for waits in [false, true] {
            let dir = FileManager.default.temporaryDirectory.appending(path: "revoked-\(UUID().uuidString)", directoryHint: .isDirectory)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: dir) }
            let book = CompanionBook(directory: dir)
            try book.replace(with: ["clients": .array([.object(["id": .string("C-1"), "name": .string("Acme"), "rev": .number(1)])])], scope: nil)
            StubMac.revoked = false
            let s = pairedSettings()
            let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], book: book)
            api.setCloudForTesting(nil)
            _ = await api.enrolDevice(name: "Test iPhone")
            if waits {
                try book.updateRecord(BookEdit(.customerNote, "C-1"), collection: "clients", id: "C-1") { $0["notes"] = .string("calls first") }
            }
            StubMac.revoked = true
            StubMac.revokeSignature = .genuine
            _ = try? await api.lanRequest(path: "/api/queue", method: "GET")
            XCTAssertNil(s.device)
            XCTAssertFalse(s.isPaired)
            XCTAssertTrue(s.signedOutByMac, "the pairing screen says who signed it out")
            // The whole of Sign out ran, or none of it: it also forgets where the shop was.
            XCTAssertEqual(s.host.isEmpty, !waits, waits ? "unsent changes, and it was wiped" : "the shop stayed on the phone")
            if waits { XCTAssertEqual(book.waitingEdits().rows.count, 1, "the change is still here") }
        }
    }

    /// A phone enrolled with the Mac, holding its book with one edit waiting, or none.
    private func phoneHoldingAShop(edited: Bool) async throws -> (KhaytAPIClient, ConnectionSettings, CompanionBook) {
        let dir = FileManager.default.temporaryDirectory.appending(path: "revoked-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        try book.replace(with: ["settings": .object(["shopName": .string("Ward 3D")]),
                                "clients": .array([.object(["id": .string("C-1"), "name": .string("Acme"), "rev": .number(1)])])], scope: nil)
        let s = pairedSettings()
        let bookMac = s.bookMacIdentity
        addTeardownBlock { @MainActor in s.bookMacIdentity = bookMac; s.removedShop = nil }
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], book: book)
        api.setCloudForTesting(nil)
        _ = await api.enrolDevice(name: "Test iPhone")
        s.bookMacIdentity = s.macIdentityKey
        if edited {
            try book.updateRecord(BookEdit(.customerNote, "C-1"), collection: "clients", id: "C-1") { $0["notes"] = .string("calls first") }
        }
        return (api, s, book)
    }

    private func theMacSignsItOut(_ api: KhaytAPIClient) async {
        StubMac.revoked = true
        StubMac.revokeSignature = .genuine
        _ = try? await api.lanRequest(path: "/api/queue", method: "GET")
    }

    /// Signed out with a change waiting, then signed in to a cloud shop that
    /// cannot show it is the same one. The Mac's address is still stored, which
    /// kept the guard off (#3547 F1): the change went up to that shop.
    func testASignedOutPhonesChangeIsNotSentToACloudShop() async throws {
        let (api, s, book) = try await phoneHoldingAShop(edited: true)
        await theMacSignsItOut(api)
        XCTAssertFalse(s.host.isEmpty, "the address stays, as this test needs")
        XCTAssertFalse(s.isMacLinked)

        let key = Data(repeating: 7, count: 32), cloud = CloudSyncTests.FakeCloud(dek: key)
        try cloud.setBase(["clients": .array([.object(["id": .string("C-9"), "name": .string("Other"), "rev": .number(1)])])], rev: 1)
        api.setCloudForTesting(CloudSession(url: "https://cloud.test", shopId: "shop_other", token: "tok", dek: key, role: "owner", seenRev: nil))
        defer { api.setCloudForTesting(nil) }
        api.cloudFetchForTesting = { try cloud.answer($0) }
        let outcome = await api.syncThroughCloud()
        XCTAssertEqual(outcome, .refused(.wrongShop(macShop: "", email: nil)))
        XCTAssertTrue(cloud.chain.isEmpty, "nothing sent to the other shop")
        XCTAssertEqual(book.waitingEdits().rows.count, 1, "the change is still here")
        XCTAssertTrue(api.mayAdoptOtherShop, "and the way on is offered")
    }

    /// With no baseline the outbox reads as empty: unknown, so nothing is wiped (#3547 F3).
    func testAShopWhoseBaselineIsLostIsNotWiped() async throws {
        for damage in ["gone", "damaged"] {
            StubMac.revoked = false
            let (api, s, book) = try await phoneHoldingAShop(edited: true)
            if damage == "gone" { try FileManager.default.removeItem(at: book.baselineURL) }
            else { try Data("{".utf8).write(to: book.baselineURL) }
            let unsent = await api.unsentBeforeSignOut()
            XCTAssertNil(unsent, "\(damage): unknown, not none")
            await theMacSignsItOut(api)
            XCTAssertTrue(s.signedOutByMac)
            XCTAssertFalse(s.host.isEmpty, "\(damage): Sign out ran and took the shop")
            XCTAssertNil(s.removedShop)
            XCTAssertTrue(book.exists)
        }
    }

    /// The question said the shop stays, and the Mac signed the phone out while
    /// it was on screen: it stays, on the pairing screen (#3547 F4).
    func testLeavingDoesWhatItsQuestionSaid() async throws {
        let (api, s, book) = try await phoneHoldingAShop(edited: true)
        let said = api.cloudSignOutLeavesShop
        XCTAssertFalse(said, "paired with a Mac: the shop stays")
        api.setCloudForTesting(CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok",
                                            dek: Data(repeating: 7, count: 32), role: "operator", seenRev: 1))
        await theMacSignsItOut(api)
        XCTAssertTrue(api.cloudSignOutLeavesShop, "leaving would delete it now")
        api.leaveCloud(saidItWipes: said)
        XCTAssertNil(api.cloud)
        XCTAssertFalse(s.host.isEmpty, "Sign out ran and took the shop")
        XCTAssertEqual(book.waitingEdits().rows.count, 1)
        XCTAssertTrue(api.holdsLeftShop, "the pairing screen offers to remove it")
    }

    /// A shop that went by itself is said, by name (#3547 F6).
    func testAShopThatWentByItselfIsSaid() async throws {
        let (api, s, _) = try await phoneHoldingAShop(edited: false)
        await theMacSignsItOut(api)
        XCTAssertEqual(s.removedShop, "Ward 3D")
        XCTAssertEqual(LeftShop.removedByItself("Ward 3D"), L10n.format("pair.removed_named", "Ward 3D"))
        XCTAssertEqual(LeftShop.removedByItself(""), L10n.tr("pair.removed"))
        api.unpair()
        XCTAssertNil(s.removedShop, "forgotten with everything else")
    }

    /// A Mac ten minutes off is believed when it SIGNS its clock (security
    /// review, Dec 9, LOW 3); unsigned, the phone moves at most five minutes.
    func testAMacWithAnotherClockIsBelievedOnceWhenItSignsIt() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolDevice(name: "Test iPhone")
        StubMac.clockAhead = 600
        StubMac.clockSigned = true
        StubMac.revokeSignature = .genuine
        let fetched = await api.fetchIdentityKey()
        XCTAssertNotNil(fetched)
        let last = try XCTUnwrap(StubMac.seen.last)
        XCTAssertTrue(last.signedOK)
        XCTAssertNil(last.pin, "a clock difference is not a reason to send the PIN")
    }

    func testAnUnsignedClockTenMinutesOffIsNotBelieved() async throws {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolDevice(name: "Test iPhone")
        StubMac.seen = []   // enrolment sends the PIN; the clock path must not
        StubMac.clockAhead = 600
        _ = await api.fetchIdentityKey()
        XCTAssertFalse(StubMac.seen.last?.signedOK ?? true, "moved five minutes, still outside the Mac's two")
        XCTAssertTrue(StubMac.seen.allSatisfy { $0.pin == nil }, "and never the PIN")
        StubMac.clockAhead = 200
        StubMac.seen = []
        _ = await api.fetchIdentityKey()
        XCTAssertTrue(StubMac.seen.last?.signedOK ?? false, "a few minutes off is still fixed without a signature")
    }

    func testAComputerWithoutTheRouteKeepsThePinAndIsAskedADayLater() async {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        StubMac.hasRoute = false
        let now = Date()
        let result = await api.enrolDevice(name: "Test iPhone", now: now)
        XCTAssertEqual(result, .unsupported)
        XCTAssertNil(s.device)
        XCTAssertFalse(api.wantsEnrolment(now: now.addingTimeInterval(3600)))
        XCTAssertTrue(api.wantsEnrolment(now: now.addingTimeInterval(86_401)))
        let fetched = await api.fetchIdentityKey()
        XCTAssertNotNil(fetched)
        XCTAssertEqual(StubMac.seen.last?.pin, "12345678")
    }

    func testANewPinOrIdentityDropsTheEnrolment() async {
        let s = pairedSettings()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        _ = await api.enrolDevice(name: "Test iPhone")
        XCTAssertNotNil(s.device)
        s.macIdentityKey = Curve25519.Signing.PrivateKey().publicKey.rawRepresentation.base64EncodedString()
        XCTAssertNil(s.device, "signed for another identity")
        s.pin = "12345678"   // let go at the first enrolment
        s.macIdentityKey = StubMac.identity.publicKey.rawRepresentation.base64EncodedString()
        _ = await api.enrolDevice(name: "Test iPhone")
        XCTAssertNotNil(s.device)
        s.pin = "87654321"
        XCTAssertNil(s.device, "a new PIN may be a new Mac")
    }
}

/// A Mac that speaks `/api/devices` and checks signatures, per `docs/LAN_API.md`.
final class StubMac: URLProtocol, @unchecked Sendable {
    struct Seen { let path: String; let pin: String?; let signedOK: Bool; var contentHash: String? = nil; var method = "GET" }

    nonisolated(unsafe) static var seen: [Seen] = []
    nonisolated(unsafe) static var hasRoute = true
    nonisolated(unsafe) static var knowsDevice = true
    nonisolated(unsafe) static var revoked = false
    /// The native Mac with no "Pair a phone" window open.
    nonisolated(unsafe) static var pairingClosed = false
    /// This phone shut out of the open window after too many wrong PINs.
    nonisolated(unsafe) static var pairingLocked = false
    /// `POST /api/devices` answers test/fixtures/pin-pairing-retired-vectors.json's 410.
    nonisolated(unsafe) static var pinRetired = false
    /// Item 67: test/fixtures/pin-phone-grace-vectors.json's date on every
    /// answer to a PIN request, and after it its 401 (before the PIN is read).
    nonisolated(unsafe) static var pinGrace: (until: String, after: Bool, afterBody: [String: Any])?
    nonisolated(unsafe) static var clockAhead: TimeInterval = 0
    /// The `device-clock` refusal comes signed (with `revokeSignature`).
    nonisolated(unsafe) static var clockSigned = false
    /// What answers `/api/proof`: the pinned Mac, an impostor, or nothing.
    enum Proof { case genuine, forged, missing }
    nonisolated(unsafe) static var proof = Proof.genuine
    /// How a `device-revoked` answer is signed (#2643): not at all (an older
    /// Mac), by the Mac under this phone's key, or by somebody else's key.
    /// `otherNonce`: the Mac's genuine key over ANOTHER request's nonce (a
    /// signed refusal replayed from elsewhere).
    enum RevokeSignature { case none, genuine, forged, otherNonce }
    nonisolated(unsafe) static var revokeSignature = RevokeSignature.none
    /// Only these paths get a signed refusal; others (a large upload refused
    /// from its headers) are unsigned. Empty: every path.
    nonisolated(unsafe) static var signedRevokePaths: Set<String> = []
    nonisolated(unsafe) static var hasSelfRoute = true
    /// Only these paths are refused as revoked; others are answered as a
    /// known device. Empty: every path.
    nonisolated(unsafe) static var revokedPaths: Set<String> = []
    /// The name the phone gave when it enrolled.
    nonisolated(unsafe) static var enrolledName: String?
    nonisolated(unsafe) static var key: SymmetricKey?
    static let identity = Curve25519.Signing.PrivateKey()
    static let deviceId = "dev_stubPhone0001"

    static func reset() {
        seen = []; hasRoute = true; knowsDevice = true; revoked = false; clockAhead = 0; clockSigned = false; key = nil; pairingClosed = false; pairingLocked = false; pinRetired = false; pinGrace = nil; proof = .genuine; enrolledName = nil; revokeSignature = .none; signedRevokePaths = []; hasSelfRoute = true; revokedPaths = []
    }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "khayt-stub.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let url = request.url!
        let body = Self.body(of: request)
        let pin = request.value(forHTTPHeaderField: "x-khayt-pin")
        let now = Date().timeIntervalSince1970 + Self.clockAhead
        var signedOK = false
        var answer: (Int, Any) = (404, ["error": "not found"])
        var revokedNonce: String?

        if Self.pairingLocked {
            let body = Data(#"{"reason":"pairing-locked","error":"Too many wrong PINs from this device. Try again in the next pairing window"}"#.utf8)
            let response = HTTPURLResponse(url: url, statusCode: 429, httpVersion: "HTTP/1.1", headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: body)
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        if Self.pinRetired, url.path() == "/api/devices", request.httpMethod == "POST" {
            Self.seen.append(Seen(path: url.path(), pin: pin, signedOK: false))
            let fixture = try! PinPairingRetiredTests.fixture()
            let response = HTTPURLResponse(url: url, statusCode: fixture.status, httpVersion: "HTTP/1.1", headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: fixture.body)
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        if url.path() == "/api/proof" {
            let nonce = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?.first(where: { $0.name == "nonce" })?.value ?? ""
            let signer = Self.proof == .forged ? Curve25519.Signing.PrivateKey() : Self.identity
            let sig = try! signer.signature(for: MacIdentity.message(nonce: nonce)).base64EncodedString()
            answer = Self.proof == .missing ? (404, ["error": "not found"]) : (200, ["alg": "ed25519", "sig": sig])
        } else if Self.pairingClosed, url.path() == "/api/devices" {
            // Before the PIN is looked at, as the Mac does.
            answer = (403, ["reason": "pairing-closed", "error": "On the Mac, click Pair a phone, then try again"])
        } else if let device = request.value(forHTTPHeaderField: "x-khayt-device") {
            let time = Int(request.value(forHTTPHeaderField: "x-khayt-time") ?? "") ?? 0
            let nonce = request.value(forHTTPHeaderField: "x-khayt-nonce") ?? ""
            let mac = request.value(forHTTPHeaderField: "x-khayt-mac") ?? ""
            if Self.revoked && device == Self.deviceId,
               Self.revokedPaths.isEmpty || Self.revokedPaths.contains(url.path()) {
                answer = (401, ["reason": "device-revoked"])
                revokedNonce = nonce
            } else if !Self.knowsDevice || device != Self.deviceId || Self.key == nil {
                answer = (401, ["reason": "device-unknown"])
            } else if abs(now - TimeInterval(time)) > 120 {
                answer = (401, ["reason": "device-clock", "now": Int(now)])
                if Self.clockSigned { revokedNonce = nonce }   // signed as a refusal is
            } else if let claimed = request.value(forHTTPHeaderField: DeviceKey.contentHashHeader) {
                // As the Mac checks a large upload at the head (#3103): the MAC
                // over the CLAIMED hash, then the body against the claim.
                let head = ["khayt-req-v1", (request.httpMethod ?? "GET").uppercased(), DeviceKey.requestTarget(url),
                            String(time), nonce, claimed].joined(separator: "\n")
                let expected = Data(HMAC<SHA256>.authenticationCode(for: Data(head.utf8), using: Self.key!)).base64EncodedString()
                if expected != mac {
                    answer = (401, ["reason": "device-auth"])
                } else if DeviceKey.sha256Hex(body ?? Data()) != claimed {
                    answer = (400, ["reason": "body-hash-mismatch"])
                } else {
                    signedOK = true
                    answer = self.route(url.path(), body: body)
                }
            } else {
                let canonical = DeviceKey.canonical(method: request.httpMethod ?? "GET", target: DeviceKey.requestTarget(url),
                                                    time: time, nonce: nonce, body: body)
                let expected = Data(HMAC<SHA256>.authenticationCode(for: Data(canonical.utf8), using: Self.key!)).base64EncodedString()
                signedOK = expected == mac
                answer = signedOK ? self.route(url.path(), body: body) : (401, ["reason": "device-auth"])
            }
        } else if let grace = Self.pinGrace, grace.after, pin != nil {
            answer = (401, grace.afterBody)
        } else if pin == "12345678" {
            answer = route(url.path(), body: body)
        } else {
            answer = (401, ["error": "unauthorized"])
        }
        Self.seen.append(Seen(path: url.path(), pin: pin, signedOK: signedOK,
                              contentHash: request.value(forHTTPHeaderField: DeviceKey.contentHashHeader),
                              method: request.httpMethod ?? "GET"))

        let data = try! JSONSerialization.data(withJSONObject: answer.1)
        var headers = ["Content-Type": "application/json"]
        if let grace = Self.pinGrace, pin != nil, request.value(forHTTPHeaderField: "x-khayt-device") == nil {
            headers[PinPhoneGrace.header] = grace.until
        }
        if let revokedNonce, Self.revokeSignature != .none,
           Self.signedRevokePaths.isEmpty || Self.signedRevokePaths.contains(url.path()) {
            // As LanServer signs it (#2643): HMAC of replyText(nonce, 401, body)
            // under the phone's key; a forger has some other key.
            let genuineKey = Self.revokeSignature == .genuine || Self.revokeSignature == .otherNonce
            let signer = genuineKey ? (Self.key ?? SymmetricKey(size: .bits256)) : SymmetricKey(size: .bits256)
            let signedNonce = Self.revokeSignature == .otherNonce ? MacIdentity.nonce() : revokedNonce
            headers["x-khayt-reply-mac"] = Data(HMAC<SHA256>.authenticationCode(
                for: DeviceKey.replyText(nonce: signedNonce, status: 401, body: data), using: signer)).base64EncodedString()
        }
        let response = HTTPURLResponse(url: url, statusCode: answer.0, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    private func route(_ path: String, body: Data?) -> (Int, Any) {
        switch path {
        case "/api/queue":
            return (200, [Any]())
        case "/api/devices/self" where Self.hasSelfRoute:
            return (200, ["deviceId": Self.deviceId, "role": "owner"])
        case "/api/identity":
            return (200, ["alg": "ed25519", "publicKey": Self.identity.publicKey.rawRepresentation.base64EncodedString()])
        case "/api/devices" where Self.hasRoute:
            guard let body, let ask = try? JSONSerialization.jsonObject(with: body) as? [String: String],
                  let phonePublic = ask["publicKey"], let raw = Data(base64Encoded: phonePublic),
                  let phone = try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: raw) else { return (400, ["error": "bad"]) }
            Self.enrolledName = ask["name"]
            let mine = Curve25519.KeyAgreement.PrivateKey()
            let macPublic = mine.publicKey.rawRepresentation.base64EncodedString()
            let shared = try! mine.sharedSecretFromKeyAgreement(with: phone)
            Self.key = shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data("khayt-device-v1".utf8),
                                                      sharedInfo: Data(Self.deviceId.utf8), outputByteCount: 32)
            let sig = try! Self.identity.signature(for: Data("khayt-enrol:\(Self.deviceId):\(macPublic):\(phonePublic)".utf8))
            return (200, ["deviceId": Self.deviceId, "publicKey": macPublic, "sig": sig.base64EncodedString()])
        default:
            return (404, ["error": "not found"])
        }
    }

    /// URLSession hands a URL protocol the body as a stream, not `httpBody`.
    private static func body(of request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open(); defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let n = stream.read(&buffer, maxLength: buffer.count)
            if n <= 0 { break }
            data.append(buffer, count: n)
        }
        return data
    }
}
