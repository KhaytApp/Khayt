import XCTest
@testable import KhaytCompanion

/// The waits that used to hang now give up (Dec 17). `failing: false`: what
/// the test would have failed with is the return value here, because
/// XCTExpectFailure does not follow an await.
final class TimedWaitTests: XCTestCase {
    func testAHoldNobodyReachesGivesUpInsteadOfHanging() async {
        let started = Date()
        let came = await Hold("never-reached").reached(within: 0.2, failing: false)
        XCTAssertFalse(came)
        XCTAssertLessThan(Date().timeIntervalSince(started), 5)
    }

    func testAHoldReachedFirstPassesAtOnce() async {
        let hold = Hold()
        let work = Task { await hold.once() }
        let came = await hold.reached()
        XCTAssertTrue(came)
        hold.release()
        await work.value
    }

    func testACallbackNobodyCallsGivesUpInsteadOfHanging() async {
        let started = Date()
        let got: Int? = await TimedWait.value("the silent callback", within: 0.2, failing: false) { _ in }
        XCTAssertNil(got)
        XCTAssertLessThan(Date().timeIntervalSince(started), 5)
    }

    func testACallbackAnswersOnce() async {
        let got: Int? = await TimedWait.value("the answer") { done in
            DispatchQueue.global().async { done(7); done(8) }
        }
        XCTAssertEqual(got, 7)
    }
}
