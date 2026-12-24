import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Today's one list: which jobs and printers are in it, in what order, and what each line says.
final class TodayWorkTests: XCTestCase {

    private var language: AppLanguage!
    override func setUp() { super.setUp(); language = L10n.currentLanguage; L10n.setLanguage(.en) }
    override func tearDown() { L10n.setLanguage(language); super.tearDown() }

    private let now: Date = {
        var c = DateComponents(); c.year = 2026; c.month = 12; c.day = 24; c.hour = 9
        return Calendar.gregorianHere.date(from: c)!
    }()

    private let machines = [MachineInfo(id: "m1", name: "Bambu X1C", type: nil, status: nil, hasPrinterApi: true),
                            MachineInfo(id: "m2", name: "Bambu A1", type: nil, status: nil, hasPrinterApi: true)]

    private func job(_ id: String, _ status: String, due: String? = nil, _ more: [String: String] = [:]) -> JSONValue {
        var o: [String: JSONValue] = ["id": .string(id), "status": .string(status), "project": .string("Job " + id),
                                      "client": .string("Acme")]
        if let due { o["dueDate"] = .string(due) }
        return .object(o.merging(more.mapValues { .string($0) }) { $1 })
    }

    private func reading(_ id: String, state: String = "idle", waiting: [String] = [], problems: [PrinterProblem] = []) -> MachineLiveStatus {
        var live = MachineLiveStatus(id: id, name: nil, hasPrinterApi: true, state: state, progress: nil, filename: nil,
                                     timeRemaining: nil, tempNozzle: nil, tempBed: nil, error: nil, lastUpdated: nil, apiType: nil)
        live.waiting = waiting.map { WaitingReason(reason: $0, since: nil) }
        live.problems = problems
        return live
    }

    private func work(_ jobs: [JSONValue], _ live: [MachineLiveStatus] = []) -> TodayWork {
        let open = OpenJobs(printLog: jobs, machines: machines, now: now, zone: .current)
        return TodayWork(jobs: open, machines: machines, reading: { id in live.first { $0.id == id } }, now: now)
    }

    func testLateThenOnHoldThenDueToday() {
        let w = work([
            job("held", "on_hold", due: "2026-12-30"),
            job("today", "pending", due: "2026-12-24"),
            job("late", "pending", due: "2026-12-22"),
            job("heldlate", "on_hold", due: "2026-12-23"),
            job("next", "pending", due: "2026-12-28"),
            job("none", "pending"),
        ])
        XCTAssertEqual(w.lateOrHeld.map(\.id), ["late", "heldlate", "held"])
        XCTAssertEqual(w.lateOrHeld.map(\.why), [.late, .late, .onHold])
        XCTAssertEqual(w.dueToday.map(\.id), ["today"])
        XCTAssertEqual(w.late, 2, "one on hold that is not late is not counted as late")
        XCTAssertTrue(w.lateOrHeld[0].detail.hasPrefix("2 days late"), w.lateOrHeld[0].detail)
        XCTAssertTrue(w.lateOrHeld[1].detail.contains("On hold"), "late and on hold says both")
        XCTAssertTrue(w.lateOrHeld[2].detail.contains("Acme"))
    }

    /// Urgent without a date counts as due today, and nothing else without a date does.
    func testAnUrgentJobWithoutADateIsInToday() {
        XCTAssertEqual(work([job("u", "pending", ["priorityLevel": "urgent"]), job("h", "pending", ["priorityLevel": "high"])])
            .dueToday.map(\.id), ["u"])
    }

    /// Over Wi-Fi a computer's list has no places: the days are still read.
    func testAListAsAComputerSentIt() {
        func order(_ id: String, _ due: Int) -> QueueOrder {
            let day = Calendar.gregorianHere.date(byAdding: .day, value: due, to: Date())!
            let p = Calendar.gregorianHere.dateComponents([.year, .month, .day], from: day)
            return QueueOrder(id: id, project: nil, client: nil, status: "pending", machine: nil, machineId: nil,
                              dueDate: String(format: "%04d-%02d-%02d", p.year!, p.month!, p.day!), priority: nil)
        }
        let w = TodayWork(jobs: OpenJobs(asSent: [order("next", 3), order("today", 0), order("late", -2)]))
        XCTAssertEqual(w.lateOrHeld.map(\.id), ["late"])
        XCTAssertEqual(w.dueToday.map(\.id), ["today"])
    }

    func testThePrintersThatWait() {
        let w = work([job("on", "printing", ["machineId": "m1", "jobNumber": "S-1039"])],
                     [reading("m1", waiting: ["print-to-take-off", "bed-to-clear"]), reading("m2", waiting: ["bed-to-clear"])])
        XCTAssertEqual(w.atPrinters.map(\.title), ["Bambu X1C has finished", "Bambu A1: bed to clear"], "one row for each machine")
        XCTAssertTrue(w.atPrinters[0].detail.contains("Job on"))
        XCTAssertEqual(w.atPrinters.map(\.clear), ["Taken off", "Bed is clear"])
        XCTAssertEqual(work([], [reading("m1", waiting: ["filament-runout"])]).atPrinters.map(\.clear), [nil],
                       "a tap can't load filament")
        XCTAssertTrue(work([], [reading("m1")]).atPrinters.isEmpty)
    }

    func testTheGreeting() {
        XCTAssertNil(work([]).sentence)
        XCTAssertEqual(work([job("a", "pending", due: "2026-12-22")]).sentence, "1 job is late.")
        let w = work([job("a", "pending", due: "2026-12-22"), job("b", "pending", due: "2026-12-24"), job("c", "qc", due: "2026-12-24")],
                     [reading("m2", waiting: ["bed-to-clear"])])
        XCTAssertEqual(w.sentence, "1 job is late, 2 jobs are due today, and 1 printer waits for you.")
        L10n.setLanguage(.ar)
        XCTAssertTrue(w.sentence?.contains("طلبان موعدهما اليوم") == true, w.sentence ?? "")
    }

    func testWhatIsOwed() {
        XCTAssertEqual(TodayWork.owedLine(unpaid: 5, past: 0), "5 unpaid")
        XCTAssertEqual(TodayWork.owedLine(unpaid: 5, past: 5), "5 unpaid, all past the payment date")
        XCTAssertEqual(TodayWork.owedLine(unpaid: 1, past: 1), ["1 unpaid", "1 payment overdue"].joinedLine(), "one is not \"all\"")
        XCTAssertEqual(TodayWork.owedLine(unpaid: 5, past: 2), ["5 unpaid", "2 payments overdue"].joinedLine())
    }
}
