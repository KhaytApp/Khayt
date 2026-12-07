import XCTest
@testable import KhaytCompanion

/// test/fixtures/pin-phone-grace-vectors.json (item 67): seven days' grace for phones that send
/// the PIN on every request. The Mac and the desktop hold to its cases; the phone reads the
/// `x-khayt-pair-by` date and, after it, the 401 `afterBody`.
@MainActor
final class PinPhoneGraceTests: XCTestCase {
    struct Fixture { let until: String; let afterBody: [String: Any]; let cases: [[String: Any]] }

    static func fixture() throws -> Fixture {
        let url = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/pin-phone-grace-vectors.json")
        let json = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
        return Fixture(until: json["pinPhonesUntil"] as! String, afterBody: json["afterBody"] as! [String: Any],
                       cases: json["cases"] as! [[String: Any]])
    }

    private var saved: (host: String, port: Int, pin: String, paired: Bool, sample: Bool, identity: String,
                        device: DeviceKey.Credential?)?

    override func setUp() {
        let s = ConnectionSettings()
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.macIdentityKey, s.device)
        StubMac.reset()
        ConnectionSettings.resetPinPairingRetired()
    }

    override func tearDown() {
        if let saved {
            let s = ConnectionSettings()
            s.host = saved.host; s.port = saved.port; s.pin = saved.pin; s.isPaired = saved.paired
            s.isSampleShop = saved.sample; s.macIdentityKey = saved.identity; s.device = saved.device
            s.signedOutByMac = false; s.needsPairAgain = false
        }
        StubMac.reset()
        ConnectionSettings.resetPinPairingRetired()
    }

    private func pinPhone() -> ConnectionSettings {
        let s = ConnectionSettings()
        s.host = "khayt-stub.invalid"; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.macIdentityKey = StubMac.identity.publicKey.rawRepresentation.base64EncodedString()
        s.device = nil
        return s
    }

    func testThePhoneReadsTheServersDateAndRefusal() throws {
        let f = try Self.fixture()
        let until = try XCTUnwrap(PinPhoneGrace.parse(f.until))
        let body = try JSONSerialization.data(withJSONObject: f.afterBody)
        XCTAssertEqual(KhaytAPIClient.pairingReason(body), PinPhoneGrace.reason)
        guard case .pairByNumberRequired = KhaytAPIClient.unauthorizedKind(body) else {
            return XCTFail("the 401 after the date is not a wrong PIN")
        }
        let url = URL(string: "http://khayt-stub.invalid/api/queue")!
        let refusal = HTTPURLResponse(url: url, statusCode: 401, httpVersion: nil, headerFields: nil)!
        XCTAssertEqual(PinPhoneGrace.pairBy(refusal, body: body), until, "the 401's own pairBy")
        for c in f.cases {
            let expect = c["expect"] as! [String: Any]
            guard let pairBy = expect["pairBy"] as? String else { continue }
            let answer = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                         headerFields: [PinPhoneGrace.header: pairBy])!
            XCTAssertEqual(PinPhoneGrace.pairBy(answer, body: Data("[]".utf8)), until, c["name"] as? String ?? "")
        }
        let plain = HTTPURLResponse(url: url, statusCode: 401, httpVersion: nil, headerFields: nil)!
        XCTAssertNil(PinPhoneGrace.pairBy(plain, body: Data(#"{"error":"unauthorized"}"#.utf8)), "a wrong PIN has no date")
    }

    /// During the grace: answered as today, and the strip offers pairing by
    /// number with the date, once.
    func testDuringTheGraceTheStripSaysByWhen() async throws {
        let f = try Self.fixture()
        let s = pinPhone()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        StubMac.pinGrace = (f.until, false, f.afterBody)
        _ = try await api.fetchQueue()
        XCTAssertEqual(s.pairByDate, PinPhoneGrace.parse(f.until))
        XCTAssertTrue(s.pairsByNumberOnly, "a Mac with a date pairs by number: no PIN pairing offered")
        XCTAssertTrue(s.offerPairByNumber)
        s.dismissPairByNumberOffer()
        _ = try await api.fetchQueue()
        XCTAssertFalse(s.offerPairByNumber, "the same date: Not now holds")
        XCTAssertEqual(s.pin, "12345678")
    }

    /// A strip dismissed before the Mac had a date comes back once with it.
    func testANewDateOffersTheStripOnceMore() async throws {
        let f = try Self.fixture()
        let s = pinPhone()
        s.markPairsByNumberOnly(); s.offerPairingByNumberOnce(); s.dismissPairByNumberOffer()
        XCTAssertFalse(s.offerPairByNumber)
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        StubMac.pinGrace = (f.until, false, f.afterBody)
        _ = try await api.fetchQueue()
        XCTAssertTrue(s.offerPairByNumber)
    }

    /// After the date: "pair again by number", never a wrong PIN, and the PIN
    /// is kept (the Mac answered before reading it).
    func testAfterTheDateThePhoneIsAskedToPairByNumberAndKeepsItsPin() async throws {
        let f = try Self.fixture()
        let s = pinPhone()
        let api = KhaytAPIClient(settings: s, protocols: [StubMac.self], withBook: false)
        StubMac.pinGrace = (f.until, true, f.afterBody)
        do {
            _ = try await api.fetchQueue()
            XCTFail("let in after the date")
        } catch KhaytAPIError.pairByNumberRequired {
            // expected
        } catch {
            XCTFail("read as \(error), not as pair by number")
        }
        XCTAssertEqual(s.pin, "12345678", "the PIN is not dropped")
        XCTAssertEqual(s.macIdentityKey, StubMac.identity.publicKey.rawRepresentation.base64EncodedString())
        XCTAssertTrue(s.isPaired)
        XCTAssertEqual(s.pairByDate, PinPhoneGrace.parse(f.until))
        XCTAssertTrue(s.pairsByNumberOnly)
        XCTAssertEqual(KhaytAPIError.pairByNumberRequired.localizedDescription, L10n.tr("pair.by_number.title"))
    }

    /// A phone paired by number signs: no date, no strip.
    func testASignedPhoneLearnsNoDate() {
        let s = pinPhone()
        s.device = DeviceKey.Credential(deviceId: "dev_1", key: Data(repeating: 1, count: 32).base64EncodedString(),
                                        identityKey: s.macIdentityKey)
        s.learnPairBy(Date().addingTimeInterval(86_400))
        XCTAssertNil(s.pairByDate)
        XCTAssertFalse(s.offerPairByNumber)
        s.device = nil
    }

    func testUnpairingForgetsTheDate() {
        let s = pinPhone()
        s.learnPairBy(Date().addingTimeInterval(86_400))
        XCTAssertNotNil(s.pairByDate)
        s.unpair()
        XCTAssertNil(s.pairByDate)
    }
}
