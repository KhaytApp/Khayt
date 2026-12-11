import XCTest
import CryptoKit
import KhaytCore
@testable import KhaytCompanion

/// The phone side of the sealed `/api/store` (#3151, Mac #3225): `?seal=1` only
/// after a VERIFIED, sticky "store-seal"; every answer to it through
/// `LanStoreSeal.phoneVerdict`; no fallback to the book in the clear.
@MainActor
final class SealedStoreTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, DeviceKey.Credential?, String, String?, Bool)?
    private static let identity = SealMac.identity

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "seal-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        CompanionBook.editsRefused = nil
        SealMac.reset()
        UserDefaults.standard.removeObject(forKey: KhaytAPIClient.storeSealKey)
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.device, s.macIdentityKey, s.deviceRole, s.pairedByCode) = saved
        }
        UserDefaults.standard.removeObject(forKey: KhaytAPIClient.storeSealKey)
        settings?.moveUnproven = false
        try? FileManager.default.removeItem(at: dir)
        SealMac.reset()
    }

    private func client() -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        // Saved once: the no-fallback test makes a client per case.
        if saved == nil {
            saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.device, s.macIdentityKey, s.deviceRole, s.pairedByCode)
        }
        s.host = SealMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        // The owner's phone, whatever an earlier test left: a floor role holds no book.
        s.deviceRole = nil; s.pairedByCode = false
        s.macIdentityKey = Self.identity
        s.device = .init(deviceId: "dev_sealphone01", key: SealMac.key.base64EncodedString(), identityKey: Self.identity)
        return KhaytAPIClient(settings: s, protocols: [SealMac.self], book: book)
    }

    /// Pull, and say whether the sealed job came in.
    private func pulled(_ api: KhaytAPIClient) async -> (took: Bool, error: Error?) {
        var took = false
        do {
            try await api.pullBook(into: book) { store in
                if case .array(let jobs)? = store["printLog"], jobs.contains(where: { job in
                    if case .object(let o) = job, case .string("J-SEALED")? = o["id"] { return true }
                    return false
                }) {
                    took = true
                }
            }
            return (took, nil)
        } catch { return (took, error) }
    }

    private var storeTargets: [String] { SealMac.asked.filter { $0.hasPrefix("/api/store") } }

    // MARK: before the Mac says so

    func testAMacThatDoesNotSayStoreSealIsReadAsBefore() async {
        let api = client()
        let r = await pulled(api)
        XCTAssertNil(r.error); XCTAssertTrue(r.took)
        XCTAssertEqual(storeTargets, ["/api/store"])
        XCTAssertEqual(SealMac.asked.filter { $0 == "/api/devices/self" }.count, 1, "asked once")
        XCTAssertFalse(api.macSealsStore)
        _ = await pulled(api)
        XCTAssertEqual(SealMac.asked.filter { $0 == "/api/devices/self" }.count, 1, "asked again in the same launch")
    }

    func testAnUnsignedStoreSealIsNotBelieved() async {
        SealMac.can = ["store-seal"]; SealMac.forgeSelf = true
        let api = client()
        _ = await pulled(api)
        XCTAssertFalse(api.macSealsStore)
        XCTAssertEqual(storeTargets, ["/api/store"])
    }

    // MARK: sealed

    func testASignedStoreSealAsksSealedAndOpensTheBook() async {
        SealMac.can = ["store-seal"]
        let api = client()
        let r = await pulled(api)
        XCTAssertNil(r.error); XCTAssertTrue(r.took, "the opened book was not taken")
        XCTAssertTrue(api.macSealsStore)
        XCTAssertEqual(storeTargets, ["/api/store?seal=1"])
    }

    func testStoreSealIsStickyAgainstALaterAnswerWithoutIt() async {
        SealMac.can = ["store-seal"]
        let api = client()
        _ = await pulled(api)
        SealMac.can = []
        await api.refreshMacCan()
        XCTAssertTrue(api.macSealsStore, "a signed answer without it turned sealing off")
        SealMac.store = .plain
        let r = await pulled(api)
        XCTAssertNotNil(r.error); XCTAssertFalse(r.took)
        XCTAssertEqual(Set(storeTargets), ["/api/store?seal=1"], "asked without seal=1")
    }

    func testStickyIsPerMacIdentityAndUnpairForgetsIt() async {
        SealMac.can = ["store-seal"]
        let api = client()
        _ = await pulled(api)
        XCTAssertTrue(api.macSealsStore)
        settings?.macIdentityKey = "another-mac"
        XCTAssertFalse(api.macSealsStore, "another Mac inherited this one's word")
        settings?.macIdentityKey = Self.identity
        settings?.unpair()
        XCTAssertNil(UserDefaults.standard.string(forKey: KhaytAPIClient.storeSealKey))
    }

    /// Every answer but a signed envelope that opens is refused, and never
    /// followed by a request without seal=1.
    func testNoFallbackOnceSealIsAsked() async {
        let cases: [(SealMac.Store, String)] = [
            (.plain, "unsigned plain 200"),
            (.signedPlain, "signed plain 200"),
            (.signed(500), "signed 500"),
            (.signed(400), "signed 400"),
            (.otherNonce, "envelope under another request's nonce"),
            (.tampered, "envelope that does not open"),
            (.unsignedEnvelope, "unsigned envelope"),
            (.unsignedRoleRefusal, "unsigned 403 role-scope"),
        ]
        for (store, why) in cases {
            SealMac.reset(); SealMac.can = ["store-seal"]
            UserDefaults.standard.removeObject(forKey: KhaytAPIClient.storeSealKey)
            let api = client()
            await api.refreshMacCan()
            XCTAssertTrue(api.macSealsStore)
            SealMac.store = store
            let r = await pulled(api)
            XCTAssertFalse(r.took, "\(why): taken")
            XCTAssertNotNil(r.error, "\(why): no error")
            XCTAssertEqual(storeTargets, ["/api/store?seal=1"], "\(why): asked again or without seal")
        }
    }

    func testASignedRoleRefusalGoesTheUsualWay() async {
        SealMac.can = ["store-seal"]
        let api = client()
        await api.refreshMacCan()
        SealMac.store = .roleRefusal
        let r = await pulled(api)
        guard case KhaytAPIError.notConfigured? = r.error as? KhaytAPIError else {
            return XCTFail("a signed 403 role-scope read as \(String(describing: r.error))")
        }
    }

    /// A clock refusal is retried with a FRESH nonce, and the sealed answer is
    /// checked against that nonce, not the first one.
    func testAClockRetryIsCheckedUnderItsOwnNonce() async {
        SealMac.can = ["store-seal"]
        let api = client()
        await api.refreshMacCan()
        SealMac.clockFirst = true
        let r = await pulled(api)
        XCTAssertNil(r.error); XCTAssertTrue(r.took)
        XCTAssertEqual(storeTargets, ["/api/store?seal=1", "/api/store?seal=1"])
        XCTAssertEqual(Set(SealMac.storeNonces).count, 2, "the retry reused its nonce")
    }

    func testTheSettingsReadIsSealedToo() async throws {
        SealMac.can = ["store-seal"]
        let api = client()
        await api.refreshMacCan()
        let settings = try await api.fetchMacSettings()
        XCTAssertEqual(settings["currency"], .string("SAR"))
        XCTAssertEqual(SealMac.asked.last, "/api/store/settings?seal=1")
        SealMac.store = .plain
        do { _ = try await api.fetchMacSettings(); XCTFail("plain settings taken after the Mac said it seals") } catch {}
        XCTAssertEqual(SealMac.asked.last, "/api/store/settings?seal=1")
    }

    /// A phone that never had a key (paired on the PIN alone) reads as before.
    func testAPhoneThatNeverHadAKeyReadsPlain() async {
        SealMac.can = ["store-seal"]
        let api = client()
        settings?.device = nil
        let r = await pulled(api)
        XCTAssertNil(r.error); XCTAssertTrue(r.took)
        XCTAssertFalse(api.macSealsStore)
        XCTAssertEqual(storeTargets, ["/api/store"])
    }

    /// Sticky, and no key enrolled with this Mac: a fault, nothing asked.
    func testStickyWithNoUsableKeyIsAFault() async {
        SealMac.can = ["store-seal"]
        let api = client()
        await api.refreshMacCan()
        XCTAssertTrue(api.macSealsStore)
        settings?.device = nil
        var r = await pulled(api)
        XCTAssertNotNil(r.error); XCTAssertFalse(r.took)
        XCTAssertEqual(storeTargets, [], "no key: asked anyway")
        settings?.device = .init(deviceId: "dev_sealphone01", key: SealMac.key.base64EncodedString(), identityKey: "other-mac")
        r = await pulled(api)
        XCTAssertNotNil(r.error); XCTAssertFalse(r.took)
        XCTAssertEqual(storeTargets, [], "a key for another Mac: asked anyway")
    }

    /// #3241 review MED: a hand move waiting on its proof. The phone proves the
    /// move, then asks SEALED, never a signed plain book through the new address.
    func testAMoveWaitingOnItsProofStillAsksSealed() async {
        SealMac.can = ["store-seal"]
        let api = client()
        await api.refreshMacCan()
        XCTAssertTrue(api.macSealsStore)
        settings?.moveUnproven = true
        SealMac.asked = []
        let r = await pulled(api)
        XCTAssertNil(r.error); XCTAssertTrue(r.took)
        XCTAssertTrue(SealMac.asked.contains { $0.hasPrefix("/api/proof") }, "the move was not proved")
        XCTAssertEqual(storeTargets, ["/api/store?seal=1"])
        XCTAssertEqual(settings?.moveUnproven, false)
    }

    func testAReplayRetryIsCheckedUnderItsOwnNonce() async {
        SealMac.can = ["store-seal"]
        let api = client()
        await api.refreshMacCan()
        SealMac.replayFirst = true
        let r = await pulled(api)
        XCTAssertNil(r.error); XCTAssertTrue(r.took)
        XCTAssertEqual(storeTargets, ["/api/store?seal=1", "/api/store?seal=1"])
        XCTAssertEqual(Set(SealMac.storeNonces).count, 2, "the retry reused its nonce")
    }

    /// A forged or dropped capability answer does not settle the question for the launch.
    func testAnUnverifiedAnswerIsAskedAgain() async {
        SealMac.can = ["store-seal"]; SealMac.forgeSelf = true
        let api = client()
        _ = await pulled(api)
        XCTAssertFalse(api.macSealsStore)
        SealMac.forgeSelf = false
        _ = await pulled(api)
        XCTAssertTrue(api.macSealsStore, "one forged answer kept the phone plain for the launch")
        XCTAssertEqual(storeTargets, ["/api/store", "/api/store?seal=1"])
    }

    /// Two reads at once: each is signed with its own nonce and opened under it.
    func testTwoReadsInFlightEachOpenUnderTheirOwnNonce() async throws {
        SealMac.can = ["store-seal"]
        let api = client()
        await api.refreshMacCan()
        async let a = api.storeAnswer()
        async let b = api.storeAnswer(path: "/api/store/settings")
        let (first, second) = try await (a, b)
        XCTAssertEqual(first.0, SealMac.book)
        XCTAssertEqual(second.0, SealMac.settingsBody)
        XCTAssertEqual(Set(storeTargets), ["/api/store?seal=1", "/api/store/settings?seal=1"])
        XCTAssertEqual(Set(SealMac.storeNonces).count, 2)
    }

    func testVerdictRefusesAnUnsignedRequest() {
        guard case .refuse(let why) = KhaytAPIClient.storeVerdict(KhaytAPIClient.Signing(), status: 200, replyMac: nil, body: Data()) else {
            return XCTFail("a request that went with the PIN was given a verdict")
        }
        XCTAssertEqual(why, "unsigned")
    }
}

/// The paired Mac: `/api/devices/self` signed (its `can` set by the test), and
/// `/api/store` answered as the test says.
final class SealMac: URLProtocol, @unchecked Sendable {
    static let host = "khayt-seal.invalid"
    static let key = Data(repeating: 7, count: 32)
    /// The Mac's own identity (Ed25519), so a hand move can be proved (`/api/proof`).
    static let identityKey = try! Curve25519.Signing.PrivateKey(rawRepresentation: Data(repeating: 5, count: 32))
    static let identity = identityKey.publicKey.rawRepresentation.base64EncodedString()
    enum Store { case asked, plain, signedPlain, signed(Int), otherNonce, tampered, unsignedEnvelope, roleRefusal, unsignedRoleRefusal }
    nonisolated(unsafe) static var can: [String] = []
    nonisolated(unsafe) static var forgeSelf = false
    /// `.asked`: as a #3225 Mac answers (sealed when asked, plain and signed when not).
    nonisolated(unsafe) static var store: Store = .asked
    nonisolated(unsafe) static var clockFirst = false
    nonisolated(unsafe) static var replayFirst = false
    nonisolated(unsafe) static var asked: [String] = []
    nonisolated(unsafe) static var storeNonces: [String] = []
    static func reset() {
        can = []; forgeSelf = false; store = .asked; clockFirst = false; replayFirst = false; asked = []; storeNonces = []
    }

    static let settingsBody = Data(#"{"settings":{"currency":"SAR"},"servedAt":"2026-12-11T09:00:00Z"}"#.utf8)

    static let book: Data = {
        let store: [String: JSONValue] = [
            "settings": .object(["currency": .string("SAR")]),
            "printLog": .array([.object(["id": .string("J-SEALED"), "status": .string("printing"), "project": .string("Arm"),
                                         "date": .string("2026-12-01"), "rev": .number(1)])]),
            "inventory": .array([]), "wasteLog": .array([]), "machines": .array([]),
        ]
        let taken = BookScope.take(from: store)
        return (try? JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))) ?? Data()
    }()
    private struct Pull: Encodable {
        let whole: Bool
        let scope: BookScope.Taken
        let store: [String: JSONValue]
    }

    static func replyMac(nonce: String, status: Int, body: Data, key: Data = key) -> String {
        LanStoreSeal.replyMac(key: key, nonce: nonce, status: status, body: body)
    }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == host }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        let target = DeviceKey.requestTarget(url)
        Self.asked.append(target)
        let nonce = request.value(forHTTPHeaderField: "x-khayt-nonce") ?? ""
        var status = 404, body = Data(#"{"error":"Not found"}"#.utf8)
        var headers = ["Content-Type": "application/json"]
        func sign(_ key: Data = SealMac.key) { headers["x-khayt-reply-mac"] = Self.replyMac(nonce: nonce, status: status, body: body, key: key) }
        if url.path == "/api/proof" {
            let n = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "nonce" }?.value ?? ""
            let sig = (try? Self.identityKey.signature(for: MacIdentity.message(nonce: n)))?.base64EncodedString() ?? ""
            status = 200
            body = Data(#"{"alg":"ed25519","sig":"\#(sig)"}"#.utf8)
        } else if url.path == "/api/devices/self" {
            status = 200
            body = (try? JSONEncoder().encode(JSONValue.object(["role": .string("owner"),
                                                                "can": .array(Self.can.map(JSONValue.string))]))) ?? Data()
            sign(Self.forgeSelf ? Data(repeating: 1, count: 32) : Self.key)
        } else if url.path == "/api/store" || url.path == "/api/store/settings" {
            Self.storeNonces.append(nonce)
            let wantsSeal = url.query == "seal=1"
            if Self.replayFirst {
                Self.replayFirst = false
                status = 401
                body = Data(#"{"error":"replay","reason":"device-replay"}"#.utf8)
            } else if Self.clockFirst {
                Self.clockFirst = false
                status = 401
                body = Data(#"{"error":"clock","reason":"device-clock","now":\#(Int(Date().timeIntervalSince1970))}"#.utf8)
                sign()
            } else {
                status = 200
                let answer = url.path == "/api/store" ? Self.book : Self.settingsBody
                func sealed(under n: String) -> Data {
                    LanStoreSeal.seal(answer, deviceKey: Self.key, method: "GET", target: target, nonce: n, status: 200) ?? Data()
                }
                switch Self.store {
                case .asked:
                    body = wantsSeal ? sealed(under: nonce) : answer
                    sign()
                case .plain: body = answer
                case .signedPlain: body = answer; sign()
                case .signed(let s): status = s; body = Data(#"{"error":"x"}"#.utf8); sign()
                case .otherNonce: body = sealed(under: "AAAAAAAAAAAAAAAAAAAAAA"); sign()
                case .tampered:
                    var b = sealed(under: nonce)
                    if let i = b.lastIndex(of: UInt8(ascii: "A")) { b[i] = UInt8(ascii: "B") } else { b[b.count - 3] ^= 1 }
                    body = b; sign()
                case .unsignedEnvelope: body = sealed(under: nonce)
                case .unsignedRoleRefusal:
                    status = 403
                    body = Data(#"{"error":"This phone's role cannot do that.","reason":"role-scope","required":"book:read"}"#.utf8)
                case .roleRefusal:
                    status = 403
                    body = Data(#"{"error":"This phone's role cannot do that.","reason":"role-scope","required":"book:read"}"#.utf8)
                    sign()
                }
            }
        }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }
}
