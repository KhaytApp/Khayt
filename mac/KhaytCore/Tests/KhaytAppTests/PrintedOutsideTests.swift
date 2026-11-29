import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Page 29, frame 6: "Printed outside Khayt". Against the U1's own bytes
/// (`test/fixtures/u1-history-around-timelapse.json`, `u1-camera-files.json`).
@MainActor
struct PrintedOutsideTests {

    @Test("the printer's history lists every ended print, and only a completed one that has a video gets a time-lapse")
    func fromTheU1() async throws {
        let engine = try KhaytEngine()
        let history = try CameraDiscoveryTests.object("u1-history-around-timelapse.json")
        let files = try CameraDiscoveryTests.object("u1-camera-files.json")
        let prints = await Shop.outsidePrints(history: history, files: files, engine: engine)
        #expect(prints.map(\.id) == ["00004F", "00004E", "00004D"], "newest first, as the printer lists them")
        let lapse = try #require(prints.first { $0.id == "00004E" }?.lapse)
        #expect(lapse.video == "d0de11b4e5a09b4119ca41bdab22300d_PLA_4h29m_20260803192022.mp4")
        #expect(lapse.bytes == 59481447)
        #expect(prints.first { $0.id == "00004F" }?.lapse == nil, "a print with no video beside it gets none")
        let swatch = try #require(prints.first)
        #expect(swatch.status == "completed")
        #expect(swatch.endedAt == Date(timeIntervalSince1970: 1785823749.1607864))
        #expect(abs((swatch.seconds ?? 0) - 1098.49) < 0.01)

        // A camera folder that did not answer: the prints, and no time-lapses.
        let bare = await Shop.outsidePrints(history: history, files: nil, engine: engine)
        #expect(bare.count == 3 && bare.allSatisfy { $0.lapse == nil })
    }

    @Test("a print still running, or a row with no file, is not offered")
    func onlyEnded() async throws {
        let engine = try KhaytEngine()
        func job(_ id: String, _ status: String, _ file: String) -> JSONValue {
            .object(["job_id": .string(id), "status": .string(status), "filename": .string(file), "end_time": .number(0)])
        }
        let history: [String: JSONValue] = ["result": .object(["jobs": .array([
            job("1", "in_progress", "a.gcode"), job("2", "cancelled", "b.gcode"),
            job("3", "error", "c.gcode"), job("4", "completed", ""), .string("junk")])])]
        let prints = await Shop.outsidePrints(history: history, files: nil, engine: engine)
        #expect(prints.map(\.id) == ["2", "3"])
        #expect(prints.first?.endedAt == nil, "an end time of 0 is not 1970")
        #expect(await Shop.outsidePrints(history: [:], files: nil, engine: engine).isEmpty)
    }

    @Test("keeping it writes the printer and the time-lapse, never a second time-lapse, and not the status")
    func kept() {
        let lapse: JSONValue = .object(["video": .string("x.mp4")])
        let job: [String: JSONValue] = ["id": .string("j1"), "status": .string("printing")]
        let out = Shop.keptOutside(job, machineId: "MACH-u1", lapse: lapse)
        #expect(out["machineId"] == .string("MACH-u1"))
        #expect(out["printerTimelapse"] == lapse)
        #expect(out["status"] == .string("printing"), "finishing is the ordinary move, after")
        var had = job; had["printerTimelapse"] = .object(["video": .string("old.mp4")])
        #expect(Shop.keptOutside(had, machineId: "MACH-u1", lapse: lapse)["printerTimelapse"] == had["printerTimelapse"])
        #expect(Shop.keptOutside(job, machineId: "MACH-u1", lapse: nil)["printerTimelapse"] == nil)
        #expect(Shop.keptOutside(job, machineId: "MACH-u1", lapse: .null)["printerTimelapse"] == nil)
    }

    @Test("each row says how it ended, when and for how long, in Western digits in Arabic too")
    func line() async throws {
        let engine = try KhaytEngine()
        let enWords = Words(); await enWords.load("en", engine: engine)
        let arWords = Words(); await arWords.load("ar", engine: engine)
        let p = OutsidePrint(id: "1", filename: "a.gcode", status: "cancelled",
                             endedAt: Date(timeIntervalSince1970: 1_790_000_000), seconds: 180, lapse: nil)
        let en = PrintedOutsideSheet.line(p, enWords)
        #expect(en.hasPrefix("Cancelled "), Comment(rawValue: en))
        let ar = PrintedOutsideSheet.line(p, arWords)
        #expect(ar.hasPrefix("أُلغيت "), Comment(rawValue: ar))
        #expect(DigitsTests.western(ar), Comment(rawValue: ar))
    }

    @Test("it is offered from a job's menu, opened from the window, and only with a printer that keeps a history")
    func wired() {
        #expect(MenuCoverageTests.source("OrdersTable.swift").contains("shop.pendingOutside = Shop.PendingHold(id: job.id"))
        #expect(MenuCoverageTests.source("ShopWindow.swift")
            .contains("shopSheet(item: $shop.pendingOutside) { PrintedOutsideSheet(shop: shop, subject: $0) }"))
        let sheet = MenuCoverageTests.source("Shop+PrintedOutside.swift")
        // Reads only: nothing is posted to the printer.
        #expect(!sheet.contains("post(") && !sheet.contains("httpMethod"))
    }
}
