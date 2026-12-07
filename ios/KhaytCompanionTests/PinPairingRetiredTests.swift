import XCTest
@testable import KhaytCompanion

/// test/fixtures/pin-pairing-retired-vectors.json: the Mac's and the desktop's answer to
/// `POST /api/devices` once phones pair by number only (item 48 option B). The servers hold to
/// its "cases"; the phone reads its status and body.
final class PinPairingRetiredTests: XCTestCase {
    struct Fixture { let status: Int; let body: Data }

    static func fixture() throws -> Fixture {
        let url = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/pin-pairing-retired-vectors.json")
        let json = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
        let body = try JSONSerialization.data(withJSONObject: json["body"] as! [String: Any])
        return Fixture(status: json["status"] as! Int, body: body)
    }

    func testThePhoneReadsTheRetirementAsTheServersSendIt() throws {
        let f = try Self.fixture()
        XCTAssertEqual(f.status, 410)
        XCTAssertEqual(KhaytAPIClient.pairingReason(f.body), PinPairingRetired.reason)
        XCTAssertTrue(PinPairingRetired.answered(status: f.status, body: f.body))
    }

    func testOnlyThatAnswerIsTheRetirement() throws {
        let f = try Self.fixture()
        XCTAssertFalse(PinPairingRetired.answered(status: 404, body: f.body), "an older Mac's 404 is not it")
        XCTAssertFalse(PinPairingRetired.answered(status: 403, body: f.body))
        XCTAssertFalse(PinPairingRetired.answered(status: 410, body: Data(#"{"reason":"gone"}"#.utf8)))
        XCTAssertFalse(PinPairingRetired.answered(status: 410, body: Data("not json".utf8)))
    }
}
