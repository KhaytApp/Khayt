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

/// Off the shop's Wi-Fi (Dec 18, Turki away): the Mac cannot be reached, and
/// the phone still holds the live answer it stored hours ago. That answer was
/// served as the shop's own ("LIVE 5 s ago") and the relay was never asked.
@MainActor
final class OffWifiLiveTests: XCTestCase {
    private var saved: (String, Int, String, Bool, Bool)?
    private var settings: ConnectionSettings?

    override func tearDown() async throws {
        if let saved, let s = settings { (s.host, s.port, s.pin, s.isPaired, s.isSampleShop) = saved }
        await CompanionCache.shared.clear()
    }

    func testOffWifiNoLANAnswerIsMadeUpAndTheRelayAloneIsLive() async throws {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop)
        s.host = AwayMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        let api = KhaytAPIClient(settings: s, protocols: [AwayMac.self], withBook: false)

        // What the phone remembered from the shop's Wi-Fi, hours ago.
        let old = [MachineLiveStatus(id: "big", name: "Big U1", hasPrinterApi: true, state: "Printing", progress: 7,
                                     filename: "Full_Scale_12h45m.gcode", timeRemaining: 43_320, tempNozzle: 220,
                                     tempBed: 36, error: nil, lastUpdated: nil, apiType: "moonraker")]
        await CompanionCache.shared.store(old, for: "/api/machines/live")

        do {
            _ = try await api.fetchMachinesLive()
            XCTFail("an unreachable Mac gives no live answer, remembered or not")
        } catch {
            XCTAssertTrue(KhaytAPIClient.isUnreachable(error))
        }
        do {
            let snap = try await api.fetchLivePrinters()
            XCTFail("not signed in to the cloud: nothing to show, got \(snap.source)")
        } catch {}

        // The screen's own poll: not live from the shop, and the relay is taken.
        let live = LivePrinters { try await api.fetchLivePrinters() }
        await live.refresh()
        XCTAssertFalse(live.isLive)
        XCTAssertNil(live.reading(for: "big"))
        var relayed = MachineLiveStatus(id: "big", name: "Big U1", hasPrinterApi: true, state: "Printing", progress: 39,
                                        filename: "Object_1_PLA_13h29m.gcode", timeRemaining: 28_320, tempNozzle: 220,
                                        tempBed: 45, error: nil, lastUpdated: nil, apiType: "moonraker")
        relayed.lastOkAt = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-2))
        live.ingest(LiveSnapshot(printers: [relayed], source: .cloud, reportedAt: Date()))
        XCTAssertEqual(live.source, .cloud)
        XCTAssertEqual(live.reading(for: "big")?.filename, "Object_1_PLA_13h29m.gcode")
        // Asked again, the Mac still gives nothing, and the remembered answer stays unused.
        let again = try? await api.fetchMachinesLive()
        XCTAssertNil(again)
    }
}

extension OffWifiLiveTests {
    /// "Test connection" off Wi-Fi: a remembered status said "Connected.
    /// 3 jobs in the queue". It asks the Mac now, or says it cannot.
    func testTestConnectionOffWifiIsNotPassedByARememberedAnswer() async throws {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop)
        s.host = AwayMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        let api = KhaytAPIClient(settings: s, protocols: [AwayMac.self], withBook: false)
        let status = try JSONDecoder().decode(ShopStatus.self, from: Data(#"{"queued":3,"pending":0,"printing":1,"post":0,"qc":0,"completed_today":2}"#.utf8))
        await CompanionCache.shared.store(status, for: KhaytAPIClient.statusPath)
        await CompanionCache.shared.store([QueueOrder](), for: "/api/queue")
        do {
            _ = try await api.validatePairing()
            XCTFail("an unreachable Mac does not test as connected")
        } catch {}
        // The ordinary read still shows the remembered status, labelled by its age.
        let shown = try await api.fetchStatus()
        XCTAssertEqual(shown.queued, 3)
        XCTAssertNotNil(api.servingCachedSince)
    }
}

/// A Mac the phone cannot reach: every request fails as off Wi-Fi.
final class AwayMac: URLProtocol, @unchecked Sendable {
    static let host = "khayt-away.invalid"
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == host }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() { client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet)) }
}
