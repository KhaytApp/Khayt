import Foundation
import KhaytCore

// ── A PAYMENT PLAN ON THE S1 RULE (Mac) ─────────────────────────────────────
//
// The Mac form of the desktop's S1 Payment plan dialog
// (`renderer/payment-plan-dialog.js`, Figma desktop 108:1593/1688/1783). The
// plan is the schedule; money moves only through Record payment. Every figure
// and every refusal is `lib/payment-plan.js`, natively: `PaymentPlanRules`
// (KhaytCore, shared with the iPhone, held to the shared vectors). No
// JavaScript: the plan's two crossings (`monthlyPlan`, `collectionTotals`)
// are gone.
//
//   - What is OWED is the rule's `owedNow`, over the cash the job can take
//     (`cashDue`) read with the WHOLE book and the customers: a carry from a
//     voided invoice, a gift card, a credit note and tax on top all count
//     (money fuzz p1/p2). The old collect asked with the settings alone and
//     over-collected after a carry.
//   - Save is `applyPlan`: it never touches paidAmount, refuses a plan over
//     what is owed, and locks paid rows (no edit, no remove, no untick).
//   - A row is paid only by Record payment (`recordRowPayment`), on the stored plan
//     when the shop has not changed it (else the draft is saved first), which goes
//     through this app's own Record payment write (`paymentInWrite`): the
//     voided refusal, what this app cannot carry, the rule's clamp, status
//     and payment log row, the receipt and the webhooks.
//   - A row money already recorded pays is stamped with `coverRow`.

/// One row of a plan as the sheet holds it. An untouched row goes back to the
/// rule BYTE FOR BYTE (`raw`), so `applyPlan`'s paid-row lock sees it unchanged.
struct PlanDraftRow: Equatable, Identifiable {
    var id: String
    var amount: Double
    var dueDate: String
    var note: String
    var paid: Bool
    var paidAt: String?
    var method: String?
    var recorded: Bool
    /// Anything else the row carries (`covered`), kept as it was.
    var rest: [String: JSONValue] = [:]
    var raw: JSONValue?

    init(id: String, amount: Double, dueDate: String, note: String = "", paid: Bool = false,
         paidAt: String? = nil, method: String? = nil, recorded: Bool = false) {
        self.id = id; self.amount = amount; self.dueDate = dueDate; self.note = note; self.paid = paid
        self.paidAt = paidAt; self.method = method; self.recorded = recorded
    }

    init(_ v: JSONValue, index: Int) {
        var o: [String: JSONValue] = [:]
        if case .object(let x) = v { o = x }
        func text(_ k: String) -> String? { if case .string(let s)? = o[k] { return s }; return nil }
        var amount = 0.0
        switch o["amount"] {
        case .number(let n)?: amount = n
        // A stored string amount, as JavaScript reads it (Number(s)), never a typed field.
        case .string?: let n = JSSemantics.number(o["amount"]); amount = n.isFinite ? n : 0
        default: break
        }
        self.init(id: text("id") ?? "INS-" + String(index), amount: amount, dueDate: text("dueDate") ?? "",
                  note: text("note") ?? "", paid: o["paid"] == .bool(true), paidAt: text("paidAt"),
                  method: text("method"), recorded: o["recorded"] == .bool(true))
        for (k, x) in o where !Self.fields.contains(k) { rest[k] = x }
        raw = v
    }

    static let fields: Set<String> = ["id", "amount", "dueDate", "note", "paid", "paidAt", "method", "recorded"]

    /// What goes back to the rule: the stored row when nothing in it changed.
    var json: JSONValue {
        if let raw, PlanDraftRow(raw, index: 0).sameFields(as: self) { return raw }
        var o = rest
        o["id"] = .string(id); o["amount"] = .number(amount); o["dueDate"] = .string(dueDate)
        o["note"] = .string(note); o["paid"] = .bool(paid); o["paidAt"] = paidAt.map(JSONValue.string) ?? .null
        if recorded { o["recorded"] = .bool(true) }
        if let method { o["method"] = .string(method) }
        return .object(o)
    }

    func sameFields(as other: PlanDraftRow) -> Bool {
        id == other.id && amount == other.amount && dueDate == other.dueDate && note == other.note
            && paid == other.paid && paidAt == other.paidAt && method == other.method && recorded == other.recorded
    }

    static func == (a: PlanDraftRow, b: PlanDraftRow) -> Bool { a.sameFields(as: b) && a.rest == b.rest }

    /// The rows a job stores, as the sheet opens them.
    static func rows(of order: [String: JSONValue]) -> [PlanDraftRow] {
        PaymentPlanRules.rows(order).enumerated().map { PlanDraftRow($1, index: $0) }
    }
}

/// The job a plan is written on, read inside the write (or for the sheet).
struct PlanContext {
    let before: [String: JSONValue]
    /// `owedNow`: the cash the job can take (`cashDue`) less what is paid.
    let owedNow: Double
    let currency: String
}

extension Shop {

    /// The rule's reasons the desktop names (`ppd.refused.<reason>`); any other
    /// is `js.refused_other`, as the dialog's `reasonText` says it.
    static let planReasons: Set<String> = [
        "over_owed", "paid_row_locked", "paid_needs_payment", "bad_amount", "over_billed", "already_paid",
        "quote", "nothing_owed", "voided", "cancelled", "use_recorded", "not_covered", "no_base", "plan_recorded",
    ]

    /// The rule's refusal in the shop's words, {over} in the job's currency.
    func planRefusal(_ code: String, over: Double? = nil, currency: String) -> String {
        let key: String
        switch code {
        case "need_price": key = "inst.need_price"
        case _ where Self.planReasons.contains(code): key = "ppd.refused." + code
        default: key = "js.refused_other"
        }
        return words.callIt(key, ["over": .string(Money.text(over ?? 0, currency))])
    }

    /// The job's currency, as its figures are written in.
    static func planCurrency(_ order: [String: JSONValue], settings: [String: JSONValue]) -> String {
        if case .string(let c)? = order["currency"], !c.isEmpty { return c }
        return shopCurrencyOf(settings)
    }

    /// What the job owes now, read with the whole book and the customers.
    static func planContext(order: JSONValue, settings: [String: JSONValue], orders: [JSONValue],
                                        clients: [JSONValue], engine: KhaytEngine) async throws -> PlanContext {
        guard case .object(let before) = order else { throw MoveRefused(sentence: "") }
        let cash = try await engine.cashDue(order: order, settings: settings, orders: orders, clients: clients).cash
        return PlanContext(before: before, owedNow: PaymentPlanRules.owedNow(cash: cash, order: before),
                           currency: planCurrency(before, settings: settings))
    }

    /// The plan context from the book as this app holds it, for the sheet.
    func planContext(_ id: Order.ID) async -> PlanContext? {
        guard let engine, let raw = orderRows.first(where: { Self.recordId($0) == id }) else { return nil }
        return try? await Self.planContext(order: raw, settings: settingsDict, orders: orderRows,
                                           clients: clientRows, engine: engine)
    }

    /// Inside a write: the context from the book on disk.
    private func planContext(_ order: JSONValue, _ root: [String: JSONValue], _ engine: KhaytEngine) async throws -> PlanContext {
        do {
            return try await Self.planContext(order: order, settings: Self.settings(root), orders: Self.rows(root, "printLog"),
                                              clients: Self.rows(root, "clients"), engine: engine)
        } catch is MoveRefused {
            throw MoveRefused(sentence: words.callIt("mac.move_gone"))
        }
    }

    /// The draft saved onto a copy of the job (`applyPlan`); refused, the rule's words.
    private func planSaved(_ rows: [PlanDraftRow], _ c: PlanContext) throws -> [String: JSONValue] {
        var after = c.before
        let applied = PaymentPlanRules.apply(&after, rows: rows.map(\.json), owedNow: c.owedNow)
        guard applied.ok else {
            throw MoveRefused(sentence: planRefusal(applied.reason ?? "", over: applied.over, currency: c.currency))
        }
        return after
    }

    /// The plan a row is recorded or covered on. An UNCHANGED plan with its base is the
    /// stored one, as lib's recordRowPayment / coverRow take it: saving it first would
    /// refuse `over_owed` on a plan that asks more than is now owed (a carry, a credit
    /// note since), and the row could never be collected until the plan was trimmed
    /// (plan-chase p1). A changed draft, or a plan from before the base was kept, is
    /// saved first (`applyPlan`), as the desktop dialog saves before it records.
    private func planForRow(_ rows: [PlanDraftRow], _ c: PlanContext) throws -> [String: JSONValue] {
        var hasBase = false
        if case .number? = c.before["instalmentBase"] { hasBase = true }
        if hasBase, rows.map(\.json) == PaymentPlanRules.rows(c.before) { return c.before }
        return try planSaved(rows, c)
    }

    /// Save the draft (`applyPlan`). Refused: nothing written, the rule's words in `moveProblem`.
    @discardableResult
    func savePlan(_ id: Order.ID, rows: [PlanDraftRow]) async -> Bool {
        await writeToOneOrder(id, named: words.callIt("ppd.title"), as: .person("invoicing", "edit")) { order, engine, root in
            let c = try await self.planContext(order, root, engine)
            return OneOrderEdit(order: .object(try self.planSaved(rows, c)))
        }
    }

    /// Stamp a row that money already recorded pays (`coverRow`): no money moves.
    @discardableResult
    func coverPlanRow(_ id: Order.ID, rows: [PlanDraftRow], rowId: String, today: String? = nil) async -> Bool {
        await writeToOneOrder(id, named: words.callIt("ppd.cover"), as: .person("invoicing", "edit")) { order, engine, root in
            let c = try await self.planContext(order, root, engine)
            var after = try self.planForRow(rows, c)
            if let code = PaymentPlanRules.cover(&after, rowId: .string(rowId), today: today ?? Self.localDay()) {
                throw MoveRefused(sentence: self.planRefusal(code, currency: c.currency))
            }
            return OneOrderEdit(order: .object(after))
        }
    }

    /// Collect one row (`recordRowPayment`): the plan saved first, then what is
    /// left of the row (never more than the job can take) recorded through
    /// Record payment's own write, then the row stamped paid by it. One write:
    /// the plan, its base, the payment, its status and its payment log row.
    @discardableResult
    func recordPlanRow(_ id: Order.ID, rows: [PlanDraftRow], rowId: String, method: String, paidAt: String) async -> Bool {
        guard permitted("invoicing", "edit") else { return false }
        var outward = PaymentOutward()
        let wrote = await writeToOneOrder(id, named: words.callIt("ppd.record"), as: .person("invoicing", "edit")) { order, engine, root in
            let c = try await self.planContext(order, root, engine)
            let plan = try self.planForRow(rows, c)
            let total: Double
            switch PaymentPlanRules.rowPayment(plan, rowId: .string(rowId), owedNow: c.owedNow) {
            case .refused(let code): throw MoveRefused(sentence: self.planRefusal(code, currency: c.currency))
            case .pay(_, let t): total = t
            }
            // As lib's recordRowPayment calls it: no cap refusal of its own (the
            // row's figure is already capped at what is owed).
            let (done, out) = try await self.paymentInWrite(order: .object(plan), amount: total, method: method,
                                                            paidAt: paidAt, refuseOverCap: false,
                                                            engine: engine, root: root)
            guard case .object(var after) = done.order else { throw MoveRefused(sentence: self.words.callIt("mac.move_gone")) }
            PaymentPlanRules.stamp(&after, rowId: .string(rowId), method: method, paidAt: paidAt)
            outward = out
            return OneOrderEdit(order: .object(after))
        }
        guard wrote else { return false }
        await afterPayment(id, outward)
        return true
    }
}
