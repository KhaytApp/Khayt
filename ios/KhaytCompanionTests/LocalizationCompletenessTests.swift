import XCTest
@testable import KhaytCompanion

/**
 * Every screen in both languages, or a test that says which one is not.
 *
 * The companion ships in English and Arabic, and a shop that picks Arabic in
 * Settings reads whatever this file lets through. Before this existed the
 * pairing wizard — the first screen a new shop sees — had no Arabic at all,
 * and nothing anywhere could have noticed.
 *
 * Read from the source tree (`#filePath`), the way `UnpairTellsTheTruthTests`
 * reads the strings files: the simulator shares the Mac's disk.
 */
final class LocalizationCompletenessTests: XCTestCase {

    private static let appDir = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()
        .appending(path: "KhaytCompanion")

    private func table(_ language: String) throws -> [String: String] {
        let url = Self.appDir.appending(path: "Resources/\(language).lproj/Localizable.strings")
        let dict = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String],
                                 "\(language).lproj/Localizable.strings did not parse")
        return dict
    }

    private func swiftSources() throws -> [(name: String, text: String)] {
        let files = FileManager.default.enumerator(at: Self.appDir, includingPropertiesForKeys: nil)?
            .compactMap { $0 as? URL }
            .filter { $0.pathExtension == "swift" } ?? []
        return try files.map { ($0.lastPathComponent, try String(contentsOf: $0, encoding: .utf8)) }
    }

    /// One Arabic screen read "5 غير مدفوع" under "٥١٥" and "١٢٠ g" beside
    /// "180 غ": formatters that ignored the app's locale beside ones that
    /// followed it, and a literal " g" that is English on every screen.
    /// `L10n.format` and `L10n.grams` go through one locale (Western digits,
    /// the language's words). A deliberate exception names its locale.
    func testNumbersAreWrittenInTheAppsLanguage() throws {
        var bare: [String] = [], grams: [String] = []
        for (name, text) in try swiftSources() where name != "L10n.swift" {
            for (i, line) in text.components(separatedBy: "\n").enumerated() {
                if line.contains("String(format: L10n.tr("), !line.contains("locale:") { bare.append("\(name):\(i + 1)") }
                // `.formatted` with no locale reads the SYSTEM locale — a Saudi
                // phone's ar_SA writes ٠–٩ whatever the app's language.
                if line.range(of: #"\.formatted\((\)|date:|\.number|\.relative)"#, options: .regularExpression) != nil,
                   !line.contains("locale") { bare.append("\(name):\(i + 1)") }
                if line.range(of: #"\) g"|"g"\)|unit: "[a-z%]+""#, options: .regularExpression) != nil { grams.append("\(name):\(i + 1)") }
                if line.range(of: #"(^|[^A-Za-z])Text\((String\(|.*String\.init)"#, options: .regularExpression) != nil { bare.append("\(name):\(i + 1)") }
            }
        }
        XCTAssertEqual(bare, [], "use L10n.format, which writes the numbers in the app's language")
        XCTAssertEqual(grams, [], "use L10n.grams / L10n.tr(\"unit.…\") — a unit is a word in Arabic")
    }

    /// Arabic words, Western digits — the Saudi convention and the desktop's
    /// rule (`test/arabic-numerals.test.js`). A bare `ar` locale writes ٠–٩.
    func testArabicWritesWesternDigits() {
        let before = L10n.currentLanguage
        defer { L10n.setLanguage(before) }
        L10n.setLanguage(.ar)
        let arabicIndic = CharacterSet(charactersIn: "٠١٢٣٤٥٦٧٨٩٫٬")
        let samples = [
            L10n.grams(640),
            515.formatted(.number.locale(L10n.locale)),
            Date(timeIntervalSince1970: 1_791_000_000).formatted(.dateTime.day().month().locale(L10n.locale)),
            String(format: "%d", locale: L10n.locale, 7),
        ]
        for s in samples {
            XCTAssertNil(s.rangeOfCharacter(from: arabicIndic), "Arabic-Indic digits in \(s)")
        }
        XCTAssertTrue(L10n.grams(640).hasSuffix("غ"), "the unit stays Arabic")
    }

    func testEnglishAndArabicHoldTheSameKeys() throws {
        let en = Set(try table("en").keys), ar = Set(try table("ar").keys)
        XCTAssertEqual(en.subtracting(ar).sorted(), [], "in English, missing from Arabic")
        XCTAssertEqual(ar.subtracting(en).sorted(), [], "in Arabic, missing from English")
    }

    func testEveryKeyTheAppAsksForExists() throws {
        // A missing key does not crash — NSLocalizedString hands back the key,
        // and the screen shows `pair.verify.ok` to a customer.
        let en = try table("en")
        let pattern = try NSRegularExpression(pattern: #"L10n\.tr\("([a-z0-9_.]+)"\)"#)
        var missing: [String] = []
        for (name, text) in try swiftSources() {
            let range = NSRange(text.startIndex..., in: text)
            for match in pattern.matches(in: text, range: range) {
                let key = String(text[Range(match.range(at: 1), in: text)!])
                if en[key] == nil { missing.append("\(name): \(key)") }
            }
        }
        XCTAssertEqual(missing, [])
    }

    func testTheTwoLanguagesTakeTheSameArguments() throws {
        // `String(format:)` with a translation that expects different
        // arguments is not a wrong word, it is a crash or a garbage number.
        let en = try table("en"), ar = try table("ar")
        let spec = try NSRegularExpression(pattern: #"%(\d+\$)?[@dfs]"#)
        func specs(_ s: String) -> [String] {
            spec.matches(in: s, range: NSRange(s.startIndex..., in: s))
                .map { String(s[Range($0.range, in: s)!]).replacingOccurrences(of: #"\d+\$"#, with: "", options: .regularExpression) }
                .sorted()
        }
        var mismatched: [String] = []
        for (key, english) in en {
            guard let arabic = ar[key] else { continue }
            if specs(english) != specs(arabic) { mismatched.append(key) }
        }
        XCTAssertEqual(mismatched.sorted(), [])
    }

    /// The Mac's other seven languages. Each holds every English key (a
    /// key it lacks would read in English, through `L10n.tr`'s fallback, but
    /// the table is meant to be whole) and asks for the same arguments: a
    /// translation that takes different ones is a crash, not a wrong word.
    func testEveryOtherLanguageIsWholeAndTakesTheSameArguments() throws {
        let en = try table("en")
        let spec = try NSRegularExpression(pattern: #"%(\d+\$)?(@|ld|lld|d|f|s)"#)
        func specs(_ s: String) -> [String] {
            spec.matches(in: s, range: NSRange(s.startIndex..., in: s))
                .map { String(s[Range($0.range, in: s)!]).replacingOccurrences(of: #"\d+\$"#, with: "", options: .regularExpression) }
                .sorted()
        }
        for language in AppLanguage.allCases.compactMap(\.bundleCode) where !["en", "ar"].contains(language) {
            let other = try table(language)
            XCTAssertEqual(Set(en.keys).subtracting(other.keys).sorted(), [], "in English, missing from \(language)")
            XCTAssertEqual(Set(other.keys).subtracting(en.keys).sorted(), [], "in \(language), not in English")
            let mismatched = en.keys.filter { key in other[key].map { specs($0) != specs(en[key]!) } ?? false }
            XCTAssertEqual(mismatched.sorted(), [], "\(language) takes different arguments")
        }
    }

    /// A key a language does not hold reads in English, never as the key.
    func testAMissingKeyFallsBackToEnglish() {
        let before = L10n.currentLanguage
        defer { L10n.setLanguage(before) }
        L10n.setLanguage(.de)
        XCTAssertEqual(L10n.tr("no.such.key.anywhere"), "no.such.key.anywhere")
        XCTAssertFalse(L10n.tr("tab.orders").isEmpty)
        XCTAssertNotEqual(L10n.tr("tab.orders"), "tab.orders")
    }

    /// What the shop sends stays in the two languages its documents are
    /// written in.
    func testDocumentsGoOutInEnglishOrArabic() {
        let before = L10n.currentLanguage
        defer { L10n.setLanguage(before) }
        L10n.setLanguage(.ja)
        XCTAssertEqual(L10n.contentLanguage, "en")
        L10n.setLanguage(.ar)
        XCTAssertEqual(L10n.contentLanguage, "ar")
    }

    /// Screens that are fully translated, and must stay so. A literal English
    /// label added to one of these fails here, by file and by line. Add a
    /// screen to the list when it is done; never take one off.
    static let translatedScreens: Set<String> = [
        "PairingView.swift",
        "OrdersView.swift",
        "NewOrderSheet.swift",
        "OrderDetailPage.swift",
        "JobCard.swift",
        "SpoolDetailPage.swift",
        "QueueView.swift",
        "IntakeView.swift",
        "ClientsView.swift",
        "MachinesView.swift",
        "AddSpoolSheet.swift",
        "ProductBarcodeScanner.swift",
        "BarcodeScannerView.swift",
        "SettingsView.swift",
        "SettingsIndex.swift",
        "LogWasteSheet.swift",
        "ContentView.swift",
        "InventoryView.swift",
        "CloudSignInSheet.swift",
        "DashboardView.swift",
        "QuoteSheet.swift",
        "ExpenseSheet.swift",
        "WriteNFCTagSheet.swift",
        "ConnectionBanner.swift",
        "QuoteCard.swift",
        "DiagnosticsSheet.swift",
    ]

    func testTranslatedScreensHaveNoEnglishLeftInThem() throws {
        let literal = try NSRegularExpression(pattern:
            #"\b(Text|Label|Button|TextField|SecureField|Toggle|Stepper|DisclosureGroup|Section|Picker|ContentUnavailableView|navigationTitle|alert|confirmationDialog|Link|LabeledContent)\("[A-Za-z]"#)
        var found: [String] = []
        for (name, text) in try swiftSources() where Self.translatedScreens.contains(name) {
            for (number, line) in text.split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
                let l = String(line)
                if literal.firstMatch(in: l, range: NSRange(l.startIndex..., in: l)) != nil {
                    found.append("\(name):\(number + 1): \(l.trimmingCharacters(in: .whitespaces))")
                }
            }
        }
        XCTAssertEqual(found, [], "hard-coded English on a translated screen")
    }

    func testArabicCountsTakeTheirOwnForms() {
        // Arabic has a form for two and another for eleven and up; "%d بكرات"
        // is right only from three to ten. The rules live in
        // Localizable.stringsdict, and the LOCALE picks which one applies — so
        // with the device in English and the app in Arabic, formatting with
        // the device's locale gave "إضافة 2 بكرة". `L10n.count` is the fix.
        L10n.setLanguage(.ar)
        defer { L10n.setLanguage(.system) }
        func add(_ n: Int) -> String { L10n.count("spool.add.n", n) }
        XCTAssertEqual(add(1), "إضافة بكرة واحدة")
        XCTAssertEqual(add(2), "إضافة بكرتين")
        // The digits are the locale's too, so the word is what is checked.
        XCTAssertTrue(add(5).hasSuffix(" بكرات"), add(5))
        XCTAssertTrue(add(11).hasSuffix(" بكرة"), add(11))
        // The review of Dec 2 (M10): counts on Reports and Success rate.
        XCTAssertEqual(L10n.count("reports.jobs", 1), "طلب واحد")
        XCTAssertEqual(L10n.count("reports.jobs", 2), "طلبان")
        XCTAssertTrue(L10n.count("reports.cash.total", 6).hasSuffix(" أشهر"))
        XCTAssertEqual(L10n.count("success.cancelled", 2), "طلبان ملغيان غير محسوبين")
        // The strip of a phone with changes waiting read "3 تغيير" (Dec 7).
        XCTAssertEqual(L10n.count("sync.pending", 1), "تغيير واحد على هذا الهاتف، بانتظار الماك.")
        XCTAssertTrue(L10n.count("sync.pending", 3).hasSuffix(" تغييرات على هذا الهاتف، بانتظار الماك."))
        L10n.setLanguage(.en)
        // "3 change(s) on this phone" (Dec 7).
        XCTAssertEqual(L10n.count("sync.pending", 1), "1 change on this phone, waiting for the Mac.")
        XCTAssertEqual(L10n.count("sync.pending", 3), "3 changes on this phone, waiting for the Mac.")
        XCTAssertEqual(L10n.count("spool.add.n", 1), "Add 1 spool")
        XCTAssertEqual(L10n.count("reports.jobs", 1), "1 job")
        XCTAssertEqual(L10n.count("reports.cash.total", 1), "1 month")
        XCTAssertEqual(L10n.count("reports.cash.total", 6), "6 months")
        XCTAssertEqual(L10n.count("spool.add.n", 3), "Add 3 spools")
    }

    /// "متأخر 3 يومًا" (Dev Hub, Dec 24): each counted text at 1, 2, 3, 10, 11 and
    /// 100, where Arabic changes the word.
    @MainActor
    func testEveryCountedArabicTextChangesItsWord() {
        L10n.setLanguage(.ar)
        defer { L10n.setLanguage(.system) }
        let texts: [(String, (Int) -> String, [String])] = [
            ("days overdue", { MoneyBlock.owedNote(owed: 5, overdue: true, days: $0) ?? "" },
             ["يومًا واحدًا", "يومين", "3 أيام", "10 أيام", "11 يومًا", "100 يوم"].map { "الدفعة متأخرة " + $0 }),
            ("days late", { L10n.format("job.days_late", $0) },
             ["متأخر يومًا واحدًا", "متأخر يومين", "متأخر 3 أيام", "متأخر 10 أيام", "متأخر 11 يومًا", "متأخر 100 يوم"]),
            ("owed", { L10n.format("owed.total", "90 SAR", $0) },
             ["90 SAR مستحقة على طلب واحد", "90 SAR مستحقة على طلبين", "90 SAR مستحقة على 3 طلبات",
              "90 SAR مستحقة على 10 طلبات", "90 SAR مستحقة على 11 طلبًا", "90 SAR مستحقة على 100 طلب"]),
            ("window", { L10n.format("orders.window.count", 1, $0) },
             ["1 من طلب واحد", "1 من طلبين", "1 من 3 طلبات", "1 من 10 طلبات", "1 من 11 طلبًا", "1 من 100 طلب"]),
            ("payments overdue", { L10n.format("today.past_payment", $0) },
             ["دفعة واحدة متأخرة", "دفعتان متأخرتان", "3 دفعات متأخرة", "10 دفعات متأخرة", "11 دفعة متأخرة", "100 دفعة متأخرة"]),
            ("waiting list", { L10n.count("pulse.waiting", $0) },
             ["شخص واحد", "شخصان", "3 أشخاص", "10 أشخاص", "11 شخصًا", "100 شخص"].map { $0 + " في قائمة الانتظار" }),
            ("pieces", { L10n.format("calc.share.each", $0, "5 SAR") },
             ["لقطعة واحدة", "لقطعتين", "لعدد 3 قطع", "لعدد 10 قطع", "لعدد 11 قطعة", "لعدد 100 قطعة"].map { $0 + " — 5 SAR للقطعة" }),
            ("care", { L10n.format("care.days_left", $0) },
             ["باقٍ يوم واحد", "باقٍ يومان", "باقٍ 3 أيام", "باقٍ 10 أيام", "باقٍ 11 يومًا", "باقٍ 100 يوم"]),
            ("held", { L10n.format("move.note.due_extended", $0, "X") },
             ["يومًا واحدًا", "يومين", "3 أيام", "10 أيام", "11 يومًا", "100 يوم"].map { "تم تمديد تاريخ التسليم \($0) بسبب الإيقاف: الآن X." }),
            ("vault", { L10n.format("vault.usage", "a", "b", $0) },
             ["ملف واحد", "ملفان", "3 ملفات", "10 ملفات", "11 ملفًا", "100 ملف"].map { "a من b · \($0)" }),
        ]
        // Foundation isolates a ready-made part ("90 SAR") by itself: not looked at.
        let bare = { (s: String) in s.filter { !"\u{2068}\u{2069}".contains($0) } }
        for (name, say, want) in texts { XCTAssertEqual([1, 2, 3, 10, 11, 100].map { bare(say($0)) }, want, name) }
        // None: the figure and its word, never a blank.
        XCTAssertEqual(bare(L10n.format("owed.total", "0 SAR", 0)), "0 SAR مستحقة على 0 طلب")
        XCTAssertEqual(L10n.format("orders.window.count", 0, 0), "0 من 0 طلب")
        for (key, word) in [("inventory.whole.count", "بكرة"), ("clients.window.count", "عميل"), ("library.found", "نتيجة"),
                            ("library.swaps", "تبديل"), ("vault.links.used", "تنزيل")] {
            XCTAssertEqual(L10n.format(key, 0), "0 " + word, key)
        }
        XCTAssertEqual(bare(L10n.format("vault.usage", "a", "b", 0)), "a من b · 0 ملف")
    }

    /// No Arabic text with a counted word is left with one fixed form. A text
    /// here either has its forms or puts the number after a colon.
    func testNoArabicTextCountsWithOneFixedWord() throws {
        let ar = try table("ar")
        let forms = try XCTUnwrap(NSDictionary(contentsOf: Self.appDir.appending(path: "Resources/ar.lproj/Localizable.stringsdict")) as? [String: Any])
        let counted = try NSRegularExpression(pattern: "%(?:[0-9]\\$)?l*d (?:يوم|أيام|طلب|بكر|قطع|ملف|صور|مر[ةا]|منتج|عمل?اء|عميل|دقي?ق|إصدار|تنزيل|مشكل|أحرف|حرف|نتيج|نتائج|تبديل|شهر|أشهر|أسبوع|أسابيع|شخص|أشخاص)")
        for (key, text) in ar where forms[key] == nil {
            let hit = counted.firstMatch(in: text, range: NSRange(text.startIndex..., in: text))
            XCTAssertNil(hit, "\(key): \(text)")
        }
    }

    func testTheModelsFileStaysCompilableOnItsOwn() throws {
        // `scripts/ios-contract-decode.swift` compiles KhaytModels.swift ALONE
        // against live server responses. Translating an error in place once
        // made it reach for `L10n`, and the contract check stopped compiling.
        let models = try String(contentsOf: Self.appDir.appending(path: "Models/KhaytModels.swift"), encoding: .utf8)
        let code = models.split(separator: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
        XCTAssertFalse(code.contains { $0.contains("L10n.") },
                       "KhaytModels.swift uses L10n; put the words in an extension elsewhere")
    }

    /// The app is خيط in Arabic letters (Turki, Nov 10 2026), and the cloud
    /// is "سحابة خيط". But خيط is also the Arabic for filament: an Arabic
    /// line once read "open filament". So:
    /// - no Arabic line writes "Khayt" in Latin letters, the home-screen
    ///   name included (CFBundleDisplayName in ar InfoPlist.strings);
    /// - a line whose English says "Khayt Cloud" says "سحابة خيط";
    /// - a line that also talks about filament or spools names the app as
    ///   "تطبيق خيط", never a bare خيط that could be read as the filament;
    /// - a bare خيط in a line that is not about filament is the app's name,
    ///   so its English must name Khayt too: filament words stay where the
    ///   English means filament (these keys).
    func testArabicWritesTheAppInArabicLettersAndNeverAsFilament() throws {
        let filament: Set<String> = [
            "settings.notify.low_stock", "notify.low_stock.title", "spool.detail.filament",
            "spool.detail.adjust.body", "spool.lookup.body", "spool.quantity.one", "order.field.filament",
            "feed.empty.sub", "Filament left", "Queue, late jobs, low filament",
            "calc.add_colour", "calc.filament", "calc.no_spool",
            "shop.hint",  // the shopping list: "every filament at or under its reorder point"
        ]
        // The home-screen name is localised too (ar InfoPlist.strings), so
        // "Settings → خيط" matches what iOS lists; nothing keeps the Latin name.
        // Except a repository's name, which is typed as it is on GitHub: the
        // helper posts the proof code in KhaytApp/Khayt (Report a problem or idea).
        let latinAllowed: Set<String> = ["beta.proof.body"]
        let ios = Self.appDir.deletingLastPathComponent()
        let tables = ["KhaytCompanion/Resources/%@.lproj/Localizable.strings", "KhaytCompanion/Resources/%@.lproj/InfoPlist.strings",
                      "KhaytWidget/%@.lproj/Localizable.strings", "KhaytAlerts/%@.lproj/Localizable.strings"]
        var problems: [String] = []
        var brandLines = 0
        let infoPlistEnglish = NSDictionary(contentsOf: Self.appDir.appending(path: "Resources/Info.plist")) as? [String: Any] ?? [:]
        for table in tables {
            let ar = try XCTUnwrap(NSDictionary(contentsOf: ios.appending(path: String(format: table, "ar"))) as? [String: String], table)
            let en = try XCTUnwrap(NSDictionary(contentsOf: ios.appending(path: String(format: table, "en"))) as? [String: String], table)
            for (key, value) in ar {
                // InfoPlist keys with no English line (the home-screen name) fall back to Info.plist.
                let english = en[key] ?? (infoPlistEnglish[key] as? String) ?? key
                let mentionsApp = english.replacingOccurrences(of: "Khayt Cloud", with: "").contains("Khayt")
                let aboutFilament = filament.contains(key) || english.range(of: "filament|spool", options: [.regularExpression, .caseInsensitive]) != nil
                let unqualified = value.replacingOccurrences(of: "سحابة خيط", with: "").replacingOccurrences(of: "تطبيق خيط", with: "")
                if value.contains("Khayt") && !latinAllowed.contains(key) { problems.append("\(key): Latin Khayt") }
                if english.contains("Khayt Cloud") && !value.contains("سحابة خيط") { problems.append("\(key): the cloud is سحابة خيط") }
                if mentionsApp && aboutFilament && !value.contains("تطبيق خيط") && !latinAllowed.contains(key) {
                    problems.append("\(key): next to filament, the app is تطبيق خيط")
                }
                if unqualified.contains("خيط") && !aboutFilament && !mentionsApp {
                    problems.append("\(key): خيط where the English names neither the app nor filament")
                }
                if value.contains("خيط") && (mentionsApp || english.contains("Khayt Cloud")) { brandLines += 1 }
            }
        }
        XCTAssertEqual(problems.sorted(), [])
        let infoPlist = NSDictionary(contentsOf: Self.appDir.appending(path: "Resources/ar.lproj/InfoPlist.strings")) as? [String: String]
        XCTAssertEqual(infoPlist?["CFBundleDisplayName"], "خيط", "the name under the icon, and in Settings")
        XCTAssertGreaterThan(brandLines, 40, "the rule still sees the app's name")
    }

    /// Every permission prompt the app can raise is in all nine languages,
    /// and the built app carries the translations (an `InfoPlist.strings`
    /// the build left out is a prompt in English on an Arabic phone).
    func testEveryPermissionPromptIsTranslatedAndShipped() throws {
        let plist = try XCTUnwrap(NSDictionary(contentsOf: Self.appDir.appending(path: "Resources/Info.plist")) as? [String: Any])
        let keys = plist.keys.filter { $0.hasSuffix("UsageDescription") }.sorted()
        XCTAssertTrue(keys.contains("NSCameraUsageDescription"))
        for language in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let url = Self.appDir.appending(path: "Resources/\(language).lproj/InfoPlist.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], "\(language): no InfoPlist.strings")
            for key in keys {
                XCTAssertFalse((table[key] ?? "").isEmpty, "\(language): \(key) untranslated")
            }
            XCTAssertNotNil(Bundle.main.path(forResource: "InfoPlist", ofType: "strings", inDirectory: nil, forLocalization: language),
                            "\(language): InfoPlist.strings is not in the built app")
        }
        let camera = try XCTUnwrap(plist["NSCameraUsageDescription"] as? String)
        for use in ["label", "barcode", "receipt", "print"] {
            XCTAssertTrue(camera.lowercased().contains(use), "the camera prompt does not mention \(use)s")
        }
    }
}
