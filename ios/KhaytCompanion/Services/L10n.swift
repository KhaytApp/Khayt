import Foundation
import SwiftUI

enum AppLanguage: String, CaseIterable, Identifiable {
    case system
    case en
    case ar
    case de
    case es
    case fr
    case ja
    case ptBR = "pt-BR"
    case tr
    case zhHans = "zh-Hans"

    var id: String { rawValue }

    /// Each language in its own words, as the Mac's language menu lists them.
    var label: String {
        switch self {
        case .system: return L10n.tr("lang.system")
        case .en: return "English"
        case .ar: return "العربية"
        case .de: return "Deutsch"
        case .es: return "Español"
        case .fr: return "Français"
        case .ja: return "日本語"
        case .ptBR: return "Português (Brasil)"
        case .tr: return "Türkçe"
        case .zhHans: return "简体中文"
        }
    }

    /// The `.lproj` folder that holds this language's strings; nil follows
    /// the phone.
    var bundleCode: String? { self == .system ? nil : rawValue }

    var locale: Locale? { bundleCode.map { Locale(identifier: $0) } }

    var layoutDirection: LayoutDirection {
        switch self {
        case .ar: return .rightToLeft
        case .system:
            if Locale.current.language.languageCode?.identifier == "ar" { return .rightToLeft }
            return .leftToRight
        default: return .leftToRight
        }
    }
}

enum L10n {
    private static var bundle: Bundle = .main
    private(set) static var currentLanguage: AppLanguage = .system

    /// English, for a key a translation does not have yet.
    private static let english: Bundle = bundleFor("en") ?? .main

    static var usesArabicLayout: Bool {
        switch currentLanguage {
        case .ar: return true
        case .system: return Locale.current.language.languageCode?.identifier == "ar"
        default: return false
        }
    }

    /// The language of what the shop SENDS — invoices, the catalogue, a
    /// WhatsApp update, a carrier's name. The shared lib/ documents are
    /// written in English and Arabic only, so every other app language
    /// sends English, as the Mac does.
    static var contentLanguage: String { usesArabicLayout ? "ar" : "en" }

    /// The app's language as the shared engine names its catalogues
    /// (`KhaytEngine.translations`, KhaytCore's `locale-*.js`): `zh`, not
    /// `zh-Hans`. For a rule's own words — a refusal shown as the Mac and the
    /// desktop show it — in the language the phone is set to.
    static var engineLanguage: String {
        let code = currentLanguage.bundleCode ?? Bundle.main.preferredLocalizations.first ?? "en"
        if code.hasPrefix("zh") { return "zh" }
        if code.hasPrefix("pt") { return "pt-BR" }
        let base = String(code.prefix(2))
        return ["en", "ar", "de", "es", "fr", "ja", "tr"].contains(base) ? base : "en"
    }

    static func setLanguage(_ language: AppLanguage) {
        currentLanguage = language
        bundle = language.bundleCode.flatMap(bundleFor) ?? .main
    }

    private static func bundleFor(_ code: String) -> Bundle? {
        guard let path = Bundle.main.path(forResource: code, ofType: "lproj") else { return nil }
        return Bundle(path: path)
    }

    /// The key in the app's language — or in English when that language
    /// does not have it yet. iOS falls back per FILE, not per key: a
    /// translation one string short would show the bare key.
    static func tr(_ key: String) -> String {
        let missing = "\u{1}"
        let found = bundle.localizedString(forKey: key, value: missing, table: nil)
        if found != missing { return found }
        return english.localizedString(forKey: key, value: key, table: nil)
    }

    /// The key in `language` (`ar`, `en`, …) whatever the app's own language
    /// is — for words printed on a paper the shop SENDS, which is written in
    /// `contentLanguage`, not in the language the phone is set to. English
    /// when that language does not have the key.
    static func tr(_ key: String, language: String) -> String {
        let missing = "\u{1}"
        if let table = bundleFor(language) {
            let found = table.localizedString(forKey: key, value: missing, table: nil)
            if found != missing { return found }
        }
        return english.localizedString(forKey: key, value: key, table: nil)
    }

    /// A string that counts something, in the chosen language's own plural
    /// forms (`Localizable.stringsdict`).
    ///
    /// Formatted with THAT language's locale, not the device's: the plural
    /// rule comes from the locale, and a phone set to English with the app
    /// set to Arabic otherwise gets English's two forms — "إضافة 2 بكرة"
    /// where Arabic says "إضافة بكرتين".
    static func count(_ key: String, _ n: Int) -> String {
        String(format: tr(key), locale: locale, n)
    }

    /// The app's language as a locale — what every number and date is written
    /// in — with WESTERN digits, whatever the language.
    ///
    /// ── ARABIC WORDS, WESTERN DIGITS ──────────────────────────────────────
    ///
    /// Saudi products write numbers 0–9: codepoint scans of Al Rajhi, SNB,
    /// Absher, Tawakkalna, Salla, STC and SAMA find Western digits on
    /// essentially every figure, and the desktop guards the same rule
    /// (`test/arabic-numerals.test.js`); `Money` already pinned it. A bare
    /// `ar` locale resolves to the `arab` numbering system and leaks ٠–٩ —
    /// which this app did, half the time, until the same numbering was forced
    /// on every number it writes (Oct 2026; an earlier pass forced the other
    /// way, in error).
    static var locale: Locale { latinDigits(currentLanguage.locale ?? Locale.current) }

    /// The calendar every date the app shows or counts is written in:
    /// Gregorian, in this phone's time zone, whatever calendar the phone's
    /// region uses (a Saudi phone's is Umm al-Qura). Khayt's rule on every
    /// app: Gregorian everywhere, with Western digits (the Mac's
    /// `Calendar.book`, #1568; prints use `ar-SA-u-ca-gregory-nu-latn`).
    static var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = .current
        return c
    }

    /// `base`, with the `latn` numbering system: month names and plural rules
    /// stay the language's own, the digits are 0–9.
    static func latinDigits(_ base: Locale) -> Locale {
        var parts = Locale.Components(locale: base)
        parts.numberingSystem = Locale.NumberingSystem("latn")
        return Locale(components: parts)
    }

    /// `String(format:)` in the app's language. A bare `String(format: tr(k), n)`
    /// ignores the app's language for plural-free text but SwiftUI `Text`
    /// interpolation follows the environment locale, so the two disagreed.
    /// Both now go through `locale`, and both write Western digits.
    static func format(_ key: String, _ args: CVarArg...) -> String {
        String(format: tr(key), locale: locale, arguments: args)
    }

    /// "640 g" / "640 غ" — the unit in the app's language, the digits Western.
    static func grams(_ n: Int) -> String {
        "\(n.formatted(.number.locale(locale).grouping(.never))) \(tr("unit.g"))"
    }
}

/// Apply shop language to SwiftUI tree.
struct CompanionLocaleModifier: ViewModifier {
    @ObservedObject var settings: ConnectionSettings

    func body(content: Content) -> some View {
        content
            .environment(\.layoutDirection, settings.appLanguage.layoutDirection)
            // Western digits for every `Text` that formats a number or date —
            // see `L10n.locale`.
            .environment(\.locale, L10n.latinDigits(settings.appLanguage.locale ?? Locale.current))
            .onAppear { L10n.setLanguage(settings.appLanguage) }
            .onChange(of: settings.appLanguage) { _, lang in
                L10n.setLanguage(lang)
            }
    }
}

extension View {
    func companionLocale(_ settings: ConnectionSettings) -> some View {
        modifier(CompanionLocaleModifier(settings: settings))
    }
}

extension Date.FormatStyle {
    /// Written in the Gregorian calendar (`L10n.calendar`), in this style's
    /// own time zone. A `Date.FormatStyle` takes the phone's calendar unless
    /// told, whatever its locale: "Jmd. II 26, 1448 AH" on a phone set to
    /// Umm al-Qura (Dec 15). `GregorianDatesTests` holds every display to it.
    func gregorian() -> Self {
        var style = self
        var calendar = L10n.calendar
        calendar.timeZone = style.timeZone
        style.calendar = calendar
        return style
    }
}

extension Sequence where Element == String {
    /// "S-1045 · customer · due 23 Dec" as one line to read on screen. In Arabic
    /// a line that starts with a job number or a Latin name was laid out left to
    /// right, its parts in the wrong order: the line starts with a right-to-left
    /// mark, and each part keeps its own direction. For showing only, never for
    /// a value that is saved, sent or compared.
    func joinedLine(arabic: Bool = L10n.usesArabicLayout) -> String {
        guard arabic else { return joined(separator: " · ") }
        let line = map { "\u{2068}" + $0 + "\u{2069}" }.joined(separator: " · ")
        return line.isEmpty ? line : "\u{200F}" + line
    }
}
