import Foundation
import KhaytCore

// ── MONEY PAID AFTER A VOID: REFUND IT, OR CARRY IT TO A JOB ──────────────
//
// A pay-later or portal payment that lands after the invoice was voided or
// credited is recorded, never refused (#2960), and the job carries
// `paidAfterVoid`. The desktop asks the shop to do something about it on the
// job page (`renderer/job-page.js`, Figma 220:151, #2981). These are the same
// actions, by the same rules (`lib/order-payment.js`):
//
//   refund      `recordRefundAfterVoid` — RECORDS a refund already made (amount,
//               day, how). It never moves money; the voided invoice is untouched.
//   carry       `carryAfterVoid` — the shop PICKS an open job in the same
//               currency, and ONE fact is written, on that job: `carriedFrom`.
//               It counts there towards what is paid (like a gift card: not
//               cash, not revenue), and is no longer owed back here. Voiding or
//               deleting that job brings it back, by itself.
//   remove      `removeCarry` — off the job it was carried onto, with Undo.
//   fix         `carriesToUndo` — two computers can carry more than was owed
//               back; the NEWEST carries come off until it is within.
//   new invoice the job duplicated for the same customer and parts. It moves no
//               money: carrying is its own step, once the new job is logged.
//
// What is owed back NETS the carries live jobs point at, so every question is
// asked of the WHOLE book (`owedBackOf(order, orders)`); `Shop.resolveCarries`
// puts the answers on the rows at each load.
extension Shop {

    /// "Record a refund you made", opened for `amount` once the sheet before it has closed: the
    /// price-cut card's Refund (item 80 B), as the desktop opens openRecordRefund on the next tick. A
    /// window shows one sheet at a time, so it waits a moment for the payment sheet to go.
    /// Asked again after the wait (#3333 review LOW 3): nothing opens if the job is gone, someone else
    /// signed in or the lock came on, this person may no longer record money, or another question is
    /// on screen by then. The money stays owed back, as on Cancel.
    func askRefund(_ id: Order.ID, project: String, amount: Double, settle: Duration = .milliseconds(350)) async {
        let session = lockSessionId
        if settle > .zero { try? await Task.sleep(for: settle) }
        guard Self.mayAskRefund(jobThere: orders.contains(where: { $0.id == id }),
                                sameSession: lockSessionId == session, needsSignIn: needsSignIn,
                                allowed: lockAllows("invoicing", "edit"), questionOpen: jobQuestionOpen)
        else { return }
        pendingRefundAfterVoid = PendingHold(id: id, project: project, refundAmount: amount)
    }

    nonisolated static func mayAskRefund(jobThere: Bool, sameSession: Bool, needsSignIn: Bool,
                                         allowed: Bool, questionOpen: Bool) -> Bool {
        jobThere && sameSession && !needsSignIn && allowed && !questionOpen
    }

    /// The ways a refund is made, in the desktop's order (its refund sheet's).
    static let refundMethods = ["transfer", "cash", "mada", "stcpay", "visa", "other"]

    /// Record a refund the shop has already made. True when it is in the book.
    @discardableResult
    func recordRefundAfterVoid(_ id: Order.ID, amount: Double, method: String, on day: Date) async -> Bool {
        guard permitted("invoicing", "edit") else { return false }
        let currency = orders.first { $0.id == id }?.currency ?? currency
        let wrote = await writeToOneOrder(id, named: words.callIt("pav.refund_title"),
                                          as: .person("invoicing", "edit")) { order, engine, root in
            let done = try await engine.recordRefundAfterVoid(
                order: order, amount: amount, at: Self.localDay(day), method: method,
                orders: Self.rows(root, "printLog"), settings: Self.settings(root),
                clients: Self.rows(root, "clients"))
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

    /// The voided jobs that still need something done: money owed back, or
    /// carried beyond it — the Owing report's list (the desktop's `backRows`),
    /// newest first. The WHOLE book, as the desktop counts it.
    var owedBackJobs: [Order] {
        orders.filter { $0.paidAfterVoid != nil || $0.carryExcess > 0.004 }
            .sorted { ($0.paidAfterVoidAt ?? "") > ($1.paidAfterVoidAt ?? "") }
    }

    /// What all of them owe back, in the SHOP's currency, each at its own
    /// saved rate — the desktop's Owing row. Handed the WHOLE book, because
    /// what each owes back nets the carries the others hold. Nil with no engine.
    func owedBackTotal() async -> Double? {
        guard let engine else { return nil }
        guard !owedBackJobs.isEmpty else { return 0 }
        return try? await engine.owedBackInBase(orders: orderRows, settings: settingsDict, clients: clientRows)
    }

    /// "New invoice": the job again, for the same customer and parts, in the
    /// new-job sheet. It moves no money — the desktop's wording says to carry
    /// it once the new job is logged (`pav.reinvoice_then_carry`).
    func reinvoiceAfterVoid(_ id: Order.ID) async {
        await duplicateJob(id)
        if moveProblem == nil { moveNotices = [words.callIt("pav.reinvoice_then_carry")] }
    }

    // MARK: - Carry to a job (#2981)

    /// Where the money can be carried: jobs in the same currency that are
    /// open (not voided, credited, a quote or cancelled) and carry nothing yet;
    /// this customer's first, then newest — the desktop's picker, capped at 200.
    func carryTargets(for id: Order.ID) -> [Order] {
        guard let from = orders.first(where: { $0.id == id }) else { return [] }
        let mine = from.currency.isEmpty ? currency : from.currency
        return orders.filter { job in
            job.id != id && !job.voided && !job.credited && job.status != "quote" && job.status != "cancelled"
                && job.carriedFromJob == nil && !Self.carries(orderRow(job.id))
                && (job.currency.isEmpty ? currency : job.currency) == mine
        }
        .sorted { a, b in
            let aMine = a.clientId != nil && a.clientId == from.clientId
            let bMine = b.clientId != nil && b.clientId == from.clientId
            if aMine != bMine { return aMine }
            return a.date > b.date
        }
        .prefix(200).map { $0 }
    }

    /// Whether a stored job already holds a carry, live or not.
    nonisolated static func carries(_ row: JSONValue?) -> Bool {
        guard case .object(let o)? = row, case .object? = o["carriedFrom"] else { return false }
        return true
    }

    /// Carry what was paid after the void on `fromId` onto `toId`. One fact,
    /// written on `toId`; the voided job is not touched. True when it is in
    /// the book. Moving money is invoicing's, as a payment is.
    @discardableResult
    func carryAfterVoid(from fromId: Order.ID, to toId: Order.ID, amount: Double) async -> Bool {
        guard permitted("invoicing", "edit") else { return false }
        let fromCurrency = orders.first { $0.id == fromId }?.currency ?? currency
        var owed: [KhaytEngine.WebhookDelivery] = []
        let wrote = await writeToOneOrder(toId, named: words.callIt("pav.carry_title"),
                                          as: .person("invoicing", "edit")) { order, engine, root in
            let book = Self.rows(root, "printLog")
            guard let from = book.first(where: { Self.recordId($0) == fromId }) else {
                throw MoveRefused(sentence: self.words.callIt("mac.move_gone"))
            }
            let settings = Self.settings(root)
            let clients = Self.rows(root, "clients")
            // A carry that settles the job owes its "paid" webhook, as a payment
            // does — so it asks what a payment asks, before anything is written.
            // But NOT about email (#2981 read): no money was received today, it
            // moved, and a carry sends no "payment received" email — a shop
            // whose mail the Mac cannot send must still be able to carry.
            let reaches = ((try? await engine.paymentOutbound(order: order, settings: settings, clients: clients)) ?? [])
                .filter { $0.channel != "email" }
            let cannotSend = await Self.channelsThisAppCannotSend(reaches, settings: settings, engine: engine)
            if !cannotSend.isEmpty { throw MoveRefused(sentence: self.words.outboundRefusal(cannotSend)) }

            let done = try await engine.carryAfterVoid(
                from: from, to: order, id: Self.carryId(), amount: amount, at: Self.localDay(),
                orders: book, settings: settings, clients: clients)
            if done.refused != nil {
                throw MoveRefused(sentence: self.words.callIt(done.refusedKey ?? "pav.carry_bad", [
                    "amount": .string(Money.text(done.owed ?? amount, fromCurrency)),
                    "from": .string(done.from ?? ""), "to": .string(done.to ?? ""),
                ]))
            }
            if let asked = done.webhookEffects, !asked.isEmpty {
                owed = (try? await engine.webhookDeliveries(
                    order: done.order, effects: asked, settings: DevConnectors.withDev(settings),
                    shopName: Self.plainString(settings["bizEn"]) ?? Self.plainString(settings["bizAr"]) ?? "Khayt",
                    clientName: Self.emailClientName(for: Self.asObject(done.order) ?? [:], in: clients),
                    currency: PortalPaymentQuestion.jobCurrency(done.order, settings: settings, clients: clients),
                    at: ISO8601DateFormatter().string(from: Date()),
                    nowMs: Date().timeIntervalSince1970 * 1000)) ?? []
            }
            return OneOrderEdit(order: done.order)
        }
        guard wrote else { return false }
        moveNotices = [words.callIt("pav.carried", ["amount": .string(Money.text(amount, fromCurrency))])]
        if !owed.isEmpty { await fire(owed) }
        await pushAccountingIfOwed(toId)
        await republishPortalIfPublished(toId)
        return true
    }

    /// `'carry-' + 12 hex`, the id the desktop gives a carry.
    nonisolated static func carryId() -> String {
        "carry-" + (0..<6).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
    }

    /// Take the carry off a job: the money is owed back on the voided job
    /// again. Edit ▸ Undo puts it back (the edit is undoable, as the desktop's
    /// toast offers).
    @discardableResult
    func removeCarry(_ id: Order.ID, notice: String = "pav.carry_removed") async -> Bool {
        guard permitted("invoicing", "edit") else { return false }
        let wrote = await writeToOneOrder(id, named: words.callIt("pav.carry_remove"),
                                          as: .person("invoicing", "edit")) { order, engine, root in
            let out = try await engine.removeCarry(order, settings: Self.settings(root),
                                                   orders: Self.rows(root, "printLog"),
                                                   now: ISO8601DateFormatter().string(from: Date()))
            guard out.removed != nil else { throw MoveRefused(sentence: self.words.callIt("pav.carry_bad")) }
            return OneOrderEdit(order: out.order, republish: out.republish == true)
        }
        if wrote { moveNotices = [words.callIt(notice)] }
        return wrote
    }

    /// OVERPAID money is kept (#3055): a portal payment above what the job
    /// owes is recorded up to the bill and the rest kept as OWED BACK
    /// (`order.overpaid`), and one in another currency is recorded as nothing
    /// until it is settled or dismissed. Passed to the lib as
    /// `ctx.overpaidWrites` on every portal payment. OFF until the screens
    /// that show and settle it are in (the desktop's #3069 here); off, the
    /// lib behaves exactly as it did before the rule (overpaid stories 16,
    /// 22, 23, 28 pin that).
    nonisolated static let overpaidWrites = false

    /// The part of `overpaidWrites` that is on now (#3160 review, Dev Hub
    /// option A): a portal payment ABOVE the bill in the job's own currency
    /// (or naming none) keeps the excess as owed back instead of capping it at
    /// the bill, as a Tabby/Tamara payment does. A payment in another currency
    /// is decided as before; it waits for the whole flag (#90).
    nonisolated static let portalOverpaidSameCurrency = true

    /// "Dismiss: I'll handle it in Moyasar" (#3055, Figma p38 B2): the owner
    /// takes a portal payment in another currency out of Khayt's hands. Its
    /// note is stamped `dismissedAt` (native `PortalMismatches.dismiss`);
    /// nothing is recorded and its key stays unconsumed, so the same payment
    /// in the job's currency is still recorded when it comes. Undoable.
    func dismissMismatch(_ id: Order.ID, _ m: PortalMismatches.Mismatch) async {
        guard permitted("invoicing", "edit") else { return }
        let now = ISO8601DateFormatter().string(from: Date())
        let wrote = await writeToOneOrder(id, named: words.callIt("jp.mismatch_dismiss"),
                                          as: .person("invoicing", "edit")) { order, _, _ in
            let out = PortalMismatches.dismiss(order, key: m.key, amount: m.amount, paidIn: m.paidIn, now: now)
            guard out.ok else { throw MoveRefused(sentence: self.words.callIt("jp.mismatch_dismiss")) }
            return OneOrderEdit(order: out.order, republish: false)
        }
        if wrote { moveNotices = [words.callIt("jp.mismatch_dismissed")] }
    }

    /// Fix a voided job carried beyond what it owed back: the NEWEST carries
    /// come off until it is within (`carriesToUndo`), each its own undoable edit.
    ///
    /// ONE write and ONE Undo for all of them, and one notice (#2981 read): a
    /// Fix that took three carries off was three Edit ▸ Undo steps to put back.
    /// Which carries come off is decided against the book ON DISK.
    func fixCarryExcess(_ id: Order.ID) async {
        moveProblem = nil
        guard permitted("invoicing", "edit"), let engine else { return }
        guard let build = source.build else { moveProblem = words.callIt("mac.move_sample"); return }
        var undo: [ChangedRecord] = []
        var removed = 0
        var republish: [String] = []
        do {
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                undo = []; removed = 0; republish = []   // the book moved and this runs again: one entry
                let book = Self.rows(root, "printLog")
                guard let voided = book.first(where: { Self.recordId($0) == id }) else { return }
                let settings = Self.settings(root)
                // One moment for the whole Fix: every carry it takes off is
                // dated the same, as one act of the shop's.
                let now = ISO8601DateFormatter().string(from: Date())
                var changed: [JSONValue] = []
                for jobId in try await engine.carriesToUndo(voided, orders: book) {
                    guard let job = book.first(where: { Self.recordId($0) == jobId }) else { continue }
                    let out = try await engine.removeCarry(job, settings: settings, orders: book, now: now)
                    if out.removed != nil {
                        changed.append(out.order); removed += 1
                        if out.republish == true { republish.append(jobId) }
                    }
                }
                guard !changed.isEmpty else { return }
                Self.write(&root, "printLog", changed: changed, before: book, into: &undo)
            }
        } catch let refusal as MoveRefused {
            moveProblem = refusal.sentence; return
        } catch {
            moveProblem = self.said(error); return
        }
        guard removed > 0 else { return }
        registerMoveUndo(undo, named: words.callIt("pav.carry_fix"))
        await load(source)
        moveNotices = [words.callIt("pav.carry_fixed")]
        // Each job a carry came off owes more again: its page and `due` follow (#85).
        for jobId in republish { await republishPortalIfPublished(jobId) }
    }
}
