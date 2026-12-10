import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// `plan-row-taken-vectors.json` (#3236, the #3233 review) through THIS APP: a plan row collected
/// short holds what it took (`taken`), and every reader of what the rows received reads that, not
/// the row's amount. Each op runs on a real book:
///   collect → `Shop.recordPlanRow`, cover → `Shop.coverPlanRow`, price → the job's price edited,
///   sheet → the Record payment sheet's own preflight (its plan floor read off `Order.PlanRow.held`,
///   the HIGH the review found) AND `Shop.recordPayment`.
/// After each: ok, paid, paidAmount, owes, unallocated and every row's paid / taken, as lib says.
///
/// In `LibraryEditPerfTests`, which is `@Suite(.serialized)`: store-backed shops.
extension LibraryEditPerfTests {

    static func takenVectors() throws -> [[String: Any]] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/plan-row-taken-vectors.json")
        let all = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        return try #require(all["cases"] as? [[String: Any]])
    }

    /// The Record payment sheet's answer for `typed` on this job, as the sheet asks it.
    static func sheetPreflight(_ job: [String: JSONValue], typed: Double, digits: Int) throws -> PaymentSheetPreflight.State {
        var rows: [Order.PlanRow] = []
        if case .array(let a)? = job["instalments"] {
            rows = try JSONDecoder().decode([Order.PlanRow].self, from: JSONEncoder().encode(JSONValue.array(a)))
        }
        var base: Double? = nil
        if case .number(let b)? = job["instalmentBase"] { base = b }
        let paid = Self.s1Number(job["paidAmount"]) ?? 0
        let floor = PaymentSheetPreflight.planFloor(base: base, rowCount: rows.count,
                                                    recordedRows: rows.filter { $0.paid && $0.recorded && !$0.covered }.map(\.held),
                                                    digits: digits)
        return PaymentSheetPreflight.state(typed: typed, opening: paid, paidBefore: paid, cap: 1_000_000,
                                           keptBack: 0, keptMine: 0, digits: digits, live: true, planFloor: floor)
    }

    @Test("plan-row-taken: a short row holds what it took; the plan floor, owed and the sheet read it (collect, cover, price, sheet)")
    @MainActor func planRowTaken() async throws {
        let cases = try Self.takenVectors()
        #expect(cases.count >= 9)
        for c in cases {
            let name = c["name"] as? String ?? "?"
            let settings = try Self.s1Json(c["settings"] ?? [:])
            var currency = "SAR"
            if case .object(let s) = settings, case .string(let cur)? = s["currency"] { currency = cur }
            let digits = CurrencyDigits.minor(currency)
            let root: [String: JSONValue] = ["printFiles": .array([]), "printLog": try Self.s1Json(c["book"] ?? []),
                                             "settings": settings, "clients": .array([])]
            let ops = try #require(c["ops"] as? [[String: Any]])
            let said = try #require(c["said"] as? [[String: Any]])
            let today = c["today"] as? String ?? "2026-12-10"
            let replay: @MainActor () async throws -> Void = {
            try await withPerfBook(root) { shop, url in
                for (i, (op, want)) in zip(ops, said).enumerated() {
                    let kind = op["op"] as? String ?? ""
                    let tag = "\(name) #\(i) \(kind)"
                    let before = try Self.s1Job(url, "N")
                    var ok = true
                    switch kind {
                    case "collect":
                        ok = await shop.recordPlanRow("N", rows: PlanDraftRow.rows(of: before),
                                                      rowId: .string(op["row"] as? String ?? ""), method: "cash", paidAt: today)
                    case "cover":
                        ok = await shop.coverPlanRow("N", rows: PlanDraftRow.rows(of: before),
                                                     rowId: .string(op["row"] as? String ?? ""), today: today)
                    case "price":
                        let value = (op["value"] as? NSNumber)?.doubleValue ?? 0
                        try StoreWriter.update(storeURL: url, owns: { true }, whoHasIt: { nil }) { book in
                            guard case .array(var rows)? = book["printLog"] else { return }
                            for j in rows.indices { if case .object(var o) = rows[j], o["id"] == .string("N") { o["price"] = .number(value); rows[j] = .object(o) } }
                            book["printLog"] = .array(rows)
                        }
                        await shop.load(shop.source)
                    case "sheet":
                        let amount = (op["amount"] as? NSNumber)?.doubleValue ?? 0
                        // The sheet's own preflight first: what Save would be held to.
                        let pre = try Self.sheetPreflight(before, typed: amount, digits: digits)
                        if case .planRecorded = pre {
                            #expect(want["reason"] as? String == "plan_recorded", "\(tag): the sheet held \(amount) below a floor lib does not")
                            ok = false
                        } else {
                            #expect(want["reason"] as? String != "plan_recorded", "\(tag): the sheet let \(amount) through below the floor")
                            ok = await shop.recordPayment("N", amount: amount, method: "cash", paidAt: Date())
                        }
                    default: Issue.record("\(tag): unknown op")
                    }
                    let after = try Self.s1Job(url, "N")
                    #expect(ok == (want["ok"] as? Bool), "\(tag): ok \(ok) (\(shop.moveProblem ?? "-"))")
                    #expect(Self.s1Close(Self.s1Number(after["paidAmount"]) ?? 0, (want["paidAmount"] as? NSNumber)?.doubleValue),
                            "\(tag): paidAmount \(after["paidAmount"] ?? .null)")
                    let paid = (Self.s1Number(after["paidAmount"]) ?? 0) - (Self.s1Number(before["paidAmount"]) ?? 0)
                    if kind == "collect" { #expect(Self.s1Close(paid, (want["paid"] as? NSNumber)?.doubleValue), "\(tag): paid \(paid)") }
                    if let w = (want["owes"] as? NSNumber)?.doubleValue {
                        let owes = await shop.planContext("N")?.owedNow
                        #expect(Self.s1Close(owes, w), "\(tag): owes \(owes ?? -1), want \(w)")
                    }
                    if let w = (want["unallocated"] as? NSNumber)?.doubleValue {
                        #expect(Self.s1Close(PaymentPlanRules.allocate(after).unallocated, w), "\(tag): unallocated")
                    }
                    for r in (want["rows"] as? [[String: Any]] ?? []) {
                        let rid = r["id"] as? String ?? ""
                        let row = PaymentPlanRules.rows(after).compactMap { v -> [String: JSONValue]? in
                            if case .object(let o) = v, o["id"] == .string(rid) { return o }; return nil }.first
                        guard let row else { Issue.record("\(tag): \(rid) missing"); continue }
                        let isPaid = row["paid"] == .bool(true)
                        #expect(isPaid == (r["paid"] as? Bool), "\(tag): \(rid) paid")
                        let holds = isPaid ? PaymentPlanRules.rowTaken(row) : 0
                        #expect(Self.s1Close(holds, (r["taken"] as? NSNumber)?.doubleValue), "\(tag): \(rid) holds \(holds)")
                    }
                }
            }
            }
            // Exactly these two cases wait for the places port: any other case (a new currency, a new
            // three-place one) runs bare, so it cannot hide behind this (#3234 re-check).
            if !Self.waitingForPlaces.contains(name) {
                try await replay()
            } else {
                // A three-place currency (KWD) waits for the places port of KhaytCore PaymentPlanRules
                // (the iPhone lane's, Dev Hub): it still rounds the plan at 2 places (4.13 for 4.125).
                // A known issue, so this test fails the day the port lands and the cases pass.
                await withKnownIssue("PaymentPlanRules rounds at 2 places until the places port (\(name))") {
                    try await replay()
                }
            }
        }
    }

    static let waitingForPlaces: Set<String> = ["kwd_short_take_at_three_places", "kwd_cover_at_three_places"]

    @Test("a row collected short reads what it holds on the Mac: Order.PlanRow.held is taken, else the amount")
    func planRowHeld() throws {
        let rows = try JSONDecoder().decode([Order.PlanRow].self, from: Data(#"""
            [{"id":"a","amount":500,"paid":true,"recorded":true,"taken":400},
             {"id":"b","amount":500,"paid":true,"recorded":true},
             {"id":"c","amount":500,"paid":true,"recorded":true,"taken":"350"},
             {"id":"d","amount":500,"paid":true,"recorded":true,"taken":null}]
            """#.utf8))
        #expect(rows.map(\.held) == [400, 500, 350, 500])
    }
}
