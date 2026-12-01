import Foundation
import KhaytCore

// ── PAYMENT PLANS AND THE SHOP'S PAYMENT LINK (iPhone parity phase 2) ────
//
// The phone-sized forms of the Mac's Payment plan sheet
// (`PaymentPlanSheet.swift`, `Shop+Money.swift makePlan/collect/dropPlan`)
// and Settings › Online › Payment link (`PayLinkSettings.swift`), signed off
// by Turki in Figma (frame 276:3).
//
// A plan is the Mac's record on the job: `instalments[]` of
// `{id, amount, dueDate, note, paid, paidAt}` and `instalmentBase`, the cash
// the job held when the plan was made. Collecting a payment writes
// `paidAmount`/`paymentStatus` by the shared rule (`collectionTotals`); the
// plan covers what is OWED by `orderOwedRaw` (credit notes and gift cards
// already off), split by `lib/payment-plan.js monthlyPlan`.
//
// The payment link is the shop's own, kept on Khayt Cloud
// (`CloudPayLink`, shared code), read by anyone signed in and written by the
// owner or a manager.

/// A job's plan, as the page shows it.
struct PaymentPlanState: Equatable {
    struct Row: Equatable, Identifiable {
        let id: String
        let amount: Double
        let dueDate: String
        let paid: Bool
        let paidAt: String?
    }
    let rows: [Row]
    /// What the job still owes by the shared rule (for the empty state).
    let owed: Double
    let price: Double

    var scheduled: Double { rows.reduce(0) { $0 + $1.amount } }
    var collected: Double { rows.filter(\.paid).reduce(0) { $0 + $1.amount } }
    var paidCount: Int { rows.filter(\.paid).count }
    var next: Row? { rows.first { !$0.paid } }

    nonisolated static func read(_ order: [String: JSONValue], owed: Double) -> PaymentPlanState {
        var rows: [Row] = []
        if case .array(let items)? = order["instalments"] {
            for (i, item) in items.enumerated() {
                guard case .object(let r) = item else { continue }
                var amount = 0.0
                if case .number(let a)? = r["amount"] { amount = a }
                func text(_ k: String) -> String? { if case .string(let s)? = r[k], !s.isEmpty { return s }; return nil }
                rows.append(Row(id: text("id") ?? "INS-\(i)", amount: amount, dueDate: text("dueDate") ?? "",
                                paid: r["paid"] == .bool(true), paidAt: text("paidAt")))
            }
        }
        var price = 0.0
        if case .number(let p)? = order["price"] { price = p }
        return PaymentPlanState(rows: rows, owed: owed, price: price)
    }
}

extension BookWriter {

    struct PlanRefused: Error, LocalizedError, Equatable {
        let sentence: String
        var errorDescription: String? { sentence }
    }

    /// Make (or replace) the plan: three payments of what is owed, 30 days apart.
    func makePlan(orderId: String, engine: KhaytEngine, nothingOwed: String, needPrice: String,
                  now: Date = Date()) async throws {
        let settings = try Self.settingsOf(book)
        try await writeJob(orderId) { order in
            guard case .object(var record) = order else { throw Refusal.noSuchOrder }
            let owed = try await engine.owedRaw(order: order, settings: settings)
            guard owed > 0 else {
                var price = 0.0
                if case .number(let p)? = record["price"] { price = p }
                throw PlanRefused(sentence: price > 0 ? nothingOwed : needPrice)
            }
            let plan = try await engine.monthlyPlan(owed: owed, today: Self.localDay(now))
            guard !plan.isEmpty else { throw PlanRefused(sentence: nothingOwed) }
            record["instalments"] = .array(plan.enumerated().map { i, row in
                .object(["id": .string(Self.lanId("INS", now: now) + "-\(i)"), "amount": .number(row.amount),
                         "dueDate": .string(row.dueDate), "note": .string(""), "paid": .bool(false), "paidAt": .null])
            })
            // The cash the job holds now: the plan's rows are money on top of it.
            var held = 0.0
            if case .number(let p)? = record["paidAmount"] { held = p }
            record["instalmentBase"] = .number(held)
            return (.object(record), nil)
        }
    }

    /// Collect one payment of the plan, or put it back. Putting it back
    /// clears the ROW, never the cash already on the job (the Mac's rule).
    /// A collection the shop's settings would announce (a receipt email, a
    /// webhook) is refused, as Record payment is: this phone sends neither.
    func collectInstalment(orderId: String, rowId: String, collected: Bool, engine: KhaytEngine,
                           now: Date = Date()) async throws {
        let store = try book.read()
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        var clients: [JSONValue] = []
        if case .array(let c)? = store["clients"] { clients = c }
        if collected, let row = BookReader.orderRow(store, orderId) {
            let reaches = try await engine.paymentOutbound(order: row, settings: settings, clients: clients)
            if !reaches.isEmpty { throw Refusal.paymentWouldReach(reaches.map(\.channel)) }
        }
        try await writeJob(orderId) { order in
            guard case .object(var record) = order, case .array(let rows)? = record["instalments"] else {
                throw Refusal.noSuchOrder
            }
            var written: [JSONValue] = []
            var found = false
            for row in rows {
                guard case .object(var entry) = row else { written.append(row); continue }
                if entry["id"] == .string(rowId) {
                    found = true
                    entry["paid"] = .bool(collected)
                    entry["paidAt"] = collected ? .string(Self.localDay(now)) : .null
                }
                written.append(.object(entry))
            }
            guard found else { throw Refusal.noSuchOrder }
            let totals = try await engine.collectionTotals(order: .object(record), instalments: written, settings: settings)
            record["instalments"] = .array(written)
            record["paidAmount"] = .number(totals.paidAmount)
            record["paymentStatus"] = .string(totals.paymentStatus)
            return (.object(record), nil)
        }
    }

    /// Take the plan off the job. The money received stays on it.
    func dropPlan(orderId: String) async throws {
        try await writeJob(orderId) { order in
            guard case .object(var record) = order else { throw Refusal.noSuchOrder }
            record["instalments"] = .null
            record["instalmentBase"] = .null
            return (.object(record), nil)
        }
    }

    fileprivate static func settingsOf(_ book: CompanionBook) throws -> [String: JSONValue] {
        if case .object(let st)? = try book.read()["settings"] { return st }
        return [:]
    }
}

extension BookReader {
    func paymentPlan(orderId: String) async throws -> PaymentPlanState? {
        let store = try wholeBook()
        guard let row = Self.orderRow(store, orderId), case .object(let order) = row else { return nil }
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        let owed = (try? await sharedEngine().owedRaw(order: row, settings: settings)) ?? 0
        return PaymentPlanState.read(order, owed: owed)
    }
}

extension KhaytAPIClient {

    func paymentPlan(orderId: String) async -> PaymentPlanState? {
        guard let reader, holdsBookOnDisk else { return nil }
        return try? await reader.paymentPlan(orderId: orderId)
    }

    func makePlan(orderId: String) async throws {
        guard let book, book.exists, let reader else { throw KhaytAPIError.server(L10n.tr("reversal.needs_book")) }
        try await BookWriter(book: book).makePlan(orderId: orderId, engine: try await reader.sharedEngine(),
                                                  nothingOwed: L10n.tr("plan.nothing_owed"), needPrice: L10n.tr("plan.need_price"))
        await refreshPendingCount()
        await deliverPending()
    }

    func collectInstalment(orderId: String, rowId: String, collected: Bool) async throws {
        guard let book, book.exists, let reader else { throw KhaytAPIError.server(L10n.tr("reversal.needs_book")) }
        try await BookWriter(book: book).collectInstalment(orderId: orderId, rowId: rowId, collected: collected,
                                                           engine: try await reader.sharedEngine())
        await refreshPendingCount()
        await deliverPending()
    }

    func dropPlan(orderId: String) async throws {
        guard let book, book.exists else { throw KhaytAPIError.server(L10n.tr("reversal.needs_book")) }
        try await BookWriter(book: book).dropPlan(orderId: orderId)
        await refreshPendingCount()
        await deliverPending()
    }

    // MARK: - The shop's payment link (Khayt Cloud)

    enum PayLinkAccess: Equatable {
        case signedOut
        case readOnly
        case canEdit
    }

    /// The Mac's rule (`cloudCanManageEmbed`): the owner or a manager edits,
    /// anyone signed in reads, and the cloud checks either way.
    var payLinkAccess: PayLinkAccess {
        guard let cloud else { return .signedOut }
        return ["owner", "manager"].contains(cloud.role) ? .canEdit : .readOnly
    }

    private func payLinkCall<T>(_ body: (CloudReader.Connection, String, @escaping S3.Fetch) async throws -> T) async throws -> T {
        guard let cloud else { throw KhaytAPIError.server(L10n.tr("cloud.signed_out")) }
        let connection = CloudReader.Connection(url: cloud.url, shopId: cloud.shopId, storedToken: "")
        do {
            return try await body(connection, cloud.token, { try await CloudReader.session.data(for: $0) })
        } catch let refusal as CloudPayLink.Refusal {
            throw KhaytAPIError.server(Self.payLinkWords(status: refusal.status, reason: refusal.reason, error: refusal.error))
        }
    }

    /// The cloud's own sentence for a link it will not take; a role refusal
    /// in the phone's words; anything else one plain line.
    nonisolated static func payLinkWords(status: Int, reason: String, error: String) -> String {
        if reason == "bad-pay-link", !error.isEmpty { return error }
        if reason == "role" || status == 403 { return L10n.tr("paylink.role") }
        return L10n.tr("paylink.failed")
    }

    func payLink() async throws -> CloudPayLink.Link? {
        try await payLinkCall { try await CloudPayLink.get($0, token: $1, fetch: $2) }
    }

    @discardableResult
    func savePayLink(url: String, label: String) async throws -> CloudPayLink.Link? {
        try await payLinkCall { try await CloudPayLink.put(url: url, label: label, $0, token: $1, fetch: $2) }
    }

    func removePayLink() async throws {
        try await payLinkCall { try await CloudPayLink.remove($0, token: $1, fetch: $2) }
    }
}
