import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Security review, Dec 9 (LOW 4): the cloud's bearer token goes only on a
/// session that follows a redirect to the same scheme, host and port.
final class BearerSameHostTests: XCTestCase {

    func testTheShopSessionFollowsRedirectsOnlyToTheSameHost() {
        XCTAssertTrue(ShopHTTP.session.delegate is SameHostRedirects)
        let cloud = URL(string: "https://cloud.khaytapp.com/v1/shops/S/events")!
        XCTAssertTrue(SameHostRedirects.allows(from: cloud, to: URL(string: "https://cloud.khaytapp.com/v1/other")!))
        XCTAssertFalse(SameHostRedirects.allows(from: cloud, to: URL(string: "https://evil.example/v1/shops/S/events")!))
        XCTAssertFalse(SameHostRedirects.allows(from: cloud, to: URL(string: "http://cloud.khaytapp.com/v1/shops/S/events")!))
    }

    /// Every place that sends the cloud's token uses that session, never `URLSession.shared`.
    func testNothingThatSendsTheTokenUsesTheSharedSession() throws {
        let services = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("KhaytCompanion/Services")
        for name in ["PrinterControl.swift", "CloudSync.swift", "LiveChannel.swift"] {
            let text = try String(contentsOf: services.appendingPathComponent(name), encoding: .utf8)
            XCTAssertFalse(text.contains("URLSession.shared"), name)
        }
    }
}
