import Foundation
import Testing
@testable import KhaytCore

/// What a paid plan row holds (#3233 review): `PaymentPlanRules` against
/// `test/fixtures/plan-row-taken-vectors.json` (scripts/write-plan-row-taken-vectors.js).
/// A row collected short stamps `taken` (its payment plus the outside money it
/// absorbed), Covered stamps the full amount, and every sum reads `rowTaken`.
/// The ops run as the phone and the Mac run them: `owedNow` from the engine's
/// cashDue with the whole book, the payment through the engine's recordPayment
/// (whose plan_recorded floor reads rowTaken), the plan's part in Swift.
struct PlanRowTakenVectorTests {

    typealias R = PaymentPlanRules
    typealias V = PaymentPlanRulesVectorTests

    static let root: [String: JSONValue] = {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/plan-row-taken-vectors.json")
        guard let data = try? Data(contentsOf: url),
              case .object(let o)? = try? JSONValue.decode(JSONValue.self, from: data) else { return [:] }
        return o
    }()

    static var cases: [[String: JSONValue]] { V.arr(root["cases"]).map { V.obj($0) } }

    /// Every case runs, the ones at a currency's own places too: the places
    /// port (#3227) emptied what was held back for it.
    static let heldForPlacesPort: Set<String> = []

    @Test func theCasesAtOtherPlacesRunToo() {
        let notTwo = Set(Self.cases.filter { c in
            let cur = V.str(V.obj(c["settings"])["currency"]) ?? "SAR"
            return !["SAR", "USD", "EUR", "AED", "GBP"].contains(cur)
        }.compactMap { V.str($0["name"]) })
        #expect(notTwo == ["kwd_short_take_at_three_places", "kwd_cover_at_three_places"])
        #expect(Self.heldForPlacesPort.isEmpty)
    }

    /// `rowTaken` over odd stamps (#3242): only a finite, non-negative number or
    /// a plain decimal string is a stamp, capped at the row's own figure.
    @Test func rowTakenMatchesLibOverOddStamps() {
        let rows = V.arr(Self.root["rowTaken"]).map { V.obj($0) }
        #expect(rows.count == 29)
        for v in rows {
            let row = V.obj(v["row"])
            let got = (R.rowTaken(row) * 1000).rounded() / 1000
            #expect(.number(got) == v["out"], "rowTaken(\(row))")
        }
    }

    /// `hasBase` (#3245): only a finite `instalmentBase` number at or above 0.
    @Test func hasBaseMatchesLib() {
        let bases = V.arr(Self.root["hasBase"]).map { V.obj($0) }
        #expect(bases.count == 8)
        for v in bases {
            let order = V.obj(v["order"])
            #expect(.bool(R.hasBase(order)) == v["out"], "hasBase(\(order))")
        }
    }

    /// A negative base is no base on every path (#3245): allocate does not know
    /// the money outside the plan, a row payment is refused, and apply re-bases it.
    @Test func aNegativeBaseIsNoBaseEverywhere() {
        let paid: JSONValue = .object(["id": .string("A"), "amount": .number(400), "paid": .bool(true)])
        let open: JSONValue = .object(["id": .string("B"), "amount": .number(600), "paid": .bool(false)])
        let order: [String: JSONValue] = ["id": .string("o1"), "price": .number(1000), "paidAmount": .number(700),
                                          "instalments": .array([paid, open]), "instalmentBase": .number(-1)]
        #expect(R.allocate(order, places: 2).known == false)
        if case .refused(let why) = R.rowPayment(order, rowId: .string("B"), owedNow: 300, places: 2) {
            #expect(why == "no_base")
        } else { Issue.record("a negative base took a row payment") }
        var applied = order
        _ = R.apply(&applied, rows: [paid, open], owedNow: 600, places: 2)
        #expect(applied["instalmentBase"] == .number(300), "re-based: paid less what the paid rows hold")
        #expect(R.rowTaken(["amount": .string("1e400"), "taken": .number(10)]) == 0, "an overflowing figure is 0")
        #expect(R.rowTaken(["amount": .number(-5), "taken": .number(10)]) == 0)
    }

    @Test func theEdgesTheDesktopNamed() {
        #expect(R.rowTaken(["amount": .number(0), "taken": .number(10)]) == 0)
        #expect(R.rowTaken(["amount": .number(500), "taken": .string("4e2")]) == 500)
        #expect(R.rowTaken(["amount": .number(6.125), "taken": .number(6.1255)]) == 6.125)
        #expect(R.rowTaken(["amount": .number(500), "taken": .string("\u{FEFF} 400.5\n")]) == 400.5)
        #expect(R.rowTaken(["amount": .number(500), "taken": .string("٤٠٠")]) == 500, "JS \\d is ASCII only")
        #expect(R.rowTaken(["amount": .number(500), "taken": .number(.infinity)]) == 500)
        #expect(R.rowTaken(["amount": .number(500), "taken": .string("4.")]) == 500)
    }

    /// `floorBase` (#3245): the plan_recorded floor reads the base by hasBase (NaN, a negative or
    /// Infinity count 0) and the recorded rows' sum still stands, through the engine's recordPayment
    /// that the phone and the Mac call.
    @Test func floorBaseRunsAsLibRunsIt() async throws {
        let engine = try KhaytEngine()
        let floors = V.arr(Self.root["floorBase"]).map { V.obj($0) }
        #expect(floors.compactMap { V.str($0["base"]) } == ["NaN", "-50", "Infinity", "0", "50"])
        let today = V.str(Self.cases.first?["today"]) ?? ""
        let settings: [String: JSONValue] = ["currency": .string("SAR"), "shopName": .string("S")]
        // NaN and Infinity cannot be in a Swift book: JSON has no such numbers, so the engine
        // cannot be handed one (they reach lib only from a JS-side store). The rest replay.
        for f in floors where !["NaN", "Infinity"].contains(V.str(f["base"]) ?? "") {
            let base = V.str(f["base"]) ?? "?"
            let row1: JSONValue = .object(["id": .string("r1"), "amount": .number(500), "dueDate": .string("2026-12-05"),
                                           "note": .string(""), "paid": .bool(true), "paidAt": .string("2026-12-05"),
                                           "recorded": .bool(true), "method": .string("cash")])
            let row2: JSONValue = .object(["id": .string("r2"), "amount": .number(500), "dueDate": .string("2026-12-08"),
                                           "note": .string(""), "paid": .bool(false), "paidAt": .null])
            let order: JSONValue = .object(["id": .string("N"), "status": .string("completed"), "date": .string("2026-12-01"),
                                            "price": .number(1000), "paidAmount": .number(500),
                                            "paymentStatus": .string("partial"),
                                            "instalmentBase": .number(Double(base) ?? 0),
                                            "instalments": .array([row1, row2])])
            for save in V.arr(f["saves"]).map({ V.obj($0) }) {
                let amount = JSSemantics.number(save["amount"])
                let done = try await engine.recordPayment(order: order, amount: amount, method: "cash", paidAt: today,
                                                    today: today, settings: settings, orders: [order], clients: [])
                #expect(done.refused.map(JSONValue.string) ?? .null == save["refused"], "\(base) \(amount)")
                if done.refused != nil { #expect(done.floor.map(JSONValue.number) == save["floor"], "\(base) floor") }
            }
        }
    }

    @Test func theVectorsAreThere() {
        #expect(Self.cases.count >= 7)
        #expect(Self.cases.contains { V.str($0["name"]) == "p1_short_then_price_up" })
    }

    @Test func everyCaseRunsAsLibRunsIt() async throws {
        let engine = try KhaytEngine()
        var checked = 0
        for c in Self.cases where !Self.heldForPlacesPort.contains(V.str(c["name"]) ?? "") {
            let name = V.str(c["name"]) ?? "?"
            let today = V.str(c["today"]) ?? ""
            let settings = V.obj(c["settings"])
            var book = V.arr(c["book"])
            guard let at = book.firstIndex(where: { V.obj($0)["id"] == .string("N") }) else {
                Issue.record("\(name): no job N"); continue
            }
            let places = { (n: [String: JSONValue]) in R.digitsFor(n, settings: settings, clients: []) }
            func owed(_ n: [String: JSONValue]) async throws -> Double {
                book[at] = .object(n)
                let due = try await engine.cashDue(order: .object(n), settings: settings, orders: book, clients: [])
                return R.owedNow(cash: due.cashRaw ?? due.cash, order: n, places: places(n))
            }
            /// The payment sheet's save, as lib's recordPayment with ctx: the job after, or the refusal.
            func record(_ n: [String: JSONValue], total: Double) async throws -> ([String: JSONValue]?, String?) {
                book[at] = .object(n)
                let done = try await engine.recordPayment(order: .object(n), amount: total, method: "cash", paidAt: today,
                                                    today: today, settings: settings, orders: book, clients: [])
                if let refused = done.refused { return (nil, refused) }
                return (V.obj(done.order), nil)
            }
            var n = V.obj(book[at])
            let ops = V.arr(c["ops"]).map { V.obj($0) }
            let said = V.arr(c["said"]).map { V.obj($0) }
            #expect(ops.count == said.count, "\(name)")
            for (op, want) in zip(ops, said) {
                let kind = V.str(op["op"]) ?? "?"
                var ok = true, reason: String?, paid = 0.0
                switch kind {
                case "collect":
                    let row = op["row"] ?? .null
                    let owedNow = try await owed(n)
                    switch R.rowPayment(n, rowId: row, owedNow: owedNow, places: places(n)) {
                    case .refused(let r): ok = false; reason = r
                    case .pay(let pay, let total):
                        let taken = R.taken(n, rowId: row, pay: pay, places: places(n))
                        let (after, refused) = try await record(n, total: total)
                        if let after {
                            n = after
                            R.stamp(&n, rowId: row, method: "cash", paidAt: today, taken: taken, places: places(n))
                            paid = pay
                        } else { ok = false; reason = refused }
                    }
                case "cover":
                    if let r = R.cover(&n, rowId: op["row"] ?? .null, today: today, places: places(n)) { ok = false; reason = r }
                case "sheet":
                    let (after, refused) = try await record(n, total: V.num(op["amount"]) ?? 0)
                    if let after { n = after } else { ok = false; reason = refused }
                case "price":
                    n["price"] = op["value"] ?? .null
                default:
                    Issue.record("\(name): an op this test does not know: \(kind)")
                }
                book[at] = .object(n)
                let step = "\(name) \(kind)"
                #expect(ok == (want["ok"] == .bool(true)), "\(step): ok")
                #expect(V.same(reason.map(JSONValue.string), want["reason"]), "\(step): reason \(reason ?? "nil")")
                #expect(abs(paid - (V.num(want["paid"]) ?? -1)) < 0.0005, "\(step): paid \(paid)")
                #expect(abs(JSSemantics.number(n["paidAmount"]) - (V.num(want["paidAmount"]) ?? -1)) < 0.0005, "\(step): paidAmount")
                let owesNow = try await owed(n)
                #expect(abs(owesNow - (V.num(want["owes"]) ?? -1)) < 0.0005, "\(step): owes \(owesNow)")
                #expect(abs(R.allocate(n, places: places(n)).unallocated - (V.num(want["unallocated"]) ?? -1)) < 0.0005, "\(step): unallocated")
                let rows: [JSONValue] = R.rows(n).map { V.obj($0) }.map { r in
                    let isPaid = JSSemantics.truthy(r["paid"])
                    return .object(["id": r["id"] ?? .null, "paid": .bool(isPaid),
                                    "taken": .number(isPaid ? (R.rowTaken(r) * 1000).rounded() / 1000 : 0)])
                }
                #expect(rows == V.arr(want["rows"]), "\(step): rows")
                checked += 1
            }
        }
        #expect(checked == 25)
    }

    /// A row from before `taken` reads its amount, exactly as before; a stamped
    /// one reads what it holds.
    @Test func rowTakenReadsTakenOrTheAmount() {
        #expect(R.rowTaken(["amount": .number(500)]) == 500)
        #expect(R.rowTaken(["amount": .number(500), "taken": .number(400)]) == 400)
        #expect(R.rowTaken(["amount": .number(500), "taken": .null]) == 500)
        #expect(R.rowTaken(["amount": .number(500), "taken": .string("")]) == 500)
        #expect(R.rowTaken(["amount": .number(500), "taken": .number(-1)]) == 500)
        #expect(R.rowTaken(["amount": .number(500), "taken": .number(0)]) == 0)
    }
}
