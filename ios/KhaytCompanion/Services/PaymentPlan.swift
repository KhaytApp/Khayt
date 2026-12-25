import Foundation
import KhaytCore

// ── A PAYMENT PLAN ON THE S1 RULE (iPhone parity phase 2b) ──────────────────
//
// The phone-sized form of the desktop's S1 Payment plan dialog
// (`renderer/payment-plan-dialog.js`, Figma desktop 108:1593/1688, rules
// 108:1783), signed off for Turki by Dev Hub in the iPhone file (408:3).
//
// The plan is the schedule; money moves only through Record payment. Every
// figure and every refusal is `lib/payment-plan.js`, ported natively to
// `PaymentPlanRules` (KhaytCore) and proved against its shared vectors; the
// money goes through the existing payment path (`KhaytEngine.recordPayment`):
//   - Save is `applyPlan`: it never touches paidAmount, refuses a plan over
//     what is owed, and locks paid rows (no edit, no remove, no untick);
//   - "Three monthly payments" is `monthlyPlan` over what is OWED (`owedNow`);
//   - a row is paid only by `recordRowPayment`, which records the money
//     through `recordPayment` (its clamp, its status, the payment log);
//   - a row money already recorded pays is stamped with `coverRow`.
// The sheet holds the rows as a draft, as the dialog does; nothing is written
// until Save, Mark paid or Record payment.

/// One row of a plan, as the sheet holds it.
struct PlanRow: Equatable, Identifiable {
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

    init(id: String, amount: Double, dueDate: String, note: String = "", paid: Bool = false,
         paidAt: String? = nil, method: String? = nil, recorded: Bool = false, rest: [String: JSONValue] = [:]) {
        self.id = id; self.amount = amount; self.dueDate = dueDate; self.note = note; self.paid = paid
        self.paidAt = paidAt; self.method = method; self.recorded = recorded; self.rest = rest
    }

    /// A row as the book stores it. An untouched paid row goes back to the
    /// rule BYTE FOR BYTE (`raw`), so `applyPlan`'s paid-row lock sees it unchanged.
    var raw: JSONValue?
    /// Its place in the stored plan, and whether the book gave it an id of its own. A row stored
    /// with none is shown as `INS-<place>` and compared at ITS place, so an untouched one goes back
    /// as stored (#3239 review: compared at place 0, a legacy paid row with no id later in the plan
    /// came back changed and every save was refused paid_row_locked).
    var place = 0
    var storedId = true

    init(_ v: JSONValue, index: Int) {
        var o: [String: JSONValue] = [:]
        if case .object(let x) = v { o = x }
        func text(_ k: String) -> String? { if case .string(let s)? = o[k] { return s }; return nil }
        var amount = 0.0
        switch o["amount"] {
        case .number(let n)?: amount = n
        case .string(let s)?: amount = Double(s) ?? 0
        default: break
        }
        self.init(id: text("id") ?? "INS-\(index)", amount: amount, dueDate: text("dueDate") ?? "",
                  note: text("note") ?? "", paid: o["paid"] == .bool(true), paidAt: text("paidAt"),
                  method: text("method"), recorded: o["recorded"] == .bool(true))
        for (k, x) in o where !["id", "amount", "dueDate", "note", "paid", "paidAt", "method", "recorded"].contains(k) {
            rest[k] = x
        }
        raw = v
        place = index
        storedId = text("id") != nil
    }

    /// What goes back to the rule: the stored row when nothing in it changed.
    var json: JSONValue {
        if let raw, PlanRow(raw, index: place).sameFields(as: self) { return raw }
        var o = rest
        o["id"] = .string(id); o["amount"] = .number(amount); o["dueDate"] = .string(dueDate)
        o["note"] = .string(note); o["paid"] = .bool(paid); o["paidAt"] = paidAt.map(JSONValue.string) ?? .null
        if recorded { o["recorded"] = .bool(true) }
        if let method { o["method"] = .string(method) }
        return .object(o)
    }

    func sameFields(as other: PlanRow) -> Bool {
        id == other.id && amount == other.amount && dueDate == other.dueDate && note == other.note
            && paid == other.paid && paidAt == other.paidAt && method == other.method && recorded == other.recorded
    }

    static func == (a: PlanRow, b: PlanRow) -> Bool { a.sameFields(as: b) && a.rest == b.rest }
}

/// A job's plan as the sheet opens it, and what the rule says of a draft.
struct PlanSheetState: Equatable {
    /// `allocate` and `owedNow` for the draft (`PaymentPlanRules`).
    struct View: Equatable {
        var owedNow: Double
        var unallocated: Double
        var rows: [PaymentPlanRules.RowAllocation]
    }
    var rows: [PlanRow]
    var view: View
    /// `applyPlan` on the draft: nil when it would save, else the rule's words.
    var refusal: String?
    var overOwed: Bool
    var currency: String?
    var jobLine: String
    var price: Double
    /// Paid on the job as stored (`paidAmount`), for the money card.
    var paidAmount: Double
    var hasBase: Bool
    /// `dueRows` with the whole book (#3216): the late rows a reminder may
    /// chase. None once the job owes nothing (a gift card, a credit note, a
    /// carry), else only the oldest that cover what is left; never on a
    /// voided or cancelled job.
    var chased: Set<String> = []
    /// `planFrozen`: a voided or cancelled job's plan asks for nothing.
    var frozen = false
    /// The places of the job's currency (`digitsFor`): a dinar's three, a yen's none.
    var places = 2

    /// The rule's verdict on a row, by its PLACE in the plan (`allocate` answers row for row), so a
    /// row stored with no id of its own (shown as `INS-<n>`) is judged too (#3230 review).
    func state(of row: PlanRow) -> PaymentPlanRules.RowAllocation? {
        guard let i = rows.firstIndex(where: { $0.id == row.id }), i < view.rows.count else { return nil }
        return view.rows[i]
    }
    /// The rows still to collect (unpaid, or covered rows whose money was corrected away).
    var open: Double {
        rows.reduce(0) { sum, r in (!r.paid || state(of: r)?.reopened == true) ? sum + r.amount : sum }
    }
    var stillToCollect: Double { max(0, open - max(0, view.unallocated)) }
    var paidCount: Int { rows.filter(\.paid).count }
    /// The next row to collect, while the job still owes (#3216): a job
    /// settled another way, or voided, has none, so no late "next" line.
    var next: PlanRow? {
        guard !frozen, view.owedNow >= PaymentPlanRules.halfUnit(places) else { return nil }
        return rows.filter { !$0.paid && state(of: $0)?.state == "open" }.min { $0.dueDate < $1.dueDate }
    }
    /// Shown late (red): past its date, as before, and only a row the rule
    /// would chase (#3216), so nothing is red on a job that owes nothing.
    func late(_ row: PlanRow, today: String = BookWriter.localDay(Date())) -> Bool {
        chased.contains(row.id) && !row.dueDate.isEmpty && row.dueDate < today
    }
}

extension BookWriter {

    struct PlanRefused: Error, LocalizedError, Equatable {
        let code: String
        let sentence: String
        var errorDescription: String? { sentence }
    }

    private struct PlanContext {
        let order: JSONValue
        let before: [String: JSONValue]
        /// The places of the job's currency (`digitsFor`).
        let places: Int
        let orders: [JSONValue]
        let settings: [String: JSONValue]
        let clients: [JSONValue]
        /// `owedNow`: the cash the job can take (the engine's `cashDue`, as
        /// Record payment reads it) less what is paid.
        let owedNow: Double
    }

    private func planContext(_ orderId: String, engine: KhaytEngine) async throws -> PlanContext {
        let store = try book.read()
        guard case .array(let rows)? = store["printLog"],
              let order = rows.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                  return false
              }), case .object(let before) = order else { throw Refusal.noSuchOrder }
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        var clients: [JSONValue] = []
        if case .array(let c)? = store["clients"] { clients = c }
        // UNROUNDED (cashDueRaw): cashDue is two places, and a dinar job owes to the fils (#3227).
        let due = try await engine.cashDue(order: order, settings: settings, orders: rows, clients: clients)
        let places = PaymentPlanRules.digitsFor(before, settings: settings, clients: clients)
        return PlanContext(order: order, before: before, places: places, orders: rows, settings: settings, clients: clients,
                           owedNow: PaymentPlanRules.owedNow(cash: due.cashRaw ?? due.cash, order: before, places: places))
    }

    /// The rule's refusal in the shop's words: the desktop dialog's own
    /// (`ppd.refused.<reason>`, the shared catalogue), {over} in the job's currency.
    private func planWords(_ code: String, over: Double?, _ c: PlanContext, engine: KhaytEngine) async -> String {
        let words = (try? await engine.translations(language: L10n.engineLanguage)) ?? [:]
        let english = (try? await engine.translations(language: "en")) ?? [:]
        let key: String
        switch code {
        case "need_price": key = "inst.need_price"
        case "nothing_owed" where words["ppd.refused.nothing_owed"] == nil: key = "inst.nothing_owed"
        default: key = "ppd.refused." + code
        }
        let sentence = words[key] ?? english[key] ?? words["js.refused_other"] ?? english["js.refused_other"] ?? code
        let cur = Self.jobCurrency(order: c.before, settings: c.settings, clients: c.clients)
        return sentence.replacingOccurrences(of: "{over}", with: Money.text(over ?? 0, cur, places: c.places))
    }

    /// The draft saved onto a copy of the job (`applyPlan`), as the dialog saves first.
    ///
    /// `opened`: the rows as the sheet read them. The draft replaces every
    /// unpaid row, so if another device has changed those since, nothing is
    /// written and it says so. Paid rows are the rule's (`paid_row_locked`).
    private func saved(_ rows: [PlanRow], _ c: PlanContext, opened: [PlanRow]?, engine: KhaytEngine) async throws -> [String: JSONValue] {
        if let opened, Self.planMoved(since: opened, draft: rows, in: c.before) {
            throw PlanRefused(code: "list_changed", sentence: L10n.tr("mac.list_changed")
                .replacingOccurrences(of: "{what}", with: L10n.tr("mac.list_plan")))
        }
        var after = c.before
        let applied = PaymentPlanRules.apply(&after, rows: rows.map(\.json), owedNow: c.owedNow, places: c.places)
        guard applied.ok else {
            let code = applied.reason ?? "refused"
            throw PlanRefused(code: code, sentence: await planWords(code, over: applied.over, c, engine: engine))
        }
        return after
    }

    /// The plan a row is recorded or covered on. When the draft IS the stored plan and it has a base,
    /// the stored plan as it stands, NOT saved first (Dev Hub, Dec 10, all three apps): saving first
    /// refused `over_owed` on a plan whose later rows ask more than the job still owes, so the shop
    /// could not collect money that IS owed (plan-chase p1: r1 collects 400). The row's own rule
    /// (`rowPayment`: never more than owed, at least one smallest unit) guards the over-billing. A
    /// changed draft, or a plan with no base, is saved first as before.
    private func onStoredOrSaved(_ rows: [PlanRow], _ c: PlanContext, opened: [PlanRow]?, engine: KhaytEngine) async throws -> [String: JSONValue] {
        if Self.draftIsStored(rows, c.before) { return c.before }
        return try await saved(rows, c, opened: opened, engine: engine)
    }

    /// The rows still to collect are neither the ones the sheet was opened
    /// with nor the draft's own (the same change made twice is no clash).
    static func planMoved(since opened: [PlanRow], draft: [PlanRow], in job: [String: JSONValue]) -> Bool {
        let unpaid = { (rows: [PlanRow]) in rows.filter { !$0.paid }.map(\.json) }
        let now = unpaid(PaymentPlanRules.rows(job).enumerated().map { PlanRow($1, index: $0) })
        return now != unpaid(opened) && now != unpaid(draft)
    }

    /// The rule's handle on `rowId` in `plan`. A row the book stored with NO id is shown as
    /// `INS-<place>`, which matches nothing in the plan (#3239 review: Record refused `missing`
    /// where lib collects). It is given that id here, at its place, before the rule looks for it:
    /// the row is being paid or covered, so it changes anyway, and every app reads it by its id after.
    static func address(_ plan: inout [String: JSONValue], rows: [PlanRow], rowId: String) -> JSONValue {
        guard let at = rows.firstIndex(where: { $0.id == rowId }), !rows[at].storedId,
              case .array(var all)? = plan["instalments"] else { return .string(rowId) }
        // The `at`-th row the rule sees (`rows` skips nulls, so count the real ones).
        var seen = -1
        for i in all.indices {
            guard case .object(var o) = all[i] else { continue }
            seen += 1
            guard seen == at else { continue }
            if case .string? = o["id"] { return .string(rowId) }   // it has one now (a saved draft)
            o["id"] = .string(rowId)
            all[i] = .object(o)
            plan["instalments"] = .array(all)
            break
        }
        return .string(rowId)
    }

    /// The draft is the stored plan: the same rows, each as stored, and the plan has its base.
    static func draftIsStored(_ rows: [PlanRow], _ before: [String: JSONValue]) -> Bool {
        guard PaymentPlanRules.hasBase(before) else { return false }
        return rows.map(\.json) == PaymentPlanRules.rows(before)
    }

    /// The job's plan as the sheet opens it, with the rule's verdict on it.
    func planSheet(orderId: String, rows draft: [PlanRow]? = nil, engine: KhaytEngine,
                   now: Date = Date()) async throws -> PlanSheetState {
        let c = try await planContext(orderId, engine: engine)
        let rows = draft ?? PaymentPlanRules.rows(c.before).enumerated().map { PlanRow($1, index: $0) }
        var trial = c.before
        let applied = PaymentPlanRules.apply(&trial, rows: rows.map(\.json), owedNow: c.owedNow, places: c.places)
        var refusal: String?
        if !applied.ok, let code = applied.reason { refusal = await planWords(code, over: applied.over, c, engine: engine) }
        // The draft as it stands, whether or not it would save.
        var shown = c.before
        shown["instalments"] = .array(rows.map(\.json))
        let al = PaymentPlanRules.allocate(shown, places: c.places)
        func num(_ k: String) -> Double { if case .number(let n)? = c.before[k] { return n }; return 0 }
        func text(_ k: String) -> String? { if case .string(let s)? = c.before[k], !s.isEmpty { return s }; return nil }
        let job = [text("orderNumber") ?? orderId, text("project") ?? text("name")].compactMap { $0 }.joined(separator: " · ")
        let base = PaymentPlanRules.hasBase(c.before)
        // By each row's place in the draft, not its stored id: a row with no id of its own is chased
        // (and shown late) too (#3230 review).
        let drafts = rows.map(\.json)
        var taken = Set<Int>()
        let chased = PaymentPlanRules.dueRows(shown, today: Self.localDay(now), owedNow: c.owedNow, places: c.places)
            .compactMap { r -> String? in
                guard let i = drafts.indices.first(where: { !taken.contains($0) && drafts[$0] == r }) else { return nil }
                taken.insert(i)
                return rows[i].id
            }
        return PlanSheetState(rows: rows,
                              view: .init(owedNow: c.owedNow, unallocated: al.unallocated, rows: al.rows),
                              refusal: refusal, overOwed: applied.reason == "over_owed",
                              currency: Self.jobCurrency(order: c.before, settings: c.settings, clients: c.clients),
                              jobLine: job, price: num("price"), paidAmount: num("paidAmount"), hasBase: base,
                              chased: Set(chased), frozen: PaymentPlanRules.planFrozen(c.before) != nil,
                              places: c.places)
    }

    /// "Three monthly payments": paid rows stay, the unpaid ones are replaced
    /// by `monthlyPlan` over what is owed now (the caller asks first).
    func monthlyRows(orderId: String, rows: [PlanRow], engine: KhaytEngine, now: Date = Date()) async throws -> [PlanRow] {
        let c = try await planContext(orderId, engine: engine)
        let schedule = PaymentPlanRules.monthly(owed: c.owedNow, today: Self.localDay(now), digits: c.places)
        guard !schedule.isEmpty else {
            var price = 0.0
            if case .number(let p)? = c.before["price"] { price = p }
            let code = price > 0 ? "nothing_owed" : "need_price"
            throw PlanRefused(code: code, sentence: await planWords(code, over: nil, c, engine: engine))
        }
        let stamp = Self.lanId("INS", now: now)
        return rows.filter(\.paid) + schedule.enumerated().map { i, s in
            PlanRow(id: "\(stamp)-\(i)", amount: s.amount, dueDate: s.dueDate)
        }
    }

    /// `trimToOwed`: the excess off the oldest unpaid rows.
    func trimmedRows(orderId: String, rows: [PlanRow], engine: KhaytEngine, now: Date = Date()) async throws -> [PlanRow] {
        let c = try await planContext(orderId, engine: engine)
        return PaymentPlanRules.trim(c.before, rows: rows.map(\.json), owedNow: c.owedNow, places: c.places)
            .enumerated().map { PlanRow($1, index: $0) }
    }

    /// The plan's write, only over the job the rule read (release review,
    /// Dec 18): a payment pulled in while the rule ran is never written over.
    /// Moved: refused `changed`, and the sheet reads again.
    private func writePlan(_ c: PlanContext, _ after: [String: JSONValue], orderId: String) throws {
        switch try Self.writeChanges(from: c.before, to: after, orderId: orderId, book: book, as: BookEdit(.paymentPlan, orderId), onlyIfUnchanged: true) {
        case .written: return
        case .moved: throw PlanRefused(code: "changed", sentence: L10n.tr("above.changed"))
        case .gone: throw Refusal.noSuchOrder
        }
    }

    /// Save the draft (`applyPlan`). Refused: nothing written, the rule's words.
    func savePlan(orderId: String, rows: [PlanRow], opened: [PlanRow]? = nil, engine: KhaytEngine, now: Date = Date()) async throws {
        let c = try await planContext(orderId, engine: engine)
        // Nothing was changed here, and the plan was elsewhere: that one stands.
        if let opened, opened == rows, Self.planMoved(since: opened, draft: rows, in: c.before) { return }
        let after = try await saved(rows, c, opened: opened, engine: engine)
        if after != c.before { try writePlan(c, after, orderId: orderId) }
    }

    /// Stamp a row that money already recorded pays (`coverRow`): no money moves.
    func coverPlanRow(orderId: String, rows: [PlanRow], opened: [PlanRow]? = nil, rowId: String, engine: KhaytEngine,
                      now: Date = Date()) async throws {
        let c = try await planContext(orderId, engine: engine)
        var after = try await onStoredOrSaved(rows, c, opened: opened, engine: engine)
        let id = Self.address(&after, rows: rows, rowId: rowId)
        if let code = PaymentPlanRules.cover(&after, rowId: id, today: Self.localDay(now), places: c.places) {
            throw PlanRefused(code: code, sentence: await planWords(code, over: nil, c, engine: engine))
        }
        try writePlan(c, after, orderId: orderId)
    }

    /// Collect one row (`recordRowPayment`). The plan's part is native; the
    /// money goes through the SAME payment path as Record payment
    /// (`KhaytEngine.recordPayment`: its clamp, its status, its payment log
    /// row, the customer's currency). A payment the shop's settings would
    /// announce (a receipt email, a webhook) is refused first.
    func recordPlanRow(orderId: String, rows: [PlanRow], opened: [PlanRow]? = nil, rowId: String, method: String, paidAt: String,
                       engine: KhaytEngine, now: Date = Date()) async throws {
        let c = try await planContext(orderId, engine: engine)
        let reaches = try await engine.paymentOutbound(order: c.order, settings: c.settings, clients: c.clients)
        if !reaches.isEmpty { throw Refusal.paymentWouldReach(reaches.map(\.channel)) }
        var plan = try await onStoredOrSaved(rows, c, opened: opened, engine: engine)
        let id = Self.address(&plan, rows: rows, rowId: rowId)
        let total: Double
        let taken: Double
        switch PaymentPlanRules.rowPayment(plan, rowId: id, owedNow: c.owedNow, places: c.places) {
        case .refused(let code):
            throw PlanRefused(code: code, sentence: await planWords(code, over: nil, c, engine: engine))
        case .pay(let pay, let t):
            total = t
            // What the row will hold (#3233 review): asked of the plan before the payment moves it.
            taken = PaymentPlanRules.taken(plan, rowId: id, pay: pay, places: c.places)
        }
        // As lib's recordRowPayment calls it: the dialog's ctx, no cap refusal
        // of its own (the row's figure is already capped at what is owed).
        let done = try await engine.recordPayment(order: .object(plan), amount: total, method: method,
                                                  paidAt: paidAt, today: Self.localDay(now), settings: c.settings,
                                                  orders: c.orders, refuseOverCap: false, clients: c.clients)
        if let code = done.refused {
            let key = done.refusedKey ?? "pay.\(code)"
            let words = (try? await engine.translations(language: L10n.engineLanguage)) ?? [:]
            let english = (try? await engine.translations(language: "en")) ?? [:]
            throw PlanRefused(code: code, sentence: Self.refusalSentence(words[key] ?? english[key] ?? key, done,
                                                                         settings: c.settings, clients: c.clients))
        }
        guard case .object(var after) = done.order else { throw Refusal.noSuchOrder }
        PaymentPlanRules.stamp(&after, rowId: id, method: method, paidAt: paidAt, taken: taken, places: c.places)
        // EVERY field the payment and the plan changed: the plan, its base, the
        // payment, its status and its payment log row.
        try writePlan(c, after, orderId: orderId)
    }
}

extension KhaytAPIClient {

    /// `writes`: a plan's save, cover and record are the owner's, as Record
    /// payment is (`requireBookWrite`, #3192 review); reading it is anyone's
    /// who holds the book.
    private func planWriter(writes: Bool = false) async throws -> (BookWriter, KhaytEngine) {
        if writes { try requireBookWrite() }
        guard let book, book.exists, let reader else { throw KhaytAPIError.server(L10n.tr("reversal.needs_book")) }
        return (BookWriter(book: book), try await reader.sharedEngine())
    }

    func planSheet(orderId: String, rows: [PlanRow]? = nil) async throws -> PlanSheetState {
        let (w, e) = try await planWriter()
        return try await w.planSheet(orderId: orderId, rows: rows, engine: e)
    }

    /// The plan line on the Money card: nil for a job with no plan.
    func planLine(orderId: String) async -> PlanSheetState? {
        guard holdsBookOnDisk, let s = try? await planSheet(orderId: orderId), !s.rows.isEmpty else { return nil }
        return s
    }

    func monthlyRows(orderId: String, rows: [PlanRow]) async throws -> [PlanRow] {
        let (w, e) = try await planWriter()
        return try await w.monthlyRows(orderId: orderId, rows: rows, engine: e)
    }

    func trimmedRows(orderId: String, rows: [PlanRow]) async throws -> [PlanRow] {
        let (w, e) = try await planWriter()
        return try await w.trimmedRows(orderId: orderId, rows: rows, engine: e)
    }

    /// `opened` on the three writes: the rows as the sheet read them.
    func savePlan(orderId: String, rows: [PlanRow], opened: [PlanRow]) async throws {
        let (w, e) = try await planWriter(writes: true)
        try await w.savePlan(orderId: orderId, rows: rows, opened: opened, engine: e)
        await refreshPendingCount()
        await deliverPending()
    }

    func coverPlanRow(orderId: String, rows: [PlanRow], opened: [PlanRow], rowId: String) async throws {
        let (w, e) = try await planWriter(writes: true)
        try await w.coverPlanRow(orderId: orderId, rows: rows, opened: opened, rowId: rowId, engine: e)
        await refreshPendingCount()
        await deliverPending()
    }

    func recordPlanRow(orderId: String, rows: [PlanRow], opened: [PlanRow], rowId: String, method: String, paidAt: String) async throws {
        try await recordingMoney(orderId, changed: BookWriter.PlanRefused(code: "changed", sentence: L10n.tr("above.changed"))) {
            let (w, e) = try await planWriter(writes: true)
            try await w.recordPlanRow(orderId: orderId, rows: rows, opened: opened, rowId: rowId, method: method, paidAt: paidAt, engine: e)
        }
        await refreshPendingCount()
        await deliverPending()
    }
}
