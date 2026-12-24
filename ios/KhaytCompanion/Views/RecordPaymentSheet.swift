import SwiftUI
import KhaytCore

/// Record what a customer paid, at the counter — the Mac's "Record payment"
/// sheet, on the phone.
///
/// THIS PAYMENT (Turki, Dec 13, every app; Figma iPhone 431:3): the box is
/// the money in hand today, not the running total. It opens empty; under it
/// a live "Owed after this" (or "Above the bill by"); "Paid in full" fills
/// what is owed. For cash, what was received and the change to give, only to
/// help with counting (Figma 631:230, Dec 24). The owner's Save adds it to what the
/// book holds at Save (`BookWriter.recordThisPayment`), refused as `changed`
/// if the job moved since the sheet read it. "Correct the total paid" keeps
/// the old box, the TOTAL paid, so a total can still be lowered.
///
/// On a manager's phone (no `book:write`) the payment goes to the Mac as the
/// money received now: the Mac adds it to what its live book holds
/// (`POST /api/orders/:id/payment {amount}`, #2941 D2), so a total worked out
/// from this phone's copy never overwrites another's.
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
    /// Whose money this is, said above it (Figma iPhone 627:6).
    let job: JobHeading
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
    /// The cash handed over, for counting the change only: never saved, sent, or a reason to ask
    /// before closing.
    @State private var received = ""
    @Environment(\.dynamicTypeSize) private var typeSize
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
    /// "Correct the total paid": the old box, the total paid (owner only).
    @State private var correcting = false
    /// The copy the question asked on opening was read from (a cut job).
    @State private var cutOnOpen: BookWriter.PaymentState?
    /// The job as read again after a `changed` refusal: what the sheet shows.
    @State private var live: BookWriter.PaymentState?
    /// The question this refund answered changed (`changed`): Save is off,
    /// the page behind shows the question as it is now.
    @State private var questionGone = false

    private var typed: Double? { SpoolDraft.price(amount) }
    /// The money received now, not a new total: a manager's phone.
    private var receivedNow: Bool { !api.mayWriteBook }
    /// The figures the sheet shows and Save is bound to.
    private var st: BookWriter.PaymentState { live ?? state }
    /// The box is this payment (not the total): every phone, unless correcting.
    private var thisPayment: Bool { receivedNow || !correcting }
    /// This payment would put the job above what is owed.
    private var aboveBill: Bool { thisPayment && (typed.map { st.owedAfter($0) < 0 } ?? false) }
    private var ready: Bool { Self.canSave(amount, state: st, thisPayment: thisPayment, receivedNow: receivedNow) }

    /// Whether Save is on for the box's text. The total (correcting): any
    /// figure, the rule decides. This payment: above nothing on lib's grid,
    /// and not above what is owed on the owner's phone (no keep-excess until
    /// item 80 B phase 2, so the over-owed sentence instead, as the rule
    /// refuses today). The Mac takes a manager's payment by its own rule.
    nonisolated static func canSave(_ text: String, state: BookWriter.PaymentState, thisPayment: Bool,
                                    receivedNow: Bool) -> Bool {
        guard let typed = SpoolDraft.price(text) else { return false }
        if !thisPayment { return true }
        return state.isPayment(typed) && (receivedNow || state.owedAfter(typed) >= 0)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    job
                    if let refundDue {
                        refundForm(refundDue)
                    } else if let question {
                        questionForm(question)
                    } else {
                        paymentForm
                    }
                }
                .padding(16)
            }
            .editsShop()
            .scrollDismissesKeyboard(.interactively)
            .background(KhaytDesign.ground.ignoresSafeArea())
            .navigationTitle(L10n.tr(refundDue != nil ? "pav.refund_save" : "pay.modal_title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { more }
            .guardsUnsavedChanges([amount, method, refundMethod] as [AnyHashable], cancel: "common.close")
            .onAppear {
                if let refundOnly { refundDue = refundOnly; return }
                if receivedNow, let held = api.pendingPayment(orderId: orderId) {
                    unanswered = held
                    amount = state.typed(held.amount ?? 0)
                    method = held.method ?? method
                    return
                }
                // Empty (Dec 13): the shop types the money in hand, or taps Paid in full.
                amount = ""
                // Paid above the price now (a cut below what was paid, item 80 B):
                // nothing is owed, so the question is asked at once (#3293 Fable
                // HIGH), from the book as it is NOW, never the page's copy, and
                // nothing is written until the shop taps an answer (re-check MED).
                if !receivedNow { Task { await openOnTheCutIfAny() } }
                #if DEBUG
                // `-KhaytThisPayment typed|cash|above|correct` (OrderDetailPage): Figma 431:3's B–D.
                switch UserDefaults.standard.string(forKey: "KhaytThisPayment") {
                case "typed"?: amount = state.typed((state.owed * 2 / 7).rounded())
                case "cash"?:
                    amount = state.typed((state.owed * 2 / 3).rounded())
                    received = state.typed((state.owed * 2 / 3).rounded() + 10)
                case "above"?: amount = state.typed((state.owed * 8 / 7).rounded())
                case "correct"?: correcting = true; amount = state.typed(state.paid)
                default: break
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
            CheckingTheJobNote()
            V2PrimaryButton(title: q.refund, busy: isSaving, disabled: false) { Task { await answer(.refund) } }
                .padding(.top, 4)
            sheetLink(q.keep) { Task { await answer(.keep) } }
            sheetLink(L10n.tr("common.cancel")) { leaveTheQuestion(); error = nil }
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
            CheckingTheJobNote()
            V2PrimaryButton(title: L10n.tr("pav.refund_save"), busy: isSaving, disabled: questionGone) {
                Task { await recordRefund(due) }
            }
            .padding(.top, 4)
            sheetLink(L10n.tr("pay.refund_not_now")) { dismiss() }
        }
    }

    private var paymentForm: some View {
        VStack(alignment: .leading, spacing: 12) {
            owedCard
            amountCard
            methodCard
            if alreadySaved {
                V2Note(text: L10n.tr("pay.already_saved"), tone: KhaytDesign.done, symbol: "checkmark.circle.fill")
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
            } else if thisPayment {
                if aboveBill, !receivedNow {
                    // The rule's own sentence, with what is owed now.
                    V2Note(text: L10n.format("pay.over_owed_now", st.shown(st.owed, currency)), tone: KhaytDesign.attention)
                }
            } else {
                V2Note(text: L10n.tr("pay.total_hint"))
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
                if Self.offersTheCutAgain(st, receivedNow: receivedNow, correcting: correcting) {
                    let cut = st.shown(st.aboveBill, currency)
                    V2Note(text: L10n.tr("pay.above_price") + " · " + cut + "\n" + L10n.tr("pay.above_price_sub"),
                           tone: KhaytDesign.attention)
                    V2PrimaryButton(title: L10n.tr("above.refund").replacingOccurrences(of: "{amount}", with: cut),
                                    busy: isSaving, disabled: isSaving) { Task { await askAgain(.refund) } }
                        .accessibilityIdentifier("pay.cut.refund")
                    sheetLink(L10n.tr("above.keep")) { Task { await askAgain(.keep) } }
                        .disabled(isSaving)
                        .accessibilityIdentifier("pay.cut.keep")
                }
                CheckingTheJobNote()
                if !ready, amount.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { V2Note(text: L10n.tr("pay.enter_amount")) }
                V2PrimaryButton(title: saveTitle, busy: isSaving, disabled: !ready) {
                    Task { await save() }
                }
                .padding(.top, 4)
            }
        }
    }

    /// What is owed now, large, then the total and what was paid.
    private var owedCard: some View {
        VStack(alignment: .leading, spacing: 4) {
            caption("job.money.owing")
            Text(st.shown(st.owed, currency))
                .font(.khayt(30, .semibold, relativeTo: .title).monospacedDigit())
                .foregroundStyle(st.owed > 0 ? KhaytDesign.ink : KhaytDesign.done)
                .fixedSize(horizontal: false, vertical: true)
            Text([MoneyBlock.totalLabel(hasVat: st.vatLabel != nil) + " " + figure(st.due),
                  L10n.tr("job.money.paid_so_far") + " " + figure(st.paidSoFar)].joinedLine())
                .font(.khayt(13, relativeTo: .footnote).monospacedDigit())
                .foregroundStyle(KhaytDesign.note)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("pay.owed")
    }

    /// The payment (or, correcting, the total paid), "Paid in full" across from it, and what is
    /// left after it.
    private var amountCard: some View {
        let label = thisPayment ? "pay.this_payment" : "pay.total_paid_so_far"
        return V2FieldCard {
            VStack(alignment: .leading, spacing: 4) {
                caption(label)
                amountRow {
                    TextField(L10n.tr(label), text: $amount, prompt: .hint(st.typed(0)))
                        .disabled(unanswered != nil)
                        .keyboardType(.decimalPad)
                        .font(.khayt(28, .semibold, relativeTo: .title).monospacedDigit())
                        .foregroundStyle(KhaytDesign.ink)
                        .frame(minWidth: 120)
                        .accessibilityIdentifier("pay.amount")
                    if thisPayment, st.owed > 0, unanswered == nil, !alreadySaved {
                        // What is owed now (lib manualCap owedNow), always saveable.
                        Button { amount = st.typed(st.owed) } label: {
                            Text([L10n.tr("pay.paid_in_full"), figure(st.owed)].joinedLine())
                                .font(.khayt(13, .semibold, relativeTo: .subheadline).monospacedDigit())
                                .foregroundStyle(KhaytDesign.brand)
                                .multilineTextAlignment(.center)
                                .padding(.horizontal, 12).padding(.vertical, 6)
                                .frame(minHeight: 44)
                                .background(KhaytDesign.brand.opacity(0.12), in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("pay.paid_in_full")
                    }
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 12)
            if thisPayment, unanswered == nil, !alreadySaved {
                hairline
                afterThis.padding(.horizontal, 14).padding(.vertical, 8)
            }
        }
    }

    @ViewBuilder private func amountRow<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 8, content: content)
        } else {
            HStack(spacing: 12, content: content)
        }
    }

    private var methodCard: some View {
        V2FieldCard {
            VStack(alignment: .leading, spacing: 8) {
                caption("pay.method")
                V2Chips(options: BookWriter.paymentMethods, selection: $method) { L10n.tr("pay.method.\($0)") }
                    .disabled(unanswered != nil)
            }
            .padding(.horizontal, 14).padding(.vertical, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
            if method == "cash", thisPayment, unanswered == nil, !alreadySaved {
                hairline
                cash
            }
        }
    }

    /// The cash handed over and the change to give (KhaytCore's `CashChange`). It only helps with
    /// counting: nothing here is saved, sent, or read by Save.
    private var cash: some View {
        VStack(alignment: .leading, spacing: 6) {
            SideOrStacked(alignment: .center) {
                Text(L10n.tr("pay.cash_received")).font(.khayt(.body)).foregroundStyle(KhaytDesign.ink)
            } value: {
                TextField(L10n.tr("pay.cash_received"), text: $received, prompt: .hint(st.typed(0)))
                    .keyboardType(.decimalPad)
                    .multilineTextAlignment(.trailing)
                    .font(.khayt(16, .semibold, relativeTo: .body).monospacedDigit())
                    .foregroundStyle(KhaytDesign.ink)
                    .padding(.horizontal, 12)
                    .frame(minWidth: 130, maxWidth: typeSize.isAccessibilitySize ? .infinity : 180)
                    .frame(minHeight: 44)
                    .background(KhaytDesign.sunk, in: RoundedRectangle(cornerRadius: 10))
                    .accessibilityIdentifier("pay.cash_received")
            }
            switch Self.cashHelp(received: received, payment: typed, state: st, receivedNow: receivedNow) {
            case .change(let n):
                MoneyBlockRow(label: L10n.tr("pay.cash_change"), value: st.shown(n, currency), tone: KhaytDesign.done)
                    .accessibilityIdentifier("pay.cash_change")
            case .short(let n):
                MoneyBlockRow(label: L10n.tr("pay.cash_short"), value: st.shown(n, currency), tone: KhaytDesign.attention)
                    .accessibilityIdentifier("pay.cash_short")
            case .unreadable:
                V2Note(text: L10n.tr("pay.cash_unreadable"), tone: KhaytDesign.attention)
            case .nothing:
                EmptyView()
            }
            V2Note(text: L10n.tr("pay.cash_note"))
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
    }

    enum CashHelp: Equatable { case nothing, change(Double), short(Double), unreadable }

    /// What the cash lines say. Nothing until both figures are typed, and nothing while the payment
    /// itself can't be saved (above what is owed, which is said on its own, or too small to count).
    nonisolated static func cashHelp(received: String, payment: Double?, state: BookWriter.PaymentState,
                                     receivedNow: Bool) -> CashHelp {
        guard !received.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, let payment,
              state.isPayment(payment), receivedNow || state.owedAfter(payment) >= 0 else { return .nothing }
        guard let cash = PhoneCalculator.parse(received),
              let count = CashChange.of(owed: state.owed, payment: payment, received: cash, places: state.places)
        else { return .unreadable }
        return count.change.map(CashHelp.change) ?? .short(count.short)
    }

    /// Owed after this, live; below zero, "Above the bill by" in amber. The same grid as Save's
    /// (`owedAfter`), so the line and the button never disagree.
    @ViewBuilder private var afterThis: some View {
        let after = st.owedAfter(typed ?? 0)
        VStack(alignment: .leading, spacing: 2) {
            MoneyBlockRow(label: L10n.tr("job.money.owed_after"), value: st.shown(max(0, after), currency),
                          tone: after < 0 ? KhaytDesign.attention : after == 0 ? KhaytDesign.done : KhaytDesign.ink)
            if after < 0 {
                V2Note(text: L10n.format("pay.above_bill_by", st.shown(-after, currency)), tone: KhaytDesign.attention)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("pay.owed_after")
    }

    /// "Save payment · 40.00 USD": the button says what it saves. The total (correcting) is said by
    /// its own box and note.
    private var saveTitle: String {
        guard thisPayment, ready, let typed else { return L10n.tr("pay.save") }
        return [L10n.tr("pay.save"), st.shown(typed, currency)].joinedLine()
    }

    /// A figure without its currency, for a line that has said it.
    private func figure(_ n: Double) -> String { Money.figure(n, places: st.shownPlaces(n)) }

    private func caption(_ key: String) -> some View {
        Text(L10n.tr(key)).font(.khayt(13, .medium, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
    }

    private var hairline: some View { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }

    /// Correcting the total is rare, so it is in the page's own menu (owner's phone).
    @ToolbarContentBuilder private var more: some ToolbarContent {
        if !receivedNow, refundDue == nil, question == nil, unanswered == nil, !alreadySaved {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button(L10n.tr(correcting ? "pay.back_to_this_payment" : "pay.correct_total")) {
                        correcting.toggle()
                        error = nil
                        received = ""
                        // The old box opens on the total paid so far; this payment, empty.
                        amount = correcting ? st.typed(st.paid) : ""
                    }
                    .accessibilityIdentifier("pay.mode")
                } label: {
                    Label(L10n.tr("job.more"), systemImage: "ellipsis")
                }
                .disabled(isSaving)
            }
        }
    }

    private func save() async {
        // A second tap before the button redraws as busy starts a second
        // Task: it must not send. The route's key makes two OVERLAPPING sends
        // one payment, but one that starts after the first has been answered
        // is a new payment by design (`managerRoute`).
        guard let figure = typed, !isSaving else { return }
        isSaving = true
        error = nil
        defer { isSaving = false }
        do {
            if receivedNow {
                try await api.recordPaymentReceived(orderId: orderId, amount: unanswered?.amount ?? figure,
                                                    method: unanswered?.method ?? method, currency: currency)
            } else {
                let outcome = try await owners(figure, answer: nil)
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
        } catch BookWriter.Refusal.paymentRefused("changed", let words) {
            // The job moved since the sheet read it: read again, said.
            error = words
            CompanionHaptics.warning()
            await reread()
        } catch {
            self.error = ErrorWords.say(error)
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
    private func answer(_ choice: KhaytEngine.PriceCutAnswer.Choice, shown: Double? = nil) async {
        guard let figure = typed, let q = question, !isSaving else { return }
        isSaving = true
        error = nil
        defer { isSaving = false }
        do {
            // Bound to the figure the shop tapped on (#3328 LOW 1): the box's
            // after Cancel, else the question's own.
            let excess = shown.map { BookWriter.shownExcess($0, places: st.places, asked: q) } ?? q.excess
            let outcome = try await owners(figure, answer: KhaytEngine.PriceCutAnswer(choice: choice, excess: excess))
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
            if code == "changed" || code == "no_question" { leaveTheQuestion() }
            if code == "changed" { await reread() }
        } catch {
            self.error = ErrorWords.say(error)
            CompanionHaptics.warning()
        }
    }

    /// The owner's Save: this payment added to what the book holds at Save,
    /// or (correcting) the total paid, as before Dec 13.
    /// Back to the box; one opened on a cut job goes back empty.
    private func leaveTheQuestion() {
        question = nil
        if cutOnOpen != nil { cutOnOpen = nil; amount = "" }
    }

    /// Read the job again; when it is paid above its price now, ask. When
    /// the rule cannot ask (a payment that would reach the customer, #3293
    /// LOW 1), its reason is shown, never a silent empty box. True: asked.
    @discardableResult
    private func openOnTheCutIfAny(debugAnswer: Bool = true) async -> Bool {
        guard let fresh = await api.paymentState(orderId: orderId) else { return false }
        live = fresh
        guard Self.opensOnTheQuestion(fresh) else { return false }
        let asked = await Self.ask { [api, orderId, method, sheetKey] in
            try await api.priceCutQuestion(orderId: orderId, shown: fresh, method: method, sheetKey: sheetKey)
        }
        if let reason = asked.reason { self.error = reason }
        guard let q = asked.question else { return false }
        cutOnOpen = fresh
        amount = fresh.typed(fresh.paid)
        question = q
        #if DEBUG
        // `-KhaytPriceCut refund` (OrderDetailPage): the answer too, Figma 403:3's C.
        if debugAnswer, UserDefaults.standard.string(forKey: "KhaytPriceCut") == "refund" { await answer(.refund) }
        // `-KhaytPriceCut cancel`: Cancel on the question, Figma 448:3's M2.
        if debugAnswer, UserDefaults.standard.string(forKey: "KhaytPriceCut") == "cancel" { leaveTheQuestion() }
        #endif
        return true
    }

    /// After Cancel on the question (#3293 LOW 2, Figma 448:3 · M2): the
    /// question offered again from the box. Asked again on a fresh read, then
    /// answered; nothing is written if there is no question any more.
    private func askAgain(_ choice: KhaytEngine.PriceCutAnswer.Choice) async {
        guard !isSaving else { return }
        // Busy for the whole of it (#3328 LOW 3): no second tap mid-read.
        isSaving = true
        defer { isSaving = false }
        error = nil
        let shown = st.aboveBill
        if await openOnTheCutIfAny(debugAnswer: false) {
            await answer(choice, shown: shown)
        } else if error == nil {
            error = L10n.tr("pay.price_below_gone")
        }
    }

    /// Asking the rule, with its reason kept when it cannot ask (#3293 LOW 1):
    /// a refusal is words to show, never a silent empty box.
    nonisolated static func ask(_ body: () async throws -> BookWriter.PriceCutQuestion?) async
        -> (question: BookWriter.PriceCutQuestion?, reason: String?) {
        do { return (try await body(), nil) } catch { return (nil, ErrorWords.say(error)) }
    }

    /// The box offers the cut's question again: the owner's phone, this
    /// payment (not correcting the total), the job held paid above its price.
    nonisolated static func offersTheCutAgain(_ state: BookWriter.PaymentState, receivedNow: Bool,
                                              correcting: Bool) -> Bool {
        !receivedNow && !correcting && state.aboveBill > 0
    }

    /// The sheet opens on the question only for a job the book holds paid
    /// above its price now: the page's copy may be stale.
    nonisolated static func opensOnTheQuestion(_ fresh: BookWriter.PaymentState) -> Bool { fresh.aboveBill > 0 }

    private func owners(_ figure: Double, answer: KhaytEngine.PriceCutAnswer?) async throws -> BookWriter.PaymentOutcome {
        // The answer to the question asked on opening: guarded against the
        // copy it was asked on (paid, held, due), the rule run on that copy.
        if let cut = cutOnOpen, answer != nil {
            return try await api.recordThisPayment(orderId: orderId, thisPayment: 0, shown: cut, method: method,
                                                   sheetKey: sheetKey, answer: answer)
        }
        if correcting {
            return try await api.recordPayment(orderId: orderId, totalPaid: figure, method: method,
                                               sheetKey: sheetKey, answer: answer)
        }
        return try await api.recordThisPayment(orderId: orderId, thisPayment: figure, shown: st, method: method,
                                               sheetKey: sheetKey, answer: answer)
    }

    /// The job as the book holds it now: Paid so far and Owed after this
    /// re-read, the box kept as typed.
    private func reread() async {
        if let fresh = await api.paymentState(orderId: orderId) { live = fresh }
    }

    private func recordRefund(_ amount: Double) async {
        guard !isSaving else { return }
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
            self.error = ErrorWords.say(error)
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

/// The job a payment belongs to: its name (two lines at most), then its number
/// and customer. The number and the customer keep their places in Arabic too:
/// the number is read first in both (`joinedLine`).
struct JobHeading: View {
    let title: String
    let line: String

    init(project: String?, reference: String, client: String?) {
        func text(_ s: String?) -> String? {
            guard let t = s?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty else { return nil }
            return t
        }
        // A job with no name is called by its number, said once.
        title = text(project) ?? reference
        line = [text(project) == nil ? nil : reference, text(client)].compactMap { $0 }.joinedLine()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.khayt(20, .semibold, relativeTo: .title3))
                .foregroundStyle(KhaytDesign.ink)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
            if !line.isEmpty {
                Text(line)
                    .font(.khayt(.footnote))
                    .foregroundStyle(KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("pay.job")
    }
}
