import SwiftUI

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
struct RecordPaymentSheet: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss

    let orderId: String
    let state: BookWriter.PaymentState
    let currency: String?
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

    private var typed: Double? { SpoolDraft.price(amount) }
    /// The money received now, not a new total: a manager's phone.
    private var receivedNow: Bool { !api.mayWriteBook }
    private var ready: Bool { guard let typed else { return false }; return !receivedNow || typed > 0.005 }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    V2FieldCard {
                        V2Field(label: L10n.tr("pay.billed")) {
                            Text(Money.text(state.cashDue, currency))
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
                .padding(16)
            }
            .editsShop()
            .scrollDismissesKeyboard(.interactively)
            .background(KhaytDesign.ground.ignoresSafeArea())
            .navigationTitle(L10n.tr("pay.modal_title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.tr("common.close")) { dismiss() }
                }
            }
            .onAppear {
                if receivedNow, let held = api.pendingPayment(orderId: orderId) {
                    unanswered = held
                    amount = String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"), held.amount ?? 0)
                    method = held.method ?? method
                    return
                }
                // Paid in full, as the opening figure — the commonest case at a counter.
                // A manager's figure is what is received now: what is still owed.
                amount = String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"),
                                receivedNow ? state.owed : state.cashDue)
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
                try await api.recordPayment(orderId: orderId, totalPaid: total, method: method)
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
                    Text(L10n.format("pay.owed", Money.text(state.owed, currency)))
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
