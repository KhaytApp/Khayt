import XCTest
@testable import KhaytCompanion

/// Every test starts from a phone with nothing paired and no sign-in.
///
/// CI, Dec 14 (#3339): one test hung, xcodebuild relaunched the test host,
/// and the new host started from what the hung test had saved and never
/// tore down: a viewer's cloud sign-in, a role, an address. ~60 tests in
/// unrelated suites then failed with "sign-in is read-only" or "only the
/// owner's phone". This resets the saved state a test can leave behind
/// before every test, so one hang stays one red test. Each test still sets
/// what it needs in its own setUp, which runs after this.
///
/// The principal class of the test bundle (`INFOPLIST_KEY_NSPrincipalClass`).
@objc(KhaytTestIsolation)
final class TestIsolation: NSObject, XCTestObservation {
    override init() {
        super.init()
        XCTestObservationCenter.shared.addTestObserver(self)
    }

    func testCaseWillStart(_ testCase: XCTestCase) {
        MainActor.assumeIsolated { Self.reset() }
    }

    /// What a crashed test can leave saved, synchronously (not `unpair()`,
    /// whose cache clears run later and could land inside the next test).
    @MainActor static func reset() {
        CloudSession.forget()
        PendingRoutes.clearAll()
        let k = ConnectionSettings.Keys.self
        for key in [k.host, k.port, k.paired, k.deviceRole, k.pairedByCode, k.sampleShop,
                    k.signedOutByMac, k.needsPairAgain, k.macIdentity] {
            UserDefaults.standard.removeObject(forKey: key)
        }
        KeychainHelper.delete(k.pinKeychain)
        KeychainHelper.delete(k.deviceKeychain)
        CompanionBook.editsRefused = nil
        #if DEBUG
        KhaytAPIClient.debugReadOnly = false
        #endif
    }
}

final class TestIsolationTests: XCTestCase {
    /// The observer is installed: the bundle's principal class is it.
    func testTheObserverIsTheBundlesPrincipalClass() {
        XCTAssertTrue(Bundle(for: TestIsolation.self).principalClass == TestIsolation.self)
    }

    /// A viewer's sign-in and a role left behind are gone by the next test.
    @MainActor func testWhatAHungTestLeftIsReset() {
        UserDefaults.standard.set("manager", forKey: ConnectionSettings.Keys.deviceRole)
        CompanionBook.editsRefused = "left behind"
        TestIsolation.reset()
        XCTAssertNil(UserDefaults.standard.string(forKey: ConnectionSettings.Keys.deviceRole))
        XCTAssertNil(CompanionBook.editsRefused)
        XCTAssertNil(CloudSession.load())
    }
}
