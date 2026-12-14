import SwiftUI

/// The five type roles every Khayt app shares (UI review C2, approved Dec 14
/// 2026; Figma page 51, frame 409:310).
///
/// Each role is named for what it SAYS, not for its size, and has exactly one
/// size on the Mac. The desktop and the iPhone keep the same roles in the same
/// order at their own native body size (desktop 14, iPhone Dynamic Type); this
/// file is the Mac's column of that table.
///
///   hero     22  the one money figure or number a screen is opened for
///   title    15  card, sheet and section headings
///   body     13  sentences, list rows, controls — macOS's own body size
///   caption  11  the secondary line under a row, notes, small print
///   label    10  caps column and group heads, chips, counts
///
/// There is no size parameter. Half-point sizes (12.5, 11.5, 10.5, 9.5) and a
/// hand-set `.system(size:)` per view were how the Mac came to 196 sizes, so
/// `TypeRolesTests` refuses both outside this file.
///
/// ── THE FACE ──────────────────────────────────────────────────────────────
///
/// The system font: SF Pro, and SF Arabic for Arabic, which the system picks
/// by itself. Nothing is bundled. The brand-face substitution that used to
/// live here (a brand face that never shipped, and the second tracking column
/// written for it) is gone with the decision.
///
/// ── ARABIC ────────────────────────────────────────────────────────────────
///
/// Arabic gains a notch of line height — the script is taller, and a line box
/// set for Latin clips it. `bodyLeading` is the only place that sets line
/// spacing, because body is the role that wraps.
enum TypeRole: CaseIterable, Sendable {
    case hero, title, body, caption, label

    /// The Mac's size for the role. Nothing else in the app names a point size
    /// for text.
    var size: CGFloat {
        switch self {
        case .hero: 22
        case .title: 15
        case .body: 13
        case .caption: 11
        case .label: 10
        }
    }

    /// The weight a role is set at when the caller does not say.
    var weight: Font.Weight {
        switch self {
        case .hero: .bold
        case .title: .semibold
        case .body, .caption: .regular
        // SF reads lighter than its nominal weight at 10 pt in capitals.
        case .label: .heavy
        }
    }
}

enum TypeScale {

    static func font(_ role: TypeRole, weight: Font.Weight? = nil) -> Font {
        .system(size: role.size, weight: weight ?? role.weight)
    }

    /// The money figure or number a screen is opened for.
    static func hero(weight: Font.Weight = TypeRole.hero.weight) -> Font { font(.hero, weight: weight) }

    /// Card, sheet and section headings.
    static func title(weight: Font.Weight = TypeRole.title.weight) -> Font { font(.title, weight: weight) }

    /// Sentences, list rows and controls.
    static func body(weight: Font.Weight = TypeRole.body.weight) -> Font { font(.body, weight: weight) }

    /// The secondary line, notes and small print.
    static func caption(weight: Font.Weight = TypeRole.caption.weight) -> Font { font(.caption, weight: weight) }

    /// Column and group heads, chips and counts. Caps and tracking come from
    /// `CapsLabel`, not from the font.
    static func label(weight: Font.Weight = TypeRole.label.weight) -> Font { font(.label, weight: weight) }

    /// Tracking for a role, in points. Only two roles carry any: the hero
    /// figure closes up a little, and caps labels open out so they read as
    /// words. SF is optically sized and needs nothing else.
    static func tracking(_ role: TypeRole) -> CGFloat {
        switch role {
        case .hero: return -0.01 * role.size
        // Positive tracking spaces letters out, which Arabic cannot take.
        case .label: return Words.spaced(0.075 * role.size)
        case .title, .body, .caption: return 0
        }
    }

    /// A small heading over a section: monospaced capitals in Latin script.
    ///
    /// NOT in Arabic. The system's monospaced face has no Arabic, so the text
    /// fell back to a typewriter-style face whose letters stand apart — the
    /// same damage as letter-spacing, by another route (Nov 11 2026 UI review,
    /// B17). Arabic headings use the ordinary interface face, a step heavier,
    /// and carry the heading by weight and colour.
    static func eyebrow(_ role: TypeRole = .caption) -> Font { eyebrow(role, joined: Words.lettersJoin) }
    static func eyebrow(_ role: TypeRole, joined: Bool) -> Font {
        joined ? .system(size: role.size + 1, weight: .semibold)
               : .system(size: role.size, weight: .medium, design: .monospaced)
    }

    /// EVERY number. Monospaced digits so a column of figures lines up on its
    /// decimal without a single alignment guide — the spec asks for tabular
    /// and this is what tabular means on this platform.
    static func figure(_ role: TypeRole = .caption, weight: Font.Weight = .medium) -> Font {
        .system(size: role.size, weight: weight, design: .monospaced)
    }

    /// Body line spacing. SwiftUI's `lineSpacing` is the GAP between lines,
    /// not the line box, so the spec's 1.55 becomes the leftover after the
    /// glyphs — and Arabic's 1.6 is one notch more.
    static func bodyLeading(arabic: Bool = false) -> CGFloat {
        TypeRole.body.size * ((arabic ? 1.6 : 1.55) - 1)
    }

    /// An SF Symbol, or a number DRAWN inside a graphic (a gauge's centre).
    ///
    /// Not text: a symbol is sized to sit beside its text or to fill a slot,
    /// and a gauge's figure scales with the gauge. The type roles do not
    /// apply, which is why this is the one other door to a point size — and
    /// why `TypeRolesTests` checks every use of it is an `Image` or a drawing.
    static func glyph(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight)
    }

    /// The kiosk board, read from across a room. Its type scales with the
    /// screen it is shown on, so it sizes from the board's own scale rather
    /// than from the roles a desk screen uses.
    static func wall(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight)
    }
}

/// A caps, tracked label — the label role, which is never just a small font.
///
/// The tracking is the point. Caps set at 10 pt with normal tracking read as a
/// smudge; the spec's 0.08–0.12em is what turns them back into words. Written
/// once here so no screen has to remember it.
struct CapsLabel: View {
    let text: String
    var tint: Color = Role.text3

    /// Unlabelled, because at every call site the word IS the argument:
    /// `CapsLabel("Owed")` reads as the thing it draws.
    init(_ text: String, tint: Color = Role.text3) {
        self.text = text
        self.tint = tint
    }

    var body: some View {
        Text(text.uppercased())
            .font(TypeScale.label())
            .tracking(TypeScale.tracking(.label))
            .foregroundStyle(tint)
    }
}
