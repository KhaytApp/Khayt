import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Payment plans on the S1 rule, through THIS APP'S OWN WRITES (`Shop.savePlan`,
/// `recordPlanRow`, `coverPlanRow`) on a real book, against the shared vectors:
///
/// - `plan-chase-vectors.json` (#3216, money fuzz p1/p2): what a plan may still
///   ask is read from the WHOLE book. A carry from a voided invoice, a gift card,
///   a credit note and tax on top all count. The old Mac collect asked with the
///   settings alone and took the full row after a carry.
/// - `payment-plan-apply-vectors.json`: save, record and cover, refusals and all.
///
/// Amounts are the vectors', never restated here: a rounding fix in lib reaches
/// this app through KhaytCore and these files (Dev Hub, Dec 10).
///
/// In `LibraryEditPerfTests`, which is `@Suite(.serialized)`: store-backed shops.
extension LibraryEditPerfTests {

    static func s1Fixture(_ name: String) throws -> [String: Any] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/\(name)")
        return try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    static func s1Json(_ any: Any) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: JSONSerialization.data(withJSONObject: any, options: [.fragmentsAllowed]))
    }

    static func s1Job(_ url: URL, _ id: String) throws -> [String: JSONValue] {
        let (_, root) = try StoreWriter.readBook(url)
        guard case .array(let rows)? = root["printLog"] else { return [:] }
        for r in rows { if case .object(let o) = r, o["id"] == .string(id) { return o } }
        return [:]
    }

    static func s1Number(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }

    static func s1Close(_ a: Double?, _ b: Double?) -> Bool {
        guard let a, let b else { return a == nil && b == nil }
        return abs(a - b) < 0.0005
    }

    // MARK: - plan-chase (p1/p2)

    @Test("plan-chase: a row collects only what the WHOLE book says is still owed; what is owed reads carries, gift cards, credit notes and tax")
    @MainActor func planChase() async throws {
        let v = try Self.s1Fixture("plan-chase-vectors.json")
        let cases = try #require(v["cases"] as? [[String: Any]])
        #expect(cases.count >= 8)
        for c in cases {
            let name = c["name"] as? String ?? "?"
            let book = try #require(c["book"] as? [Any])
            let root: [String: JSONValue] = ["printFiles": .array([]), "printLog": try Self.s1Json(book),
                                             "settings": try Self.s1Json(c["settings"] ?? [:]), "clients": .array([])]
            let ops = try #require(c["ops"] as? [[String: Any]])
            let said = try #require(c["said"] as? [[String: Any]])
            try await withPerfBook(root) { shop, url in
                for (op, want) in zip(ops, said) {
                    let kind = op["op"] as? String
                    if kind == "collect" {
                        let rowId = try #require(op["row"] as? String)
                        let before = try Self.s1Job(url, "N")
                        let ok = await shop.recordPlanRow("N", rows: PlanDraftRow.rows(of: before), rowId: .string(rowId),
                                                          method: "cash", paidAt: c["today"] as? String ?? "2026-12-09")
                        let after = try Self.s1Job(url, "N")
                        #expect(ok == (want["ok"] as? Bool), "\(name) \(rowId): ok \(ok) (\(shop.moveProblem ?? "-"))")
                        if let reason = want["reason"] as? String {
                            #expect(shop.moveProblem == shop.planRefusal(reason, currency: "SAR"), "\(name) \(rowId): \(shop.moveProblem ?? "-")")
                        }
                        #expect(Self.s1Close(Self.s1Number(after["paidAmount"]) ?? 0, (want["paidAmount"] as? NSNumber)?.doubleValue),
                                "\(name) \(rowId): paidAmount \(after["paidAmount"] ?? .null)")
                        let paid = (Self.s1Number(after["paidAmount"]) ?? 0) - (Self.s1Number(before["paidAmount"]) ?? 0)
                        #expect(Self.s1Close(paid, (want["paid"] as? NSNumber)?.doubleValue), "\(name) \(rowId): paid \(paid)")
                    }
                    // What is owed now, as this app reads it for the plan (cashDue over the whole book).
                    let owes = await shop.planContext("N")?.owedNow
                    if let w = (want["owes"] as? NSNumber)?.doubleValue {
                        #expect(Self.s1Close(owes, w), "\(name) \(kind ?? ""): owes \(owes ?? -1), want \(w)")
                    }
                    if kind == "overBilled", let over = want["over"] as? [[String: Any]], let first = over.first {
                        #expect(Self.s1Close(owes, (first["owed"] as? NSNumber)?.doubleValue), "\(name): owed for the warning")
                    }
                }
            }
        }
    }

    // MARK: - payment-plan-apply (save, record, cover)

    @Test("payment-plan-apply: save, record and cover through this app's own writes, refusals in the rule's words and nothing written")
    @MainActor func applyVectors() async throws {
        let v = try Self.s1Fixture("payment-plan-apply-vectors.json")
        let base = try #require(v["base"] as? [String: Any])
        let cases = try #require(v["cases"] as? [[String: Any]])
        var ran = 0
        for c in cases {
            let op = c["op"] as? String ?? ""
            guard ["apply", "record", "cover"].contains(op) else { continue }
            let why = c["why"] as? String ?? "?"
            let want = try #require(c["want"] as? [String: Any])
            var order = base
            for (k, x) in (c["order"] as? [String: Any] ?? [:]) { order[k] = x }
            // The sheet saves the plan before it records or covers (the desktop dialog's
            // baseReady, then applyPlan): a plan with no base is ASKED and then given one,
            // so lib's bare recordRowPayment `no_base` is the sheet's question, not a refusal here.
            if want["reason"] as? String == "no_base" { continue }
            guard case .object(let start) = try Self.s1Json(order) else { continue }
            let root: [String: JSONValue] = ["printFiles": .array([]), "printLog": .array([.object(start)]),
                                             "settings": .object([:]), "clients": .array([])]
            try await withPerfBook(root) { shop, url in
                let id = start["id"].flatMap { if case .string(let s) = $0 { return s }; return nil } ?? "PP"
                let stored = PlanDraftRow.rows(of: start)
                let ok: Bool
                switch op {
                case "apply":
                    let draft = try Self.s1Json(c["rows"] ?? [])
                    var rows: [PlanDraftRow] = []
                    if case .array(let a) = draft { rows = a.enumerated().map { PlanDraftRow($1, index: $0) } }
                    ok = await shop.savePlan(id, rows: rows)
                case "record":
                    let pay = c["payment"] as? [String: Any] ?? [:]
                    ok = await shop.recordPlanRow(id, rows: stored, rowId: .string(c["rowId"] as? String ?? ""),
                                                  method: pay["method"] as? String ?? "cash",
                                                  paidAt: pay["paidAt"] as? String ?? "2026-11-18")
                default:
                    ok = await shop.coverPlanRow(id, rows: stored, rowId: .string(c["rowId"] as? String ?? ""), today: "2026-11-18")
                }
                let after = try Self.s1Job(url, id)
                #expect(ok == (want["ok"] as? Bool), "\(why): ok \(ok) (\(shop.moveProblem ?? "-"))")
                if want["ok"] as? Bool == false {
                    if let reason = want["reason"] as? String {
                        #expect(shop.moveProblem?.isEmpty == false && shop.moveProblem != reason, "\(why): said in words")
                        let over = (want["over"] as? NSNumber)?.doubleValue
                        #expect(shop.moveProblem == shop.planRefusal(reason, over: over, currency: "SAR"),
                                "\(why): \(shop.moveProblem ?? "-")")
                    }
                    #expect(after == start, "\(why): a refusal writes nothing")
                    ran += 1
                    return
                }
                if let p = (want["paidAmount"] as? NSNumber)?.doubleValue {
                    #expect(Self.s1Close(Self.s1Number(after["paidAmount"]), p), "\(why): paidAmount \(after["paidAmount"] ?? .null)")
                }
                if let b = (want["instalmentBase"] as? NSNumber)?.doubleValue {
                    #expect(Self.s1Close(Self.s1Number(after["instalmentBase"]), b), "\(why): base")
                }
                if let n = want["rows"] as? Int { #expect(PaymentPlanRules.rows(after).count == n, "\(why): rows") }
                if let s = want["paymentStatus"] as? String { #expect(after["paymentStatus"] == .string(s), "\(why): status") }
                if op == "apply" {
                    #expect(after["paidAmount"] == start["paidAmount"], "\(why): Save never moves what is paid")
                }
                if want["sameRows"] as? Bool == true {
                    #expect(after["instalments"] == start["instalments"], "\(why): an untouched plan is copied byte for byte")
                }
                if let rid = want["rowRecorded"] as? String {
                    let row = PaymentPlanRules.rows(after).first { if case .object(let o) = $0 { return o["id"] == .string(rid) }; return false }
                    if case .object(let o)? = row {
                        #expect(o["paid"] == .bool(true) && o["recorded"] == .bool(true), "\(why): \(rid) stamped")
                    } else { Issue.record("\(why): \(rid) missing") }
                }
                if let states = want["states"] as? [String: String] {
                    for r in PaymentPlanRules.allocate(after, places: 2).rows {
                        if case .string(let rid)? = r.id, let w = states[rid] { #expect(r.state == w, "\(why): \(rid) is \(r.state)") }
                    }
                }
                ran += 1
            }
        }
        #expect(ran >= 28, "only \(ran) cases ran")
    }

    @Test("a row with no id, or a numeric id, is recorded: the rule matches it as stored, an open id-less row is given an id first")
    @MainActor func idlessAndNumericRows() async throws {
        let order: [String: JSONValue] = ["id": .string("I"), "status": .string("pending"), "price": .number(1000),
                                          "paidAmount": .number(0), "paymentStatus": .string("unpaid"), "instalmentBase": .number(0),
                                          "instalments": .array([
                                            .object(["amount": .number(400), "dueDate": .string("2027-01-01"), "paid": .bool(false)]),
                                            .object(["id": .number(7), "amount": .number(600), "dueDate": .string("2027-02-01"), "paid": .bool(false)]),
                                          ])]
        let root: [String: JSONValue] = ["printFiles": .array([]), "printLog": .array([.object(order)]), "settings": .object([:])]
        try await withPerfBook(root) { shop, url in
            var rows = PlanDraftRow.rows(of: order)
            if case .string(let minted) = rows[0].ruleId { #expect(minted.hasPrefix("INS")) } else { Issue.record("no id minted for an open row") }
            #expect(rows[1].ruleId == .number(7), "a numeric id is matched as stored")
            #expect(await shop.recordPlanRow("I", rows: rows, rowId: rows[0].ruleId, method: "cash", paidAt: "2026-12-10"),
                    Comment(rawValue: shop.moveProblem ?? "-"))
            var after = try Self.s1Job(url, "I")
            #expect(Self.s1Number(after["paidAmount"]) == 400)
            let first = PaymentPlanRules.rows(after).first
            if case .object(let o)? = first { #expect(o["id"] == rows[0].ruleId && o["paid"] == .bool(true)) }
            rows = PlanDraftRow.rows(of: after)
            #expect(await shop.recordPlanRow("I", rows: rows, rowId: .number(7), method: "cash", paidAt: "2026-12-10"),
                    Comment(rawValue: shop.moveProblem ?? "-"))
            after = try Self.s1Job(url, "I")
            #expect(Self.s1Number(after["paidAmount"]) == 1000)
        }
    }

    @Test("Record payment… says what the rule will take, not the row's amount; a plan row's payment is announced exactly once")
    @MainActor func recordFigureAndOnce() async throws {
        // Base 1000, paid 1100: 100 recorded outside the plan pays part of the 373.34 row.
        let order: [String: JSONValue] = ["id": .string("F"), "status": .string("pending"), "price": .number(2120),
                                          "paidAmount": .number(1100), "paymentStatus": .string("partial"), "instalmentBase": .number(1000),
                                          "instalments": .array([.object(["id": .string("A"), "amount": .number(373.34),
                                                                          "dueDate": .string("2027-01-01"), "paid": .bool(false)])])]
        let root: [String: JSONValue] = ["printFiles": .array([]), "printLog": .array([.object(order)]), "settings": .object([:])]
        try await withPerfBook(root) { shop, url in
            let c = try #require(await shop.planContext("F"))
            let rows = PlanDraftRow.rows(of: c.before)
            guard case .pay(let pay, _) = Shop.rowPayment(rows, rowId: .string("A"), c) else { Issue.record("refused"); return }
            #expect(abs(pay - 273.34) < 0.0005, "the sheet must say 273.34, not 373.34")
            let before = shop.paymentsAnnounced
            #expect(await shop.recordPlanRow("F", rows: rows, rowId: .string("A"), method: "cash", paidAt: "2026-12-10"))
            #expect(shop.paymentsAnnounced == before + 1, "announced exactly once")
            #expect(abs((Self.s1Number(try Self.s1Job(url, "F")["paidAmount"]) ?? 0) - 1373.34) < 0.0005)
            // A refused row (already paid) announces nothing.
            #expect(await shop.recordPlanRow("F", rows: PlanDraftRow.rows(of: try Self.s1Job(url, "F")), rowId: .string("A"),
                                             method: "cash", paidAt: "2026-12-10") == false)
            #expect(shop.paymentsAnnounced == before + 1)
        }
    }

    @Test("Save over what is owed is refused in the desktop's words and says by how much; the draft can be trimmed to fit")
    @MainActor func overOwedThenTrim() async throws {
        let order: [String: JSONValue] = ["id": .string("T"), "status": .string("pending"), "price": .number(1000),
                                          "paidAmount": .number(0), "paymentStatus": .string("unpaid")]
        let root: [String: JSONValue] = ["printFiles": .array([]), "printLog": .array([.object(order)]), "settings": .object([:])]
        try await withPerfBook(root) { shop, url in
            let rows = [PlanDraftRow(id: "a", amount: 800, dueDate: "2027-01-01"), PlanDraftRow(id: "b", amount: 400, dueDate: "2027-02-01")]
            #expect(await shop.savePlan("T", rows: rows) == false)
            #expect(shop.moveProblem == shop.planRefusal("over_owed", over: 200, currency: "SAR"))
            #expect(try Self.s1Job(url, "T") == order, "nothing written")
            let c = try #require(await shop.planContext("T"))
            let trimmed = PaymentPlanRules.trim(c.before, rows: rows.map(\.json), owedNow: c.owedNow, places: c.places)
                .enumerated().map { PlanDraftRow($1, index: $0) }
            #expect(await shop.savePlan("T", rows: trimmed))
            #expect(PaymentPlanRules.rows(try Self.s1Job(url, "T")).count == trimmed.count)
        }
    }
}
