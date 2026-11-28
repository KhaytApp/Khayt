import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Page 29, frame 5: Edit Job names the printer a PRINTING job is on, so its
/// finish photo and time-lapse find it (`print-finish-photo.jobFor` matches a
/// finished print to a job by machine).
struct PrintingOnTests {

    @Test("only a printing job's changed, chosen printer is written")
    func which() {
        #expect(EditJobSheet.printer(was: nil, chosen: "M1", printing: true) == "M1")
        #expect(EditJobSheet.printer(was: "M1", chosen: "M2", printing: true) == "M2")
        #expect(EditJobSheet.printer(was: "M1", chosen: "M1", printing: true) == nil, "unchanged writes nothing")
        #expect(EditJobSheet.printer(was: nil, chosen: "", printing: true) == nil, "not chosen writes nothing")
        #expect(EditJobSheet.printer(was: nil, chosen: "M1", printing: false) == nil, "a job not printing has no row")
    }

    @Test("the printer is written in the same edit as the rest, and only onto a job still printing")
    func written() async throws {
        let engine = try KhaytEngine()
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let printing: JSONValue = .object(["id": .string("j1"), "project": .string("Sphere bolt"),
                                           "status": .string("printing"), "price": .number(40)])
        let both = try await Shop.jobEdited(printing, fields: ["project": .string("Sphere bolt v2")], nonBusiness: nil,
                                            printingOn: "MACH-u1", settings: [:], engine: engine, now: now, editId: "E1")
        guard case .object(let b) = both else { Issue.record("not an object"); return }
        #expect(b["machineId"] == .string("MACH-u1"))
        #expect(b["project"] == .string("Sphere bolt v2"))
        #expect(b["status"] == .string("printing"), "the status is not touched")
        #expect(b["printRuns"] == nil, "choosing a printer is not a send")

        // It stopped printing after the sheet opened: the printer is left alone.
        let done: JSONValue = .object(["id": .string("j1"), "status": .string("post")])
        #expect(try await Shop.jobEdited(done, fields: [:], nonBusiness: nil, printingOn: "MACH-u1",
                                         settings: [:], engine: engine, now: now, editId: "E2") == done)
        // Nothing chosen: untouched.
        #expect(try await Shop.jobEdited(printing, fields: [:], nonBusiness: nil, printingOn: nil,
                                         settings: [:], engine: engine, now: now, editId: "E3") == printing)
    }

    @Test("the job the finish edge finds is the one given this printer")
    func finishFindsIt() async throws {
        let engine = try KhaytEngine()
        let log: [JSONValue] = [.object(["id": .string("j1"), "status": .string("printing"), "machineId": .string("MACH-u1")])]
        #expect(try await engine.printFinishJob(printLog: log, machineId: "MACH-u1", filename: "SB_SPHERE_BOLT.gcode") == "j1")
    }
}
