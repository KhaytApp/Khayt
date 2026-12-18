import XCTest
@testable import KhaytCompanion

/// Dec 18: the Machines tab flipped every few seconds between the shop's
/// Wi-Fi answer, from a computer whose printer readings had frozen (Big U1
/// still on an earlier job at 7 %, Baby U1 at 67 % of a print done minutes
/// before), and Khayt Cloud's true picture. The Wi-Fi answer always won, was
/// drawn as LIVE, and started a second "Done" card for Baby U1 on the Lock
/// Screen. Each row says when its printer last answered; that decides.
@MainActor
final class LiveReadingFreshnessTests: XCTestCase {

    private let now = Date(timeIntervalSince1970: 1_797_600_000)

    private func iso(_ d: Date) -> String { ISO8601DateFormatter().string(from: d) }

    private func row(_ id: String, state: String = "Printing", progress: Int, file: String,
                     okAgo: TimeInterval?, error: String? = nil, updatedAgo: TimeInterval? = nil) -> MachineLiveStatus {
        var r = MachineLiveStatus(id: id, name: id, hasPrinterApi: true, state: state, progress: progress,
                                  filename: file, timeRemaining: 600, tempNozzle: 220, tempBed: 35,
                                  error: error, lastUpdated: updatedAgo.map { iso(now.addingTimeInterval(-$0)) },
                                  apiType: "moonraker")
        r.lastOkAt = okAgo.map { iso(now.addingTimeInterval(-$0)) }
        return r
    }

    // MARK: - When a printer was heard

    func testLastOkAtDecidesAndBothSpellingsDecode() throws {
        let ms = now.timeIntervalSince1970 * 1000 - 90_000
        let cloud = try JSONDecoder().decode(MachineLiveStatus.self, from: Data(
            #"{"id":"m1","hasPrinterApi":true,"lastUpdated":\#(Int(ms) + 60_000),"lastOkAt":\#(Int(ms))}"#.utf8))
        XCTAssertEqual(cloud.heardAt?.timeIntervalSince1970 ?? 0, now.timeIntervalSince1970 - 90, accuracy: 1)
        let lan = try JSONDecoder().decode(MachineLiveStatus.self, from: Data(
            #"{"id":"m1","hasPrinterApi":true,"lastOkAt":"\#(iso(now.addingTimeInterval(-30)))"}"#.utf8))
        XCTAssertEqual(lan.heardAt?.timeIntervalSince1970 ?? 0, now.timeIntervalSince1970 - 30, accuracy: 1)
        let fractional = try JSONDecoder().decode(MachineLiveStatus.self, from: Data(
            #"{"id":"m1","hasPrinterApi":true,"lastOkAt":"2026-12-18T16:26:58.123Z"}"#.utf8))
        XCTAssertNotNil(fractional.heardAt)
    }

    func testAnOlderComputersLastUpdatedCountsOnlyWithoutAnError() {
        XCTAssertNotNil(row("m1", progress: 5, file: "a", okAgo: nil, updatedAgo: 10).heardAt)
        XCTAssertNil(row("m1", progress: 5, file: "a", okAgo: nil, error: "No answer", updatedAgo: 10).heardAt,
                     "lastUpdated moves on a failed poll too")
    }

    func testAPrinterNotHeardForThreeMinutesIsNotHeard() {
        XCTAssertTrue(row("m1", progress: 5, file: "a", okAgo: 170).isHeard(now: now))
        XCTAssertFalse(row("m1", progress: 5, file: "a", okAgo: 190).isHeard(now: now))
        XCTAssertFalse(row("m1", progress: 5, file: "a", okAgo: 5 * 3600).isHeard(now: now))
        XCTAssertTrue(row("m1", progress: 5, file: "a", okAgo: nil).isHeard(now: now), "unknown: as before")
    }

    // MARK: - The two answers

    func testTheRowHeardMoreRecentlyWinsWhicheverAnswerItCameIn() {
        let frozenShop = [row("big", progress: 7, file: "Full_Scale_12h45m.gcode", okAgo: 5 * 3600),
                          row("baby", progress: 67, file: "Gems_PLA_36m51s.gcode", okAgo: 5 * 3600)]
        let relayed = [row("big", progress: 39, file: "Object_1_PLA_13h29m.gcode", okAgo: 4),
                       row("baby", state: "Idle", progress: 0, file: "", okAgo: 4)]
        var held = LivePrinters.newer([:], frozenShop)
        held = LivePrinters.newer(held, relayed)
        XCTAssertEqual(held["big"]?.filename, "Object_1_PLA_13h29m.gcode")
        // The frozen answer arrives again: it does not drag the picture back.
        held = LivePrinters.newer(held, frozenShop)
        XCTAssertEqual(held["big"]?.progress, 39)
        XCTAssertEqual(held["baby"]?.state, "Idle")
        // A fresher reading from the shop itself still moves it on.
        held = LivePrinters.newer(held, [row("big", progress: 40, file: "Object_1_PLA_13h29m.gcode", okAgo: 1)])
        XCTAssertEqual(held["big"]?.progress, 40)
    }

    func testRowsThatSayNothingAboutWhenAreTakenAsBefore() {
        let held = LivePrinters.newer(["m1": row("m1", progress: 10, file: "a", okAgo: 2)],
                                      [row("m1", progress: 11, file: "a", okAgo: nil)])
        XCTAssertEqual(held["m1"]?.progress, 11)
    }

    func testAFrozenShopAnswerIsNotOfferedAsLiveAndTheRelayIsTakenOverIt() async {
        final class Box: @unchecked Sendable { var rows: [MachineLiveStatus] = [] }
        let box = Box()
        let live = LivePrinters { LiveSnapshot(printers: box.rows, source: .shop, reportedAt: nil) }
        // The shop's computer, still answering, but its printers last heard hours ago.
        var frozen = row("big", progress: 7, file: "Full_Scale_12h45m.gcode", okAgo: nil)
        frozen.lastOkAt = iso(Date().addingTimeInterval(-5 * 3600))
        box.rows = [frozen]
        await live.refresh()
        XCTAssertTrue(live.isLive)
        XCTAssertNil(live.reading(for: "big"), "never drawn as LIVE")
        // Khayt Cloud's snapshot a moment later: taken over it, row by row.
        var fresh = row("big", progress: 39, file: "Object_1_PLA_13h29m.gcode", okAgo: nil)
        fresh.lastOkAt = iso(Date().addingTimeInterval(-3))
        live.ingest(LiveSnapshot(printers: [fresh], source: .cloud, reportedAt: Date()))
        XCTAssertEqual(live.reading(for: "big")?.progress, 39)
        // The frozen answer comes back on the next poll: the picture stays.
        await live.refresh()
        XCTAssertEqual(live.reading(for: "big")?.progress, 39)
    }

    func testOnlyHeardPrintersMoveALiveActivity() {
        let readings = ["big": row("big", progress: 39, file: "Object_1", okAgo: 3),
                        "baby": row("baby", progress: 67, file: "Gems", okAgo: 5 * 3600)]
        XCTAssertEqual(Set(LivePrinters.heard(readings, now: now).keys), ["big"])
    }

    // MARK: - One card per printer

    func testOfTwoCardsForOnePrinterTheOlderGoes() {
        let t = now
        let extra = PrintActivities.extras([
            (id: "a", machineId: "baby", startedAt: t.addingTimeInterval(-3000)),
            (id: "b", machineId: "baby", startedAt: t.addingTimeInterval(-1500)),
            (id: "c", machineId: "big", startedAt: t.addingTimeInterval(-20000)),
        ])
        XCTAssertEqual(extra, ["a"])
        XCTAssertEqual(PrintActivities.extras([(id: "a", machineId: "baby", startedAt: nil),
                                               (id: "b", machineId: "baby", startedAt: nil)]), ["b"],
                       "no start times: the first is kept")
        XCTAssertTrue(PrintActivities.extras([(id: "a", machineId: "baby", startedAt: nil)]).isEmpty)
    }
}
