import SwiftUI

/// A job's money as one headline (UI review C1, approved Dec 14 2026; Figma
/// page 51, frame 409:224).
///
/// Owed was the figure the owner opens a job for, and it was the fifth of five
/// equal rows with each value about 400 pt from its label. Now the one figure
/// that answers "where is this job's money" is the hero, with the action that
/// changes it beside it, a paid bar under it, and the tax split on one quiet
/// line ("Shop keeps" became "Before VAT").
///
/// DISPLAY ONLY. Every number is one the inspector already showed, read off
/// the same `Order` fields the shared money rules fill (`figures.due`,
/// `owedInOwnCurrency`, `settledFraction`, `paidAfterVoid`, `overpaidIn`).
/// Nothing here computes money or writes the book.
struct MoneyBlock: View {
    let shop: Shop
    let job: Order
    /// The issued tax split, when the job has one (`Invoice.cardSplit`).
    var split: Invoice.CardMoney?
    /// The payment sheet shows the block without its button: it IS the action.
    var showsAction = true

    /// Which of the frame's five states a job is in.
    enum State: Equatable {
        /// A live job with money still owed — part paid or not paid at all (A).
        case owed(owed: Double, paid: Double, billed: Double, fraction: Double)
        /// Nothing left to pay (B).
        case paidInFull(billed: Double)
        /// A quote: nothing is owed until it is a job (C). `paid` is a deposit.
        case quote(total: Double, paid: Double)
        /// More came in than the bill, and some is still to hand back (D).
        case owedBack(amount: Double, received: Double, billed: Double)
        /// Money that came in after a void or credit note, still owed back.
        case paidAfterVoid(amount: Double)
        /// Voided, credited or cancelled, with nothing owed back: the total,
        /// and no bar, because there is nothing to settle.
        case closed(billed: Double)
        /// Nobody has set the price yet: the headline says so in words, never 0 or "paid in full".
        case toSet
    }

    /// "Price to be set" where it stands alone as the headline; in rows it stays small.
    static func toSetHeadline(_ words: Words) -> String {
        let text = words.callIt("job.price_tbd")
        return text.prefix(1).uppercased() + text.dropFirst()
    }

    static func state(of job: Order) -> State {
        let billed = job.figures?.due ?? job.price
        let reversed = job.voided || job.credited
        if reversed {
            if let back = job.paidAfterVoid, back > 0.0005 { return .paidAfterVoid(amount: back) }
            return .closed(billed: billed)
        }
        if job.needsPrice, job.status != "cancelled" { return .toSet }
        if job.status == "quote" { return .quote(total: billed, paid: job.paidAmount) }
        if job.status == "cancelled" { return .closed(billed: billed) }
        if let back = job.paidAfterVoid, back > 0.0005 {
            return .owedBack(amount: back, received: job.paidAmount + job.overpaidIn, billed: billed)
        }
        if job.isSettled { return .paidInFull(billed: billed) }
        return .owed(owed: job.owedInOwnCurrency, paid: job.paidAmount, billed: billed,
                     fraction: job.settledFraction)
    }

    /// The job is in one currency and its customer is kept in another: said, so the figure is not
    /// taken for the customer's money. A job with no currency of its own is in its customer's.
    static func currencyLine(job: String, client: Client?, words: Words) -> String? {
        guard !job.isEmpty, let client, !client.currency.isEmpty, client.currency != job else { return nil }
        return words.callIt("mac.job_other_currency", ["job": .string(job), "customer": .string(client.currency)])
    }

    var body: some View {
        let state = Self.state(of: job)
        let words = shop.words
        VStack(alignment: .leading, spacing: Space.sm) {
            HStack(alignment: .center, spacing: Space.md) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(Self.headlineLabel(state, words: words))
                        .font(TypeScale.caption())
                        .foregroundStyle(.secondary)
                    Text(state == .toSet ? Self.toSetHeadline(words) : Money.text(Self.headlineFigure(state), job.currency))
                        .font(TypeScale.hero())
                        .tracking(TypeScale.tracking(.hero))
                        .monospacedDigit()
                        .foregroundStyle(Self.headlineIsAlarm(state) ? Khayt.late : Role.text)
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
                }
                Spacer(minLength: 0)
                if showsAction { action(state) }
            }
            if let bar = Self.bar(state) {
                PaidBar(fill: bar.fill, over: bar.over)
                    .frame(height: 8)
            }
            if let line = Self.detailLine(state, job: job, words: words) {
                Text(line)
                    .font(TypeScale.caption())
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let line = Self.currencyLine(job: job.currency, client: job.clientId.flatMap { id in shop.clients.first { $0.id == id } },
                                            words: words) {
                Text(line)
                    .font(TypeScale.caption())
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let card = split {
                // The tax's name in the app's language (`Shop.nameTax`); the
                // whole rule — rate and whether it is in the price — on hover.
                let tax = card.taxName ?? shop.taxName ?? words.callIt("mac.pnl_col_vat")
                let rate = (card.taxPercent ?? 0) > 0
                    ? tax + " " + Self.percentText(card.taxPercent ?? 0) : tax
                Text(words.callIt("mac.money_split", [
                    "tax": .string(tax),
                    "taxRate": .string(rate),
                    "net": .string(Money.text(card.split.subtotal, job.currency)),
                    "vat": .string(Money.text(card.split.taxTotal, job.currency)),
                ]))
                .font(TypeScale.caption())
                .foregroundStyle(.secondary)
                .help(card.taxSummary ?? shop.taxSummary ?? "")
            }
        }
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private func action(_ state: State) -> some View {
        switch state {
        case .owed:
            // A voided invoice is owed nothing and offered nothing; recording
            // is whoever may move jobs (`canMoveJobs`), as the link it replaces.
            if shop.canMoveJobs {
                Button(shop.words.callIt("pay.modal_title")) {
                    shop.pendingPayment = Shop.PendingHold(id: job.id, project: job.project)
                }
                .buttonStyle(.borderedProminent)
            }
        case .quote:
            if case .accept? = shop.nextStep(for: job.id) {
                Button(shop.words.callIt("mac.money_make_job")) { shop.takeNextStep(job.id) }
                    .buttonStyle(.bordered)
            }
        case .owedBack:
            if shop.canReverseInvoices {
                Button(shop.words.callIt("jp.pav_refund")) {
                    shop.pendingRefundAfterVoid = Shop.PendingHold(id: job.id, project: job.project)
                }
                .buttonStyle(.bordered)
            }
        case .paidInFull, .paidAfterVoid, .closed, .toSet:
            EmptyView()
        }
    }

    static func headlineLabel(_ state: State, words: Words) -> String {
        switch state {
        case .owed: words.callIt("flow.owed")
        case .paidInFull: words.callIt("mac.money_paid_full")
        case .quote: words.callIt("mac.money_quote_total")
        case .owedBack: words.callIt("jp.owed_back")
        case .paidAfterVoid: words.callIt("mac.money_paid_after_void")
        case .closed, .toSet: words.callIt("common.total")
        }
    }

    static func headlineFigure(_ state: State) -> Double {
        switch state {
        case .owed(let owed, _, _, _): owed
        case .paidInFull(let billed), .closed(let billed): billed
        case .quote(let total, _): total
        case .owedBack(let amount, _, _), .paidAfterVoid(let amount): amount
        case .toSet: 0
        }
    }

    /// Money the shop has to hand back is the one headline set in the alarm
    /// colour; what a customer owes is ordinary ink.
    static func headlineIsAlarm(_ state: State) -> Bool {
        switch state {
        case .owedBack, .paidAfterVoid: true
        default: false
        }
    }

    /// The bar: the share paid, and above the bill an overhang. None where
    /// nothing is being settled (a quote, a closed job, after a void).
    static func bar(_ state: State) -> (fill: Double, over: Double)? {
        switch state {
        case .owed(_, _, _, let fraction): (fraction, 0)
        case .paidInFull: (1, 0)
        case .owedBack(_, let received, let billed):
            billed > 0 ? (1, max(0, received - billed) / billed) : nil
        case .quote, .paidAfterVoid, .closed, .toSet: nil
        }
    }

    static func detailLine(_ state: State, job: Order, words: Words) -> String? {
        let money = { (v: Double) in Money.text(v, job.currency) }
        switch state {
        case .owed(_, let paid, let billed, _):
            return words.callIt("mac.money_paid_of", ["paid": .string(money(paid)), "total": .string(money(billed))])
        case .paidInFull:
            guard let day = JobPage.dayText(job.paidAt, words: words) else { return nil }
            if let how = job.paymentMethod, !how.isEmpty, how != "portal" {
                return words.callIt("mac.money_paid_on", ["date": .string(day),
                                                          "method": .string(words.callIt("pay.method." + how))])
            }
            return words.callIt("mac.money_paid_day", ["date": .string(day)])
        case .quote(let total, let paid):
            return paid > 0.0005
                ? words.callIt("mac.money_paid_of", ["paid": .string(money(paid)), "total": .string(money(total))])
                : words.callIt("mac.money_no_job")
        case .owedBack(_, let received, let billed):
            return words.callIt("mac.money_received_for", ["received": .string(money(received)),
                                                           "total": .string(money(billed))])
        case .paidAfterVoid, .closed, .toSet:
            return nil
        }
    }
}

/// The paid bar: brand fill for what is paid, its leading edge in the amber
/// thread (money arriving is live progress); the done colour once it is paid
/// in full, and past the bill an overhang in the late colour (frame 409:224). Leading-anchored, so Arabic fills from the right.
extension MoneyBlock {
    /// "15%", "7.5%": no decimals for a whole rate.
    static func percentText(_ rate: Double) -> String {
        Money.quantity(rate, decimals: rate == rate.rounded() ? 0 : 2) + "%"
    }
}

struct PaidBar: View {
    let fill: Double
    var over: Double = 0

    var body: some View {
        GeometryReader { geo in
            let total = 1 + min(over, 0.5)
            let width = geo.size.width / total
            let shown = width * min(1, max(0, fill))
            HStack(spacing: 0) {
                ZStack(alignment: .leading) {
                    Capsule().fill(Role.text3.opacity(0.18))
                    Capsule().fill(fill >= 1 ? Khayt.done : Khayt.brand)
                        .frame(width: shown)
                        .overlay(alignment: .trailing) {
                            if fill > 0, fill < 1 {
                                Rectangle().fill(Khayt.thread).frame(width: 3)
                            }
                        }
                }
                .frame(width: width)
                if over > 0 {
                    Capsule().fill(Khayt.late).frame(width: geo.size.width - width)
                }
            }
        }
        .accessibilityHidden(true)
    }
}
