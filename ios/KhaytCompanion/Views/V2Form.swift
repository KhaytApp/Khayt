import SwiftUI

/// The pieces `design/ios-v2/` builds its forms from — New order is the one it
/// draws, and the sheets it has not drawn yet (waste, expense, quote) are made
/// of the same parts so they read as one app:
///
/// - `V2FieldCard`: one card of fields, hairlines between them;
/// - `V2Field`: a small uppercase label above a large value;
/// - `V2Chips`: a choice among a few words, wrapping onto a second line;
/// - `V2PrimaryButton`: the one brand-blue button a screen ends on;
/// - `V2Note`: the line under a form that says what will happen.
struct V2FieldCard<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 0) { content }.card()
    }
}

struct V2Field<Input: View>: View {
    let label: String
    var last = false
    @ViewBuilder let input: Input

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(label.uppercased())
                .font(.khayt(10, .bold, relativeTo: .caption2))
                .khaytTracking(1)
                .foregroundStyle(KhaytDesign.note)
            input
                .font(.khayt(16, .medium, relativeTo: .body))
                .foregroundStyle(KhaytDesign.ink)
                .frame(minHeight: 32)
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .bottom) {
            if !last { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
        }
    }
}

/// A choice among a handful of words. Chips rather than a picker: every option
/// is visible at once, which is the point when there are six of them and the
/// person is holding a failed print in the other hand.
struct V2Chips<Value: Hashable>: View {
    let options: [Value]
    @Binding var selection: Value
    let label: (Value) -> String

    var body: some View {
        FlowLayout(spacing: 7) {
            ForEach(options, id: \.self) { option in
                let on = option == selection
                Button { selection = option } label: {
                    Text(label(option))
                        .font(.khayt(13, .semibold, relativeTo: .subheadline))
                        .lineLimit(1)
                        .padding(.horizontal, 14)
                        .frame(minHeight: 40)
                        .foregroundStyle(on ? KhaytDesign.brand : KhaytDesign.note)
                        .background(on ? KhaytDesign.brand.opacity(0.16) : .clear, in: Capsule())
                        .overlay(Capsule().strokeBorder(on ? KhaytDesign.brand.opacity(0.5) : KhaytDesign.hairline,
                                                        lineWidth: 1))
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
    }
}

extension View {
    /// The fill of a screen's one big button. Off, it is a plain sunk field with
    /// readable words (4.5:1 or more in both looks), never the brand faded out.
    func primaryFill(off: Bool, tint: Color = KhaytDesign.brand, radius: CGFloat = KhaytDesign.radiusControl) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius)
        return foregroundStyle(off ? KhaytDesign.note : KhaytDesign.onBrand)
            .background(off ? KhaytDesign.sunk : tint, in: shape)
            .overlay(shape.strokeBorder(off ? KhaytDesign.hairline : .clear, lineWidth: 1))
    }
}

extension Text {
    /// What an empty box says, in the note's ink: the system's own grey was
    /// 2.6:1 in light and 3.1:1 in dark.
    static func hint(_ words: String) -> Text { Text(verbatim: words).foregroundStyle(KhaytDesign.note) }
}

struct V2PrimaryButton: View {
    let title: String
    var busy = false
    var disabled = false
    /// The brand, or `KhaytDesign.late` for a step that cannot be undone.
    var tint: Color = KhaytDesign.brand
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Group {
                if busy { ProgressView().tint(KhaytDesign.onBrand) } else { Text(title) }
            }
            .font(.khayt(17, .semibold, relativeTo: .headline))
            .frame(maxWidth: .infinity, minHeight: 58)
            .primaryFill(off: disabled && !busy, tint: tint)
        }
        .buttonStyle(.plain)
        .disabled(disabled || busy)
    }
}

/// Under Save while it waits for the shop's computer to finish sending its
/// copy of the job (`KhaytAPIClient.recordingMoney`).
struct CheckingTheJobNote: View {
    @EnvironmentObject private var api: KhaytAPIClient
    var body: some View {
        if api.checkingTheJob { V2Note(text: L10n.tr("pay.checking")) }
    }
}

/// The outlined companion of `V2PrimaryButton` (the payment sheet's Paid in
/// full, Figma 431:3): the brand on the card, a 1.5 pt brand edge.
struct V2SecondaryButton: View {
    let title: String
    var disabled = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.khayt(17, .semibold, relativeTo: .headline))
                .foregroundStyle(disabled ? KhaytDesign.note : KhaytDesign.brand)
                .frame(maxWidth: .infinity, minHeight: 50)
                .background(disabled ? KhaytDesign.sunk : KhaytDesign.surface, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl)
                    .strokeBorder(disabled ? KhaytDesign.hairline : KhaytDesign.brand, lineWidth: disabled ? 1 : 1.5))
        }
        .buttonStyle(.plain)
        .disabled(disabled)
    }
}

struct V2Note: View {
    let text: String
    var tone: Color = KhaytDesign.note
    /// An SF Symbol before the text, in its tone (C2: no ✓ or ⚠︎ characters).
    var symbol: String? = nil

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            if let symbol { Image(systemName: symbol).accessibilityHidden(true) }
            Text(text).fixedSize(horizontal: false, vertical: true)
        }
        .font(.khayt(12.5, relativeTo: .footnote))
        .foregroundStyle(tone)
        .padding(.horizontal, 2)
    }
}

/// Lays its children out in rows, wrapping when the next one does not fit —
/// and mirroring in Arabic, since `Layout` places in the leading direction.
struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width {
                y += rowHeight + spacing
                x = 0
                rowHeight = 0
            }
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
            widest = max(widest, x - spacing)
        }
        // The whole width offered, not the widest row's. Reported as the
        // widest row (292.83 pt), the width came back rounded to the pixel
        // grid (292.67) when the chips were placed — and a row that was
        // measured as fitting no longer did, wrapped, and drew its last chip
        // over the field below. Measured on the expense sheet's categories.
        return CGSize(width: width.isFinite ? width : widest, height: y + rowHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, rowHeight: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > bounds.minX, x + size.width > bounds.maxX {
                y += rowHeight + spacing
                x = bounds.minX
                rowHeight = 0
            }
            view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}
