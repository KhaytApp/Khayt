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
/// A label (and its note) on the leading side and a figure on the trailing
/// one, side by side; the figure under the label when they do not fit (UI
/// review Dec 13, J9): at accessibility sizes always, and, with `fits`, any
/// time the side-by-side row is wider than the card (a long German label).
/// Side by side, the figure keeps its width and the label wraps: a figure is
/// never clipped.
struct SideOrStacked<Label: View, Value: View>: View {
    var alignment: VerticalAlignment = .firstTextBaseline
    /// Also stack when the row does not fit, at any size. Only for a label
    /// that is one line: a note meant to wrap would always stack it.
    var fits = false
    @ViewBuilder let label: Label
    @ViewBuilder let value: Value
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        if size.isAccessibilitySize {
            stacked
        } else if fits {
            ViewThatFits(in: .horizontal) { side; stacked }
        } else {
            side
        }
    }

    private var side: some View {
        HStack(alignment: alignment, spacing: 12) {
            label
            Spacer(minLength: 12)
            value.layoutPriority(1)
        }
    }

    private var stacked: some View {
        VStack(alignment: .leading, spacing: 4) {
            label
            value.multilineTextAlignment(.leading)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct MoneyBlockRow: View {
    let label: String
    let value: String
    var tone: Color = KhaytDesign.ink
    var indent = false

    var body: some View {
        SideOrStacked(fits: true) {
            Text(label)
                .font(.khayt(indent ? .footnote : .body))
                .foregroundStyle(indent ? KhaytDesign.note : KhaytDesign.ink)
                .padding(.leading, indent ? 12 : 0)
        } value: {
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
    @Environment(\.dynamicTypeSize) private var typeSize
    let label: String
    var note: String? = nil
    let value: String
    let tone: Color

    var body: some View {
        SideOrStacked(alignment: .center) {
            VStack(alignment: .leading, spacing: 2) {
                Text(label)
                    .font(.khayt(.headline))
                    .foregroundStyle(KhaytDesign.ink)
                if let note {
                    Text(note)
                        .font(.khayt(.footnote))
                        .foregroundStyle(tone == KhaytDesign.ink ? KhaytDesign.note : tone)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        } value: {
            Text(value)
                .font(Font.khayt(.figure).monospacedDigit())
                .foregroundStyle(tone)
                // Shrunk to one line beside its label; stacked at accessibility
                // sizes it has the card's width, and is drawn at its full size.
                .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                .minimumScaleFactor(typeSize.isAccessibilitySize ? 1 : 0.6)
        }
        .padding(.top, 10)
        .overlay(alignment: .top) { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
        .accessibilityElement(children: .combine)
    }
}
