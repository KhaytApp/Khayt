import SwiftUI

/// C2 (Figma 455:2, approved Dec 14): ONE card. A white surface (the dark
/// surface in dark mode, from the same tokens), a 1pt hairline, the card
/// radius (18), 16 padding, 10 between rows and no shadow. The screens each
/// drew their own copy, so strokes, corners and padding had drifted.
struct KhaytCard<Content: View>: View {
    /// Space between the card's rows.
    var spacing: CGFloat = KhaytCard.rowSpacing
    @ViewBuilder var content: Content

    static var padding: CGFloat { 16 }
    static var rowSpacing: CGFloat { 10 }

    var body: some View {
        VStack(alignment: .leading, spacing: spacing) { content }
            .padding(Self.padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .khaytCardChrome()
    }
}

extension View {
    /// The card's chrome alone, for a view that lays out its own inside:
    /// the surface, the hairline and the card radius, and a tap target of the
    /// same shape. `clips` cuts the content (a photo, a full-bleed row) to the
    /// corners as well.
    func khaytCardChrome(clips: Bool = false, radius: CGFloat = KhaytDesign.radiusCard) -> some View {
        modifier(KhaytCardChrome(clips: clips, radius: radius))
    }
}

private struct KhaytCardChrome: ViewModifier {
    let clips: Bool
    let radius: CGFloat

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        Group {
            if clips {
                content.background(KhaytDesign.surface).clipShape(shape)
            } else {
                content.background(KhaytDesign.surface, in: shape)
            }
        }
        .overlay(shape.strokeBorder(KhaytDesign.hairline, lineWidth: 1))
        .contentShape(shape)
    }
}
