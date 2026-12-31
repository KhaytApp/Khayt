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
    /// The sheet's key for the row (a string id as stored, else a stand-in).
    var id: String
    /// The id the RULE matches on, as the book stores it: a string, a number, or
    /// none (`.null`) for an older paid row that never had one (it is locked, so
    /// nothing addresses it). An open row with no id gets a minted one, which makes
    /// the draft a change, so it is saved before it is recorded (#3234 review).
    var ruleId: JSONValue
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
        self.id = id; self.ruleId = .string(id); self.amount = amount; self.dueDate = dueDate; self.note = note
        self.paid = paid; self.paidAt = paidAt; self.method = method; self.recorded = recorded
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
        let paid = o["paid"] == .bool(true)
        self.init(id: "", amount: amount, dueDate: text("dueDate") ?? "",
                  note: text("note") ?? "", paid: paid, paidAt: text("paidAt"),
                  method: text("method"), recorded: o["recorded"] == .bool(true))
        for (k, x) in o where !Self.fields.contains(k) { rest[k] = x }
        raw = v
        switch o["id"] {
        case .string(let s)? where !s.isEmpty:
            id = s; ruleId = .string(s)
        case .some(let other) where other != .null:
            // A numeric (or other) id: matched as stored, shown by a key of its own.
            id = "#" + String(index); ruleId = other
        default:
            if paid {
                // Locked and never addressed: no id, and none invented.
                id = "#" + String(index); ruleId = .null
            } else {
                let minted = Shop.uids("INS", count: 1).first ?? ("INS-" + UUID().uuidString.prefix(8))
                id = minted; ruleId = .string(minted)
                raw = nil   // written back with its new id
            }
        }
    }

    static let fields: Set<String> = ["id", "amount", "dueDate", "note", "paid", "paidAt", "method", "recorded"]

    /// What goes back to the rule: the stored row when nothing in it changed.
    var json: JSONValue {
        if let raw, PlanDraftRow(raw, index: 0).sameValues(as: self) { return raw }
        var o = rest
        if ruleId != .null { o["id"] = ruleId }
        o["amount"] = .number(amount); o["dueDate"] = .string(dueDate)
        o["note"] = .string(note); o["paid"] = .bool(paid); o["paidAt"] = paidAt.map(JSONValue.string) ?? .null
        if recorded { o["recorded"] = .bool(true) }
        if let method { o["method"] = .string(method) }
        return .object(o)
    }

    func sameFields(as other: PlanDraftRow) -> Bool {
        id == other.id && ruleId == other.ruleId && amount == other.amount && dueDate == other.dueDate && note == other.note
            && paid == other.paid && paidAt == other.paidAt && method == other.method && recorded == other.recorded
    }

    /// The row's values, ignoring the sheet's key (a re-read of `raw` keys it afresh).
    func sameValues(as other: PlanDraftRow) -> Bool {
        amount == other.amount && dueDate == other.dueDate && note == other.note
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
    /// The places of the job's currency (`digitsFor`, KhaytCore's shared rule): a dinar's
    /// three, a yen's none. Every rule call reads the plan at these (#3239).
    let places: Int

    init(before: [String: JSONValue], owedNow: Double, currency: String, places: Int? = nil) {
        self.before = before
        self.owedNow = owedNow
        self.currency = currency
        self.places = places ?? CurrencyDigits.minor(currency)
    }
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
        return words.callIt(key, ["over": .string(Money.text(over ?? 0, currency, digits: CurrencyDigits.minor(currency)))])
    }

    /// The job's currency by the rule's own chain (lib orderCurrency: the job's, then
    /// its customer's, then the shop's), native in KhaytCore.
    static func planCurrency(_ order: [String: JSONValue], settings: [String: JSONValue], clients: [JSONValue]) -> String {
        PortalPaymentQuestion.jobCurrency(.object(order), settings: settings, clients: clients)
    }

    /// What the job owes now, read with the whole book and the customers.
    static func planContext(order: JSONValue, settings: [String: JSONValue], orders: [JSONValue],
                                        clients: [JSONValue], engine: KhaytEngine) async throws -> PlanContext {
        guard case .object(let before) = order else { throw MoveRefused(sentence: "") }
        // UNROUNDED (cashDueRaw): cashDue is two places, and a dinar job owes to the fils (#3227).
        let due = try await engine.cashDue(order: order, settings: settings, orders: orders, clients: clients)
        let places = PaymentPlanRules.digitsFor(before, settings: settings, clients: clients)
        return PlanContext(before: before, owedNow: PaymentPlanRules.owedNow(cash: due.cashRaw ?? due.cash, order: before, places: places),
                           currency: planCurrency(before, settings: settings, clients: clients), places: places)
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
        let applied = PaymentPlanRules.apply(&after, rows: rows.map(\.json), owedNow: c.owedNow, places: c.places)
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
        let hasBase = PaymentPlanRules.hasBase(c.before)
        if hasBase, rows.map(\.json) == PaymentPlanRules.rows(c.before) { return c.before }
        return try planSaved(rows, c)
    }

    /// What recording `rowId` would take, on the plan it would be recorded on
    /// (`planForRow`): what is left of the row, never more than the job can take.
    /// The Record sheet says this figure, not the row's amount (#3234 review).
    nonisolated static func rowPayment(_ rows: [PlanDraftRow], rowId: JSONValue, _ c: PlanContext) -> PaymentPlanRules.RowPayment {
        var plan = c.before
        let hasBase = PaymentPlanRules.hasBase(c.before)
        if !(hasBase && rows.map(\.json) == PaymentPlanRules.rows(c.before)) {
            let applied = PaymentPlanRules.apply(&plan, rows: rows.map(\.json), owedNow: c.owedNow, places: c.places)
            if !applied.ok { return .refused(applied.reason ?? "") }
        }
        return PaymentPlanRules.rowPayment(plan, rowId: rowId, owedNow: c.owedNow, places: c.places)
    }

    /// Money goes onto the row the person SAW: a plan that changed elsewhere since the sheet
    /// opened takes no payment through it, whether or not anything was typed here.
    private func planUnmoved(_ opened: [JSONValue]?, _ c: PlanContext) throws {
        if let opened, opened != PaymentPlanRules.rows(c.before) {
            throw MoveRefused(sentence: ListClash.sentence(.plan, words))
        }
    }

    /// Save the draft (`applyPlan`). Refused: nothing written, the rule's words in `moveProblem`.
    @discardableResult
    func savePlan(_ id: Order.ID, rows: [PlanDraftRow], opened: [JSONValue]? = nil) async -> Bool {
        await writeToOneOrder(id, named: words.callIt("ppd.title"), as: .person("invoicing", "edit")) { order, engine, root in
            let c = try await self.planContext(order, root, engine)
            let stored = PaymentPlanRules.rows(c.before), typed = rows.map(\.json)
            if let opened, opened != stored {
                // Nothing typed here, or the same typed there: the book's plan is the plan.
                if typed == opened || typed == stored { return OneOrderEdit(order: order) }
                throw MoveRefused(sentence: ListClash.sentence(.plan, self.words))
            }
            return OneOrderEdit(order: .object(try self.planSaved(rows, c)))
        }
    }

    /// Stamp a row that money already recorded pays (`coverRow`): no money moves.
    @discardableResult
    func coverPlanRow(_ id: Order.ID, rows: [PlanDraftRow], rowId: JSONValue, today: String? = nil,
                      opened: [JSONValue]? = nil) async -> Bool {
        await writeToOneOrder(id, named: words.callIt("ppd.cover"), as: .person("invoicing", "edit")) { order, engine, root in
            let c = try await self.planContext(order, root, engine)
            try self.planUnmoved(opened, c)
            var after = try self.planForRow(rows, c)
            if let code = PaymentPlanRules.cover(&after, rowId: rowId, today: today ?? Self.localDay(), places: c.places) {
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
    func recordPlanRow(_ id: Order.ID, rows: [PlanDraftRow], rowId: JSONValue, method: String, paidAt: String,
                       opened: [JSONValue]? = nil) async -> Bool {
        guard permitted("invoicing", "edit") else { return false }
        await storeOrderFirstSynced(id)
        var outward = PaymentOutward()
        let wrote = await writeToOneOrder(id, named: words.callIt("ppd.record"), as: .person("invoicing", "edit")) { order, engine, root in
            let c = try await self.planContext(order, root, engine)
            try self.planUnmoved(opened, c)
            let plan = try self.planForRow(rows, c)
            let total: Double
            let taken: Double
            switch PaymentPlanRules.rowPayment(plan, rowId: rowId, owedNow: c.owedNow, places: c.places) {
            case .refused(let code): throw MoveRefused(sentence: self.planRefusal(code, currency: c.currency))
            case .pay(let pay, let t):
                total = t
                // What the row holds once paid: this payment and the outside money it absorbed (#3236).
                taken = PaymentPlanRules.taken(plan, rowId: rowId, pay: pay, places: c.places)
            }
            // As lib's recordRowPayment calls it: no cap refusal of its own (the
            // row's figure is already capped at what is owed).
            let (done, out) = try await self.paymentInWrite(order: .object(plan), amount: total, method: method,
                                                            paidAt: paidAt, refuseOverCap: false,
                                                            engine: engine, root: root)
            guard case .object(var after) = done.order else { throw MoveRefused(sentence: self.words.callIt("mac.move_gone")) }
            PaymentPlanRules.stamp(&after, rowId: rowId, method: method, paidAt: paidAt, taken: taken, places: c.places)
            outward = out
            return OneOrderEdit(order: .object(after), settings: out.settings)
        }
        guard wrote else { return false }
        await afterPayment(id, outward)
        return true
    }
}
