import SwiftUI
import KhaytCore

/// "Carry the money to a job" — money paid after a void, moved onto a job
/// the shop PICKS (#2981, the desktop's `openCarryPicker`).
///
/// Offered: open jobs in the same currency that carry nothing yet, this
/// customer's first (`Shop.carryTargets`). The amount starts at what is owed
/// back. One fact is written, on the picked job; the voided one is untouched.
struct CarryAfterVoidSheet: View {
    static let width: CGFloat = 420

    let shop: Shop
    let subject: Shop.PendingHold

    @State private var target: Order.ID?
    @State private var amount: Double = 0
    @State private var started = false
    @State private var saving = false

    private var job: Order? { shop.orders.first { $0.id == subject.id } }
    private var owed: Double { job?.paidAfterVoid ?? 0 }
    private var currency: String { job.map { $0.currency.isEmpty ? shop.currency : $0.currency } ?? shop.currency }
    private var targets: [Order] { shop.carryTargets(for: subject.id) }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(shop.words.callIt("pav.carry_title")).font(TypeScale.title())
            Text(subject.project).font(TypeScale.body()).foregroundStyle(.secondary).lineLimit(1)
            Text(shop.words.callIt("pav.carry_note", ["amount": .string(Money.text(owed, currency))]))
                .font(TypeScale.body()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            if targets.isEmpty {
                // Nothing to carry it onto yet: make the new invoice first.
                Text(shop.words.callIt("pav.carry_none"))
                    .font(TypeScale.body()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 10) {
                    GridRow {
                        Text(shop.words.callIt("pav.carry_to")).foregroundStyle(.secondary)
                        Picker("", selection: $target) {
                            ForEach(targets) { t in
                                Text([t.reference, shop.shownTitle(of: t), Money.text(t.price, currency)]
                                    .filter { !$0.isEmpty }.joined(separator: " · "))
                                    .tag(Optional(t.id))
                            }
                        }
                        .labelsHidden()
                    }
                    GridRow {
                        Text(shop.words.callIt("pav.refund_amount")).foregroundStyle(.secondary)
                        HStack(spacing: 4) {
                            TextField("", value: $amount,
                                      format: .number.locale(Money.digits).precision(.fractionLength(0...2)))
                                .textFieldStyle(.roundedBorder)
                                .monospacedDigit()
                                .onSubmit(commit)
                            Text(Money.mark(currency)).foregroundStyle(.secondary)
                        }
                    }
                }
            }

            HStack {
                Spacer()
                SaveProblem(text: shop.moveProblem)
                Button(shop.words.callIt("common.cancel")) { shop.clearQuestion() }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("pav.carry_btn"), action: commit)
                    .keyboardShortcut(.defaultAction)
                    .disabled(saving || target == nil || !(amount > 0))
            }
        }
        .padding(18)
        .frame(width: Self.width)
        .onAppear {
            guard !started else { return }
            started = true
            amount = owed
            target = targets.first?.id
        }
    }

    private func commit() {
        guard !saving, let to = target, amount > 0 else { return }
        let from = subject.id, typed = amount
        saving = true
        shop.moveProblem = nil
        Task {
            // Closes once the carry is IN the book; a refusal (another
            // currency, more than is owed back) keeps the sheet and says why.
            let wrote = await shop.carryAfterVoid(from: from, to: to, amount: typed)
            saving = false
            if wrote { shop.clearQuestion() }
        }
    }
}
