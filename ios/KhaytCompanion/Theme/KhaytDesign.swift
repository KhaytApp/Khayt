import SwiftUI

/// Design tokens — the 2026 redesign (Figma R9W19Jakt19nKs1yM5GEde), on the
/// website's published library and the same numbers the Mac's `Palette.swift`
/// and `Surface.swift` use since #2183: cool paper in light, the website's
/// navy in dark, the brand blue #216DCA / #4C97F0.
///
/// The names this app already used are kept and mapped onto these, so every
/// screen moves to the new palette at once.
///
/// Stages, the same on every app (Turki, Nov 11): printing is AMBER — the
/// warn amber `attention` as text and chip ink, on the `threadWash` — QC and
/// on hold are `hold` violet, done and paid are GREEN, pending and post are
/// quiet `note`. The bright `thread` amber stays graphic (bars, the today
/// chip), never text (#F2A541 on white is about 2:1).
enum KhaytDesign {
    // ── The palette ─────────────────────────────────────────────────────
    static let ground = Color(light: 0xF6F8F8, dark: 0x06182F)
    static let surfaceV2 = Color(light: 0xFFFFFF, dark: 0x0D2444)
    static let sunk = Color(light: 0xEEF1F1, dark: 0x0A2140)
    /// Dark: white at 20% over the card, as in the job page Turki approved
    /// (Dec 25 2026, Figma 647:2). It was #1F3A5E, 1.3:1 on the card.
    static let hairlineV2 = Color(light: 0xE3E6E8, dark: 0x3D5069)
    /// Dark is the design's own brand/primary (#6FB0FF, the library's
    /// color/brand-2). The app had drifted to #4C97F0, which is 3.97:1 as
    /// toolbar text on the glass buttons (a11y audit, Dec 1 2026); #6FB0FF is
    /// 5.3:1 there and 6.9:1 or better on every surface.
    static let brandV2 = Color(light: 0x216DCA, dark: 0x6FB0FF)
    static let onBrand = Color(light: 0xFFFFFF, dark: 0x0B1622)
    static let hot = Color(light: 0xAF3E18, dark: 0xF0763D)
    /// Done and paid: green (Turki, Nov 11). The light value is the readable
    /// green; the Mac's graphic #1BB55C is 2.9:1 as text on white.
    static let done = Color(light: 0x13803F, dark: 0x34D27A)
    static let attention = Color(light: 0x8A5A0B, dark: 0xE0A73C)
    static let late = Color(light: 0xBB2D44, dark: 0xF2564A)
    /// Dark: lighter since Dec 25 2026 (Turki, for every screen at once).
    static let note = Color(light: 0x5A636D, dark: 0xA7BCD4)
    /// Finishing. The stage colours are the same on every app, so this one
    /// kept its shade when `note` became lighter in dark.
    static let post = Color(light: 0x5A636D, dark: 0x8AA4C2)
    static let ink = Color(light: 0x101417, dark: 0xEAF2FB)

    // ── New in the redesign (the Mac's names and values) ───────────────
    /// Progress bars, the "today" chip, the week line. Graphic only.
    static let thread = Color(light: 0xF2A541, dark: 0xF2A541)
    static let threadWash = Color(light: 0xFDF1DE, dark: 0x3A2C14)
    /// A machine printing right now.
    static let live = Color(light: 0x13803F, dark: 0x34D27A)
    /// Ready to collect.
    static let collect = Color(light: 0x0E7A70, dark: 0x3FD0C0)
    /// On hold and quality check.
    static let hold = Color(light: 0x6B52B5, dark: 0xB49CFF)
    /// Waiting on someone else — a request not taken yet, a quote out.
    /// Steel: quieter than amber progress, never read as trouble.
    static let pending = Color(light: 0x5E6C84, dark: 0xA9B8CF)
    static let pendingWash = Color(light: 0xEDF0F4, dark: 0x3A4658)
    /// The ring round a colour swatch, so a black spool shows on navy and a
    /// white one on paper (ink/tertiary in the Figma file).
    static let swatchRing = note.opacity(0.55)
    /// The well a thumbnail sits in: lighter than the card in dark.
    static let well = Color(light: 0xEEF1F3, dark: 0x2A4670)
    /// The icon's navy, for the mark's tile and nothing that is read.
    static let navy = Color(light: 0x0A2A50, dark: 0x0A2A50)

    // ── The names the app uses, on the design's palette ────────────────
    static let bg = ground
    static let bg2 = ground
    static let surface = surfaceV2
    static let surface2 = sunk
    static let surface3 = sunk

    static let text = ink
    static let textDim = note
    /// Eyebrows and captions: the library's color/muted (ink/tertiary), solid.
    /// It was note at 75%, which measured 3.2–3.7:1 in light and 4.0–4.6:1 in
    /// dark (a11y audit, Dec 1 2026); this is 4.97:1 or better on every paper,
    /// 6.0:1 or better on navy. Approved by Turki; the library value moved
    /// from #697079 to #606872 with it. Dark went lighter with `note`.
    static let textMuted = Color(light: 0x606872, dark: 0xA7BCD4)
    static let textFaint = hairlineV2

    static let brand = brandV2
    static let accent = brand
    static let accentSoft = brand.opacity(0.14)
    static let brandDim = accentSoft
    static let accentText = brand
    static let accentLine = brand.opacity(0.40)

    static let ok = done
    static let okSoft = done.opacity(0.16)
    static let warn = attention
    static let warnSoft = attention.opacity(0.16)
    static let danger = late
    static let dangerSoft = late.opacity(0.16)
    static let orange = hot
    static let orangeSoft = hot.opacity(0.16)
    static let info = note
    static let infoSoft = note.opacity(0.16)
    static let violet = note
    static let violetSoft = note.opacity(0.16)

    static let border = hairlineV2
    static let hairline = hairlineV2
    static let sep = hairlineV2

    static let tabBg = ground
    static let navBg = ground
    static let sheetBg = surfaceV2

    /// C2 (Figma 455:2): TWO radii, where the screens had ten (7 to 20).
    /// 12 for controls: buttons, chips, fields, and tiles inside a card.
    static let radiusControl: CGFloat = 12
    /// 18 for cards, sheets and grouped lists (`khaytCardChrome`, `KhaytCard`).
    static let radiusCard: CGFloat = 18

    // The older names, on the two.
    static let radiusSM: CGFloat = radiusControl
    static let radiusMD: CGFloat = radiusControl
    static let radiusLG: CGFloat = radiusCard
    static let radiusXL: CGFloat = radiusCard

    static let pad: CGFloat = 16

    /// One colour per stage, as on the Mac's Today.
    static func statusColor(for status: String) -> Color {
        switch status.lowercased() {
        // Waiting to start: the shared steel, on every app (Dev Hub, Nov 13).
        case "pending": return pending
        case "printing": return attention
        case "post": return post
        case "qc", "on_hold": return hold
        case "completed", "delivered", "shipped": return done
        case "idle", "ready": return ok
        case "busy": return live
        case "error": return danger
        default: return textDim
        }
    }

    /// Whether a stage earns a coloured rail on its row: printing and QC, and
    /// nothing else ("rails stay rare").
    static func isRailed(_ status: String) -> Bool {
        ["printing", "qc"].contains(status.lowercased())
    }

    static func statusSoft(for status: String) -> Color {
        // Printing sits on the amber wash (Figma signal/progress-soft).
        if status.lowercased() == "printing" { return threadWash }
        if status.lowercased() == "pending" { return pendingWash }
        return statusColor(for: status).opacity(0.16)
    }
}

extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }

    /// Dynamic color that resolves differently in light vs dark mode.
    init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { traits in
            let v = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(
                red: CGFloat((v >> 16) & 0xFF) / 255,
                green: CGFloat((v >> 8) & 0xFF) / 255,
                blue: CGFloat(v & 0xFF) / 255,
                alpha: 1
            )
        })
    }
}

/// Full-screen background (flat; mockup has no accent glow).
struct KhaytScreenBackground: View {
    var body: some View {
        KhaytDesign.bg.ignoresSafeArea()
    }
}

struct KhaytEyebrow: View {
    let text: String
    var body: some View {
        Text(L10n.usesArabicLayout ? text : text.uppercased())
            .font(L10n.usesArabicLayout ? .khayt(10.5, .bold, relativeTo: .caption2) : .khaytMono(10.5, .medium, relativeTo: .caption2))
            .khaytTracking(1.0)
            .foregroundStyle(KhaytDesign.textMuted)
    }
}

struct KhaytSectionTitle: View {
    let text: String
    var body: some View {
        Text(text)
            .font(.khayt(15, .semibold, relativeTo: .headline))
            .foregroundStyle(KhaytDesign.text)
    }
}

struct KhaytThreadDivider: View {
    var body: some View {
        Rectangle()
            .fill(KhaytDesign.sep)
            .frame(height: 0.5)
    }
}

