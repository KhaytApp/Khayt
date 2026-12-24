import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The Jobs list: the one order (KhaytCore's `JobOrder`), its cards, and what each row says.
final class JobsListTests: XCTestCase {

    private var language: AppLanguage!
    override func setUp() { super.setUp(); language = L10n.currentLanguage; L10n.setLanguage(.en) }
    override func tearDown() { L10n.setLanguage(language); super.tearDown() }

    /// Noon on Dec 24 2026, where this test runs: the list reads days in the phone's own zone.
    private let now: Date = {
        var c = DateComponents(); c.year = 2026; c.month = 12; c.day = 24; c.hour = 12
        return Calendar.gregorianHere.date(from: c)!
    }()

    private func record(_ id: String, _ fields: [String: JSONValue]) -> JSONValue {
        .object(["id": .string(id), "priority": .bool(false)].merging(fields) { $1 })
    }

    private func open(_ records: [JSONValue]) -> OpenJobs {
        OpenJobs(printLog: records, machines: [], now: now, zone: .current)
    }

    private lazy var shop = open([
        record("next", ["status": .string("pending"), "dueDate": .string("2026-12-29"), "machine": .string("Prusa MK4"), "client": .string("Maya Chen"), "date": .string("2026-12-20")]),
        record("held", ["status": .string("on_hold"), "date": .string("2026-12-01")]),
        record("late", ["status": .string("qc"), "dueDate": .string("2026-12-22"), "machine": .string("prusa mini"), "client": .string("Acme Robotics"), "date": .string("2026-12-10")]),
        record("rush", ["status": .string("pending"), "priority": .bool(true), "priorityLevel": .string("urgent"), "date": .string("2026-12-24")]),
        record("today", ["status": .string("printing"), "dueDate": .string("2026-12-24"), "machine": .string("Bambu X1C"), "client": .string("Acme Robotics"), "date": .string("2026-12-21")]),
        record("quote", ["status": .string("quote")]),
        record("done", ["status": .string("completed")]),
    ])

    func testTheListHoldsHeldJobsAndLeavesOutQuotesAndFinishedOnes() {
        XCTAssertEqual(shop.jobs.map(\.id), ["late", "rush", "today", "next", "held"])
    }

    /// A stage this version does not know, from a newer computer or a damaged book.
    func testAJobWithAnUnknownStageIsSeenAndNothingMovesIt() {
        let shop = open([record("odd", ["status": .string("archived"), "dueDate": .string("2026-12-22")])])
        XCTAssertEqual(JobSection.make(shop.jobs, places: shop.places, sort: .due).map(\.ids), [["odd"]])
        XCTAssertEqual(JobStagePill.word("archived"), "Unknown stage")
        XCTAssertEqual(JobStagePill.word("shipped"), OrderStatus.shipped.localizedLabel)
        XCTAssertNil(OrderStatus(rawValue: "archived")?.nextInQueue)
    }

    func testByDueDateEachGroupIsACard() {
        let cards = JobSection.make(shop.jobs, places: shop.places, sort: .due)
        XCTAssertEqual(cards.map(\.title), ["Late", "Due today", "Next", "No date"])
        XCTAssertEqual(cards.map(\.ids), [["late"], ["rush", "today"], ["next"], ["held"]])
        XCTAssertEqual(cards.map(\.isLate), [true, false, false, false])
    }

    func testAFilteredListKeepsItsOrderAndDropsEmptyCards() {
        let pending = shop.jobs.filter { OrdersView.isAt($0, .pending) }
        XCTAssertEqual(JobSection.make(pending, places: shop.places, sort: .due).map(\.ids), [["rush"], ["next"]])
        XCTAssertEqual(JobSection.make([], places: shop.places, sort: .due), [])
    }

    func testByMachineAndCustomerThoseWithoutOneComeLast() {
        let machines = JobSection.make(shop.jobs, places: shop.places, sort: .machine)
        XCTAssertEqual(machines.map(\.title), ["Bambu X1C", "prusa mini", "Prusa MK4", "No machine yet"])
        XCTAssertEqual(machines.last?.ids, ["rush", "held"])
        let customers = JobSection.make(shop.jobs, places: shop.places, sort: .customer)
        XCTAssertEqual(customers.map(\.title), ["Acme Robotics", "Maya Chen", "No customer"])
        XCTAssertEqual(customers.first?.ids, ["late", "today"], "inside a card the one order holds")
    }

    func testNewestFirstIsOneCardWithoutAHeading() {
        let cards = JobSection.make(shop.jobs, places: shop.places, sort: .newest)
        XCTAssertEqual(cards.map(\.title), [nil])
        XCTAssertEqual(cards.first?.ids, ["rush", "today", "next", "late", "held"])
    }

    /// A computer over Wi-Fi does not yet send what the order needs, so the list stays as it came.
    func testWithoutTheBookNothingIsPutInOrder() {
        let sent = OpenJobs(asSent: shop.jobs.reversed())
        XCTAssertNil(sent.places)
        for sort in JobSort.allCases {
            let cards = JobSection.make(sent.jobs, places: sent.places, sort: sort)
            XCTAssertEqual(cards.map(\.ids), [["held", "next", "today", "rush", "late"]])
            XCTAssertEqual(cards.map(\.title), [nil])
        }
    }

    func testAJobGivenAMachineByItsIdIsNamed() throws {
        let machine = try JSONDecoder().decode(MachineInfo.self, from: Data(#"{"id":"M-1","name":"Bambu X1C"}"#.utf8))
        let jobs = OpenJobs(printLog: [record("a", ["machineId": .string("M-1")])], machines: [machine], now: now, zone: .current)
        XCTAssertEqual(jobs.jobs.first?.machine, "Bambu X1C")
        XCTAssertEqual(jobs.jobs.first?.status, "pending", "no status reads as pending")
    }

    // MARK: What a row says

    private func day(_ id: String) -> String? {
        JobDay.say(due: shop.jobs.first { $0.id == id }?.dueDate, place: shop.places?[id], today: now)
    }

    func testTheDay() {
        XCTAssertEqual(day("late"), "2 days late")
        XCTAssertEqual(day("today"), "Today")
        XCTAssertEqual(day("next")?.contains("29"), true)
        XCTAssertNil(day("rush"), "Urgent stands there instead")
        XCTAssertNil(day("held"))
        XCTAssertEqual(JobDay.say(due: "2026-12-23", place: nil, today: now), "1 day late")
        XCTAssertEqual(JobDay.say(due: "2027-01-02", place: nil, today: now)?.contains("2027"), true, "next year is said")
    }

    func testTheDayInArabic() {
        L10n.setLanguage(.ar)
        XCTAssertEqual(day("late"), "متأخر يومين")
        XCTAssertEqual(day("today"), "اليوم")
        XCTAssertEqual(day("next")?.contains("29"), true, "Western digits")
    }

    func testTheSecondLine() {
        let job = QueueOrder(id: "x", project: "Arm", client: "Acme Robotics", status: "pending", machine: nil,
                             machineId: nil, dueDate: nil, priority: nil, jobNumber: "S-1041")
        XCTAssertEqual(JobRow.subtitle(job, quantity: 4, hidesClients: false), "S-1041 · Acme Robotics · ×4")
        XCTAssertEqual(JobRow.subtitle(job, quantity: 1, hidesClients: false), "S-1041 · Acme Robotics")
        XCTAssertEqual(JobRow.subtitle(job, quantity: nil, hidesClients: true), "S-1041")
    }

    func testTheLevelReadsTheWordAndTheOlderYesOrNo() {
        func level(_ priority: String?) -> JobOrder.Level {
            QueueOrder(id: "x", project: nil, client: nil, status: "pending", machine: nil, machineId: nil,
                       dueDate: nil, priority: priority).level
        }
        XCTAssertEqual(level("urgent"), .urgent)
        XCTAssertEqual(level("high"), .high)
        XCTAssertEqual(level("true"), .high)
        XCTAssertEqual(level("normal"), .normal)
        XCTAssertEqual(level(nil), .normal)
    }

    /// Simple: the open jobs in the one order, then the finished ones under Ready.
    func testSimplePutsReadyLast() {
        let done = QueueOrder(id: "done", project: nil, client: nil, status: "completed", machine: nil, machineId: nil,
                              dueDate: nil, priority: nil)
        let rows = [SimpleBoard.Row(order: done, filing: .init(column: .ready, note: nil))]
            + shop.jobs.map { SimpleBoard.Row(order: $0, filing: SimpleBoard.filing(status: $0.status)!) }
        let cards = OrdersView.boardSections(rows, places: shop.places, sort: .due)
        XCTAssertEqual(cards.map(\.title), ["Late", "Due today", "Next", "No date", "Ready"])
        XCTAssertEqual(cards.last?.ids, ["done"])
    }
}
