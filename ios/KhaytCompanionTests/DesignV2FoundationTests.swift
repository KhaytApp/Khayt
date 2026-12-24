import XCTest
import SwiftUI
@testable import KhaytCompanion

/// The design's foundation (`design/ios-v2/`) is in the app, not only in the doc.
final class DesignV2FoundationTests: XCTestCase {

    func testTheWebsiteFacesAreBundledAndRegistered() {
        // UIAppFonts names the files; a missing or misnamed one fails silently
        // at runtime, falling back to the system face everywhere.
        for name in KhaytType.allNames {
            XCTAssertNotNil(UIFont(name: name, size: 17), name)
        }
        // 8 website faces + 4 IBM Plex Sans Arabic (every face in Arabic).
        XCTAssertEqual(KhaytType.allNames.count, 12)
    }

    func testBigSizesDrawInTheDisplayFace() {
        XCTAssertEqual(KhaytType.displayName(.bold), "Archivo-ExtraBold")
        XCTAssertEqual(KhaytType.postScriptName(.medium), "HankenGrotesk-Medium")
        XCTAssertEqual(KhaytType.monoName(.regular), "JetBrainsMono-Regular")
    }

    private func hex(_ c: Color, _ style: UIUserInterfaceStyle) -> String {
        let ui = UIColor(c).resolvedColor(with: UITraitCollection(userInterfaceStyle: style))
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        ui.getRed(&r, green: &g, blue: &b, alpha: &a)
        return String(format: "%02X%02X%02X", Int((r * 255).rounded()), Int((g * 255).rounded()), Int((b * 255).rounded()))
    }

    func testThePaletteIsTheRedesignsAndTheMacs() {
        // The same numbers as the Mac's Palette.swift / Surface.swift (#2183).
        XCTAssertEqual(hex(KhaytDesign.ground, .dark), "06182F")
        XCTAssertEqual(hex(KhaytDesign.ground, .light), "F6F8F8")
        XCTAssertEqual(hex(KhaytDesign.brand, .dark), "6FB0FF", "the design's brand/primary dark (a11y, Dec 1)")
        XCTAssertEqual(hex(KhaytDesign.brand, .light), "216DCA")
        XCTAssertEqual(hex(KhaytDesign.surface, .dark), "0D2444")
        XCTAssertEqual(hex(KhaytDesign.surface, .light), "FFFFFF")
        XCTAssertEqual(hex(KhaytDesign.text, .dark), "EAF2FB")
        XCTAssertEqual(hex(KhaytDesign.thread, .light), "F2A541")
    }

    /// Turki, Dec 25 2026: lighter small text and lines in dark, on every
    /// screen at once, the widgets too. Light mode did not change.
    func testSmallTextAndLinesAreEasyToSeeInDark() {
        for c in [KhaytDesign.note, KhaytDesign.textMuted, PrintActivityLook.note] { XCTAssertEqual(hex(c, .dark), "CDDBEB") }
        for c in [KhaytDesign.hairline, PrintActivityLook.track] { XCTAssertEqual(hex(c, .dark), "3D5069") }
        XCTAssertEqual(hex(KhaytDesign.note, .light), "5A636D")
        XCTAssertEqual(hex(KhaytDesign.textMuted, .light), "606872")
        XCTAssertEqual(hex(KhaytDesign.hairline, .light), "E3E6E8")
        for paper in [KhaytDesign.ground, KhaytDesign.surface, KhaytDesign.sunk, KhaytDesign.well] {
            XCTAssertGreaterThan(contrast(KhaytDesign.note, paper), 6.5, hex(paper, .dark))
        }
        XCTAssertGreaterThan(contrast(KhaytDesign.hairline, KhaytDesign.surface), 1.8)
        XCTAssertGreaterThan(contrast(KhaytDesign.text, KhaytDesign.note), 1.1, "a title is still the brighter one")
    }

    /// WCAG contrast of two colours in dark.
    private func contrast(_ a: Color, _ b: Color) -> Double {
        func light(_ c: Color) -> Double {
            let n = UInt32(hex(c, .dark), radix: 16) ?? 0
            let p = [16, 8, 0].map { s -> Double in
                let v = Double((n >> UInt32(s)) & 0xFF) / 255
                return v <= 0.03928 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
            }
            return 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
        }
        let x = light(a), y = light(b)
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }

    func testStagesTakeTheSharedColours() {
        // Turki, Nov 11, every app: printing AMBER (warn amber as ink, on the
        // amber wash), QC and hold violet, done and paid GREEN, pending and
        // post quiet.
        XCTAssertEqual(hex(KhaytDesign.statusColor(for: "printing"), .dark), "E0A73C")
        XCTAssertEqual(hex(KhaytDesign.statusColor(for: "printing"), .light), "8A5A0B")
        XCTAssertEqual(hex(KhaytDesign.statusSoft(for: "printing"), .light), "FDF1DE")
        XCTAssertEqual(hex(KhaytDesign.statusSoft(for: "printing"), .dark), "3A2C14")
        XCTAssertEqual(hex(KhaytDesign.statusColor(for: "qc"), .dark), "B49CFF")
        XCTAssertEqual(hex(KhaytDesign.statusColor(for: "on_hold"), .dark), "B49CFF")
        XCTAssertEqual(hex(KhaytDesign.statusColor(for: "completed"), .dark), "34D27A")
        XCTAssertEqual(hex(KhaytDesign.statusColor(for: "completed"), .light), "13803F")
        XCTAssertEqual(hex(KhaytDesign.statusColor(for: "pending"), .dark), "A9B8CF")
        XCTAssertEqual(hex(KhaytDesign.statusColor(for: "pending"), .light), "5E6C84")
        XCTAssertEqual(hex(KhaytDesign.statusSoft(for: "pending"), .light), "EDF0F4")
        XCTAssertEqual(hex(KhaytDesign.statusSoft(for: "pending"), .dark), "3A4658")
        XCTAssertEqual(hex(KhaytDesign.statusColor(for: "post"), .dark), "8AA4C2")
        // Rails stay rare: only printing and QC.
        XCTAssertEqual(["pending", "printing", "post", "qc", "completed"].filter(KhaytDesign.isRailed), ["printing", "qc"])
    }

    func testInitialsTakeTwoLettersInTheNamesOwnScript() {
        XCTAssertEqual(Initials.of("Noura Al-Saud"), "NA")
        XCTAssertEqual(Initials.of("Acme"), "A")
        XCTAssertEqual(Initials.of("  (Studio) Rawa "), "SR")
        XCTAssertEqual(Initials.of("نورة السعود"), "نا")
        XCTAssertEqual(Initials.of(""), "?")
    }

    /// The widget extension carries its own copies of the faces it draws in
    /// (a widget cannot use the app's registered fonts). Its UIAppFonts must
    /// name files that are there, and those files must be the faces
    /// `PrintActivityLook` asks for by name, or the Lock Screen falls back
    /// to the system font without a word.
    func testTheWidgetBundlesTheFacesItAsksFor() throws {
        let widget = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()      // KhaytCompanionTests
            .deletingLastPathComponent()      // ios
            .appendingPathComponent("KhaytWidget")
        let plist = try XCTUnwrap(NSDictionary(contentsOf: widget.appendingPathComponent("Info.plist")))
        let files = try XCTUnwrap(plist["UIAppFonts"] as? [String])
        var names: Set<String> = []
        for file in files {
            let data = try Data(contentsOf: widget.appendingPathComponent("Fonts").appendingPathComponent(file))
            let font = try XCTUnwrap(CGDataProvider(data: data as CFData).flatMap(CGFont.init), file)
            names.insert(try XCTUnwrap(font.postScriptName as String?, file))
        }
        XCTAssertEqual(names, Set(PrintActivityLook.faces))
        // And the app registers every one of them too: the app compiles these
        // views for its own tests and previews.
        for name in PrintActivityLook.faces {
            XCTAssertNotNil(UIFont(name: name, size: 12), name)
        }
    }

    /// JetBrains Mono has no Arabic: in Arabic, the mono labels take the
    /// Arabic face, IBM Plex Sans Arabic (spaced letter by letter otherwise),
    /// and positive letter-spacing is dropped, which pulled joined letters apart.
    func testArabicNeverSetsWordsInTheMonoFace() {
        let before = L10n.currentLanguage
        defer { L10n.setLanguage(before) }
        L10n.setLanguage(.en)
        XCTAssertEqual(Font.khaytMono(12), .custom("JetBrainsMono-Medium", size: 11.5, relativeTo: .caption))
        L10n.setLanguage(.ar)
        XCTAssertEqual(Font.khaytMono(12), .custom(KhaytType.arabicName(.medium), size: 11.5, relativeTo: .caption))
        XCTAssertEqual(Font.khayt(14), .custom("IBMPlexSansArabic-Regular", size: 15, relativeTo: .body))
        XCTAssertEqual(Font.khaytDisplay(30), .custom("IBMPlexSansArabic-Bold", size: 28, relativeTo: .title))
        XCTAssertNotEqual(Font.khaytMono(12), .custom("JetBrainsMono-Medium", size: 11.5, relativeTo: .caption))
    }

    /// In Arabic every face is IBM Plex Sans Arabic (Turki, Nov 11: one Arabic
    /// font on every app); English keeps the website's three. The Arabic face
    /// is registered, really has Arabic letters, and has Latin for names and
    /// references set inside Arabic text.
    func testArabicUsesIBMPlexSansArabicEverywhere() throws {
        for w: Font.Weight in [.regular, .medium, .semibold, .bold] {
            XCTAssertTrue(KhaytType.textName(w, arabic: true).hasPrefix("IBMPlexSansArabic-"))
            XCTAssertEqual(KhaytType.textName(w, arabic: false), KhaytType.postScriptName(w))
            XCTAssertEqual(KhaytType.titleName(w, arabic: true), "IBMPlexSansArabic-Bold")
            XCTAssertEqual(KhaytType.titleName(w, arabic: false), KhaytType.displayName(w))
        }
        for name in ["IBMPlexSansArabic-Regular", "IBMPlexSansArabic-Medium", "IBMPlexSansArabic-SemiBold", "IBMPlexSansArabic-Bold"] {
            XCTAssertTrue(KhaytType.allNames.contains(name), name)
            let font = try XCTUnwrap(UIFont(name: name, size: 14), "\(name) is not registered")
            let set = CTFontCopyCharacterSet(font as CTFont) as CharacterSet
            XCTAssertTrue(set.contains(Unicode.Scalar(0x0628)!), "\(name) has no Arabic")
            XCTAssertTrue(set.contains(Unicode.Scalar(0x0053)!), "\(name) has no Latin")
        }
        XCTAssertEqual(PrintActivityLook.arabicName(.semibold), "IBMPlexSansArabic-SemiBold")
    }

    /// The Live Activity draws the same amber bar as the app and the widget,
    /// and says "printing" in the warn amber, never the old live green.
    func testTheLiveActivityPrintsInAmber() throws {
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("KhaytWidget/PrintActivityViews.swift"), encoding: .utf8)
        XCTAssertTrue(src.contains("case .printing: attention"))
        XCTAssertTrue(src.contains("phase == .printing ? thread : tone(phase)"))
        XCTAssertEqual(src.components(separatedBy: "PrintActivityLook.bar(state.phase)").count - 1, 2, "both bars use bar(_:)")
    }
}

/// C2 (Figma 455:2): six text styles on Dynamic Type, two radii.
final class C2TypeScaleTests: XCTestCase {
    func testEveryOlderSizeLandsOnTheSix() {
        let used: [CGFloat] = [9.5, 10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5, 14, 14.5, 15, 15.5, 16, 16.5,
                               17, 18, 19, 20, 21, 22, 24, 26, 28, 30]
        for size in used { XCTAssertTrue(KhaytScale.sizes.contains(KhaytScale.snap(size)), "\(size)") }
        XCTAssertEqual(KhaytScale.snap(16), 17, "a job's title moves to the headline")
        XCTAssertEqual(KhaytScale.snap(12), 13)
        XCTAssertEqual(KhaytScale.snap(14), 15)
        XCTAssertEqual(KhaytScale.snap(44), 44, "a hero figure keeps its size")
        for size: CGFloat in [10.5, 11, 12, 12.5, 13, 14, 15] {
            XCTAssertTrue(KhaytScale.sizes.contains(KhaytScale.snapMono(size)), "\(size)")
        }
    }

    func testTheRolesAreTheFramesStyles() {
        XCTAssertEqual(KhaytTextRole.allCases.map(\.size), [28, 22, 17, 15, 13, 11.5])
        XCTAssertEqual(KhaytTextRole.headline.textStyle, .headline)
        XCTAssertEqual(KhaytTextRole.eyebrow.textStyle, .caption2)
        XCTAssertEqual(KhaytTextRole.allCases.map(\.size).sorted(), KhaytScale.sizes)
    }

    func testTwoRadii() {
        XCTAssertEqual(KhaytDesign.radiusControl, 12)
        XCTAssertEqual(KhaytDesign.radiusCard, 18)
        XCTAssertEqual(Set([KhaytDesign.radiusSM, KhaytDesign.radiusMD, KhaytDesign.radiusLG, KhaytDesign.radiusXL]),
                       [12, 18])
    }
}
