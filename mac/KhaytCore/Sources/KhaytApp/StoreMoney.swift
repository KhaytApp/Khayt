import AppKit
import SwiftUI
import KhaytCore

/// May Khayt ask this customer for money? `StorePaymentAnswer`, asked by everything on this Mac that would:
/// a paper, a payment link, a reminder, a follow-up, the customer's page. An order a store calls paid without
/// saying how much carries `storePaidUnknown` until the shop records the payment or says it wasn't paid, and
/// a price typed on the job changes nothing about that.
extension Shop {

    func storeAnswer(_ id: Order.ID, _ act: StorePaymentAnswer.Act) -> StorePaymentAnswer {
        .of(orderRow(id) ?? .null, act: act)
    }

    /// Nobody is there to answer, so only a plain yes goes on.
    func storeAllows(_ id: Order.ID, _ act: StorePaymentAnswer.Act) -> Bool {
        storeAnswer(id, act).answer == .allow
    }

    /// Why this may not go out, or nil to go on. Where the store says the order was part paid, refunded or
    /// cancelled the person here is asked, naming `amount` (all that is owed when nil); an empty sentence
    /// means they said no, and there is nothing more to tell them.
    func storeRefuses(_ id: Order.ID, _ act: StorePaymentAnswer.Act, amount: String? = nil) async -> String? {
        let said = storeAnswer(id, act)
        switch said.answer {
        case .allow: return nil
        case .refuse: return words.callIt(said.key)
        case .ask:
            // Agreed to a moment ago, by the step that led here.
            if let agreed = storeAgreed, agreed == id { storeAgreed = nil; return nil }
            let owed = amount ?? orders.first { $0.id == id }.map { Money.text($0.owedInOwnCurrency, $0.currency) } ?? ""
            let question = words.callIt(said.key, ["amount": .string(owed)])
            return await askStore(question) ? nil : ""
        }
    }

    /// What the store said of the order, in a few words.
    func storeSays(_ id: Order.ID) -> String {
        let said = storeAnswer(id, .auto)
        return said.key.isEmpty ? "" : words.callIt(said.key)
    }

    /// One milestone's amount, or nil for all that is owed.
    func storeAmount(of part: Milestone?, on id: Order.ID) -> String? {
        guard let part, let job = orders.first(where: { $0.id == id }) else { return nil }
        return Money.text(part.amount, job.currency)
    }

    private func askStore(_ question: String) async -> Bool {
        #if DEBUG
        if let storeQuestionForTests { return storeQuestionForTests(question) }
        #endif
        let alert = NSAlert()
        alert.messageText = question
        // Cancel answers Return: asking is the choice to make on purpose.
        alert.addButton(withTitle: words.callIt("common.cancel"))
        alert.addButton(withTitle: words.callIt("store.ask_go"))
        return alert.runModal() == .alertSecondButtonReturn
    }

    /// "It wasn't paid": the shop's answer to the store's mark. The job is an ordinary unpaid one from here.
    func storeOrderNotPaid(_ id: Order.ID) async {
        await writeToOneOrder(id, named: words.callIt("store.paid_not"), as: .person("invoicing", "edit")) { order, _, _ in
            guard case .object(let o) = order, StorePaymentAnswer.paidWaits(o) else { return OneOrderEdit(order: order) }
            return OneOrderEdit(order: .object(StorePaymentAnswer.notPaid(o)), republish: true)
        }
    }

    /// "I've checked it": this store order isn't listed again. Its price, bill and page stay as they are.
    func storeTotalChecked(_ id: Order.ID, now: Date = Date()) async {
        await writeToOneOrder(id, named: words.callIt("bnpl.checked"), as: .person("invoicing", "edit")) { order, _, _ in
            guard case .object(let o) = order else { return OneOrderEdit(order: order) }
            return OneOrderEdit(order: .object(StoreBilledOver.checked(o, nowIso: StoreWriter.iso(now))))
        }
    }
}

/// On the job, while the store's word is unanswered: what it said, why nothing is asked for, and the way out.
struct StorePaidBlock: View {
    let shop: Shop
    let jobId: Order.ID
    @State private var asking = false

    var body: some View {
        if case .object(let row)? = shop.orderRow(jobId), StorePaymentAnswer.paidWaits(row) {
            let reserved = row["storePaidReserved"] == .bool(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(shop.words.callIt(reserved ? "pay.store_reserved" : "pay.store_unknown"))
                    .font(TypeScale.body(weight: .semibold)).foregroundStyle(Khayt.attention)
                Text(shop.words.callIt(reserved ? "store.reserved_hint" : "store.paid_hint"))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if shop.canMoveJobs {
                    Button(shop.words.callIt("store.paid_not")) { asking = true }
                        .buttonStyle(.link).font(TypeScale.body())
                }
            }
            .confirmationDialog(shop.words.callIt("store.paid_not_q"), isPresented: $asking) {
                Button(shop.words.callIt("store.paid_not")) { Task { await shop.storeOrderNotPaid(jobId) } }
                Button(shop.words.callIt("common.cancel"), role: .cancel) {}
            } message: {
                Text(shop.words.callIt("store.paid_not_body"))
            }
        }
    }
}

/// On a Salla or Zid order that may be billed with the tax twice: both figures, what to do, and the way to
/// say it's right.
struct StoreOverBlock: View {
    let shop: Shop
    let job: Order

    var body: some View {
        if let over = shop.storeOver[job.id] {
            let params = shop.storeOverParams(job, over)
            VStack(alignment: .leading, spacing: 4) {
                Text(shop.words.callIt("store.over_line", params))
                    .font(TypeScale.body(weight: .semibold)).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
                Text(shop.words.callIt(over.invoiced ? "store.over_invoiced" : "store.over_check", params))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if shop.canMoveJobs {
                    Button(shop.words.callIt("bnpl.checked")) { Task { await shop.storeTotalChecked(job.id) } }
                        .buttonStyle(.link).font(TypeScale.body())
                }
            }
        }
    }
}
