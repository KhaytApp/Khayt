import SwiftUI
import KhaytWidgetData

/// Numbers — §5, which the spec calls the most important section, and it is.
///
/// ── A MISSING FIGURE IS `—`, NEVER `0` ────────────────────────────────────
///
/// They are different facts. `﷼ 0.00` means the shop earned nothing; `—` means
/// Khayt was never told. Drawing the second as the first is the subtly-wrong
/// figure the brief calls worse than a missing one — a shop prices against it,
/// and nothing on screen ever admits the number was invented.
///
/// So `Figure` takes an OPTIONAL and draws the dash itself. There is no path
/// through this type that turns an absent value into a zero, which is the only
/// reliable way to keep one out.
///
/// ── AND A PARTIAL SUM SAYS SO ─────────────────────────────────────────────
///
/// When part of a sum is unknown the total is labelled "at least" or "at most"
/// and says why in one line underneath — never silently averaged over a hole.
/// `Certainty` is that label, and it travels with the number rather than being
/// left to whichever screen happens to remember.
///
/// ── EVERY LEAF IS BIDI-ISOLATED ───────────────────────────────────────────
///
/// Khayt's content is permanently mixed-script: `bust_abdulaziz_v4.stl`,
/// `Prusa MK4 #1`, `180 g`, `2h 14m`, an email address. Dropped into an Arabic
/// paragraph without isolation, trailing punctuation jumps to the front of the
/// sentence and units drift off their numbers. In SwiftUI, isolation is what
/// you get by making each value its OWN `Text` with its own resolved
/// direction — so this type never concatenates, and neither may its callers.
/// `NoConcatenatedValuesTests` checks that.
struct Figure: View {
    /// Nil is "not known", and is drawn as an em dash. This is an Optional on
    /// purpose: a caller with nothing to show cannot pass 0 without saying so.
    let value: Double?
    var style: Style = .plain
    var certainty: Certainty = .exact
    var role: TypeRole = .caption
    var weight: Font.Weight = .medium
    var tint: Color = Role.text

    enum Style {
        /// A bare number.
        case plain
        /// Money, formatted through the locale's currency position — the
        /// riyal glyph ﷼ is bidi class AL and WILL jump to the wrong side of
        /// its digits if a string is assembled by hand.
        case money(code: String)
        /// A quantity with a Latin unit: `180 g`, `540 h`.
        case unit(String)
        /// A signed percentage, where the sign is part of the meaning.
        ///
        /// A RISE OR A FALL, and only that. A level set this way reads as a
        /// change that did not happen: the front door drew every running
        /// printer's progress with it and said "+48%" about a print not quite
        /// half done. If a figure would still be true with no sign in front of
        /// it, it wants `.percent`.
        case signedPercent
        /// A percentage that is a LEVEL — how far through, how much of a
        /// whole. No sign, because there is no direction in it.
        case percent
    }

    /// What the number is worth as a claim.
    enum Certainty {
        case exact
        /// Some of the parts are unknown, so the truth is no lower than this.
        case atLeast
        /// Some of the parts are unknown, so the truth is no higher than this.
        case atMost

        var prefixKey: String? {
            switch self {
            case .exact:   nil
            case .atLeast: "mac.at_least"
            case .atMost:  "mac.at_most"
            }
        }
    }

    var body: some View {
        if case .money(let code) = style, value != nil, Self.hasOwnMark(code) {
            // ── TWO LEAVES, AND THE MARK IS NOT IN THE FIGURE FACE ────────
            //
            // §5: "Never ask the figure face for the mark — it has no U+20C1
            // and substitutes whatever is nearest, which is how a non-currency
            // glyph got into the figures." So the mark is its own leaf in a
            // face that HAS it, the digits are their own leaf in the tabular
            // one, and a non-breaking space joins them and nothing else.
            //
            // The mark is isolated (U+2068 … U+2069) because U+20C1 is bidi
            // class AL: without it the algorithm carries it to the far side of
            // the digits even in a leaf pinned left-to-right.
            HStack(spacing: 0) {
                // The mark carries its own binding space, so the gap is part
                // of the mark's leaf rather than a third leaf of its own — a
                // bare `Text(" ")` in a view is also a string literal, and the
                // guard that keeps English out of views is right to say so.
                // DRAWN, not set. The figure face has no U+20C1, so this leaf
                // used to be the LABEL face beside the tabular one — a
                // different cut carrying the one character that belongs to the
                // digits. `RiyalMark` is the outline the invoice already
                // prints, so the mark is now the same mark on paper and on
                // screen, at the digits' own colour and size.
                // DIGITS FIRST, THEN THE MARK — where `Money.text` puts it and
                // where the shared currency table (`lib/currencies.js`, SAR
                // `pos: 'after'`) puts it for the other app. This leaf alone
                // drew the mark first, so the masthead said "⃁50.00" above a
                // Reports screen and a jobs table saying "50.00 ⃁".
                Text(renderedText)
                    .font(TypeScale.figure(role, weight: weight))
                    .monospacedDigit()
                if Self.drawnMark(code) {
                    // The binding space is the glyph's own padding rather than
                    // a leaf of its own: a non-breaking space set in the FIGURE
                    // face is wider than the gap this mark wants, and a third
                    // leaf is a third thing the layout can squeeze.
                    RiyalGlyph(size: role.size)
                        .padding(.leading, role.size * 0.15)
                } else {
                    Text(Self.markLeaf)
                        .font(Self.markFont(role))
                }
            }
            .foregroundStyle(tint)
            .environment(\.layoutDirection, .leftToRight)
            // A figure is one thing. Three leaves in a row can each be
            // squeezed on their own, and the first squeeze broke "52,691.57"
            // across two lines — a money figure that wraps is a money figure
            // somebody misreads.
            .lineLimit(1)
            .fixedSize()
            .accessibilityElement(children: .combine)
        } else {
            plain
        }
    }

    private var plain: some View {
        Text(renderedText)
            .font(TypeScale.figure(role, weight: weight))
            .monospacedDigit()
            .foregroundStyle(value == nil ? Role.text3 : tint)
            // The whole value is one run with its own direction. This is the
            // isolation: SwiftUI resolves a Text's base direction from its own
            // content, so a Latin figure inside an Arabic column stays Latin
            // and keeps its unit attached.
            .environment(\.layoutDirection, .leftToRight)
            .accessibilityLabel(renderedText)
    }

    /// The string this draws. Not private: `DesignSpecTests` asserts that an
    /// unknown figure is a dash and a real zero is not, and a rule that cannot
    /// be read back is a rule on trust.
    var renderedText: String {
        guard let value else { return "—" }
        switch style {
        case .plain:
            return Self.plain.string(from: NSNumber(value: value)) ?? "—"
        case .money(let code):
            // Digits only. The mark is a separate leaf — see `body`.
            return Self.money(code).string(from: NSNumber(value: value)) ?? "—"
        case .unit(let unit):
            // A non-breaking space binds the unit to its digits, so a narrow
            // column cannot wrap "180" onto one line and "g" onto the next.
            let n = Self.plain.string(from: NSNumber(value: value)) ?? "—"
            return n + "\u{00A0}" + unit
        case .signedPercent:
            let n = Self.percent.string(from: NSNumber(value: value)) ?? "—"
            return value > 0 ? "+" + n : n
        case .percent:
            return Self.percent.string(from: NSNumber(value: value)) ?? "—" 
        }
    }

    /// How a money figure is composed, so the rule can be read back.
    ///
    /// Three pieces and no string that contains all of them: that IS the rule
    /// — the mark and the digits are set in different faces and joined by one
    /// non-breaking space.
    struct MoneyParts: Equatable {
        let mark: String
        let gap: String
        let digits: String
    }

    var moneyParts: MoneyParts? {
        guard case .money(let code) = style, let value, Self.hasOwnMark(code) else { return nil }
        // What is DRAWN, not what is intended — a description that reports
        // the glyph while the view renders the ISO code is a test passing on
        // a screen nobody has.
        return MoneyParts(mark: Self.isolated(Self.hasMarkFont ? Self.mark : "SAR"),
                          gap: "\u{00A0}",
                          digits: Self.money(code).string(from: NSNumber(value: value)) ?? "—")
    }

    /// U+20C1 SAUDI RIYAL SIGN — §5, and NOT U+FDFC, which is the Iranian
    /// rial and which Unicode is explicit fonts must not remap.
    static let mark = "\u{20C1}"

    /// Which currencies Khayt draws a mark for itself rather than leaving to
    /// the formatter. One, for now, and it is the shop's own.
    static func hasOwnMark(_ code: String) -> Bool { code == "SAR" }

    /// An isolate … pop, so a figure or a name keeps its own order inside a
    /// sentence in the other direction. The `<bdi>` of the reference
    /// implementation, with one difference that matters in Arabic:
    ///
    /// A FIRST-STRONG isolate (U+2068) takes its direction from the first
    /// letter inside it. "250 × 220 × 270" and "8,419 / 8,000" have no letter
    /// at all, and an isolate with no strong character falls back to the
    /// direction of the paragraph around it (UAX #9, P2 and P3 applied by X5c)
    /// — right to left in an Arabic line. So the bed read 270 × 220 × 250 and
    /// a nozzle at 8,419 of 8,000 g read "8,000 / 8,419": used and limit
    /// swapped (Nov 11 2026 UI review, B16). Text with no letter in it is
    /// isolated LEFT TO RIGHT (U+2066) instead; text with letters keeps the
    /// first-strong isolate, so an Arabic name inside an English line is still
    /// right to left.
    static func isolated(_ text: String) -> String {
        (isBareFigure(text) ? "\u{2066}" : "\u{2068}") + text + "\u{2069}"
    }

    /// Numbers with no letter beside them: "250 × 220 × 270", "8,419 / 8,000",
    /// "+966 50 123 4567", "210° / 60°", in either digit set. A currency mark
    /// alone is not one; it has no order to lose.
    static func isBareFigure(_ text: String) -> Bool {
        var digit = false
        for scalar in text.unicodeScalars {
            if scalar.properties.isAlphabetic { return false }
            if scalar.properties.numericType != nil { digit = true }
        }
        return digit
    }

    /// What the mark leaf actually says.
    ///
    /// ── THE MARK, AND THE ISO CODE ONLY IF NOTHING CAN DRAW IT ───────────
    ///
    /// §5 asked for `KhaytRiyal` and said not to take the mark from a system
    /// face, on the grounds that the system cut "reads closer to a hash than
    /// to a currency mark" — an app that looks finished and is wrong, which
    /// nobody files a bug about. That was the rule this shipped under, and the
    /// shop filed the bug anyway, the other way round: *"currency not showing
    /// riyal symbol"*. What it was shown was the placeholder.
    ///
    /// So the premise was re-measured rather than argued with. Rendered at 64pt
    /// and at 13pt, SF's U+20C1 is the official 2024 mark — the two bars and
    /// the stroke — not a stand-in and not a wrong glyph. It is small at row
    /// size, which is what a small currency mark looks like. `KhaytRiyal` is
    /// still the better cut and still the plan; it is not a precondition for
    /// the app saying which currency this is.
    ///
    /// The question is put to CoreText, not to a version, and it is the same
    /// question `Money.drawsTheRiyal` asks — so the redesigned screens and the
    /// old ones say the same thing, which they did not while this read "SAR"
    /// beside a table drawing the mark. If no face on the Mac has the glyph the
    /// leaf falls back to the ISO code, which is unambiguous rather than a box.
    /// Whether this currency's mark is one this app draws itself.
    ///
    /// Only the riyal, and only because it is the one mark the figure face
    /// cannot set. Every other currency keeps its code, which is what stops
    /// the one symbol this shop uses becoming an assumption about the rest.
    static func drawnMark(_ code: String) -> Bool { code.uppercased() == "SAR" }

    static var markLeaf: String {
        "\u{00A0}" + isolated(hasMarkFont ? mark : "SAR")
    }

    /// Which side of the digits the mark sits on: after, as `Money.text` and
    /// the shared currency table both write it. Readable so a test can hold
    /// the two formatters to one answer.
    static let markFollowsDigits = true

    /// Whether anything on this Mac can draw the mark: Khayt's own face if it
    /// is registered, the system's if it is not.
    static var hasMarkFont: Bool { hasOwnFace || Money.drawsTheRiyal }

    /// Whether the mark's own font is registered.
    static var hasOwnFace: Bool {
        NSFontManager.shared.availableFontFamilies.contains("KhaytRiyal")
    }

    /// The face the mark is set in — `KhaytRiyal` where it is installed, and
    /// the label face otherwise, which is where the system's glyph comes from.
    static func markFont(_ role: TypeRole) -> Font {
        hasOwnFace ? .custom("KhaytRiyal", fixedSize: role.size)
                   : TypeScale.font(role)
    }

    // MARK: - Formatters
    //
    // Built once. A NumberFormatter is expensive enough that one per cell in a
    // table of forty-two jobs is measurable, and they are not free to make.
    //
    // Once PER LOCALE: the digits are this Mac's choice (`Digits`) and can
    // change while the app is open, so the cache is keyed by the locale the
    // formatter was built in rather than built once for ever.

    private static var cache: [String: NumberFormatter] = [:]

    private static func made(_ kind: String, _ build: (NumberFormatter) -> Void) -> NumberFormatter {
        let locale = Digits.macLocale
        let key = kind + "|" + locale.identifier
        if let made = cache[key] { return made }
        let f = NumberFormatter()
        f.locale = locale
        build(f)
        cache[key] = f
        return f
    }

    private static var plain: NumberFormatter {
        made("plain") { f in
            f.numberStyle = .decimal
            f.maximumFractionDigits = 0
        }
    }

    private static var percent: NumberFormatter {
        made("percent") { f in
            f.numberStyle = .percent
            f.maximumFractionDigits = 0
        }
    }

    private static func money(_ code: String) -> NumberFormatter {
        made("money:" + code) { f in configureMoney(f, code) }
    }

    private static func configureMoney(_ f: NumberFormatter, _ code: String) {
        // Digits, grouping and decimals — not the symbol. Khayt composes the
        // mark itself (§5), because the formatter places it where the LOCALE
        // wants rather than where the design does.
        f.numberStyle = hasOwnMark(code) ? .decimal : .currency
        f.currencyCode = code
        // The LOCALE decides which side the symbol sits on, and for the riyal
        // that is not a detail: writing "﷼ 1,240" by hand puts an AL-class
        // glyph next to Latin digits with nothing to say where the run ends.
        // So the Mac's locale (set by `made`, before the currency code, which
        // a later locale would reset) — with its digits chosen by `Digits`.
        // ── WHICH RIYAL MARK ──────────────────────────────────────────────
        //
        // §5 names U+FDFC (﷼), and that is what this uses. The app elsewhere
        // draws U+20C1, the newer sign — a decision taken for the invoice,
        // where the glyph is drawn as a path rather than set as text. Here it
        // is set in the monospaced figure face, which does not carry U+20C1
        // and substitutes something that is not a currency mark at all.
        //
        // Worth one look before this spreads: the two marks disagreeing across
        // the app is a question for the spec, not for this formatter.
        f.maximumFractionDigits = 2
        f.minimumFractionDigits = 2
    }
}

/// A figure with a label above it — the masthead's shape, and the shape of
/// every figure in an inspector.
///
/// The label and the value are two `Text`s in a stack, never one string. That
/// is not a style choice: "OWED ﷼ 4,820" as a single run is exactly the
/// concatenation §5 forbids, and it breaks in Arabic in a way nobody notices
/// until a shop reads it.
struct LabelledFigure: View {
    let label: String
    let value: Double?
    var style: Figure.Style = .plain
    var certainty: Figure.Certainty = .exact
    var note: String?
    var words: Words
    var onNavy = false
    var role: TypeRole = .hero

    var body: some View {
        VStack(alignment: .leading, spacing: Space.xs) {
            CapsLabel(label, tint: onNavy ? Role.onNavy3 : Role.text3)
            HStack(spacing: Space.xs) {
                if let prefix = certainty.prefixKey {
                    Text(words.callIt(prefix))
                        .font(TypeScale.caption())
                        .foregroundStyle(onNavy ? Role.onNavy3 : Role.text3)
                }
                Figure(value: value, style: style, role: role, weight: .bold,
                       tint: onNavy ? Role.onNavy : Role.text)
            }
            // WHY it is unknown, in one line. A dash with no explanation tells
            // a shop something is missing and nothing about what to do.
            if let note {
                Text(note)
                    .font(TypeScale.caption())
                    .foregroundStyle(onNavy ? Role.onNavy3 : Role.text3)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}
