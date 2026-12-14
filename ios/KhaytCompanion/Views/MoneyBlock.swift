import SwiftUI

/// C1 (Figma 454:3, approved Dec 14): ONE money block. Total (incl. VAT), the
/// VAT inside it, Paid, then Owed as the large figure: amber when it is past
/// its payment date, green at zero. The job page draws it, and the Record
/// payment sheet draws the same block with "Owed after this" moving as the
/// shop types. Words are the desktop's; no money is worked out here.
enum MoneyBlock {
    /// Owed's colour: green once nothing is owed, amber past the payment
    /// date (late red is kept for refusals), else ink.
    static func owedTone(owed: Double, overdue: Bool) -> Color {
        if owed <= 0.005 { return KhaytDesign.done }
        return overdue ? KhaytDesign.attention : KhaytDesign.ink
    }

    /// The line under Owed: "Paid in full" at zero, "Overdue by 9d" past
    /// its payment date (a plan's own dates: "Overdue"), else nothing.
    static func owedNote(owed: Double, overdue: Bool, days: Int?) -> String? {
        if owed <= 0.005 { return L10n.tr("pay.paid_in_full") }
        guard overdue else { return nil }
        if let days { return L10n.format("job.money.days_overdue", days.formatted(.number.locale(L10n.locale))) }
        return L10n.tr("orders.overdue")
    }

    /// The Total row's label: "Total (incl.)" when a tax line follows.
    static func totalLabel(hasVat: Bool) -> String {
        L10n.tr(hasVat ? "job.money.total_incl" : "job.money.price")
    }
}

/// One row of the block: a label, its figure on the trailing edge. `indent`
/// is the VAT line inside the Total; `tone` colours the figure.
struct MoneyBlockRow: View {
    let label: String
    let value: String
    var tone: Color = KhaytDesign.ink
    var indent = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label)
                .font(.khayt(indent ? .footnote : .body))
                .foregroundStyle(indent ? KhaytDesign.note : KhaytDesign.ink)
                .padding(.leading, indent ? 12 : 0)
            Spacer(minLength: 12)
            Text(value)
                .font((indent ? Font.khayt(.footnote) : Font.khayt(15, .medium, relativeTo: .body)).monospacedDigit())
                .foregroundStyle(indent ? KhaytDesign.note : tone)
                .multilineTextAlignment(.trailing)
        }
        .frame(minHeight: indent ? 24 : 32)
        .accessibilityElement(children: .combine)
    }
}

/// The large figure: "Owed" (or "Owed after this"), its note beneath, and
/// the amount in the figure style (Archivo 22) on the trailing edge.
struct MoneyBlockHero: View {
    let label: String
    var note: String? = nil
    let value: String
    let tone: Color

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(label)
                    .font(.khayt(.headline))
                    .foregroundStyle(KhaytDesign.ink)
                if let note {
                    Text(note)
                        .font(.khayt(.footnote))
                        .foregroundStyle(tone == KhaytDesign.ink ? KhaytDesign.note : tone)
                }
            }
            Spacer(minLength: 12)
            Text(value)
                .font(Font.khayt(.figure).monospacedDigit())
                .foregroundStyle(tone)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
        }
        .padding(.top, 10)
        .overlay(alignment: .top) { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
        .accessibilityElement(children: .combine)
    }
}
