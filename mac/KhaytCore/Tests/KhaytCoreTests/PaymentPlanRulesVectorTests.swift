import Foundation
import Testing
@testable import KhaytCore

/// `PaymentPlanRules` against `test/fixtures/payment-plan-vectors.json`
/// (`scripts/write-payment-plan-vectors.js`, from lib/payment-plan.js): every
/// vector, every rule, every row. The native port the phone and the Mac use
/// instead of a JavaScript crossing (#3192).
struct PaymentPlanRulesVectorTests {

    typealias R = PaymentPlanRules

    static let root: [String: JSONValue] = {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/payment-plan-vectors.json")
        guard let data = try? Data(contentsOf: url),
              case .object(let o)? = try? JSONValue.decode(JSONValue.self, from: data) else { return [:] }
        return o
    }()

    static var vectors: [[String: JSONValue]] {
        guard case .array(let a)? = root["vectors"] else { return [] }
        return a.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    static func num(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }
    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func arr(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    /// lib's `digitsFor(order, ctx)` for these vectors (no shop settings: the job's own currency, else 2).
    static func places(_ o: [String: JSONValue]) -> Int { R.digitsFor(o, settings: [:], clients: []) }
    /// JSON has no `undefined`: absent and null are the same answer.
    static func same(_ a: JSONValue?, _ b: JSONValue?) -> Bool { (a ?? .null) == (b ?? .null) }

    @Test func theVectorsAreThere() {
        #expect(Self.vectors.count >= 250)
        #expect(Self.vectors.contains { Self.str(Self.obj($0["apply"])["reason"]) == "over_owed" })
    }

    @Test func allocateMatchesEveryVector() {
        for v in Self.vectors {
            var o = Self.obj(v["order"])
            o["instalments"] = .array(Self.arr(v["rows"]))
            let got = R.allocate(o, places: Self.places(o))
            let want = Self.obj(v["allocate"])
            let name = Self.str(v["name"]) ?? "?"
            #expect(got.unallocated == Self.num(want["unallocated"]), "\(name): unallocated")
            #expect(.bool(got.known) == want["known"], "\(name): known")
            let rows = Self.arr(want["rows"]).map { Self.obj($0) }
            #expect(got.rows.count == rows.count, "\(name): rows")
            for (g, w) in zip(got.rows, rows) {
                #expect(Self.same(g.id, w["id"]) && g.state == Self.str(w["state"]) && g.part == Self.num(w["part"])
                        && .bool(g.reopened) == w["reopened"], "\(name): row \(String(describing: w["id"]))")
            }
        }
    }

    @Test func applyAndTrimMatchEveryVector() {
        for v in Self.vectors {
            let name = Self.str(v["name"]) ?? "?"
            let owed = Self.num(v["owedNow"]) ?? -1
            var o = Self.obj(v["order"])
            let got = R.apply(&o, rows: Self.arr(v["rows"]), owedNow: owed, places: Self.places(o))
            let want = Self.obj(v["apply"])
            #expect(.bool(got.ok) == want["ok"], "\(name): ok")
            #expect(Self.same(got.reason.map(JSONValue.string), want["reason"]), "\(name): reason \(got.reason ?? "nil")")
            #expect(Self.same(got.over.map(JSONValue.number), want["over"]), "\(name): over")
            if got.ok { #expect(.bool(got.changed) == want["changed"], "\(name): changed") }
            #expect(Self.same(o["instalments"], want["instalments"]), "\(name): instalments")
            #expect(Self.same(o["instalmentBase"], want["instalmentBase"]), "\(name): base")
            let trimmed = R.trim(Self.obj(v["order"]), rows: Self.arr(v["rows"]), owedNow: owed,
                                 places: Self.places(Self.obj(v["order"])))
            #expect(trimmed == Self.arr(v["trim"]), "\(name): trim")
        }
    }

    @Test func coverAndRecordMatchEveryRowOfTheSavedPlan() {
        for v in Self.vectors {
            guard case .object(let saved)? = v["saved"] else { continue }
            var order = Self.obj(v["order"])
            order["instalments"] = saved["instalments"]
            order["instalmentBase"] = saved["instalmentBase"]
            if order["instalments"] == .null { order.removeValue(forKey: "instalments") }
            if order["instalmentBase"] == .null { order.removeValue(forKey: "instalmentBase") }
            Self.rows(v, "perRow", order: order, owed: Self.num(saved["owedNow"]) ?? -1)
        }
    }

    /// On the job as stored: the rule's own refusals (no_base, bad_amount,
    /// over_billed, and a payment recordPayment refuses) are reached only here.
    @Test func coverAndRecordMatchEveryRowOfTheStoredJob() {
        var reasons = Set<String>()
        for v in Self.vectors {
            Self.rows(v, "perRowStored", order: Self.obj(v["order"]), owed: Self.num(v["owedNow"]) ?? -1)
            for p in Self.arr(v["perRowStored"]) { if let r = Self.str(Self.obj(Self.obj(p)["record"])["reason"]) { reasons.insert(r) } }
        }
        #expect(reasons.isSuperset(of: ["no_base", "bad_amount", "over_billed", "plan_recorded"]), "\(reasons)")
    }

    static func rows(_ v: [String: JSONValue], _ key: String, order: [String: JSONValue], owed: Double) {
        let name = str(v["name"]) ?? "?"
        let today = str(v["today"]) ?? ""
        for p in arr(v[key]).map({ obj($0) }) {
            let id = p["id"] ?? .null
            let cover = obj(p["cover"])
            var c = order
            let refused = R.cover(&c, rowId: id, today: today, places: places(order))
            #expect(same(refused.map(JSONValue.string), cover["reason"]), "\(name) \(key) \(id): cover")
            if refused == nil {
                let row = arr(c["instalments"]).first { obj($0)["id"] == id }
                #expect(row == cover["row"], "\(name) \(key) \(id): covered row")
            }

            let record = obj(p["record"])
            let got = R.rowPayment(order, rowId: id, owedNow: owed, places: places(order))
            if record["ok"] == .bool(true) {
                guard case .pay(let pay, let total) = got else {
                    Issue.record("\(name) \(key) \(id): refused \(got), the rule recorded")
                    continue
                }
                #expect(pay == num(record["pay"]), "\(name) \(key) \(id): pay")
                #expect(total == num(record["paidAmountAfter"]), "\(name) \(key) \(id): total")
                // What recordPayment leaves (its own vectors cover it): the
                // total and the day; then the row is stamped.
                var after = order
                after["paidAmount"] = .number(total)
                after["paidAt"] = record["orderPaidAt"] ?? .null
                R.stamp(&after, rowId: id, method: "mada", paidAt: today,
                        taken: R.taken(order, rowId: id, pay: pay, places: places(order)), places: places(order))
                let row = arr(after["instalments"]).first { obj($0)["id"] == id }
                #expect(row == record["row"], "\(name) \(key) \(id): stamped row")
            } else if record["stage"] == .string("prep") {
                #expect(got == .refused(str(record["reason"]) ?? "?"), "\(name) \(key) \(id): \(got)")
            } else {
                // recordPayment refused it: the plan's part let it through to the payment.
                if case .refused(let r) = got { Issue.record("\(name) \(key) \(id): refused \(r) before the payment") }
            }
        }
    }

    @Test func threeMonthlyPaymentsMatch() {
        for m in Self.arr(Self.root["monthly"]).map({ Self.obj($0) }) {
            let got = R.monthly(owed: Self.num(m["owed"]) ?? 0, today: Self.str(m["today"]) ?? "",
                                installments: Int(Self.num(m["installments"]) ?? 3),
                                intervalDays: Int(Self.num(m["intervalDays"]) ?? 30), digits: 2)
            let want = Self.arr(m["schedule"]).map { Self.obj($0) }
                .map { R.Scheduled(dueDate: Self.str($0["dueDate"]) ?? "", amount: Self.num($0["amount"]) ?? -1) }
            #expect(got == want, "\(String(describing: m["today"])) \(String(describing: m["owed"]))")
        }
    }
}
