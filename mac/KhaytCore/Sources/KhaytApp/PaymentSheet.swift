import SwiftUI
import KhaytCore

/// What was paid, how, and when.
///
/// Three fields, because that is what Khayt asks for and what a shop actually
/// knows. The amount is THIS payment (Dec 13); "Correct the total paid" opens
/// the running total instead. The total is capped at the price — an overpayment is a credit note,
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

    /// The TOTAL paid, typed: the box in correction mode only ("Correct the total paid").
    @State private var amount: Double = 0
    /// THIS PAYMENT, today's money (Turki, Dec 13, all apps): the box the sheet opens on, EMPTY. The
    /// total it saves is the opening plus this, so a customer who paid 300 and pays 200 is 500 paid.
    @State private var entry: Double?
    /// "Correct the total paid" pressed: the box is the old running total, so a mistaken total can still
    /// be lowered. Its link back records a new payment again.
    @State private var correcting = false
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
    /// "Yes, lower paid by …" pressed for the figure in the box (B4); a new figure is asked again.
    @State private var lowerConfirmed = false
    /// ONE key for this sheet (the desktop's `sheetKey`): saved twice, the excess is kept once (lib
    /// dedupes on it); each figure is its own (`key:figure`).
    @State private var sheetKey = "manual:" + UUID().uuidString
    /// What the sheet OPENED at, captured once (the desktop's `const opening`): a sync that lands while
    /// the sheet is open must not turn an untouched Save into a change (#3200 review 1).
    @State private var openedAt: Double?
    /// The job's money changed on another device while the sheet was open: the box was re-opened.
    @State private var changedElsewhere = false
    /// PAID ABOVE THE BILL after a price cut (item 80 B, the desktop's card): the difference the engine read
    /// when the sheet opened (`due.aboveBill`), what the card shows and what Keep answers. Opening writes
    /// nothing; only Keep writes, with this figure, and a moved one is refused and read again.
    @State private var shownCut: Double?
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
    private var over: Bool { if case .over = preflight { return true }; return false }

    /// Money kept as owed back and still held (received above the bill, less what was refunded of it):
    /// the box counts it, so a plain re-save keeps it and only lowering takes it back (#3097).
    private var held: Double { max(0, (job?.overpaidIn ?? 0) - (job?.overpaidRefunded ?? 0)) }
    /// What the sheet OPENED at (paid + kept still held): lib reads the save by its change from this
    /// (recordPayment `opening`, the delta rule, money fuzz r1), so an untouched save changes nothing.
    /// On lib's grid, NOT rounded to the currency's digits (Fable on #3289): a yen job paid 211.6 plus 50 is
    /// 261.6 sent, never 212 + 50; lib rounds the opening itself when it reads the change.
    private var liveOpening: Double { Self.gridOpening(paid: job?.paidAmount ?? 0, held: held, digits: digits) }
    /// The opening the sheet passes: the one it OPENED at, never re-read from the job at Save.
    private var opening: Double { openedAt ?? liveOpening }

    /// What the job is still owed now, lib's `manualCap(order).owedNow`: the cap less what is paid. What
    /// "Paid in full" fills, and the most this payment is saved without asking. Nil until the cap is known.
    private var owedNow: Double? { Self.owedNow(cap: cap, paid: job?.paidAmount ?? 0, digits: digits) }
    /// The TOTAL the sheet saves and asks about: the box in correction mode, else the opening plus this
    /// payment. Every rule below (preflight, Save, the key) reads this, as it read the box before.
    private var total: Double {
        Self.typedTotal(correcting: correcting, amount: amount, opening: opening, entry: entry, digits: digits)
    }
    /// What Save sends: the correction box as typed, or what the sheet opened at plus this payment (an
    /// empty box adds nothing).
    static func typedTotal(correcting: Bool, amount: Double, opening: Double, entry: Double?, digits: Int) -> Double {
        correcting ? amount : total(opening: opening, entry: entry ?? 0, digits: digits)
    }

    /// The grid this payment is added on: thousandths, or a three-digit currency's ten-thousandths, the
    /// grid lib holds `owedNow` on (`manualCap`), so a yen job owing 211.6 is paid in full exactly.
    static func grid(_ digits: Int) -> Double { pow(10.0, Double(max(3, digits + 1))) }
    /// The total a save sends: the opening plus this payment, added in whole grid units, never as two
    /// floats (300 + 200.1 is 500.1, not 500.09999…), so the rule's delta is exactly this payment.
    static func total(opening: Double, entry: Double, digits: Int) -> Double {
        let g = grid(digits)
        return ((opening * g).rounded() + (entry * g).rounded()) / g
    }
    /// What the sheet opens at, paid plus kept money still held, on the grid (never to the currency's unit).
    static func gridOpening(paid: Double, held: Double, digits: Int) -> Double {
        let g = grid(digits)
        return ((paid + held) * g).rounded() / g
    }
    /// `manualCap(order).owedNow`: the cap less what is paid, on lib's grid, never below 0.
    static func owedNow(cap: Double?, paid: Double, digits: Int) -> Double? {
        guard let cap, cap.isFinite else { return nil }
        let g = grid(digits)
        return max(0, ((cap - paid) * g).rounded() / g)
    }
    /// This payment is money: above 0 once rounded to the currency's digits (0.004 SAR and ¥0.4 are not).
    static func counts(_ entry: Double?, digits: Int) -> Bool {
        guard let entry, entry.isFinite else { return false }
        return (entry * pow(10.0, Double(digits))).rounded() > 0
    }
    /// What the line under the box says: owed after this payment, or above the bill by how much.
    static func after(owedNow: Double, entry: Double, digits: Int) -> (owed: Double, above: Double) {
        let g = grid(digits)
        let left = ((owedNow * g).rounded() - (entry * g).rounded()) / g
        return left >= 0 ? (left, 0) : (0, -left)
    }

    /// The figure a save sends (#3200 review 2). With the cap known: the box, read by its change from the
    /// opening. Without it (no engine answer): no opening is sent and lib reads the figure alone, so the
    /// kept money in the box is left out (it is not paid) and the old ceiling applies.
    static func saveFigure(typed: Double, held: Double, hasCap: Bool, cashDue: Double) -> Double {
        hasCap ? max(0, typed) : min(max(0, typed - held), cashDue)
    }
    /// What the sheet says before Save (Figma page 38: B, B3, B4, B5), by the same delta as the save.
    /// Nothing until the cap is known.
    private var preflight: PaymentSheetPreflight.State {
        guard let cap, let job else { return .none }
        return PaymentSheetPreflight.state(typed: total, opening: opening, paidBefore: job.paidAmount, cap: cap,
                                           keptBack: held, keptMine: job.overpaidMine, digits: digits,
                                           live: !job.voided && !job.credited,
                                           planFloor: PaymentSheetPreflight.planFloor(
                                               base: job.instalmentBase, rowCount: job.instalments.count,
                                               recordedRows: job.instalments.filter { $0.paid && $0.recorded && !$0.covered }.map(\.held),
                                               digits: digits))
    }
    private var blocked: Bool {
        Self.saveWaits(cutAsked: cutAsked, correcting: correcting, entry: entry, digits: digits,
                       preflight: preflight, lowerConfirmed: lowerConfirmed)
    }
    /// Save waits: the price-cut card is asking, no payment (this payment counts only above 0 at the
    /// currency's digits; the correction box always counts), over, below the kept money, a plan's recorded
    /// rows, or a take-back from paid not yet confirmed.
    static func saveWaits(cutAsked: Bool, correcting: Bool, entry: Double?, digits: Int,
                          preflight: PaymentSheetPreflight.State, lowerConfirmed: Bool) -> Bool {
        if cutAsked { return true }
        if !correcting && !counts(entry, digits: digits) { return true }
        switch preflight {
        case .over, .belowKept, .planRecorded: return true
        case .lowersPaid: return !lowerConfirmed
        case .none: return false
        }
    }

    /// The price-cut card shows: a difference was read and nothing new is being paid or taken back
    /// (an empty this-payment box, or the correction box at what is held or above).
    private var cutAsked: Bool {
        guard shownCut != nil, job.map({ !$0.voided && !$0.credited }) == true else { return false }
        return correcting ? total >= opening - 0.5 / pow(10.0, Double(digits)) : !Self.counts(entry, digits: digits)
    }
    /// What the sheet shows about the job's money, read from the book: what is due, and the price cut to
    /// ask about. Read when the sheet opens, when a save is refused, and when another device changes what
    /// the job holds, so the card and the figures never describe the job as it was when the sheet opened.
    static func readDue(_ shop: Shop, _ id: Order.ID, digits: Int) async -> (due: KhaytEngine.CashDue?, cut: Double?) {
        let due = await shop.cashDue(id)
        return (due, cutToAsk(due?.aboveBill, digits: digits))
    }

    /// The difference worth asking about: above half a unit at the currency's digits.
    static func cutToAsk(_ aboveBill: Double?, digits: Int) -> Double? {
        guard let aboveBill, aboveBill.isFinite, aboveBill >= 0.5 / pow(10.0, Double(digits)) else { return nil }
        return aboveBill
    }

    /// The desktop's `showOver` test: above the cap by more than half a fil.
    static func isOver(typed: Double, cap: Double?, voided: Bool) -> Bool {
        guard let cap, !voided else { return false }
        return typed > cap + 0.0005
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(shop.words.callIt("pay.modal_title")).font(TypeScale.title())
            Text(subject.project).font(TypeScale.body()).foregroundStyle(.secondary).lineLimit(1)
            // The job page's money block as the header, without its button:
            // this sheet IS the action (UI review C1).
            if let job { MoneyBlock(shop: shop, job: job, showsAction: false) }

            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 10) {
                GridRow {
                    Text(shop.words.callIt("common.total")).foregroundStyle(.secondary)
                    Text(Money.text(price, currency, digits: digits)).monospacedDigit()
                }
                if !correcting {
                GridRow {
                    Text(shop.words.callIt("pay.this_payment")).foregroundStyle(.secondary)
                    // THIS PAYMENT, empty (Turki, Dec 13): the box was the running total, and a customer
                    // who had paid 300 and paid 200 more was saved as 200 paid (UI review, PaymentSheet 120-150).
                    HStack(spacing: 4) {
                        TextField("", value: $entry, format: .number.locale(Money.digits)
                            .precision(.fractionLength(0...Self.fieldPlaces(cap: owedNow, currency: currency))))
                            .textFieldStyle(.roundedBorder)
                            .monospacedDigit()
                            .focused($focused)
                            .onSubmit(commit)
                        Text(Money.mark(currency)).foregroundStyle(.secondary)
                        // All that is owed now (`manualCap.owedNow`), as THIS payment: the save accepts it
                        // without asking, and the line below reads "Owed after this: 0".
                        let rest = owedNow
                        Button(shop.words.callIt("pay.paid_in_full")) {
                            if let rest { entry = rest }
                        }
                        .controlSize(.small)
                        .fixedSize()
                        .disabled(job == nil || rest == nil || !Self.counts(rest, digits: digits)
                                  || abs((entry ?? -1) - (rest ?? 0)) < 0.00005)
                    }
                }
                } else {
                GridRow {
                    Text(shop.words.callIt("pay.total_paid_so_far")).foregroundStyle(.secondary)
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
                        Button(shop.words.callIt("pay.paid_in_full")) {
                            if let full { amount = full + held }
                        }
                        .controlSize(.small)
                        .fixedSize()
                        .disabled(job == nil || full == nil || abs(amount - (full ?? amount)) < 0.005)
                    }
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
            // The way to the old box, so a mistaken total can still be lowered, and back. Each opens as it
            // always does: the total at what is held, this payment empty.
            Button(shop.words.callIt(correcting ? "pay.back_to_this_payment" : "pay.correct_total")) {
                correcting.toggle()
                // What is paid so far (plus kept money), never the bill: under "Total paid so far" a prefilled
                // bill reads as paid in full (all apps, Dec 13).
                amount = opening
                entry = nil
                lowerConfirmed = false
                focused = true
            }
            .buttonStyle(.link)
            .font(TypeScale.caption())
            if changedElsewhere {
                Text(shop.words.callIt("mac.pay_job_changed"))
                    .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let job, !correcting {
                // Paid so far is the OPENING (paid + kept still held), the figure this payment is added to.
                Text(shop.words.callIt("pay.paid_so_far", ["amount": .string(Self.exactly(opening, currency))]))
                    .font(TypeScale.body()).foregroundStyle(.secondary).monospacedDigit()
                    .help(job.id)
                if let owedNow {
                    let after = Self.after(owedNow: owedNow, entry: entry ?? 0, digits: digits)
                    if after.above > 0.5 / pow(10.0, Double(digits)) {
                        // Above what is owed: the over box below names the cap and the keep (above-bill ask).
                        Text(shop.words.callIt("pay.above_bill_by", ["amount": .string(Self.exactly(after.above, currency))]))
                            .font(TypeScale.body()).foregroundStyle(Khayt.attention).monospacedDigit()
                    } else {
                        Text(shop.words.callIt("pay.owed_after", ["amount": .string(Self.exactly(after.owed, currency))]))
                            .font(TypeScale.body())
                            .foregroundStyle(after.owed > 0.5 / pow(10.0, Double(digits)) ? AnyShapeStyle(Khayt.attention) : AnyShapeStyle(.secondary))
                            .monospacedDigit()
                    }
                }
                if held > 0.0005 {
                    Text(shop.words.callIt("pay.kept_line", ["kept": .string(Money.text(held, currency, digits: digits))]))
                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                }
            } else if let job {
                Text(shop.words.callIt("flow.owed") + " " + Money.text(max(0, cashDue - amount), currency, digits: digits))
                    .font(TypeScale.body())
                    .foregroundStyle(cashDue - amount > 0.005 ? AnyShapeStyle(Khayt.attention) : AnyShapeStyle(.secondary))
                    .monospacedDigit()
                    .help(job.id)
                if held > 0.0005 {
                    Text(shop.words.callIt("pay.kept_line", ["kept": .string(Money.text(held, currency, digits: digits))]))
                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                }
            }

            // THE BOX IS THE TOTAL PAID, and said so only in a code comment. A
            // customer who had paid 300 pays the other 200; typing 200 put the
            // job back to 200 paid. And a figure over the bill was cut down to
            // it at Save with nothing said.
            // OVER WHAT IS OWED NOW (#3055, Figma p38 B): the box keeps what
            // was typed, the sheet names the figure owed and how to handle the
            // rest, and Save is off until it is within.
            if cutAsked, let excess = shownCut {
                // THE PRICE IS NOW BELOW WHAT WAS PAID (item 80 B; the desktop's card): asked, nothing
                // changes until the shop picks Keep or Refund.
                let said = Self.exactly(excess, currency)
                preflightBox {
                    Text(shop.words.callIt("pay.price_below_paid_head", ["excess": .string(said)]))
                        .font(TypeScale.body(weight: .medium))
                    Text(shop.words.callIt("pay.price_below_paid_sub", ["excess": .string(said)]))
                        .font(TypeScale.caption())
                    HStack {
                        Button(shop.words.callIt("pay.price_below_keep", ["excess": .string(said)])) {
                            answerCut(excess, .keep)
                        }
                        // Refund (its "…"): kept as owed back, then "Record a refund you made" opens with it.
                        Button(shop.words.callIt("pay.price_below_refund", ["excess": .string(said)])) {
                            answerCut(excess, .refund)
                        }
                    }
                    .disabled(saving)
                    .padding(.top, 4)
                }
            } else if case .over(let rest) = preflight, let cap {
                preflightBox {
                    Text(shop.words.callIt("pay.over_owed_head", ["cap": .string(Self.exactly(cap, currency))]))
                        .font(TypeScale.body(weight: .medium))
                    Text(shop.words.callIt("pay.over_owed_sub", ["cap": .string(Self.exactly(cap, currency))]))
                        .font(TypeScale.caption())
                    // THE SECOND WAY OUT (#3097, Figma 38 B3): record the cap and keep the rest as owed
                    // back, under this sheet's own key, through the sheet's own save.
                    Button(shop.words.callIt("pay.keep_excess", ["cap": .string(Self.exactly(cap, currency)),
                                                                  "rest": .string(Money.text(rest, currency, digits: digits))])) {
                        commit(keep: true)
                    }
                    .disabled(saving)
                    .padding(.top, 4)
                }
            } else if case .belowKept = preflight, let cap {
                // B5: below the kept money that is not this sheet's own. Money that came in online above
                // the bill is refunded or carried from the job page.
                preflightBox {
                    Text(shop.words.callIt("pay.below_kept_head", ["kept": .string(Money.text(held, currency, digits: digits))]))
                        .font(TypeScale.body(weight: .medium))
                    Text((job?.overpaidMine ?? 0) > 0.0005
                         ? shop.words.callIt("pay.below_kept_sub", ["total": .string(Money.text(cap + held, currency, digits: digits)),
                                                                     "cap": .string(Self.exactly(cap, currency))])
                         : shop.words.callIt("pay.below_kept_sub_portal", ["total": .string(Money.text(cap + held, currency, digits: digits))]))
                        .font(TypeScale.caption())
                }
            } else if case .planRecorded = preflight {
                // #3206: the take-back would leave paid below what the payment plan recorded.
                preflightBox {
                    Text(shop.words.callIt("pay.plan_recorded", [:]))
                        .font(TypeScale.body(weight: .medium))
                }
            } else if case .lowersPaid(let lowers, let stays) = preflight {
                // B4: a take-back that reaches PAID is said with its figure and confirmed before Save.
                preflightBox {
                    Text(shop.words.callIt("pay.lowers_paid", ["amount": .string(Money.text(lowers, currency, digits: digits)),
                                                                "kept": .string(Money.text(stays, currency, digits: digits))]))
                        .font(TypeScale.body(weight: .medium))
                    if !lowerConfirmed {
                        Button(shop.words.callIt("pay.lowers_paid_confirm", ["amount": .string(Money.text(lowers, currency, digits: digits))])) {
                            lowerConfirmed = true
                        }
                        .padding(.top, 4)
                    }
                }
            } else if correcting, let note = Self.note(recorded: job?.paidAmount ?? 0, typed: amount - held, bill: price) {
                Text(shop.words.callIt(note.key, ["amount": .string(Money.text(note.amount, currency, digits: digits))]))
                    .font(TypeScale.caption()).foregroundStyle(note.warns ? AnyShapeStyle(Khayt.attention) : AnyShapeStyle(.secondary))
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
                    .disabled((!asked && shop.engine != nil) || blocked)
            }
        }
        .padding(18)
        .frame(width: Self.width)
        .task(id: subject.id) {
            (due, shownCut) = await Self.readDue(shop, subject.id, digits: digits)
            asked = true
        }
        // A new figure is asked about again (the desktop resets its confirm on every input).
        .onChange(of: total) { lowerConfirmed = false }
        // Another device changed what this job holds (paid, or kept money) while the sheet was open: the box
        // re-opens at what is held NOW, the confirm is asked again, and the sheet says why (#3200 review 1).
        .onChange(of: [job?.paidAmount ?? 0, held]) {
            // Not this sheet's own save landing (the sheet closes on it), and only once it has opened.
            guard openedAt != nil, !saving else { return }
            openedAt = liveOpening
            amount = liveOpening
            lowerConfirmed = false
            changedElsewhere = true
            // What is due and the price cut, read again: they were the job's as the sheet OPENED.
            let id = subject.id
            Task { (due, shownCut) = await Self.readDue(shop, id, digits: digits) }
        }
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
            // THIS PAYMENT opens empty (Dec 13): "they paid the rest" is a figure typed, or Paid in full.
            // The correction box opens on what is HELD: paid plus money kept as owed back (the opening).
            openedAt = liveOpening
            amount = liveOpening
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
    /// The CORRECTION box's button: that box is the TOTAL paid, so this is the
    /// whole figure. The this-payment box fills `owedNow` instead.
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

    /// The box the preflight speaks in (Figma page 38): the refusal's colours, the sheet's width.
    private func preflightBox<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 4) { content() }
            .foregroundStyle(Khayt.late)
            .fixedSize(horizontal: false, vertical: true)
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Khayt.late.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
    }

    /// JS `String(n)`, so the key is the desktop's `${sheetKey}:${figure}` for the same figure.
    static func jsNumber(_ n: Double) -> String { n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(n) }

    private func commit() { commit(keep: false) }

    /// `keep`: "Record {cap} and keep {rest} as owed back" (B3). Otherwise Save, which waits while the
    /// preflight says over, below the kept money, or a take-back not yet confirmed (Return included).
    /// Answer the card with the difference it SHOWED. Both keep it as owed back (lib's
    /// resolvePaidAboveBill); Refund then opens "Record a refund you made" with exactly it, as the
    /// desktop's openRecordRefund, where the shop says when and how it paid. Cancelling that sheet leaves
    /// the money owed back, never lost. The payment is answered at what is paid, the figure the
    /// difference was read from; if the difference moved since, the rule refuses (`price_below_changed`),
    /// nothing is written, and the card reads it again.
    private func answerCut(_ excess: Double, _ choice: KhaytEngine.PriceCutAnswer.Choice) {
        guard let job, !saving else { return }
        let id = subject.id
        let paid = job.paidAmount
        let key = sheetKey + ":" + Self.jsNumber(paid)
        let when = paidAt
        let how = method
        let open = opening
        let project = job.project
        saving = true
        shop.moveProblem = nil
        Task {
            // The job's own method and payment day are kept inside the write (no new money); `how` and
            // `when` only when it has none. Refund opens the refund sheet with lib's refund.
            let wrote = await shop.answerPriceCut(id, paid: paid, excess: excess, choice: choice, method: how,
                                                  paidAt: when, opening: open, key: key, project: project)
            saving = false
            if wrote { return }
            // Refused (the figures moved, or the book is held): read the difference again.
            (due, shownCut) = await Self.readDue(shop, id, digits: digits)
        }
    }

    private func commit(keep: Bool) {
        let id = subject.id
        if keep { guard over else { return } } else { guard !blocked else { return } }
        // With the cap known, what was typed is what is saved: the rule
        // refuses above it, and a figure at or under it is the shop's. It was
        // cut to `cashDue` here, which also cut a job paid 1,150 and credited
        // 100 down to 1,050 on a re-save the rule allows (overpaid story 18).
        // Without an engine (no cap) the old ceiling stays: the CASH the
        // order can take, the bill less credit notes, gift cards and carries.
        let paid = Self.saveFigure(typed: total, held: held, hasCap: cap != nil, cashDue: cashDue)
        // With the cap known the save is read by its CHANGE from the opening (the delta rule); without an
        // engine (no cap) the old ceiling stays, and the figure rule with it.
        let open: Double? = cap != nil ? opening : nil
        let key = sheetKey + ":" + Self.jsNumber(paid)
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
            let wrote = await shop.recordPayment(id, amount: paid, method: how, paidAt: when,
                                                 opening: open, key: key, keepExcess: keep)
            saving = false
            if wrote { shop.clearQuestion() }
        }
    }
}
