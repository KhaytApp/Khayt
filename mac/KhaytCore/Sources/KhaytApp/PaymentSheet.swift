import SwiftUI
import KhaytCore

/// What was paid, how, and when.
///
/// Three fields, because that is what Khayt asks for and what a shop actually
/// knows. The amount is capped at the price — an overpayment is a credit note,
/// not a bigger payment, and the field says so by refusing rather than by
/// explaining afterwards.
struct PaymentSheet: View {
    /// How wide this sheet is. A CONSTANT rather than a number in the body,
    /// because `SnapshotTests` photographs the sheet at a size of its own and
    /// the two silently disagreed: the sheet grew and the picture kept the old
    /// width, so the render came back cropped down the middle with no failure.
    static let width: CGFloat = 380

    let shop: Shop
    let subject: Shop.PendingHold

    @State private var amount: Double = 0
    /// A save is on its way to the book; a second press waits for it.
    @State private var saving = false
    @State private var method = "cash"
    @State private var paidAt = Date()
    @State private var started = false
    /// What the order is billed and already paid down without cash, by
    /// `KhaytOrderPayment.cashDue`. Nil until asked, or with no engine.
    @State private var due: KhaytEngine.CashDue?
    /// The engine has answered (or failed to); Save waits for it.
    @State private var asked = false
    /// "Clear payment" pressed and not yet answered. It wiped what the
    /// customer paid in one click, from a sheet opened to RECORD a payment.
    @State private var clearing: Order?
    @FocusState private var focused: Bool

    private var job: Order? { shop.orders.first { $0.id == subject.id } }
    /// What the customer is asked for — the price, or price + tax on a shop
    /// that adds it on top.
    // The engine's bill, else the bill the order was loaded with (price +
    // tax on top), and the bare price only when neither is known: a cap at
    // the bare price recorded a payment short by the tax (alpha.82 review).
    private var price: Double { due?.gross ?? job?.figures?.billed ?? job?.price ?? 0 }
    /// What the typed figure is measured against: the bill, less what a gift
    /// card or a credit note has already taken off it.
    private var cashDue: Double { due?.cash ?? price }
    private var currency: String { job?.currency ?? "SAR" }
    /// The currency's own minor digits (#3142 review): a dinar's cap of
    /// 10.345 is shown as 10.345, not 10.35, as the phone shows it.
    private var digits: Int { CurrencyDigits.minor(currency) }
    /// The most this sheet may save as the TOTAL paid (`manualCap`, #3055):
    /// the rule recordPayment's refuseOverCap refuses above, read with the
    /// same crossing as `due`. Nil until the engine has answered.
    private var cap: Double? { due?.cap }
    /// Typed above what the job owes now: refused with the figure, never cut
    /// in silence (Figma p38 B, the desktop's `showOver`). Not on a voided or
    /// credited job, which takes no payment this way at all.
    private var over: Bool { Self.isOver(typed: amount, cap: cap, voided: job?.voided == true || job?.credited == true) }

    /// The desktop's `showOver` test: above the cap by more than half a fil.
    static func isOver(typed: Double, cap: Double?, voided: Bool) -> Bool {
        guard let cap, !voided else { return false }
        return typed > cap + 0.0005
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(shop.words.callIt("pay.modal_title")).font(.headline)
            Text(subject.project).font(.callout).foregroundStyle(.secondary).lineLimit(1)

            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 10) {
                GridRow {
                    Text(shop.words.callIt("common.total")).foregroundStyle(.secondary)
                    Text(Money.text(price, currency, digits: digits)).monospacedDigit()
                }
                GridRow {
                    Text(shop.words.callIt("pay.amount_paid")).foregroundStyle(.secondary)
                    // The currency beside the box a figure is typed into, not
                    // only beside the totals it is compared against — and the
                    // MARK, the way the two totals on this same sheet write it.
                    // It said "SAR" here and drew the mark two rows above, so
                    // one sheet spelled one currency two ways.
                    HStack(spacing: 4) {
                        // The currency's own digits: a dinar's fils (3), a yen's none.
                        TextField("", value: $amount, format: .number.locale(Money.digits)
                            .precision(.fractionLength(0...Self.fieldPlaces(cap: cap, currency: currency))))
                            .textFieldStyle(.roundedBorder)
                            .monospacedDigit()
                            .focused($focused)
                            .onSubmit(commit)
                        Text(Money.mark(currency)).foregroundStyle(.secondary)
                        // The commonest payment there is: all of it. The box
                        // is a running total, so without this "they paid" was
                        // reading the bill off the row above and typing it.
                        //
                        // Offered only when it can RAISE what is recorded and
                        // the bill is known (`paidInFull`): see there.
                        let full = Self.paidInFull(due: due, recorded: job?.paidAmount ?? 0, currency: currency)
                        Button(shop.words.callIt("mac.paid_in_full")) {
                            if let full { amount = full }
                        }
                        .controlSize(.small)
                        .fixedSize()
                        .disabled(job == nil || full == nil || abs(amount - (full ?? amount)) < 0.005)
                    }
                }
                GridRow {
                    Text(shop.words.callIt("pay.payment_method")).foregroundStyle(.secondary)
                    Picker("", selection: $method) {
                        ForEach(Shop.paymentMethods, id: \.self) { m in
                            Text(shop.words.callIt("pay.method." + m)).tag(m)
                        }
                    }
                    .labelsHidden()
                }
                GridRow {
                    Text(shop.words.callIt("pay.paid_on")).foregroundStyle(.secondary)
                    // No future date: money is recorded when it arrives, and a
                    // payment dated next week is a promise, not a payment.
                    DatePicker("", selection: $paidAt, in: ...Date(), displayedComponents: .date)
                        .labelsHidden()
                }
            }

            // Said before it is saved, by the same rule every report will read
            // it with — a gift card or a credit note on the order can make a
            // part payment settle it, and the shop should see that here.
            //
            // It said `price − amount`, which is exactly what this comment
            // promised it would not: a 500 job with a 100 gift card and 400
            // typed read "Owed 100", and saved as settled.
            if let job {
                Text(shop.words.callIt("flow.owed") + " " + Money.text(max(0, cashDue - amount), currency, digits: digits))
                    .font(.callout)
                    .foregroundStyle(cashDue - amount > 0.005 ? AnyShapeStyle(Khayt.attention) : AnyShapeStyle(.secondary))
                    .monospacedDigit()
                    .help(job.id)
            }

            // THE BOX IS THE TOTAL PAID, and said so only in a code comment. A
            // customer who had paid 300 pays the other 200; typing 200 put the
            // job back to 200 paid. And a figure over the bill was cut down to
            // it at Save with nothing said.
            // OVER WHAT IS OWED NOW (#3055, Figma p38 B): the box keeps what
            // was typed, the sheet names the figure owed and how to handle the
            // rest, and Save is off until it is within.
            if over, let cap {
                VStack(alignment: .leading, spacing: 4) {
                    Text(shop.words.callIt("pay.over_owed_head", ["cap": .string(Self.exactly(cap, currency))]))
                        .font(.callout.weight(.medium))
                    Text(shop.words.callIt("pay.over_owed_sub", ["cap": .string(Self.exactly(cap, currency))]))
                        .font(.caption)
                }
                .foregroundStyle(Khayt.late)
                .fixedSize(horizontal: false, vertical: true)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Khayt.late.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
            } else if let note = Self.note(recorded: job?.paidAmount ?? 0, typed: amount, bill: price) {
                Text(shop.words.callIt(note.key, ["amount": .string(Money.text(note.amount, currency, digits: digits))]))
                    .font(.caption).foregroundStyle(note.warns ? AnyShapeStyle(Khayt.attention) : AnyShapeStyle(.secondary))
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack {
                // Not on a voided or credited invoice: what was paid there is
                // owed back now (Turki, Dec 4), and clearing it would erase
                // that debt; the shared rule refuses it too (#2981 read).
                if (job?.paidAmount ?? 0) > 0, job?.voided != true, job?.credited != true {
                    Button(shop.words.callIt("mac.clear_payment") + "\u{2026}", role: .destructive) {
                        clearing = job
                    }
                }
                Spacer()
                SaveProblem(text: shop.moveProblem)
                Button(shop.words.callIt("common.cancel")) { shop.clearQuestion() }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("common.save"), action: commit)
                    .keyboardShortcut(.defaultAction)
                    // Not before the bill is known: until then `price` is the
                    // job's bare price, which on a shop adding tax on top is
                    // short by the tax, and the cap in `commit` would record
                    // a payment short by exactly that (Oct 2026 review).
                    .disabled((!asked && shop.engine != nil) || over)
            }
        }
        .padding(18)
        .frame(width: Self.width)
        .task(id: subject.id) { due = await shop.cashDue(subject.id); asked = true }
        .askFirst($clearing,
                  title: { shop.words.callIt("mac.clear_payment_q",
                                             ["amount": .string(Money.text($0.paidAmount, currency, digits: digits)),
                                              "name": .string($0.project)]) },
                  message: { _ in shop.words.callIt("mac.clear_payment_note") + " "
                                  + shop.words.callIt("mac.undo_after") },
                  confirm: shop.words.callIt("mac.clear_payment"),
                  cancel: shop.words.callIt("common.cancel")) { chosen in
            shop.clearQuestion()
            Task { await shop.clearPayment(chosen.id) }
        }
        .onAppear {
            guard !started else { return }
            started = true
            // Opens on what is already recorded, not on zero: the common edit is
            // "they paid the rest", and a field that starts empty makes that a
            // retype rather than a correction.
            amount = job?.paidAmount ?? 0
            if let m = job?.paymentMethod, Shop.paymentMethods.contains(m) { method = m }
            focused = true
        }
    }

    /// What "Paid in full" puts in the box: the figure the Owed line below
    /// measures against — the bill (price + tax on an exclusive shop) less
    /// what a credit note or gift card has already taken off it, by
    /// `KhaytOrderPayment.cashDue`. So pressing it always reads "Owed 0",
    /// and a job a gift card half paid is not recorded as paid twice over.
    ///
    /// The box is the TOTAL paid, not this payment, so this is the whole
    /// figure and not what is left after earlier payments.
    ///
    /// NIL — the button is off — in two cases (alpha.74 review):
    ///   - before the engine has answered. The fallback is the job's `price`,
    ///     which on a tax-exclusive shop is the NET figure, so pressing early
    ///     recorded a payment short by the tax;
    ///   - when what is `recorded` already covers the cash due. A 100 job paid
    ///     100 and then given a 30 credit note has a cash due of 70, and the
    ///     button wrote 70 over the 100 the customer actually handed over.
    ///
    /// At the CURRENCY's own digits, and never above the cap a typed payment is
    /// refused above (`manualCap`, #3098 review): `cash` comes rounded to
    /// cents, so a dinar job owing 10.125 offered 10.13, over its own cap, and
    /// Save was off after pressing the button.
    /// The box's places: the currency's own, and as many more as it takes to
    /// hold the cap exactly (#3147 review). A yen job owing 211.6 showed 212 and
    /// a SAR job owing 149.935 showed 149.94, and Return re-read the box as that,
    /// above the cap, so Save was refused.
    static func fieldPlaces(cap: Double?, currency: String) -> Int {
        let minor = CurrencyDigits.minor(currency)
        guard let cap, cap.isFinite else { return minor }
        return max(minor, CurrencyDigits.exactPlaces(cap, minor: minor))
    }

    /// A cap named exactly, as the box holds it.
    static func exactly(_ n: Double, _ currency: String) -> String {
        Money.text(n, currency, digits: CurrencyDigits.exactPlaces(n, minor: CurrencyDigits.minor(currency)))
    }

    static func paidInFull(due: KhaytEngine.CashDue?, recorded: Double, currency: String = "SAR") -> Double? {
        guard let figure = due?.cash, figure.isFinite else { return nil }
        var full = CurrencyDigits.round(max(0, figure), currency)
        if let cap = due?.cap, cap.isFinite { full = min(full, cap) }
        let half = 0.5 / pow(10.0, Double(CurrencyDigits.minor(currency)))
        guard !(recorded >= full - half) else { return nil }
        return full
    }

    /// The caption under the figure: over the bill wins, then "this is the
    /// total" on a job that already has money recorded.
    static func note(recorded: Double, typed: Double, bill: Double) -> (key: String, amount: Double, warns: Bool)? {
        if bill > 0, typed > bill + 0.005 { return ("mac.pay_over_bill", bill, true) }
        if recorded > 0.005 { return ("mac.pay_total_note", recorded, false) }
        return nil
    }

    private func commit() {
        let id = subject.id
        // Over what is owed now: nothing is saved (Return included); the
        // sheet says why and Save is off (#3055). Never cut in silence.
        guard !over else { return }
        // With the cap known, what was typed is what is saved: the rule
        // refuses above it, and a figure at or under it is the shop's. It was
        // cut to `cashDue` here, which also cut a job paid 1,150 and credited
        // 100 down to 1,050 on a re-save the rule allows (overpaid story 18).
        // Without an engine (no cap) the old ceiling stays: the CASH the
        // order can take, the bill less credit notes, gift cards and carries.
        let paid = cap != nil ? max(0, amount) : min(max(0, amount), cashDue)
        let when = paidAt
        let how = method
        // The sheet closes when the payment is IN the book. It used to close
        // first, so a refusal (another computer holds the book, the staff
        // lock) lost what was typed and said so only behind it.
        //
        // It closes when the payment is WRITTEN, whatever happened to the
        // email or the webhook after it: a failed send left the sheet open
        // with an error over a payment that was already in the book. And one
        // press is one payment's worth of sending.
        guard !saving else { return }
        saving = true
        shop.moveProblem = nil
        Task {
            let wrote = await shop.recordPayment(id, amount: paid, method: how, paidAt: when)
            saving = false
            if wrote { shop.clearQuestion() }
        }
    }
}
