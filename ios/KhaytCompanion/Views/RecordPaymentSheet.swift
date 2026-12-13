import SwiftUI
import KhaytCore

/// Record what a customer paid, at the counter — the Mac's "Record payment"
/// sheet, on the phone.
///
/// The figure is the TOTAL paid on the job (the shop's rule sets `paidAmount`
/// to it), so the field opens on what was already paid plus what is owed:
/// "paid in full" is one tap, and a part payment is a smaller number.
///
/// On a manager's phone (no `book:write`) the figure is the money RECEIVED
/// NOW instead, opening on what is owed: the Mac adds it to what its live
/// book holds (`POST /api/orders/:id/payment {amount}`, #2941 D2), so a
/// total worked out from this phone's copy never overwrites another's.
///
/// A manager's payment sent and never answered (#2975 reads) may already be
/// saved on the Mac: the sheet says so and takes no other amount until it is
/// settled. Check pulls the Mac's copy: landed (its paid total holds it) lets
/// it go; not there offers Resend (the same amount and key). "It's saved —
/// discard" is the person's own word for it. Resend is never the only way
/// out: after the Mac forgets the key (10 minutes, a restart) it would
/// record the payment again.
///
/// ITEM 80 B (Figma iPhone 403:3, A–C, E): on the owner's phone, a Save on a
/// job whose price is now below what was paid is ASKED, not refused: Refund
/// now, or Keep as owed back. Nothing is written until the shop picks. Refund
/// now saves the job at its price and turns the sheet into Record refund with
/// exactly the difference; leaving it keeps the money owed back.
struct RecordPaymentSheet: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss

    let orderId: String
    let state: BookWriter.PaymentState
    let currency: String?
    /// Opened from the money card's Record refund… (frame D): the refund form
    /// alone, with what the job keeps owed back.
    var refundOnly: Double? = nil
    /// Opened from a synced cut's question (#120): the refund is that
    /// question's answer, recorded by lib's `answerAboveBill`.
    /// The question's key and the amount it said: the save is refused as
    /// `changed` if the rule would refund anything else (#3275 review).
    var answersAboveBill: (key: String, amount: Double)? = nil
    let onSaved: () async -> Void

    @State private var amount = ""
    @State private var method = "cash"
    @State private var isSaving = false
    @State private var error: String?
    /// Sent before and unanswered: the amount and method it carried.
    @State private var unanswered: PendingRoutes.Entry?
    @State private var checked: KhaytAPIClient.PaymentCheck?
    @State private var isChecking = false
    @State private var alreadySaved = false
    /// The sheet's own key, as the desktop's: an answer is worked once.
    @State private var sheetKey = "manual:" + UUID().uuidString
    /// Item 80 B: the rule asked about a price cut below what was paid.
    @State private var question: BookWriter.PriceCutQuestion?
    /// After Refund now: the refund to record, exactly the difference.
    @State private var refundDue: Double?
    @State private var refundMethod = "cash"
    /// The question this refund answered changed (`changed`): Save is off,
    /// the page behind shows the question as it is now.
    @State private var questionGone = false

    private var typed: Double? { SpoolDraft.price(amount) }
    /// The money received now, not a new total: a manager's phone.
    private var receivedNow: Bool { !api.mayWriteBook }
    private var ready: Bool { guard let typed else { return false }; return !receivedNow || typed > 0.005 }

    var body: some View {
        NavigationStack {
            ScrollView {
                if let refundDue {
                    refundForm(refundDue).padding(16)
                } else if let question {
                    questionForm(question).padding(16)
                } else {
                    paymentForm.padding(16)
                }
            }
            .editsShop()
            .scrollDismissesKeyboard(.interactively)
            .background(KhaytDesign.ground.ignoresSafeArea())
            .navigationTitle(L10n.tr(refundDue != nil ? "pav.refund_save" : "pay.modal_title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.tr("common.close")) { dismiss() }
                }
            }
            .onAppear {
                if let refundOnly { refundDue = refundOnly; return }
                if receivedNow, let held = api.pendingPayment(orderId: orderId) {
                    unanswered = held
                    amount = state.typed(held.amount ?? 0)
                    method = held.method ?? method
                    return
                }
                // Paid in full, as the opening figure — the commonest case at a counter.
                // A manager's figure is what is received now: what is still owed.
                amount = state.typed(receivedNow ? state.owed : state.paidInFull)
                #if DEBUG
                // `-KhaytPriceCut question|refund` (OrderDetailPage): Save pressed,
                // and for `refund` the answer too, for Figma 403:3's A and C.
                if let ask = UserDefaults.standard.string(forKey: "KhaytPriceCut"), ask == "question" || ask == "refund" {
                    Task {
                        try? await Task.sleep(for: .milliseconds(600))
                        await save()
                        if ask == "refund", question != nil { await answer(.refund) }
                    }
                }
                #endif
            }
        }
    }

    /// A (and B): the price is now below what was paid. The rule's own words,
    /// in the job's currency; Refund now first, as on the desktop.
    private func questionForm(_ q: BookWriter.PriceCutQuestion) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            V2FieldCard {
                V2Field(label: L10n.tr("pay.price_now")) {
                    Text(state.shown(q.bill, currency))
                        .font(.khayt(17, .semibold, relativeTo: .headline).monospacedDigit())
                        .foregroundStyle(KhaytDesign.ink)
                }
                V2Field(label: L10n.tr("pay.already_paid"), last: true) {
                    Text(state.shown(q.paid, currency))
                        .font(.khayt(17, .semibold, relativeTo: .headline).monospacedDigit())
                        .foregroundStyle(KhaytDesign.ink)
                }
            }
            V2Note(text: q.head + "\n" + q.sub, tone: KhaytDesign.attention)
            if let error { V2Note(text: error, tone: KhaytDesign.late) }
            V2PrimaryButton(title: q.refund, busy: isSaving, disabled: false) { Task { await answer(.refund) } }
                .padding(.top, 4)
            sheetLink(q.keep) { Task { await answer(.keep) } }
            sheetLink(L10n.tr("common.cancel")) { question = nil; error = nil }
        }
    }

    /// C: Record refund, after Refund now. Exactly the difference; today, as
    /// the payment sheet records today. Leaving keeps it owed back.
    private func refundForm(_ due: Double) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            V2FieldCard {
                V2Field(label: L10n.tr("pav.refund_amount")) {
                    Text(state.shown(due, currency))
                        .font(.khayt(26, .semibold, relativeTo: .title).monospacedDigit())
                        .foregroundStyle(KhaytDesign.ink)
                }
                V2Field(label: L10n.tr("pav.refund_date")) {
                    Text(DueDateParser.display(BookWriter.localDay(Date())) ?? BookWriter.localDay(Date()))
                        .font(.khayt(15, relativeTo: .body))
                        .foregroundStyle(KhaytDesign.ink)
                }
                V2Field(label: L10n.tr("pav.refund_method"), last: true) {
                    V2Chips(options: BookWriter.paymentMethods, selection: $refundMethod) { L10n.tr("pay.method.\($0)") }
                        .padding(.vertical, 4)
                }
            }
            V2Note(text: L10n.tr("pay.refund_exactly"))
            if let error { V2Note(text: error, tone: KhaytDesign.late) }
            V2PrimaryButton(title: L10n.tr("pav.refund_save"), busy: isSaving, disabled: questionGone) {
                Task { await recordRefund(due) }
            }
            .padding(.top, 4)
            sheetLink(L10n.tr("pay.refund_not_now")) { dismiss() }
        }
    }

    private var paymentForm: some View {
                VStack(alignment: .leading, spacing: 12) {
                    V2FieldCard {
                        V2Field(label: L10n.tr("pay.billed")) {
                            Text(state.shown(state.due, currency))
                                .font(.khayt(17, .semibold, relativeTo: .headline).monospacedDigit())
                                .foregroundStyle(KhaytDesign.ink)
                        }
                        V2Field(label: L10n.tr(receivedNow ? "pay.received_now" : "pay.amount_paid")) {
                            TextField(L10n.tr(receivedNow ? "pay.received_now" : "pay.amount_paid"), text: $amount,
                                      prompt: Text(verbatim: "0.00"))
                                .disabled(unanswered != nil)
                                .keyboardType(.decimalPad)
                                .font(.khayt(26, .semibold, relativeTo: .title).monospacedDigit())
                        }
                        V2Field(label: L10n.tr("pay.method"), last: true) {
                            V2Chips(options: BookWriter.paymentMethods, selection: $method) { L10n.tr("pay.method.\($0)") }
                                .padding(.vertical, 4)
                                .disabled(unanswered != nil)
                        }
                    }
                    if alreadySaved {
                        V2Note(text: L10n.tr("pay.already_saved"), tone: KhaytDesign.done)
                    } else if let unanswered {
                        V2Note(text: L10n.format("pay.pending_note", Money.text(unanswered.amount ?? 0, currency)),
                               tone: KhaytDesign.attention)
                        switch checked {
                        case .notLanded(let st)?:
                            V2Note(text: L10n.format("pay.not_landed", Money.text(st?.paid ?? 0, currency)))
                        case .unreachable?:
                            V2Note(text: L10n.tr("pay.check_unreachable"), tone: KhaytDesign.late)
                        default: EmptyView()
                        }
                    } else {
                        V2Note(text: L10n.tr(receivedNow ? "pay.received_hint" : "pay.total_hint"))
                    }
                    if let error { V2Note(text: error, tone: KhaytDesign.late) }
                    if alreadySaved {
                        V2PrimaryButton(title: L10n.tr("common.done"), busy: false, disabled: false) { dismiss() }
                            .padding(.top, 4)
                    } else if let unanswered {
                        V2PrimaryButton(title: L10n.tr("pay.check"), busy: isChecking, disabled: isSaving) {
                            Task { await check() }
                        }
                        .padding(.top, 4)
                        // Only once Check has said it is not there, or could not ask.
                        if checked != nil, checked != .landed {
                            sheetLink(L10n.tr("pay.resend_same")) { Task { await save() } }
                        }
                        sheetLink(L10n.tr("pay.discard_saved")) {
                            api.discardPendingRoute(form: unanswered.form)
                            alreadySaved = true
                            Task { await onSaved() }
                        }
                    } else {
                        V2PrimaryButton(title: L10n.tr("pay.save"), busy: isSaving, disabled: !ready) {
                            Task { await save() }
                        }
                        .padding(.top, 4)
                    }
                }
    }

    private func save() async {
        guard let total = typed else { return }
        isSaving = true
        error = nil
        defer { isSaving = false }
        do {
            if receivedNow {
                try await api.recordPaymentReceived(orderId: orderId, amount: unanswered?.amount ?? total,
                                                    method: unanswered?.method ?? method, currency: currency)
            } else {
                let outcome = try await api.recordPayment(orderId: orderId, totalPaid: total, method: method,
                                                          sheetKey: sheetKey, answer: nil)
                if case .asked(let q) = outcome {
                    // Nothing written: the sheet asks what happens to the difference.
                    question = q
                    CompanionHaptics.warning()
                    return
                }
            }
            CompanionHaptics.success()
            await onSaved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
            CompanionHaptics.warning()
            // A lost answer: from now on, only this payment again.
            if receivedNow, unanswered == nil, let held = api.pendingPayment(orderId: orderId) { unanswered = held }
            // Answered (refused): nothing is waiting any more.
            if receivedNow, api.pendingPayment(orderId: orderId) == nil { unanswered = nil }
        }
    }

    /// The shop's answer. Keep: saved, the difference owed back. Refund now:
    /// saved the same way, then Record refund with exactly the difference.
    /// The figures moved since the question: said; Save asks again.
    private func answer(_ choice: KhaytEngine.PriceCutAnswer.Choice) async {
        guard let total = typed, let q = question else { return }
        isSaving = true
        error = nil
        defer { isSaving = false }
        do {
            let outcome = try await api.recordPayment(orderId: orderId, totalPaid: total, method: method, sheetKey: sheetKey,
                                                      answer: KhaytEngine.PriceCutAnswer(choice: choice, excess: q.excess))
            CompanionHaptics.success()
            await onSaved()
            if choice == .refund, case .kept(_, let refund?) = outcome, refund > 0 {
                question = nil
                refundMethod = method
                refundDue = refund
                return
            }
            dismiss()
        } catch BookWriter.Refusal.paymentRefused(let code, let words) {
            error = words
            CompanionHaptics.warning()
            // The job changed since the question (the price moved again, or
            // there is no question any more): back to the form, said, and the
            // shop saves again, which asks again where it must. Never saved
            // here on its own: the shop answered a question that is gone.
            if code == "changed" || code == "no_question" { question = nil }
        } catch {
            self.error = error.localizedDescription
            CompanionHaptics.warning()
        }
    }

    private func recordRefund(_ amount: Double) async {
        isSaving = true
        error = nil
        defer { isSaving = false }
        do {
            if let shown = answersAboveBill {
                try await api.answerAboveBill(orderId: orderId, answer: "refund", method: refundMethod, shown: shown)
            } else {
                try await api.recordRefund(orderId: orderId, amount: amount, method: refundMethod)
            }
            CompanionHaptics.success()
            await onSaved()
            dismiss()
        } catch BookWriter.Refusal.paymentRefused("changed", let words) where answersAboveBill != nil {
            // The question moved (nothing owed back to refund now, #3285): the
            // job was settled again and the page reads it; this amount is gone.
            self.error = words
            questionGone = true
            CompanionHaptics.warning()
            await onSaved()
        } catch {
            self.error = error.localizedDescription
            CompanionHaptics.warning()
        }
    }

    /// The Mac's copy, pulled now. Landed: let go, and said. Otherwise what
    /// the Mac shows, and Resend becomes available.
    private func check() async {
        isChecking = true
        error = nil
        defer { isChecking = false }
        let result = await api.checkPayment(orderId: orderId)
        checked = result
        if result == .landed {
            alreadySaved = true
            unanswered = nil
            CompanionHaptics.success()
            await onSaved()
        }
    }

    private func sheetLink(_ title: String, action: @escaping () -> Void) -> some View {
        Button(title, action: action)
            .font(.khayt(15, .semibold, relativeTo: .body))
            .foregroundStyle(KhaytDesign.brand)
            .frame(maxWidth: .infinity)
            .disabled(isSaving || isChecking)
            .tapTarget()
    }
}

/// The order page's money: where the job stands, and the way to record more.
struct PaymentCard: View {
    let state: BookWriter.PaymentState
    let currency: String?
    let onRecord: () -> Void

    private var tone: Color {
        switch state.status {
        case "paid": return KhaytDesign.done
        case "partial": return KhaytDesign.attention
        default: return KhaytDesign.late
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(L10n.tr("pay.section").uppercased())
                .font(.khayt(10.5, .bold, relativeTo: .caption2))
                .khaytTracking(1.05)
                .foregroundStyle(KhaytDesign.note)
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(L10n.tr("pay.status.\(state.status)"))
                    .font(.khayt(12, .semibold, relativeTo: .caption))
                    .padding(.horizontal, 10).padding(.vertical, 3)
                    .foregroundStyle(tone)
                    .background(tone.opacity(0.14), in: Capsule())
                if state.owed > 0 {
                    Text(L10n.format("pay.owed", state.shown(state.owed, currency)))
                        .font(.khayt(14.5, .medium, relativeTo: .subheadline).monospacedDigit())
                        .foregroundStyle(KhaytDesign.ink)
                }
                Spacer(minLength: 0)
                if state.status != "paid" {
                    Button(L10n.tr("pay.modal_title"), action: onRecord)
                        .font(.khayt(14.5, .semibold, relativeTo: .subheadline))
                        .foregroundStyle(KhaytDesign.brand)
                }
            }
            .padding(14)
            .card()
        }
    }
}
