import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The plan sheet at the job currency's places (#3227 port) and the #3230 review lows, through
/// the phone's own BookWriter: a dinar job's plan is judged to the fils, a row stored with no id
/// is still chased, and a row is recorded on the stored plan only when the draft IS that plan.
final class PlanPlacesPhoneTests: XCTestCase {
    private var dir: URL!
    private static let sharedEngine = Result { try KhaytEngine() }
    private var engine: KhaytEngine!
    private let today = "2026-12-09"

    override func setUpWithError() throws {
        // A read-only cloud sign-in left by another test refuses every edit (`editsRefused`); these
        // writes are a shop's own.
        CompanionBook.editsRefused = nil
        dir = FileManager.default.temporaryDirectory.appending(path: "plan-places-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        engine = try Self.sharedEngine.get()
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private func noon(_ day: String) -> Date {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = .current
        let p = day.split(separator: "-").compactMap { Int($0) }
        return c.date(from: DateComponents(year: p[0], month: p[1], day: p[2], hour: 12))!
    }

    private func writer(_ job: [String: JSONValue], currency: String = "SAR") throws -> (BookWriter, CompanionBook) {
        let book = CompanionBook(directory: dir)
        try book.replace(with: ["settings": .object(["currency": .string(currency)]), "printLog": .array([.object(job)]),
                                "clients": .array([])], scope: nil)
        return (BookWriter(book: book), book)
    }

    private func row(_ id: String?, _ amount: Double, _ due: String) -> JSONValue {
        var o: [String: JSONValue] = ["amount": .number(amount), "dueDate": .string(due), "note": .string(""),
                                      "paid": .bool(false), "paidAt": .null]
        if let id { o["id"] = .string(id) }
        return .object(o)
    }

    /// A dinar job: owed to the fils, three monthly payments of 33.375, and they save.
    func testADinarPlanIsJudgedToTheFils() async throws {
        let (w, _) = try writer(["id": .string("N"), "status": .string("delivered"), "price": .number(100.125),
                                 "paidAmount": .number(0), "currency": .string("KWD")])
        let now = noon(today)
        let s = try await w.planSheet(orderId: "N", engine: engine, now: now)
        XCTAssertEqual(s.places, 3)
        XCTAssertEqual(s.view.owedNow, 100.125)
        let monthly = try await w.monthlyRows(orderId: "N", rows: [], engine: engine, now: now)
        XCTAssertEqual(monthly.map(\.amount), [33.375, 33.375, 33.375])
        let saved = try await w.planSheet(orderId: "N", rows: monthly, engine: engine, now: now)
        XCTAssertNil(saved.refusal, "a dinar plan at three places saves")
        // The two-place plan from before is over what is owed by half a fils, and Trim mends it.
        let old = [PlanRow(id: "k1", amount: 33.38, dueDate: "2027-01-01"), PlanRow(id: "k2", amount: 33.38, dueDate: "2027-02-01"),
                   PlanRow(id: "k3", amount: 33.37, dueDate: "2027-03-01")]
        let over = try await w.planSheet(orderId: "N", rows: old, engine: engine, now: now)
        XCTAssertTrue(over.overOwed)
        XCTAssertTrue(over.refusal?.contains("0.005") == true, "said to the fils, not 0.01: \(over.refusal ?? "")")
        let trimmed = try await w.trimmedRows(orderId: "N", rows: old, engine: engine, now: now)
        XCTAssertEqual(trimmed.map(\.amount), [33.375, 33.38, 33.37])
    }

    /// #3230 review low 2: a row stored with no id of its own is chased (red) like any other.
    func testARowWithNoIdIsStillChased() async throws {
        let (w, _) = try writer(["id": .string("N"), "status": .string("delivered"), "price": .number(1000),
                                 "paidAmount": .number(0), "instalmentBase": .number(0),
                                 "instalments": .array([row(nil, 500, "2026-12-01"), row("r2", 500, "2027-01-01")])])
        let s = try await w.planSheet(orderId: "N", engine: engine, now: noon(today))
        XCTAssertEqual(s.rows.count, 2)
        let first = try XCTUnwrap(s.rows.first)
        XCTAssertEqual(s.state(of: first)?.state, "open")
        XCTAssertTrue(s.chased.contains(first.id), "the id-less row is chased")
        XCTAssertTrue(s.late(first, today: today), "and shown late")
        XCTAssertEqual(s.next?.id, first.id)
    }

    /// #3239 review MED 1: the id-less row in FIRST place is RECORDED, as lib collects it (it was
    /// refused `missing`): 500 taken, the row paid, and it carries its sheet id from then on.
    func testARowWithNoIdInFirstPlaceIsRecorded() async throws {
        let (w, book) = try writer(["id": .string("N"), "status": .string("delivered"), "price": .number(1000),
                                    "paidAmount": .number(0), "instalmentBase": .number(0),
                                    "instalments": .array([row(nil, 500, "2026-12-01"), row("r2", 500, "2027-01-01")])])
        let s = try await w.planSheet(orderId: "N", engine: engine, now: noon(today))
        let first = try XCTUnwrap(s.rows.first)
        XCTAssertTrue(BookWriter.draftIsStored(s.rows, try job(book)), "the id-less row goes back as stored")
        try await w.recordPlanRow(orderId: "N", rows: s.rows, rowId: first.id, method: "cash", paidAt: today,
                                  engine: engine, now: noon(today))
        let after = try job(book)
        XCTAssertEqual(after["paidAmount"], .number(500))
        let stored = PaymentPlanRules.rows(after).map { r -> [String: JSONValue] in if case .object(let o) = r { return o }; return [:] }
        XCTAssertEqual(stored.first?["paid"], .bool(true))
        XCTAssertEqual(stored.first?["id"], .string(first.id))
        XCTAssertEqual(stored.last?["paid"], .bool(false), "r2 untouched")
        // And covered: the same row, by its id, once money recorded outside the plan pays it.
        let (w2, book2) = try writer(["id": .string("N"), "status": .string("delivered"), "price": .number(1000),
                                      "paidAmount": .number(500), "instalmentBase": .number(0),
                                      "instalments": .array([row(nil, 500, "2026-12-01"), row("r2", 500, "2027-01-01")])])
        let s2 = try await w2.planSheet(orderId: "N", engine: engine, now: noon(today))
        XCTAssertEqual(s2.state(of: s2.rows[0])?.state, "covered")
        try await w2.coverPlanRow(orderId: "N", rows: s2.rows, rowId: s2.rows[0].id, engine: engine, now: noon(today))
        let covered = PaymentPlanRules.rows(try job(book2)).first
        if case .object(let o)? = covered { XCTAssertEqual(o["paid"], .bool(true)); XCTAssertEqual(o["covered"], .bool(true)) }
        else { XCTFail("no row") }
    }

    /// #3239 review MED 1: a legacy paid row with no id in SECOND place goes back as stored, so a
    /// save that changes another row is not refused paid_row_locked.
    func testALegacyPaidRowWithNoIdLaterInThePlanDoesNotLockEverySave() async throws {
        var legacy: [String: JSONValue] = ["amount": .number(300), "dueDate": .string("2026-11-01"), "note": .string(""),
                                           "paid": .bool(true), "paidAt": .string("2026-11-02")]
        legacy["method"] = .string("cash")
        let (w, book) = try writer(["id": .string("N"), "status": .string("delivered"), "price": .number(1000),
                                    "paidAmount": .number(300), "instalmentBase": .number(0),
                                    "instalments": .array([row("r1", 400, "2026-12-01"), .object(legacy), row("r3", 300, "2027-01-01")])])
        let s = try await w.planSheet(orderId: "N", engine: engine, now: noon(today))
        XCTAssertNil(s.refusal, "the stored plan saves as it is: \(s.refusal ?? "")")
        var edited = s.rows
        edited[0].amount = 350
        try await w.savePlan(orderId: "N", rows: edited, engine: engine, now: noon(today))
        let rows = PaymentPlanRules.rows(try job(book))
        XCTAssertEqual(rows[1], .object(legacy), "the paid row goes back byte for byte, still with no id")
        if case .object(let o) = rows[0] { XCTAssertEqual(o["amount"], .number(350)) } else { XCTFail("no row") }
    }

    private func job(_ book: CompanionBook) throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()["printLog"], case .object(let o)? = rows.first else { return [:] }
        return o
    }

    /// Record-on-stored: only the stored plan WITH its base is recorded on as it stands; a changed
    /// draft, or a plan with no base, is saved first and refused as before.
    func testAChangedDraftIsStillSavedFirst() async throws {
        let job: [String: JSONValue] = ["id": .string("N"), "status": .string("delivered"), "price": .number(1000),
                                        "paidAmount": .number(0), "instalmentBase": .number(0),
                                        "instalments": .array([row("r1", 500, "2026-12-01"), row("r2", 500, "2027-01-01")])]
        let stored = PaymentPlanRules.rows(job).enumerated().map { PlanRow($1, index: $0) }
        XCTAssertTrue(BookWriter.draftIsStored(stored, job))
        var changed = stored
        changed[1].amount = 600
        XCTAssertFalse(BookWriter.draftIsStored(changed, job))
        var noBase = job
        noBase.removeValue(forKey: "instalmentBase")
        XCTAssertFalse(BookWriter.draftIsStored(stored, noBase))

        let (w, book) = try writer(job)
        do {
            try await w.recordPlanRow(orderId: "N", rows: changed, rowId: "r1", method: "cash", paidAt: today,
                                      engine: engine, now: noon(today))
            XCTFail("a draft asking 1,100 of a job owing 1,000 is refused when saved first")
        } catch let refused as BookWriter.PlanRefused {
            XCTAssertEqual(refused.code, "over_owed")
        }
        guard case .array(let rows)? = try book.read()["printLog"], case .object(let after)? = rows.first else {
            return XCTFail("no job")
        }
        XCTAssertEqual(after["paidAmount"], .number(0), "nothing written")
    }
}
