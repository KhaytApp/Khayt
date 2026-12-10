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

    /// Cases at a currency's own places (KWD's three), which need the Swift
    /// places port (digitsFor in owedNow, allocate and the stamps). Held back
    /// by name, never silently: the places port empties this set and turns
    /// them on. `theHeldBackCasesAreExactlyTheOnesAtOtherPlaces` keeps it honest.
    static let heldForPlacesPort: Set<String> = ["kwd_short_take_at_three_places", "kwd_cover_at_three_places"]

    @Test func theHeldBackCasesAreExactlyTheOnesAtOtherPlaces() {
        let notTwo = Set(Self.cases.filter { c in
            let cur = V.str(V.obj(c["settings"])["currency"]) ?? "SAR"
            return !["SAR", "USD", "EUR", "AED", "GBP"].contains(cur)
        }.compactMap { V.str($0["name"]) })
        #expect(notTwo == Self.heldForPlacesPort, "held back: \(Self.heldForPlacesPort), not at 2 places: \(notTwo)")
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
            func owed(_ n: [String: JSONValue]) async throws -> Double {
                book[at] = .object(n)
                let cash = try await engine.cashDue(order: .object(n), settings: settings, orders: book, clients: []).cash
                return R.owedNow(cash: cash, order: n)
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
                    switch R.rowPayment(n, rowId: row, owedNow: owedNow) {
                    case .refused(let r): ok = false; reason = r
                    case .pay(let pay, let total):
                        let taken = R.taken(n, rowId: row, pay: pay)
                        let (after, refused) = try await record(n, total: total)
                        if let after {
                            n = after
                            R.stamp(&n, rowId: row, method: "cash", paidAt: today, taken: taken)
                            paid = pay
                        } else { ok = false; reason = refused }
                    }
                case "cover":
                    if let r = R.cover(&n, rowId: op["row"] ?? .null, today: today) { ok = false; reason = r }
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
                #expect(abs(R.allocate(n).unallocated - (V.num(want["unallocated"]) ?? -1)) < 0.0005, "\(step): unallocated")
                let rows: [JSONValue] = R.rows(n).map { V.obj($0) }.map { r in
                    let isPaid = JSSemantics.truthy(r["paid"])
                    return .object(["id": r["id"] ?? .null, "paid": .bool(isPaid),
                                    "taken": .number(isPaid ? (R.rowTaken(r) * 1000).rounded() / 1000 : 0)])
                }
                #expect(rows == V.arr(want["rows"]), "\(step): rows")
                checked += 1
            }
        }
        #expect(checked >= 17)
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
