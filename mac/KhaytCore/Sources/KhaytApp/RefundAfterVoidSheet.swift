import SwiftUI
import KhaytCore

/// "Record a refund you made" — money owed back to the customer, handed back: paid after a void,
/// or kept above a live job's bill (the price-cut card's Refund opens it with the difference,
/// as the desktop's `openRecordRefund`). The write is lib's `recordRefund`, which reads which.
///
/// The desktop's sheet (`renderer/job-page.js openRefundAfterVoid`, Figma
/// 220:151): the amount (what is owed back, to start), the day it was
/// refunded and how. It RECORDS a refund already made; it sends nothing, and
/// says so above the fields.
struct RefundAfterVoidSheet: View {
    static let width: CGFloat = 380

    let shop: Shop
    let subject: Shop.PendingHold

    @State private var amount: Double = 0
    @State private var method = "transfer"
    @State private var day = Date()
    @State private var started = false
    /// A save is on its way to the book; a second press waits for it.
    @State private var saving = false
    @FocusState private var focused: Bool

    private var job: Order? { shop.orders.first { $0.id == subject.id } }
    private var owed: Double { job.map(Self.owedBack) ?? 0 }
    /// What the sheet starts at and offers: money paid after a void, else the kept money a live job
    /// still holds (received above the bill, less what was refunded). The write refuses above what is
    /// truly owed back (carries included), and says so.
    static func owedBack(_ job: Order) -> Double {
        job.paidAfterVoid ?? max(0, job.overpaidIn - job.overpaidRefunded)
    }
    /// The figure to start at: the one asked for, never above what is owed back.
    static func startAt(asked: Double?, owed: Double) -> Double {
        guard let asked, asked > 0 else { return owed }
        return min(asked, owed)
    }
    private var currency: String { job.map(shop.jobMoneyCode) ?? shop.currency }
    /// Paid through a pay-later link in another currency: what to send back, at that payment's rate.
    private var paidIn: String? {
        guard let job, let back = BnplReview.refundHint(job.payLater, amount: Self.typed(amount, currency: currency)) else { return nil }
        return shop.words.callIt("bnpl.refund_in", ["amount": .string(Shop.bnplPaidText(back.amount, back.currency))])
    }
    /// The currency's own places (#3333 review LOW 2): a dinar refund of 12.345 is shown and typed as
    /// 12.345, never 12.35 (refused) or 12.34 (0.005 left owed back); a yen refund takes no fraction.
    private var digits: Int { CurrencyDigits.minor(currency) }
    /// What Save sends: the box at the currency's places.
    static func typed(_ amount: Double, currency: String) -> Double { CurrencyDigits.round(amount, currency) }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(shop.words.callIt("pav.refund_title")).font(TypeScale.title())
            Text(subject.project).font(TypeScale.body()).foregroundStyle(.secondary).lineLimit(1)
            Text(shop.words.callIt("pav.refund_note"))
                .font(TypeScale.body()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 10) {
                GridRow {
                    Text(shop.words.callIt("pav.refund_amount")).foregroundStyle(.secondary)
                    HStack(spacing: 4) {
                        TextField("", value: $amount, format: .number.locale(Money.digits).precision(.fractionLength(0...digits)))
                            .textFieldStyle(.roundedBorder)
                            .monospacedDigit()
                            .focused($focused)
                            .onSubmit(commit)
                        Text(Money.mark(currency)).foregroundStyle(.secondary)
                    }
                }
                if let paidIn {
                    GridRow {
                        Text(paidIn).font(TypeScale.caption()).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .gridCellColumns(2)
                    }
                }
                GridRow {
                    Text(shop.words.callIt("pav.refund_date")).foregroundStyle(.secondary)
                    // A refund is recorded once it is made: no day to come.
                    DatePicker("", selection: $day, in: ...Date(), displayedComponents: .date)
                        .labelsHidden()
                }
                GridRow {
                    Text(shop.words.callIt("pav.refund_method")).foregroundStyle(.secondary)
                    Picker("", selection: $method) {
                        ForEach(Shop.refundMethods, id: \.self) { m in
                            Text(shop.words.callIt("pay.method." + m)).tag(m)
                        }
                    }
                    .labelsHidden()
                }
            }

            HStack {
                Spacer()
                SaveProblem(text: shop.moveProblem)
                Button(shop.words.callIt("common.cancel")) { shop.clearQuestion() }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("pav.refund_save"), action: commit)
                    .keyboardShortcut(.defaultAction)
                    .disabled(saving || job == nil || !(Self.typed(amount, currency: currency) > 0))
            }
        }
        .padding(18)
        .frame(width: Self.width)
        .onAppear {
            guard !started else { return }
            started = true
            amount = Self.startAt(asked: subject.refundAmount, owed: owed)
            focused = true
        }
    }

    private func commit() {
        let typed = Self.typed(amount, currency: currency)
        guard !saving, typed > 0 else { return }
        let id = subject.id, how = method, when = day
        saving = true
        shop.moveProblem = nil
        Task {
            // Closes when the refund is IN the book; a refusal (more than is
            // owed back) keeps the sheet and what was typed, and says why.
            let wrote = await shop.recordRefundAfterVoid(id, amount: typed, method: how, on: when)
            saving = false
            if wrote { shop.clearQuestion() }
        }
    }
}
