import XCTest
@testable import KhaytCompanion

/// The waits that used to hang now fail, naming what never came (Dec 17).
final class TimedWaitTests: XCTestCase {
    func testAHoldNobodyReachesFailsInsteadOfHanging() async {
        let started = Date()
        XCTExpectFailure("the hold is never reached") {
            $0.compactDescription.contains("never reached the hold never-reached")
        }
        await Hold("never-reached").reached(within: 0.2)
        XCTAssertLessThan(Date().timeIntervalSince(started), 5)
    }

    func testAHoldReachedFirstPassesAtOnce() async {
        let hold = Hold()
        let work = Task { await hold.once() }
        await hold.reached()
        hold.release()
        await work.value
    }

    func testACallbackNobodyCallsFailsInsteadOfHanging() async {
        XCTExpectFailure("the callback never comes") {
            $0.compactDescription.contains("the silent callback did not answer")
        }
        let got: Int? = await TimedWait.value("the silent callback", within: 0.2) { _ in }
        XCTAssertNil(got)
    }

    func testACallbackAnswersOnce() async {
        let got: Int? = await TimedWait.value("the answer") { done in
            DispatchQueue.global().async { done(7); done(8) }
        }
        XCTAssertEqual(got, 7)
    }
}
