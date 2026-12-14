import SwiftUI
import UIKit

/// The design's typefaces — the website's three (the 2026 redesign), bundled
/// and registered in Info.plist (`UIAppFonts`):
///
/// - **Hanken Grotesk** for text: every `.khayt(size, weight)` below 22 pt.
/// - **Archivo** for display: large titles, hero numbers, and any `.khayt` of
///   22 pt or more, so the screens' big figures move with no call site touched.
/// - **JetBrains Mono** for data and eyebrows: `.khaytMono`.
///
/// - **IBM Plex Sans Arabic** for every face when the app is in Arabic
///   (Turki, Nov 11: one Arabic font on every app). None of the three above
///   has Arabic, and iOS's fallback face sat beside them mid-line.
///
/// Every size scales with Dynamic Type through `relativeTo:`.
enum KhaytType {
    /// The size from which `.khayt` draws in the display face.
    static let displayFrom: CGFloat = 22

    /// Hanken Grotesk, the text face.
    static func postScriptName(_ weight: Font.Weight) -> String {
        switch weight {
        case .bold, .heavy, .black: return "HankenGrotesk-Bold"
        case .semibold: return "HankenGrotesk-SemiBold"
        case .medium: return "HankenGrotesk-Medium"
        default: return "HankenGrotesk-Regular"
        }
    }

    /// Archivo, the display face: Bold up to semibold, ExtraBold above.
    static func displayName(_ weight: Font.Weight) -> String {
        switch weight {
        case .bold, .heavy, .black: return "Archivo-ExtraBold"
        default: return "Archivo-Bold"
        }
    }

    /// JetBrains Mono, the data face.
    static func monoName(_ weight: Font.Weight) -> String {
        switch weight {
        case .regular, .light, .thin, .ultraLight: return "JetBrainsMono-Regular"
        default: return "JetBrainsMono-Medium"
        }
    }

    /// IBM Plex Sans Arabic: in Arabic, every face (text, display and data)
    /// is this one (Turki, Nov 11: one Arabic font on every app, as the
    /// desktop and the website already use). It carries Latin too, so a
    /// customer's name or "S-1041" inside Arabic text sets in the same face
    /// instead of iOS's Arabic fallback beside Hanken Grotesk.
    static func arabicName(_ weight: Font.Weight) -> String {
        switch weight {
        case .bold, .heavy, .black: return "IBMPlexSansArabic-Bold"
        case .semibold: return "IBMPlexSansArabic-SemiBold"
        case .medium: return "IBMPlexSansArabic-Medium"
        default: return "IBMPlexSansArabic-Regular"
        }
    }

    /// The text face for the app's language: Plex Arabic in Arabic.
    static func textName(_ weight: Font.Weight, arabic: Bool = L10n.usesArabicLayout) -> String {
        arabic ? arabicName(weight) : postScriptName(weight)
    }

    /// The display face for the app's language: Plex Arabic Bold in Arabic.
    static func titleName(_ weight: Font.Weight, arabic: Bool = L10n.usesArabicLayout) -> String {
        arabic ? arabicName(.bold) : displayName(weight)
    }

    /// Every face the app asks for by name — what Info.plist must register.
    static var allNames: [String] {
        let w: [Font.Weight] = [.regular, .medium, .semibold, .bold]
        return Array(Set(w.map(postScriptName) + w.map(displayName) + w.map(monoName) + w.map(arabicName))).sorted()
    }

    /// Navigation titles in the design's faces, set once at launch: the large
    /// title in Archivo, the inline title in Hanken Grotesk.
    static func applyNavigationBarAppearance() {
        let appearance = UINavigationBarAppearance()
        appearance.configureWithDefaultBackground()
        if let large = UIFont(name: titleName(.semibold), size: 32) {
            appearance.largeTitleTextAttributes = [
                .font: UIFontMetrics(forTextStyle: .largeTitle).scaledFont(for: large),
                .kern: -0.6,
            ]
        }
        if let inline = UIFont(name: textName(.semibold), size: 17) {
            appearance.titleTextAttributes = [.font: UIFontMetrics(forTextStyle: .headline).scaledFont(for: inline)]
        }
        UINavigationBar.appearance().standardAppearance = appearance
        UINavigationBar.appearance().compactAppearance = appearance
        let edge = UINavigationBarAppearance(); edge.configureWithTransparentBackground()
        edge.largeTitleTextAttributes = appearance.largeTitleTextAttributes
        edge.titleTextAttributes = appearance.titleTextAttributes
        UINavigationBar.appearance().scrollEdgeAppearance = edge
    }
}

/// C2 (Figma 455:2, approved by Turki Dec 14): ONE type scale of six styles,
/// each on a Dynamic Type text style, in place of the thirteen sizes the
/// screens had drifted to (10.5 to 17). The faces stay: Archivo for display
/// and figures, Hanken Grotesk for text, JetBrains Mono for eyebrows, IBM
/// Plex Sans Arabic for everything in Arabic.
///
/// New code names a role (`.khayt(.headline)`). The older `.khayt(size, …)`
/// calls are snapped onto the same scale by `KhaytScale.snap`, so every
/// screen moves to the six sizes without each call site being touched.
enum KhaytTextRole: CaseIterable {
    /// Archivo Bold 28 · .largeTitle: a screen's own title.
    case display
    /// Archivo Bold 22 · .title2: money heroes and big figures.
    case figure
    /// Hanken SemiBold 17 · .headline: a row's or card's title.
    case headline
    /// Hanken Regular 15 · .body: running text and values.
    case body
    /// Hanken Medium 13 · .footnote: the line under a title, notes.
    case footnote
    /// JetBrains Mono Medium 11.5 · .caption2: eyebrows and references.
    case eyebrow

    var size: CGFloat {
        switch self {
        case .display: return 28
        case .figure: return 22
        case .headline: return 17
        case .body: return 15
        case .footnote: return 13
        case .eyebrow: return 11.5
        }
    }

    var weight: Font.Weight {
        switch self {
        case .display, .figure: return .bold
        case .headline: return .semibold
        case .body: return .regular
        case .footnote, .eyebrow: return .medium
        }
    }

    var textStyle: Font.TextStyle {
        switch self {
        case .display: return .largeTitle
        case .figure: return .title2
        case .headline: return .headline
        case .body: return .body
        case .footnote: return .footnote
        case .eyebrow: return .caption2
        }
    }
}

/// The six sizes, and where an older size lands on them.
enum KhaytScale {
    /// The text sizes the scale allows (eyebrow, footnote, body, headline,
    /// figure, display).
    static let sizes: [CGFloat] = [11.5, 13, 15, 17, 22, 28]
    /// Hero figures above the display style keep their size: a timer or a
    /// pairing code read across the room (34 and up) is not a title.
    static let heroFrom: CGFloat = 34

    /// `size` on the scale: under 12 an eyebrow's 11.5; 12 to 13.5 the
    /// footnote's 13; 14 to 15.5 the body's 15; 16 to 19 the headline's 17
    /// (a job's title was 16); 20 to 25 a figure's 22; 26 to 33 the display's
    /// 28. A hero (34 and up) is left as it is.
    static func snap(_ size: CGFloat) -> CGFloat {
        switch size {
        case ..<12: return 11.5
        case ..<14: return 13
        case ..<16: return 15
        case ..<20: return 17
        case ..<26: return 22
        case ..<heroFrom: return 28
        default: return size
        }
    }

    /// JetBrains Mono (eyebrows, references, grams): the eyebrow's 11.5
    /// below 12.5, else the footnote's 13 below 14, else the body's 15.
    static func snapMono(_ size: CGFloat) -> CGFloat {
        switch size {
        case ..<12.5: return 11.5
        case ..<14: return 13
        default: return 15
        }
    }
}

extension Font {
    /// One of the six C2 styles, in the design's faces, scaling with
    /// Dynamic Type on the role's text style.
    static func khayt(_ role: KhaytTextRole) -> Font {
        switch role {
        case .eyebrow: return .khaytMono(role.size, role.weight, relativeTo: role.textStyle)
        case .display, .figure: return .khaytDisplay(role.size, role.weight, relativeTo: role.textStyle)
        default: return .khayt(role.size, role.weight, relativeTo: role.textStyle)
        }
    }

    /// The design's face at `size` snapped onto the C2 scale
    /// (`KhaytScale.snap`), scaling with Dynamic Type like `style`:
    /// Hanken Grotesk for text, Archivo from `KhaytType.displayFrom` up.
    static func khayt(_ size: CGFloat, _ weight: Font.Weight = .regular,
                      relativeTo style: Font.TextStyle = .body) -> Font {
        let size = KhaytScale.snap(size)
        return size >= KhaytType.displayFrom
            ? .custom(KhaytType.titleName(weight), size: size, relativeTo: style)
            : .custom(KhaytType.textName(weight), size: size, relativeTo: style)
    }

    /// Archivo — a hero number or title, on the C2 scale.
    static func khaytDisplay(_ size: CGFloat, _ weight: Font.Weight = .bold,
                             relativeTo style: Font.TextStyle = .title) -> Font {
        .custom(KhaytType.titleName(weight), size: KhaytScale.snap(size), relativeTo: style)
    }

    /// JetBrains Mono — order numbers, grams, times, eyebrows.
    ///
    /// Not in Arabic: JetBrains Mono has no Arabic, and Arabic set in it
    /// came out spaced letter by letter ("الـمـبـلـغ") in every eyebrow and
    /// label that carries a translated word. There the text face stands in;
    /// its figures are tabular already, so numbers still line up.
    static func khaytMono(_ size: CGFloat, _ weight: Font.Weight = .medium,
                          relativeTo style: Font.TextStyle = .caption) -> Font {
        let size = KhaytScale.snapMono(size)
        return L10n.usesArabicLayout
            ? .custom(KhaytType.arabicName(weight), size: size, relativeTo: style)
            : .custom(KhaytType.monoName(weight), size: size, relativeTo: style)
    }
}

/// Letter-spacing for eyebrows and labels, dropped in Arabic: tracking pulls
/// a cursive script's joined letters apart. Negative tracking (tightened
/// display figures) is kept. `Text` keeps its own overload so concatenation
/// and Text-only modifiers still chain.
extension Text {
    func khaytTracking(_ value: CGFloat) -> Text {
        tracking(L10n.usesArabicLayout && value > 0 ? 0 : value)
    }
}

extension View {
    func khaytTracking(_ value: CGFloat) -> some View {
        tracking(L10n.usesArabicLayout && value > 0 ? 0 : value)
    }
}
