import AppKit
import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// Help ▸ Report a problem or idea… (Figma 356:151, approved Dec 17). The
/// cloud's rules are `BetaThanksTests`; these hold the Mac's side of them.
struct BetaReportTests {

    /// The first group of every match.
    static func groups(_ pattern: String, in s: String) -> [String] {
        guard let re = try? NSRegularExpression(pattern: pattern) else { return [] }
        return re.matches(in: s, range: NSRange(s.startIndex..., in: s)).compactMap {
            Range($0.range(at: 1), in: s).map { String(s[$0]) }
        }
    }

    @MainActor @Test("the Help menu offers it beside Send Feedback, and it waits for the operator lock like the rest")
    func menu() throws {
        let menus = try LockRound3Tests.source("Menus.swift")
        let feedback = try #require(menus.range(of: #"Words.upfront("mac.feedback_menu")"#))
        let report = try #require(menus.range(of: #"Button(Words.upfront("mac.report_menu")) { shop.askToReport() }.disabled(shop.needsSignIn)"#))
        #expect(feedback.upperBound < report.lowerBound)
        let window = try LockRound3Tests.source("ShopWindow.swift")
        #expect(window.contains(".shopSheet(isPresented: $shop.reportingProblem) { ReportSheet(shop: shop) }"))
        let lock = try LockRound3Tests.source("OperatorLock.swift")
        #expect(lock.contains("reportingProblem = false; reportCapture = nil"), "a lock leaves the sheet and its picture up")
    }

    @MainActor @Test("the screenshot starts OFF, and on it shows the picture with the privacy line (Dev Hub, Dec 17)")
    func screenshotOff() throws {
        let sheet = try LockRound3Tests.source("ReportSheet.swift")
        #expect(sheet.contains("@State private var shot = false"))
        #expect(!sheet.contains("@State private var shot = true"))
        let on = try #require(sheet.range(of: "if shot, let png = shop.reportCapture?.png"))
        let preview = try #require(sheet.range(of: "Image(nsImage: image)", range: on.upperBound..<sheet.endIndex))
        let check = try #require(sheet.range(of: #"callIt("mac.report_shot_check")"#, range: preview.upperBound..<sheet.endIndex))
        #expect(check.lowerBound > preview.lowerBound)
        #expect(sheet.contains("let picture = shot ? shop.betaScreenshot() : nil"), "a picture left off is never sent")
    }

    @MainActor @Test("leaving for the web copies the words first, and the sheet has no line into the engine")
    func webAndEngine() throws {
        let sheet = try LockRound3Tests.source("ReportSheet.swift")
        #expect(sheet.contains("shop.openBetaWeb(copying: text)"))
        #expect(!sheet.contains("engine."), "a review scene that calls the engine counts against the JS ceiling")
        let mac = try LockRound3Tests.source("Shop+BetaReport.swift")
        #expect(mac.contains("Self.betaOpen(BetaThanks.webURL(version: betaVersion))"), "only app and version in the address")
    }

    @MainActor @Test("GitHub goes only when changed; an emptied link is unlinked with an explicit null (Fable, Dec 17)")
    func githubOnlyWhenChanged() throws {
        let sheet = try LockRound3Tests.source("ReportSheet.swift")
        #expect(sheet.contains("github: (g.isEmpty || g == me?.githubShown) ? nil : g,"))
        #expect(sheet.contains("if g.isEmpty, me?.githubShown != nil {"))
        #expect(sheet.contains("await shop.patchBetaMe(github: .some(nil), showGithub: false)"))
    }

    @MainActor @Test("a name ending in a full stop gets one, not two")
    func oneStop() {
        #expect(ReportSheet.oneStop("You’re on the list as Reem P..") == "You’re on the list as Reem P.")
        #expect(ReportSheet.oneStop("You’re on the list as Reem.") == "You’re on the list as Reem.")
    }

    @MainActor @Test("a screenshot under 2 MiB goes as it is; a bigger one goes as a JPEG under the cap")
    func fits() throws {
        // Noise, so the PNG is big and a JPEG of it is smaller.
        let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 300, pixelsHigh: 300, bitsPerSample: 8,
                                                samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                                colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        var seed: UInt64 = 42
        for i in 0..<(rep.bytesPerRow * 300) {
            seed = seed &* 6364136223846793005 &+ 1442695040888963407
            rep.bitmapData![i] = UInt8(truncatingIfNeeded: seed >> 33)
        }
        let png = try #require(rep.representation(using: .png, properties: [:]))
        #expect(Shop.fitScreenshot(png) == png)
        let squeezed = try #require(Shop.fitScreenshot(png, max: png.count - 1))
        #expect(squeezed.count < png.count && squeezed.starts(with: [0xFF, 0xD8]), "a JPEG")
        #expect(Shop.fitScreenshot(Data([1, 2, 3]), max: 1) == nil, "not a picture: nothing")
    }

    @MainActor @Test("every word it says is said in every language, with the same placeholders")
    func words() async throws {
        let engine = OperatorLockTests.sharedEngine
        let sheet = try LockRound3Tests.source("ReportSheet.swift") + (try LockRound3Tests.source("Shop+BetaReport.swift"))
            + (try LockRound3Tests.source("Menus.swift"))
        let keys = Set(Self.groups(#""(mac\.report_[a-z_]+)""#, in: sheet))
            .filter { !$0.hasSuffix("_") }
            .union(BetaThanks.Kind.allCases.map { "mac.report_kind_" + $0.rawValue })
        #expect(keys.count > 40)
        let english = Words(); await english.load("en", engine: engine)
        for lang in Words.supported.sorted() {
            let w = Words(); await w.load(lang, engine: engine)
            for key in keys {
                #expect(w.callIt(key) != key, "\(lang) \(key)")
                let want = Set(Self.groups(#"\{(\w+)\}"#, in: english.callIt(key)))
                let have = Set(Self.groups(#"\{(\w+)\}"#, in: w.callIt(key)))
                #expect(want == have, "\(lang) \(key)")
            }
        }
        #expect(english.callIt("mac.report_menu") == "Report a problem or idea\u{2026}", "the contract's label")
    }
}
