import Foundation
import Testing
@testable import KhaytCore

/// Payment plans at the JOB currency's places (#3192 review, #3227): `PaymentPlanRules`
/// against `test/fixtures/payment-plan-places-vectors.json`
/// (`scripts/write-payment-plan-places-vectors.js`). A dinar has three places and a yen
/// none; every "is it covered / owed / nothing" is judged at half the job's smallest unit;
/// rounding is lib/currencies.js toMinor's. Job ops run as the phone runs them: `owedNow`
/// from the engine's `cashDueRaw`, the payment through the engine's `recordPayment`.
struct PaymentPlanPlacesVectorTests {

    typealias R = PaymentPlanRules
    typealias V = PaymentPlanRulesVectorTests

    static let root: [String: JSONValue] = {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/payment-plan-places-vectors.json")
        guard let data = try? Data(contentsOf: url),
              case .object(let o)? = try? JSONValue.decode(JSONValue.self, from: data) else { return [:] }
        return o
    }()

    static var cases: [[String: JSONValue]] { V.arr(root["cases"]).map { V.obj($0) } }
    /// The writer's ctx for every job op.
    static let settings: [String: JSONValue] = ["currency": .string("SAR")]
    static var today: String { V.str(root["today"]) ?? "" }

    static func places(_ job: [String: JSONValue]) -> Int { R.digitsFor(job, settings: settings, clients: []) }

    static func owed(_ job: [String: JSONValue], _ engine: KhaytEngine) async throws -> Double {
        let due = try await engine.cashDue(order: .object(job), settings: settings, orders: [], clients: [])
        return R.owedNow(cash: due.cashRaw ?? due.cash, order: job, places: places(job))
    }

    @Test func theVectorsAreThere() {
        #expect(Self.cases.count >= 22)
        let ops = Set(Self.cases.compactMap { V.str($0["op"]) })
        #expect(ops == ["monthly", "round", "apply", "trim", "allocate", "due", "record", "owed"])
    }

    @Test func everyCaseRunsAsLibRunsIt() async throws {
        let engine = try KhaytEngine()
        var checked = 0
        for c in Self.cases {
            let name = V.str(c["name"]) ?? "?"
            let job = V.obj(c["job"])
            let places = Self.places(job)
            switch V.str(c["op"]) ?? "" {
            case "monthly":
                let i = V.obj(c["input"])
                let got = R.monthly(owed: V.num(i["owed"]) ?? 0, today: V.str(i["today"]) ?? "",
                                    installments: Int(V.num(i["installments"]) ?? 3),
                                    intervalDays: Int(V.num(i["intervalDays"]) ?? 30),
                                    digits: Int(V.num(i["digits"]) ?? 2)).map(\.amount)
                #expect(got == V.arr(c["amounts"]).compactMap { V.num($0) }, "\(name): \(got)")
            case "round":
                let i = V.obj(c["input"])
                let got = R.roundAt(V.num(i["n"]) ?? 0, Int(V.num(i["digits"]) ?? 2))
                #expect(got == V.num(c["roundAt"]), "\(name): \(got)")
                #expect(got == V.num(c["toMinor"]), "\(name): toMinor")
            case "owed":
                let got = try await Self.owed(job, engine)
                #expect(got == V.num(c["result"]), "\(name): \(got)")
            case "apply":
                var o = job
                let got = R.apply(&o, rows: V.arr(c["rows"]), owedNow: try await Self.owed(job, engine), places: places)
                let want = V.obj(c["result"])
                #expect(.bool(got.ok) == want["ok"], "\(name): ok")
                #expect(V.same(got.reason.map(JSONValue.string), want["reason"]), "\(name): reason \(got.reason ?? "nil")")
                #expect(V.same(got.over.map(JSONValue.number), want["over"]), "\(name): over \(got.over ?? -1)")
                let amounts: JSONValue = got.ok ? .array(R.rows(o).map { V.obj($0)["amount"] ?? .null }) : .null
                #expect(V.same(amounts, want["instalments"]), "\(name): instalments \(amounts)")
            case "trim":
                let owed = try await Self.owed(job, engine)
                let trimmed = R.trim(job, rows: V.arr(c["rows"]), owedNow: owed, places: places)
                #expect(trimmed.map { V.obj($0)["amount"] ?? .null } == V.arr(c["result"]), "\(name): trim")
                var o = job
                let then = R.apply(&o, rows: trimmed, owedNow: owed, places: places)
                let want = V.obj(c["thenApply"])
                #expect(.bool(then.ok) == want["ok"], "\(name): then apply")
                #expect(V.same(then.reason.map(JSONValue.string), want["reason"]), "\(name): then reason")
            case "allocate":
                let got = R.allocate(job, places: places).rows
                    .map { JSONValue.object(["id": $0.id ?? .null, "state": .string($0.state), "part": .number($0.part)]) }
                #expect(got == V.arr(c["result"]), "\(name): \(got)")
            case "due":
                let ids = R.dueRows(job, today: Self.today, owedNow: try await Self.owed(job, engine), places: places)
                    .map { V.obj($0)["id"] ?? .null }
                #expect(ids == V.arr(c["result"]), "\(name): \(ids)")
            case "record":
                let row = c["rowId"] ?? .null
                let want = V.obj(c["result"])
                var ok = false, reason: String?, paid: Double?, after = V.num(job["paidAmount"]) ?? 0
                switch R.rowPayment(job, rowId: row, owedNow: try await Self.owed(job, engine), places: places) {
                case .refused(let r): reason = r
                case .pay(let pay, let total):
                    let done = try await engine.recordPayment(order: .object(job), amount: total, method: "cash",
                                                              paidAt: Self.today, today: Self.today,
                                                              settings: Self.settings, orders: [], clients: [])
                    if let r = done.refused { reason = r } else {
                        ok = true; paid = pay; after = JSSemantics.number(V.obj(done.order)["paidAmount"])
                    }
                }
                #expect(.bool(ok) == want["ok"], "\(name): ok \(reason ?? "")")
                #expect(V.same(reason.map(JSONValue.string), want["reason"]), "\(name): reason")
                #expect(V.same(paid.map(JSONValue.number), want["paid"]), "\(name): paid \(paid ?? -1)")
                #expect(after == V.num(want["paidAmountAfter"]), "\(name): paidAmountAfter \(after)")
            default:
                Issue.record("\(name): an op this test does not know")
            }
            checked += 1
        }
        #expect(checked == Self.cases.count)
    }

    /// `roundAt` is toMinor's rule, sign and all; out-of-range digits are 2, as lib clamps them.
    @Test func roundAtIsToMinorsRule() {
        #expect(R.roundAt(1.005, 2) == 1.0)
        #expect(R.roundAt(-2.5, 0) == -3)
        #expect(R.roundAt(33.3755, 3) == 33.376)
        #expect(R.roundAt(1.234, 9) == 1.23)
        #expect(R.halfUnit(3) == 0.0005)
        #expect(R.halfUnit(0) == 0.5)
        #expect(R.halfUnit(-1) == 0.005)
    }

    /// A share that would starve the last row is rounded down: 8 yen in 5 is 1, 1, 1, 1, 4.
    @Test func aStarvingShareRoundsDown() {
        let got = R.monthly(owed: 8, today: "2026-12-09", installments: 5, digits: 0).map(\.amount)
        #expect(got == [1, 1, 1, 1, 4])
        #expect(R.monthly(owed: 0.02, today: "2026-12-09", digits: 2).map(\.amount) == [0.01, 0.01])
    }

    /// `digitsFor`: the job's own currency, else its customer's, else the shop's.
    @Test func digitsForTheJobThenTheCustomerThenTheShop() {
        let kwdShop: [String: JSONValue] = ["currency": .string("KWD")]
        #expect(R.digitsFor(["currency": .string("JPY")], settings: kwdShop, clients: []) == 0)
        #expect(R.digitsFor(["clientId": .string("C1")], settings: [:],
                            clients: [.object(["id": .string("C1"), "currency": .string("BHD")])]) == 3)
        #expect(R.digitsFor([:], settings: kwdShop, clients: []) == 3)
        #expect(R.digitsFor([:], settings: [:], clients: []) == 2)
    }
}

/// A DELIBERATE DIFFERENCE from lib, pinned (#3230 review low 3, Dev Hub Dec 10): lib's toIsoDay
/// reads any string `new Date(s)` can parse ("12/01/2026", "Dec 1 2026") as that day in the
/// device's own timezone. The Swift rule reads only ISO days and ISO date-times; anything else
/// has no day (`9999-12-31` when sorting, never due). The app writes only ISO days, so a plan
/// row never carries one; this test fails if either side starts to.
struct PlanIsoDayDeliberateDifferenceTests {
    @Test func nonIsoDueDatesHaveNoDayInSwiftUnlikeLibsDateParse() {
        #expect(PaymentPlanRules.isoDay(.string("2026-12-01")) == "2026-12-01")
        #expect(PaymentPlanRules.isoDay(.string("2026-12-01T09:00:00.000Z")) == "2026-12-01")
        #expect(PaymentPlanRules.isoDay(.string("12/01/2026")) == nil)
        #expect(PaymentPlanRules.isoDay(.string("Dec 1 2026")) == nil)
        #expect(PaymentPlanRules.due(["dueDate": .string("12/01/2026")]) == "9999-12-31")
    }
}
