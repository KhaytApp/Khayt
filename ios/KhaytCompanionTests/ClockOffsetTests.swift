import XCTest
@testable import KhaytCompanion

/// Security review, Dec 9 (LOW 3): an unsigned `device-clock` answer moves the
/// phone's signing clock by at most five minutes.
final class ClockOffsetTests: XCTestCase {
    func testAnUnsignedClockMovesTheSigningClockAtMostFiveMinutes() {
        XCTAssertEqual(KhaytAPIClient.clockOffset(macSays: 1_000_090, phone: 1_000_000), 90)
        XCTAssertEqual(KhaytAPIClient.clockOffset(macSays: 1_000_000 + 3 * 3600, phone: 1_000_000), 300)
        XCTAssertEqual(KhaytAPIClient.clockOffset(macSays: 1_000_000 - 3 * 86_400, phone: 1_000_000), -300)
        XCTAssertEqual(KhaytAPIClient.clockOffset(macSays: .infinity, phone: 1_000_000), 0)
    }
}
