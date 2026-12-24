import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A machine's page: which job is on it, which comes next, and what their lines say.
final class PrinterPageTests: XCTestCase {

    private var language: AppLanguage!
    override func setUp() { super.setUp(); language = L10n.currentLanguage; L10n.setLanguage(.en) }
    override func tearDown() { L10n.setLanguage(language); super.tearDown() }

    private let now: Date = {
        var c = DateComponents(); c.year = 2026; c.month = 12; c.day = 24; c.hour = 12
        return Calendar.gregorianHere.date(from: c)!
    }()

    private func machine(_ id: String, _ name: String) -> MachineInfo {
        MachineInfo(id: id, name: name, type: nil, status: nil, hasPrinterApi: true)
    }
    private func job(_ id: String, _ status: String, _ fields: [String: String]) -> JSONValue {
        .object(["id": .string(id), "status": .string(status)].merging(fields.mapValues { .string($0) }) { $1 })
    }
    private func open(_ jobs: [JSONValue], _ machines: [MachineInfo]) -> OpenJobs {
        OpenJobs(printLog: jobs, machines: machines, now: now, zone: .current)
    }

    func testTheNextJobIsTheFirstThatWaitsAndIsGivenToThisMachine() {
        let shop = open([
            job("later", "pending", ["machineId": "m1", "dueDate": "2026-12-30"]),
            job("held", "on_hold", ["machineId": "m1", "dueDate": "2026-12-20"]),
            job("qc", "qc", ["machineId": "m1", "dueDate": "2026-12-20"]),
            job("on", "printing", ["machineId": "m1", "dueDate": "2026-12-20"]),
            job("late", "queued", ["machineId": "m1", "dueDate": "2026-12-23"]),
            job("other", "pending", ["machineId": "m2", "dueDate": "2026-12-01"]),
        ], [machine("m1", "X1C"), machine("m2", "MK4"), machine("m3", "Saturn")])
        XCTAssertEqual(shop.next, ["m1": "late", "m2": "other"], "m3 has none")
        XCTAssertEqual(PrinterPage.current(shop.jobs, on: "m1")?.id, "on")
        XCTAssertNil(PrinterPage.current(shop.jobs, on: "m2"))
    }

    /// A retired machine still counts: its name may be the one a job names.
    func testANameTwoMachinesShareGivesTheJobToNeither() {
        let jobs = [job("a", "pending", ["machine": "X1C"])]
        XCTAssertEqual(open(jobs, [machine("m1", "X1C")]).next, ["m1": "a"])
        XCTAssertEqual(open(jobs, [machine("m1", "X1C"), machine("old", "X1C")]).next, [:])
    }

    /// A computer over Wi-Fi does not say enough to know: the page then says nothing of the next job.
    func testAListAsAComputerSentItNamesNoNextJob() {
        XCTAssertNil(OpenJobs(asSent: []).next)
    }

    func testTwoPrintingJobsOnOneMachineAreNotGuessedBetween() {
        let shop = open([job("a", "printing", ["machineId": "m1"]), job("b", "printing", ["machineId": "m1"])],
                        [machine("m1", "X1C")])
        XCTAssertNil(PrinterPage.current(shop.jobs, on: "m1"))
    }

    func testTheNextJobsLine() {
        let shop = open([
            job("next", "pending", ["machineId": "m1", "dueDate": "2026-12-30"]),
            job("today", "pending", ["machineId": "m1", "dueDate": "2026-12-24"]),
            job("late", "pending", ["machineId": "m1", "dueDate": "2026-12-22"]),
            job("none", "pending", ["machineId": "m1"]),
        ], [machine("m1", "X1C")])
        func line(_ id: String, _ material: String?) -> String {
            PrinterPage.nextLine(shop.jobs.first { $0.id == id }!, place: shop.places?[id], material: material, today: now)
        }
        XCTAssertEqual(line("next", "PETG"), ["Due Wed, Dec 30", "PETG"].joinedLine())
        XCTAssertEqual(line("today", "PETG"), ["Due today", "PETG"].joinedLine())
        XCTAssertEqual(line("late", nil), "2 days late")
        XCTAssertEqual(line("none", nil), "")
    }
}
