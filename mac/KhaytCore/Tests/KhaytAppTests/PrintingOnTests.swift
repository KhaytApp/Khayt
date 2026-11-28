import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Page 29, frame 5: the job sheet names the printer a PRINTING job is on, so
/// its finish photo and time-lapse find it (`print-finish-photo.jobFor` matches
/// a finished print to a job by machine).
struct PrintingOnTests {

    @Test("only a printing job's changed, chosen printer is written")
    func which() {
        #expect(JobSheet.printer(was: "", chosen: "M1", printing: true) == "M1")
        #expect(JobSheet.printer(was: "M1", chosen: "M2", printing: true) == "M2")
        #expect(JobSheet.printer(was: "M1", chosen: "M1", printing: true) == nil, "unchanged writes nothing")
        #expect(JobSheet.printer(was: "", chosen: "", printing: true) == nil, "not chosen writes nothing")
        #expect(JobSheet.printer(was: "", chosen: "M1", printing: false) == nil, "a job not printing has no row")
    }

    @Test("the printer is written in the sheet's one save, and only onto a job still printing")
    func written() async throws {
        let engine = try KhaytEngine()
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let printing: JSONValue = .object(["id": .string("j1"), "project": .string("Sphere bolt"),
                                           "status": .string("printing"), "price": .number(40)])
        var save = Shop.JobSave()
        save.printingOn = "MACH-u1"
        #expect(!save.isEmpty, "a printer alone is something to save")
        let out = try await Shop.jobSaved(printing, save, clients: [], settings: [:], engine: engine,
                                          refusals: [:], now: now)
        guard case .object(let o) = out else { Issue.record("not an object"); return }
        #expect(o["machineId"] == .string("MACH-u1"))
        #expect(o["status"] == .string("printing"), "the status is not touched")
        #expect(o["printRuns"] == nil, "choosing a printer is not a send")

        // It stopped printing after the sheet opened: the printer is left alone.
        let done: JSONValue = .object(["id": .string("j1"), "status": .string("post")])
        #expect(try await Shop.jobSaved(done, save, clients: [], settings: [:], engine: engine,
                                        refusals: [:], now: now) == done)
    }

    @Test("the job the finish edge finds is the one given this printer")
    func finishFindsIt() async throws {
        let engine = try KhaytEngine()
        let log: [JSONValue] = [.object(["id": .string("j1"), "status": .string("printing"), "machineId": .string("MACH-u1")])]
        #expect(try await engine.printFinishJob(printLog: log, machineId: "MACH-u1", filename: "SB_SPHERE_BOLT.gcode") == "j1")
    }

    @Test("the row is in the sheet the app opens, not the retired one")
    @MainActor func liveSheet() throws {
        #expect(MenuCoverageTests.source("JobSheet.swift").contains("label(\"mac.printing_on\")"))
        #expect(!MenuCoverageTests.source("EditJobSheet.swift").contains("mac.printing_on"))
    }
}
