import XCTest
import UserNotifications
@testable import KhaytCompanion

/// The Notifications switches reach Apple's pushes too (found by the Website
/// lane; Dev Hub, Dec 6): what is off is mirrored into the App Group for the
/// alerts extension, which shows it redacted, and sent to khayt-cloud with
/// the push token (`notifyOff`) so the cloud stops sending it.
@MainActor
final class NotifySwitchesTests: XCTestCase {
    override func setUp() { PushCloud.reset() }
    override func tearDown() { PushCloud.reset() }

    func testEachSwitchCoversItsKinds() {
        XCTAssertEqual(NotifySwitches.off(printDone: true, queue: true, lowStock: true, overdue: true), [])
        XCTAssertEqual(NotifySwitches.off(printDone: false, queue: true, lowStock: true, overdue: true), ["print-finished"])
        XCTAssertEqual(NotifySwitches.off(printDone: true, queue: false, lowStock: false, overdue: false),
                       ["due-today", "intake", "low-stock", "overdue"])
    }

    func testTheExtensionReadsWhatIsOff() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "notify-switches-\(UUID().uuidString)"))
        NotifySwitches.write(["low-stock"], to: defaults)
        XCTAssertTrue(NotifySwitches.isOff("low-stock", defaults: defaults))
        XCTAssertFalse(NotifySwitches.isOff("print-finished", defaults: defaults))
        XCTAssertFalse(NotifySwitches.isOff("", defaults: defaults))
    }

    func testARedactedAlertSaysNothingOfTheShop() {
        let c = UNMutableNotificationContent()
        c.title = "Bracket set · Ward"; c.subtitle = "Bambu X1C"; c.body = "Finished in 3 h 12 min"
        c.userInfo = ["k": ["kind": "print-finished", "shop": "A"]]
        NotifySwitches.redact(c)
        XCTAssertFalse(c.title.contains("Bracket") || c.body.contains("Finished") || !c.subtitle.isEmpty)
        XCTAssertEqual(c.interruptionLevel, .passive)
        XCTAssertNotNil(c.userInfo["k"], "the tap routing stays")
    }

    func testTheCloudIsToldWhatIsOff() async {
        let settings = ConnectionSettings()
        let was = (settings.notifyPrintDone, settings.notifyLowStock)
        defer { settings.notifyPrintDone = was.0; settings.notifyLowStock = was.1 }
        settings.notifyPrintDone = false
        settings.notifyLowStock = true
        let api = KhaytAPIClient(settings: settings, withBook: false)
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [PushCloud.self]
        api.pushSession = URLSession(configuration: config)
        api.setCloudForTesting(CloudSession(url: "https://cloud.test", shopId: "A", token: "tok", dek: Data(count: 32),
                                            role: "owner", seenRev: nil))
        defer { api.setCloudForTesting(nil) }
        await api.didReceivePushToken(Data([1, 2, 3]))
        let off = PushCloud.bodies.last?["notifyOff"] as? [String]
        XCTAssertNotNil(off)
        XCTAssertTrue(off?.contains("print-finished") ?? false)
        XCTAssertFalse(off?.contains("low-stock") ?? true)
    }
}
