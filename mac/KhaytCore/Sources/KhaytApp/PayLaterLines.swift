import SwiftUI
import KhaytCore

/// On the job page: pay-later payments an older version booked at the bare number, and older links
/// that asked too little (Figma 414:151, cards 1 and 3; the desktop's `bnplOld`). Only said: Khayt
/// changes no figure here.
struct PayLaterLines: View {
    let job: Order
    let shop: Shop

    var body: some View {
        ForEach(shop.bnplBookedBare(job), id: \.self) { l in
            VStack(alignment: .leading, spacing: 6) {
                warning(shop.words.callIt("bnpl.bare_line", [
                    "service": .string(Order.payLaterService(l.provider)),
                    "amount": .string(Shop.bnplPaidText(l.got, l.gotCurrency)), "booked": .string(jobMoney(l.booked))]))
                if let worth = l.worth {
                    Text(shop.words.callIt("bnpl.bare_worth", ["amount": .string(jobMoney(worth))]))
                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if shop.canReverseInvoices {
                    Button(shop.words.callIt("bnpl.checked")) {
                        Task { await shop.reviewBookedBnpl(job.id, linkId: l.id) }
                    }
                    .controlSize(.small)
                }
            }
        }
        // Gone by itself once the rest is paid.
        if job.owedInOwnCurrency > 0 {
            ForEach(BnplReview.askedShort(job.payLater), id: \.self) { l in
                let came = BnplHeld.paidIn(l)
                warning(shop.words.callIt("bnpl.asked_short", [
                    "service": .string(Order.payLaterService(JSSemantics.text(l["provider"]))),
                    "amount": .string(Shop.bnplPaidText(came.amount, came.currency)),
                    "owed": .string(jobMoney(job.owedInOwnCurrency)),
                    "project": .string(job.project.isEmpty ? job.reference : job.project)]))
            }
        }
    }

    private func jobMoney(_ amount: Double) -> String {
        let code = shop.jobMoneyCode(job)
        return Money.text(amount, code, digits: CurrencyDigits.minor(code))
    }

    private func warning(_ said: String) -> some View {
        Label(said, systemImage: "exclamationmark.triangle.fill")
            .font(TypeScale.body(weight: .semibold))
            .foregroundStyle(Khayt.late)
            .fixedSize(horizontal: false, vertical: true)
    }
}
