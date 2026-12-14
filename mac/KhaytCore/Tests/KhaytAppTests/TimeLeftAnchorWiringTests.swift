import Foundation
import Testing
@testable import KhaytApp

/// The Mac's printer card reads `readings`, not the merged poll cache, so the count-down
/// (`TimeLeftAnchor`, the vectors in KhaytCoreTests) has to be applied where a reading is
/// written, before the card, the band, the kiosk and the phones' Live Activities see it.
@MainActor
struct TimeLeftAnchorWiringTests {

    @Test("PrinterWatch counts time left down before it records the reading")
    func appliedBeforeTheReading() throws {
        let text = MenuCoverageTests.source("PrinterWatch.swift")
        let apply = try #require(text.range(of: "TimeLeftAnchor.apply(timeLeftAnchors[machine.id]"))
        let store = try #require(text.range(of: "readings[machine.id] = Reading(status: status, problem: nil"))
        #expect(apply.lowerBound < store.lowerBound, "applied before the reading is written")
        #expect(text.contains("status.timeRemaining = ticked.timeRemaining"))
        #expect(text.contains("timeLeftAnchors[machine.id] = ticked.anchor"))
        let live = try #require(text.range(of: "shop.liveActivityHeard(machine, status: status)"))
        #expect(store.lowerBound < live.lowerBound, "the phones get the counted-down figure too")
    }
}
