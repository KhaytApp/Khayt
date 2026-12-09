import Foundation
import KhaytCore

// ── A PAYMENT PLAN ON THE S1 RULE (iPhone parity phase 2b) ──────────────────
//
// The phone-sized form of the desktop's S1 Payment plan dialog
// (`renderer/payment-plan-dialog.js`, Figma desktop 108:1593/1688, rules
// 108:1783), signed off for Turki by Dev Hub in the iPhone file (408:3).
//
// The plan is the schedule; money moves only through Record payment. Every
// figure and every refusal is `lib/payment-plan.js`, through one crossing
// (`KhaytEngine.paymentPlan`):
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
    }

    /// What goes back to the rule: the stored row when nothing in it changed.
    var json: JSONValue {
        if let raw, PlanRow(raw, index: 0).sameFields(as: self) { return raw }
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
    var rows: [PlanRow]
    /// `allocate` and `owedNow` for the draft.
    var view: KhaytEngine.PlanView
    /// `applyPlan` on the draft: nil when it would save, else the rule's words.
    var refusal: String?
    var overOwed: Bool
    var currency: String?
    var jobLine: String
    var price: Double
    /// Paid on the job as stored (`paidAmount`), for the money card.
    var paidAmount: Double
    var hasBase: Bool

    func state(of row: PlanRow) -> KhaytEngine.PlanRowState? { view.rows.first { $0.id == row.id } }
    /// The rows still to collect (unpaid, or covered rows whose money was corrected away).
    var open: Double {
        rows.reduce(0) { sum, r in (!r.paid || state(of: r)?.reopened == true) ? sum + r.amount : sum }
    }
    var stillToCollect: Double { max(0, open - max(0, view.unallocated)) }
    var paidCount: Int { rows.filter(\.paid).count }
    var next: PlanRow? {
        rows.filter { !$0.paid && state(of: $0)?.state == "open" }.min { $0.dueDate < $1.dueDate }
    }
}

extension BookWriter {

    struct PlanRefused: Error, LocalizedError, Equatable {
        let code: String
        let sentence: String
        var errorDescription: String? { sentence }
    }

    private struct PlanContext {
        let store: [String: JSONValue]
        let order: JSONValue
        let before: [String: JSONValue]
        let orders: [JSONValue]
        let settings: [String: JSONValue]
        let clients: [JSONValue]
    }

    private func planContext(_ orderId: String) throws -> PlanContext {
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
        return PlanContext(store: store, order: order, before: before, orders: rows, settings: settings, clients: clients)
    }

    private func call(_ op: KhaytEngine.PlanOp, _ c: PlanContext, rows: [PlanRow]?, rowId: String? = nil,
                      method: String? = nil, paidAt: String? = nil, engine: KhaytEngine,
                      now: Date) async throws -> KhaytEngine.PlanAnswer {
        try await engine.paymentPlan(op, order: c.order, rows: rows?.map(\.json), rowId: rowId, method: method,
                                     paidAt: paidAt, today: Self.localDay(now), settings: c.settings,
                                     orders: c.orders, clients: c.clients)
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
        return sentence.replacingOccurrences(of: "{over}", with: Money.text(over ?? 0, cur))
    }

    /// The job's plan as the sheet opens it, with the rule's verdict on it.
    func planSheet(orderId: String, rows draft: [PlanRow]? = nil, engine: KhaytEngine,
                   now: Date = Date()) async throws -> PlanSheetState {
        let c = try planContext(orderId)
        var rows = draft ?? []
        if draft == nil, case .array(let stored)? = c.before["instalments"] {
            rows = stored.enumerated().compactMap { i, v in
                if case .object = v { return PlanRow(v, index: i) }
                return nil
            }
        }
        // A trial on a copy: the engine works on its own copy of the order.
        let trial = try await call(.apply, c, rows: rows, engine: engine, now: now)
        var refusal: String?
        if !trial.ok, let code = trial.reason { refusal = await planWords(code, over: trial.over, c, engine: engine) }
        // The trial's view is of the draft as it would be saved; a refused
        // draft is viewed as it stands.
        var view = trial.state
        if view == nil {
            var o = c.before
            o["instalments"] = .array(rows.map(\.json))
            view = try await engine.paymentPlan(.view, order: .object(o), today: Self.localDay(now),
                                                settings: c.settings, orders: c.orders, clients: c.clients).state
        }
        func num(_ k: String) -> Double { if case .number(let n)? = c.before[k] { return n }; return 0 }
        func text(_ k: String) -> String? { if case .string(let s)? = c.before[k], !s.isEmpty { return s }; return nil }
        let job = [text("orderNumber") ?? orderId, text("project") ?? text("name")].compactMap { $0 }.joined(separator: " · ")
        let base: Bool = { if case .number? = c.before["instalmentBase"] { return true }; return false }()
        guard let view else { throw Refusal.noSuchOrder }
        return PlanSheetState(rows: rows,
                              view: view,
                              refusal: refusal, overOwed: trial.reason == "over_owed",
                              currency: Self.jobCurrency(order: c.before, settings: c.settings, clients: c.clients),
                              jobLine: job, price: num("price"), paidAmount: num("paidAmount"), hasBase: base)
    }

    /// "Three monthly payments": paid rows stay, the unpaid ones are replaced
    /// by `monthlyPlan` over what is owed now (the caller asks first).
    func monthlyRows(orderId: String, rows: [PlanRow], engine: KhaytEngine, now: Date = Date()) async throws -> [PlanRow] {
        let c = try planContext(orderId)
        let answer = try await call(.monthly, c, rows: nil, engine: engine, now: now)
        guard answer.ok, let schedule = answer.schedule, !schedule.isEmpty else {
            let code = answer.reason ?? "nothing_owed"
            throw PlanRefused(code: code, sentence: await planWords(code, over: nil, c, engine: engine))
        }
        let stamp = Self.lanId("INS", now: now)
        return rows.filter(\.paid) + schedule.enumerated().map { i, s in
            PlanRow(id: "\(stamp)-\(i)", amount: s.amount, dueDate: s.dueDate)
        }
    }

    /// `trimToOwed`: the excess off the oldest unpaid rows.
    func trimmedRows(orderId: String, rows: [PlanRow], engine: KhaytEngine, now: Date = Date()) async throws -> [PlanRow] {
        let c = try planContext(orderId)
        let answer = try await call(.trim, c, rows: rows, engine: engine, now: now)
        return (answer.rows ?? []).enumerated().map { PlanRow($1, index: $0) }
    }

    /// Save the draft (`applyPlan`). Refused: nothing written, the rule's words.
    func savePlan(orderId: String, rows: [PlanRow], engine: KhaytEngine, now: Date = Date()) async throws {
        let c = try planContext(orderId)
        let answer = try await call(.apply, c, rows: rows, engine: engine, now: now)
        try await write(answer, c, orderId: orderId, engine: engine)
    }

    /// Stamp a row that money already recorded pays (`coverRow`): no money moves.
    func coverPlanRow(orderId: String, rows: [PlanRow], rowId: String, engine: KhaytEngine,
                      now: Date = Date()) async throws {
        let c = try planContext(orderId)
        let answer = try await call(.cover, c, rows: rows, rowId: rowId, engine: engine, now: now)
        try await write(answer, c, orderId: orderId, engine: engine)
    }

    /// Collect one row (`recordRowPayment`): the money is recorded as any
    /// payment is. A payment the shop's settings would announce (a receipt
    /// email, a webhook) is refused first, as Record payment refuses it.
    func recordPlanRow(orderId: String, rows: [PlanRow], rowId: String, method: String, paidAt: String,
                       engine: KhaytEngine, now: Date = Date()) async throws {
        let c = try planContext(orderId)
        let reaches = try await engine.paymentOutbound(order: c.order, settings: c.settings, clients: c.clients)
        if !reaches.isEmpty { throw Refusal.paymentWouldReach(reaches.map(\.channel)) }
        let answer = try await call(.record, c, rows: rows, rowId: rowId, method: method, paidAt: paidAt,
                                    engine: engine, now: now)
        // The payment's own refusal reads as Record payment's (its key).
        if !answer.ok, let recorded = answer.recorded, let key = recorded.refusedKey {
            let words = (try? await engine.translations(language: L10n.engineLanguage)) ?? [:]
            let english = (try? await engine.translations(language: "en")) ?? [:]
            if let sentence = words[key] ?? english[key] {
                throw PlanRefused(code: answer.reason ?? "refused",
                                  sentence: Self.refusalSentence(sentence, recorded, settings: c.settings, clients: c.clients))
            }
        }
        try await write(answer, c, orderId: orderId, engine: engine)
    }

    private func write(_ answer: KhaytEngine.PlanAnswer, _ c: PlanContext, orderId: String,
                       engine: KhaytEngine) async throws {
        guard answer.ok else {
            let code = answer.reason ?? "refused"
            throw PlanRefused(code: code, sentence: await planWords(code, over: answer.over, c, engine: engine))
        }
        guard answer.changed != false else { return }
        guard case .object(let after) = answer.order else { throw Refusal.noSuchOrder }
        // EVERY field the rule changed: the plan, its base, and for a recorded
        // row the payment, its status and its payment log row.
        try Self.writeChanges(from: c.before, to: after, orderId: orderId, book: book)
    }
}

extension KhaytAPIClient {

    private func planWriter() async throws -> (BookWriter, KhaytEngine) {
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

    func savePlan(orderId: String, rows: [PlanRow]) async throws {
        let (w, e) = try await planWriter()
        try await w.savePlan(orderId: orderId, rows: rows, engine: e)
        await refreshPendingCount()
        await deliverPending()
    }

    func coverPlanRow(orderId: String, rows: [PlanRow], rowId: String) async throws {
        let (w, e) = try await planWriter()
        try await w.coverPlanRow(orderId: orderId, rows: rows, rowId: rowId, engine: e)
        await refreshPendingCount()
        await deliverPending()
    }

    func recordPlanRow(orderId: String, rows: [PlanRow], rowId: String, method: String, paidAt: String) async throws {
        let (w, e) = try await planWriter()
        try await w.recordPlanRow(orderId: orderId, rows: rows, rowId: rowId, method: method, paidAt: paidAt, engine: e)
        await refreshPendingCount()
        await deliverPending()
    }
}
