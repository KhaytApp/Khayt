import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// UI review Dec 13, B1/B2: the off-site backup pane said "Sign in to turn this on" with nowhere to sign in,
/// offered a switch that could not work, and showed two amber blockers at once.
@MainActor
struct OffsiteSignInTests {

    @Test("B1: the switch is held off while there is no key, and one already on can still be turned off")
    func switchRule() {
        #expect(OffsiteBackupSettings.switchLocked(keyMissing: true, enabled: false))
        #expect(!OffsiteBackupSettings.switchLocked(keyMissing: true, enabled: true))
        #expect(!OffsiteBackupSettings.switchLocked(keyMissing: false, enabled: false))
    }

    @Test("B1: Sign in is offered when this Mac is not signed in, not when its key is only locked")
    func signInRule() {
        #expect(OffsiteBackupSettings.offersSignIn(keyMissing: true, cloudConnected: false))
        #expect(!OffsiteBackupSettings.offersSignIn(keyMissing: true, cloudConnected: true))
        #expect(!OffsiteBackupSettings.offersSignIn(keyMissing: false, cloudConnected: false))
    }

    @Test("B2: one blocker at a time, the key first")
    func oneBlocker() {
        #expect(!OffsiteBackupSettings.showsSummary(ready: false, keyMissing: true), "no folder warning under the key's")
        #expect(OffsiteBackupSettings.showsSummary(ready: false, keyMissing: false))
        #expect(OffsiteBackupSettings.showsSummary(ready: true, keyMissing: true), "where it goes is still said")
    }

    @Test("the words: a button that names the service, and a sentence that no longer asks for one it lacked")
    func words() async throws {
        let engine = try KhaytEngine()
        let en = Words(); await en.load("en", engine: engine)
        let ar = Words(); await ar.load("ar", engine: engine)
        #expect(en.callIt("mac.offsite_sign_in") == "Sign in to Khayt Cloud")
        #expect(ar.callIt("mac.offsite_sign_in") == "تسجيل الدخول إلى سحابة خيط")
        #expect(!en.callIt("mac.offsite_needs_cloud").contains("Sign in to turn this on"))
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp/OffsiteBackupSettings.swift"), encoding: .utf8)
        #expect(src.contains("CloudSignInSheet(shop: shop)"))
    }
}
