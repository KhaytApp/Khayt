import XCTest
@testable import KhaytCompanion

/// The camera on the shop's Wi-Fi (Dev Hub, Dec 18): a U1 rewrites its still
/// about every 2 s, so the page asks every 2 s and full screen every second,
/// a frame that has not moved is not read again, and the Mac keeps the U1's
/// camera awake while the page is open — never the phone itself.
final class CameraPollTests: XCTestCase {

    func testTheRatesFollowTheU1() {
        XCTAssertEqual(CameraPoll.pageEvery, .seconds(2))
        XCTAssertEqual(CameraPoll.liveEvery, .seconds(1))
        // The Mac holds a lease 90 s per call: renewed with room to spare.
        XCTAssertLessThan(CameraPoll.awakeEvery, .seconds(90))
    }

    func testAFrameIsReadOnlyWhenItMoved() {
        let t1 = "Fri, 18 Dec 2026 16:26:58 GMT", t2 = "Fri, 18 Dec 2026 16:27:00 GMT"
        XCTAssertTrue(CameraPoll.isNew(lastModified: t1, shown: nil, haveFrame: false), "nothing on screen yet")
        XCTAssertFalse(CameraPoll.isNew(lastModified: t1, shown: t1, haveFrame: true))
        XCTAssertTrue(CameraPoll.isNew(lastModified: t2, shown: t1, haveFrame: true))
        XCTAssertTrue(CameraPoll.isNew(lastModified: nil, shown: t1, haveFrame: true), "no header: always read")
        XCTAssertTrue(CameraPoll.isNew(lastModified: "", shown: "", haveFrame: true))
    }

    func testTheMacsAwakeAnswers() {
        func say(_ status: Int, _ body: String) -> KhaytAPIClient.CameraAwake {
            KhaytAPIClient.cameraAwake(status: status, body: Data(body.utf8))
        }
        XCTAssertEqual(say(200, #"{"ok":true,"until":"2026-12-18T16:28:30Z"}"#), .kept)
        XCTAssertEqual(say(200, #"{"ok":false,"reason":"unreachable"}"#), .unreachable)
        XCTAssertEqual(say(200, #"{"ok":true,"needed":false}"#), .notNeeded)
        XCTAssertEqual(say(404, #"{"reason":"no-machine"}"#), .unsupported)
        XCTAssertEqual(say(404, ""), .unsupported, "an older Mac, or the desktop")
        XCTAssertEqual(say(403, #"{"reason":"role-scope"}"#), .unsupported)
        XCTAssertEqual(say(500, ""), .unanswered)
        XCTAssertEqual(say(200, "not json"), .unanswered)
    }

    func testOnlyAnAnswerThatCanChangeIsAskedAgain() {
        XCTAssertTrue(KhaytAPIClient.CameraAwake.kept.asksAgain)
        XCTAssertTrue(KhaytAPIClient.CameraAwake.unreachable.asksAgain, "the printer may come back")
        XCTAssertTrue(KhaytAPIClient.CameraAwake.unanswered.asksAgain)
        XCTAssertFalse(KhaytAPIClient.CameraAwake.notNeeded.asksAgain)
        XCTAssertFalse(KhaytAPIClient.CameraAwake.unsupported.asksAgain)
    }
}
