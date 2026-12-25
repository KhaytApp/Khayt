import Foundation

/// Is a job PAST ITS PAYMENT DATE: unpaid and past due. The one definition the Today card's
/// "{n} past payment date" counts. It is `lib/receivables.js pastPaymentDate`, held to
/// `test/fixtures/overdue-invoices-vectors.json` by `PastPaymentDateTests`, and lives in KhaytCore
/// so the phone can count the same jobs.
///
/// The card used to count `lib/payment-reminder.js`'s reminder queue (through the engine), which is
/// a different question. Grace days, the cooldown, the reminder count and the reminders switch
/// decide who gets a MESSAGE, not whether money is late. So a job reminded yesterday dropped out of
/// "overdue", and switching reminders off emptied the count. Nor is this the attention engine's
/// "late", which is unfinished work past its DELIVERY date (the toolbar's "{n} late", the row
/// badges). Found by the Dec 14 CI capture: "10 overdue" on the card beside "6 late" on the pill,
/// over one book.
///
/// The rule:
/// * Work that cannot owe (a quote, a cancelled, voided or credited job) is never past.
/// * Owing nothing (`owed`, the job's OWN currency, the caller's money figure) is never past.
/// * Paid or reserved at the store, amount unknown, and nobody has answered yet
///   (`StorePaymentAnswer.paidWaits`): never past. It still counts as owed.
/// * On an instalment plan: past when an open row, after money paid outside the plan settles the
///   oldest rows first, is past ITS own date (else the job's date). The customer's terms are not
///   added on top.
/// * Otherwise: past once today is after the invoice date plus the customer's terms
///   (`PaymentTerms.dueDate`). Due today is not past.
public enum PastPaymentDate {
    public typealias Record = [String: JSONValue]

    /// `places` is the job currency's decimals, for the plan's rows (`PaymentPlanRules.digitsFor`).
    /// `today` is the shop's local day, `YYYY-MM-DD`.
    public static func isPast(_ order: Record, owed: Double, client: Record?, today: String, places: Int) -> Bool {
        if JSSemantics.truthy(order["voidedAt"]) || JSSemantics.truthy(order["creditedAt"]) { return false }
        if case .string(let status)? = order["status"], status == "quote" || status == "cancelled" { return false }
        if StorePaymentAnswer.paidWaits(order) { return false }
        let owing = owed.isFinite ? max(0, owed) : 0
        guard owing > 0.005 else { return false }
        if !PaymentPlanRules.rows(order).isEmpty {
            let jobDay = text(order["date"])
            return capInstalments(order, owed: owing, places: places).contains { row in
                let own = text(row.row["dueDate"])
                return isAfter(today, String((own.isEmpty ? jobDay : own).prefix(10)))
            }
        }
        return isAfter(today, PaymentTerms.dueDate(order: order, customer: client))
    }

    /// The plan's open rows, capped at what the job still owes: money paid outside the plan settles
    /// the OLDEST rows first (`lib/receivables.js capInstalments`). Rows that come to nothing are left out.
    static func capInstalments(_ order: Record, owed: Double, places: Int) -> [(row: Record, amount: Double)] {
        let stored = PaymentPlanRules.rows(order).map(PaymentPlanRules.obj)
        let allocation = PaymentPlanRules.allocate(order, places: places).rows
        var rows: [(row: Record, amount: Double, index: Int, due: String)] = []
        for (i, r) in stored.enumerated() {
            guard i < allocation.count, allocation[i].state == "open" else { continue }
            let amount = max(0, PaymentPlanRules.num(r["amount"]) - allocation[i].part)
            let own = text(r["dueDate"])
            if amount > 0 { rows.append((r, amount, i, String((own.isEmpty ? text(order["date"]) : own).prefix(10)))) }
        }
        let listed = rows.reduce(0) { $0 + $1.amount }
        var excess = cents(listed - max(0, owed))
        if excess > 0 {
            let oldest: [Int] = rows.indices.sorted { (a: Int, b: Int) -> Bool in
                let da: String = rows[a].due, db: String = rows[b].due
                if da != db { return da < db }
                return rows[a].index < rows[b].index
            }
            for k in oldest {
                if excess <= 0 { break }
                let off = min(rows[k].amount, excess)
                rows[k].amount = cents(rows[k].amount - off)
                excess = cents(excess - off)
            }
        }
        return rows.filter { $0.amount > 0 }.map { ($0.row, $0.amount) }
    }

    /// `daysSince(day, today) > 0`: today is after `day`. Not a day is never.
    static func isAfter(_ today: String, _ day: String) -> Bool {
        guard let days = PaymentTerms.daysBetween(day, today) else { return false }
        return days > 0
    }

    /// `String(v || '')` for the strings a book stores.
    private static func text(_ v: JSONValue?) -> String {
        if JSSemantics.truthy(v), case .string(let s)? = v { return s }
        return ""
    }

    /// `Math.round(x * 100) / 100`.
    private static func cents(_ x: Double) -> Double { (x * 100 + 0.5).rounded(.down) / 100 }
}
