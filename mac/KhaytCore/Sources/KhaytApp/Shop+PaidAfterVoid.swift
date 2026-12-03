import Foundation
import KhaytCore

// ── MONEY PAID AFTER A VOID: REFUND IT, OR INVOICE AGAIN ──────────────────
//
// A pay-later or portal payment that lands after the invoice was voided or
// credited is recorded, never refused (#2960), and the job carries
// `paidAfterVoid`. The desktop asks the shop to do something about it on the
// job page (`renderer/job-page.js`, Figma 220:151): "Record a refund you
// made…" and "New invoice". These are the same two, by the same rules:
//
//   refund      `KhaytOrderPayment.recordRefundAfterVoid` — it RECORDS a refund
//               already made (amount, day, how). It never moves money or calls
//               a payment provider, and the voided invoice is not touched.
//   new invoice the job duplicated for the same customer and parts, the voided
//               one untouched; asked first while money is still owed back, in
//               the desktop's words (`pav.reinvoice_stays`), so nobody records
//               the money twice.
extension Shop {

    /// The ways a refund is made, in the desktop's order (its refund sheet's).
    static let refundMethods = ["transfer", "cash", "mada", "stcpay", "visa", "other"]

    /// Record a refund the shop has already made. True when it is in the book.
    @discardableResult
    func recordRefundAfterVoid(_ id: Order.ID, amount: Double, method: String, on day: Date) async -> Bool {
        guard permitted("invoicing", "edit") else { return false }
        let currency = orders.first { $0.id == id }?.currency ?? currency
        let wrote = await writeToOneOrder(id, named: words.callIt("pav.refund_title"),
                                          as: .person("invoicing", "edit")) { order, engine, _ in
            let done = try await engine.recordRefundAfterVoid(
                order: order, amount: amount, at: Self.localDay(day), method: method)
            // Refused by the rule: nothing is written, and the shop is told why
            // in the desktop's own words.
            if let refused = done.refused {
                throw MoveRefused(sentence: refused == "bad_amount"
                    ? self.words.callIt("pav.bad_amount",
                                        ["amount": .string(Money.text(done.owed ?? 0, currency))])
                    : self.words.callIt("pav.nothing_owed"))
            }
            return OneOrderEdit(order: done.order)
        }
        if wrote { moveNotices = [words.callIt("pav.refund_saved")] }
        return wrote
    }

    /// The jobs with money paid after a void still owed back, newest first:
    /// the Owing report's list under its total (the desktop's `backRows`).
    /// The WHOLE book, as the desktop's Owing row counts it — not only the
    /// branch on screen: money owed back is the shop's, whichever branch
    /// took it.
    var owedBackJobs: [Order] {
        orders.filter { $0.paidAfterVoid != nil }
            .sorted { ($0.paidAfterVoidAt ?? "") > ($1.paidAfterVoidAt ?? "") }
    }

    /// What all of them owe back, in the SHOP's currency, each at its own
    /// saved rate — the desktop's Owing row (`owedBackOf` → `orderToBase`).
    /// Nil with no engine.
    func owedBackTotal() async -> Double? {
        guard let engine else { return nil }
        let ids = Set(owedBackJobs.map(\.id))
        guard !ids.isEmpty else { return 0 }
        let rows = orderRows.filter { Self.recordId($0).map(ids.contains) ?? false }
        return try? await engine.owedBackInBase(orders: rows, settings: settingsDict, clients: clientRows)
    }

    /// "New invoice": while money is still owed back, ask first (the desktop
    /// says the money stays owed back here); with nothing owed back, duplicate
    /// straight away, as the desktop does.
    func reinvoiceAfterVoid(_ id: Order.ID) async {
        guard let job = orders.first(where: { $0.id == id }) else { return }
        if Self.reinvoiceAsksFirst(job) { pendingReinvoice = job; return }
        await duplicateJob(id)
    }

    /// Whether "New invoice" asks first: only while money is still owed back
    /// (the desktop's `openReinvoiceAfterVoid`); once refunded, it just copies.
    nonisolated static func reinvoiceAsksFirst(_ job: Order) -> Bool { job.paidAfterVoid != nil }
}
