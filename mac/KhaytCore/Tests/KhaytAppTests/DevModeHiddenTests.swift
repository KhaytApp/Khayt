import Foundation
import Testing
@testable import KhaytApp

/// Item 25 (Turki, Dec 5): developer mode is for developers only — its switch
/// is hidden unless a hidden setting asks for it, and never hidden while on.
struct DevModeHiddenTests {

    static func defaults() throws -> (UserDefaults, String) {
        let suite = "khayt.test.devmode.\(UUID().uuidString)"
        return (try #require(UserDefaults(suiteName: suite)), suite)
    }

    @Test("hidden by default; shown by the hidden setting or KHAYT_DEVELOPER=1; never hidden while on")
    func revealedOnlyWhenAsked() throws {
        let (d, suite) = try Self.defaults()
        defer { d.removePersistentDomain(forName: suite) }
        #expect(!DevConnectors.revealed(environment: [:], defaults: d), "a shop sees the developer switch")
        d.set(true, forKey: DevConnectors.revealKey)
        #expect(DevConnectors.revealed(environment: [:], defaults: d))
        d.removeObject(forKey: DevConnectors.revealKey)
        #expect(DevConnectors.revealed(environment: ["KHAYT_DEVELOPER": "1"], defaults: d))
        #expect(!DevConnectors.revealed(environment: ["KHAYT_DEVELOPER": "true"], defaults: d))
        // Already on (set before this change): the switch stays, so it can be turned off.
        d.set(true, forKey: DevConnectors.modeKey)
        #expect(DevConnectors.revealed(environment: [:], defaults: d))
    }

    @Test("the switch and its hint sit behind the hidden setting in Settings ▸ Integrations")
    func switchIsBehindIt() throws {
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp/ConnectorSettings.swift"), encoding: .utf8)
        let gate = try #require(src.range(of: "if revealDev || devMode || DevConnectors.revealed() {"))
        let toggle = try #require(src.range(of: #"Toggle(shop.words.callIt("plg.dev_mode")"#))
        #expect(gate.upperBound < toggle.lowerBound)
        #expect(src.components(separatedBy: #"Toggle(shop.words.callIt("plg.dev_mode")"#).count == 2, "a second, ungated switch")
    }
}
