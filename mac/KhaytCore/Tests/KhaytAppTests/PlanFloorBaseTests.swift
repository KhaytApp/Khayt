import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The Record payment sheet's plan floor reads the base and the rows as lib does (#3245,
/// `test/fixtures/plan-row-taken-vectors.json`): `floorBase` (a broken base counts as nothing and the
/// rows' floor stands), `rowTaken` (what a paid row holds), and the literal case #3234 owed.
@Suite struct PlanFloorBaseTests {

    static func root() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/plan-row-taken-vectors.json")
        return try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
    }

    static func objects(_ v: JSONValue?) -> [[String: JSONValue]] {
        guard case .array(let a)? = v else { return [] }
        return a.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    static func row(_ o: [String: JSONValue]) throws -> Order.PlanRow {
        try JSONDecoder().decode(Order.PlanRow.self, from: JSONEncoder().encode(JSONValue.object(o)))
    }

    /// The writer's legacy book: r1 recorded paid at 500 (no stamp), r2 open; SAR, two places.
    static func legacyRows() throws -> [Order.PlanRow] {
        try [row(["id": .string("r1"), "amount": .number(500), "dueDate": .string("2026-12-05"), "paid": .bool(true),
                  "paidAt": .string("2026-12-05"), "recorded": .bool(true), "method": .string("cash")]),
             row(["id": .string("r2"), "amount": .number(500), "dueDate": .string("2026-12-08"), "paid": .bool(false)])]
    }

    static func floor(base: Double?, rows: [Order.PlanRow], digits: Int = 2) -> Double? {
        PaymentSheetPreflight.planFloor(base: base, rowCount: rows.count,
                                        recordedRows: rows.filter { $0.paid && $0.recorded && !$0.covered }.map(\.held),
                                        digits: digits)
    }

    @Test("floorBase: NaN, -50 and Infinity count as nothing, 0 and 50 as themselves; the rows' 500 stands")
    func floorBase() throws {
        let cases = Self.objects(try Self.root()["floorBase"])
        #expect(cases.count == 5)
        let rows = try Self.legacyRows()
        for c in cases {
            guard case .string(let text)? = c["base"], let base = Double(text),
                  case .number(let want)? = c["floor"] else { Issue.record("bad case \(c)"); continue }
            let got = Self.floor(base: base, rows: rows)
            #expect(got == want, "base \(text): floor \(String(describing: got)), lib \(want)")
            for s in Self.objects(c["saves"]) {
                guard case .number(let amount)? = s["amount"] else { continue }
                // The sheet's own preflight, as it opens on the legacy job: 500 paid of 1000.
                let state = PaymentSheetPreflight.state(typed: amount, opening: 500, paidBefore: 500, cap: 1000,
                                                        keptBack: 0, keptMine: 0, digits: 2, live: true, planFloor: got)
                if s["refused"] == .string("plan_recorded") {
                    #expect(state == .planRecorded(floor: want), "base \(text): \(amount) held at the floor")
                } else {
                    if case .planRecorded = state { Issue.record("base \(text): \(amount) held below a floor lib does not") }
                }
            }
        }
    }

    @Test("rowTaken: what a paid row holds is its stamp, never more than its figure; any other stamp reads the figure")
    func rowTaken() throws {
        let cases = Self.objects(try Self.root()["rowTaken"])
        #expect(cases.count == 29)
        for c in cases {
            guard case .object(var o)? = c["row"], case .number(let want)? = c["out"] else { Issue.record("bad case"); continue }
            o["id"] = o["id"] ?? .string("r")
            let r = try Self.row(o)
            #expect(abs(r.held - want) < 0.0005, "\(c["row"] ?? .null): held \(r.held), lib \(want)")
        }
    }

    @Test("a row collected short holds 400 of 450: the floor is 400 (#3234)")
    func shortRowFloor() throws {
        let rows = [try Self.row(["id": .string("r1"), "amount": .number(450), "paid": .bool(true),
                                  "recorded": .bool(true), "taken": .number(400)])]
        #expect(Self.floor(base: 0, rows: rows) == 400)
    }

    @Test("a base that is not a number is no plan base, and the job still opens")
    func textBaseIsNoBase() throws {
        let job: JSONValue = .object(["id": .string("N"), "status": .string("completed"), "price": .number(1000),
                                      "instalmentBase": .string("300"),
                                      "instalments": .array([.object(["id": .string("r1"), "amount": .number(500)])])])
        let order = try JSONDecoder().decode(Order.self, from: JSONEncoder().encode(job))
        #expect(order.instalmentBase == nil)
        #expect(order.instalments.count == 1)
    }

    @MainActor @Test("a text base survives a payment write untouched: the Mac never re-encodes a job from its model")
    func textBaseSurvivesAWrite() async throws {
        var root = OrderToolsTests.book()
        var jobs = Shop.rows(root, "printLog")
        if case .object(var o) = jobs[0] { o["instalmentBase"] = .string("300"); jobs[0] = .object(o) }
        root["printLog"] = .array(jobs)
        try await withPerfBook(root) { shop, url in
            #expect(shop.orders.first { $0.id == "ORD-1" }?.instalmentBase == nil)
            #expect(await shop.recordPayment("ORD-1", amount: 10, method: "cash", paidAt: Date()))
            let (_, after) = try StoreWriter.readBook(url)
            let job = OrderToolsTests.job(after)
            #expect(job["instalmentBase"] == .string("300"))
            #expect(job["paidAmount"] == .number(10))
        }
    }

    @MainActor @Test("a base of -1 is no base: the row is collected and the plan re-based, as lib and the iPhone do (#3247 review)")
    func negativeBaseIsAskedAndRebased() async throws {
        // SAR, base -1, row A paid 400 by its own payment, row B open 600; 700 paid on a 1300 job.
        let order: [String: JSONValue] = [
            "id": .string("N"), "status": .string("pending"), "price": .number(1300), "paidAmount": .number(700),
            "paymentStatus": .string("partial"), "instalmentBase": .number(-1),
            "instalments": .array([
                .object(["id": .string("A"), "amount": .number(400), "dueDate": .string("2026-12-05"), "paid": .bool(true),
                         "paidAt": .string("2026-12-05"), "recorded": .bool(true), "taken": .number(400)]),
                .object(["id": .string("B"), "amount": .number(600), "dueDate": .string("2026-12-20"), "paid": .bool(false)]),
            ])]
        #expect(PaymentPlanRules.hasBase(order) == false)
        let root: [String: JSONValue] = ["printFiles": .array([]), "printLog": .array([.object(order)]),
                                         "settings": .object(["currency": .string("SAR")])]
        try await withPerfBook(root) { shop, url in
            let c = try #require(await shop.planContext("N"))
            let rows = PlanDraftRow.rows(of: c.before)
            guard case .pay(let pay, _) = Shop.rowPayment(rows, rowId: .string("B"), c) else {
                Issue.record("refused: the Mac must ask and re-base, not refuse no_base"); return
            }
            #expect(abs(pay - 600) < 0.0005)
            #expect(await shop.recordPlanRow("N", rows: rows, rowId: .string("B"), method: "cash", paidAt: "2026-12-11"),
                    Comment(rawValue: shop.moveProblem ?? "-"))
            let after = try LibraryEditPerfTests.s1Job(url, "N")
            #expect(after["instalmentBase"] == .number(300), "re-based: 700 held less A's 400")
            #expect(LibraryEditPerfTests.s1Number(after["paidAmount"]) == 1300)
        }
    }

    @Test("planFloor: a base of -50 counts as nothing, the rows' 500 stands (lib 500, not 450)")
    func negativeFloor() {
        #expect(PaymentSheetPreflight.planFloor(base: -50, rowCount: 2, recordedRows: [500], digits: 2) == 500)
    }
}

