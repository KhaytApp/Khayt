import AppKit
import SwiftUI
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// The S1 Payment plan sheet (Mac Figma page 47, 365:221): A the plan, B over what is owed with a
/// covered and an older ticked row, C Record payment on a row, in en/ar × light/dark, through a
/// never-shown offscreen `NSHostingView`, photographed flat (a scroll view photographs blank).
/// Writes only when `KHAYT_SNAPSHOT_DIR` is set. Sample figures only.
@Suite(.serialized) @MainActor
struct PaymentPlanSnapshots {
    static func row(_ id: String, _ amount: Double, _ due: String, paid: Bool = false, recorded: Bool = false,
                    paidAt: String? = nil, method: String? = nil) -> JSONValue {
        var o: [String: JSONValue] = ["id": .string(id), "amount": .number(amount), "dueDate": .string(due),
                                      "note": .string(""), "paid": .bool(paid), "paidAt": paidAt.map(JSONValue.string) ?? .null]
        if recorded { o["recorded"] = .bool(true) }
        if let method { o["method"] = .string(method) }
        return .object(o)
    }

    static func state(price: Double, paid: Double, base: Double, rows: [JSONValue], owed: Double) -> (PlanContext, [PlanDraftRow]) {
        let before: [String: JSONValue] = ["id": .string("J-1025"), "price": .number(price), "paidAmount": .number(paid),
                                           "instalmentBase": .number(base), "instalments": .array(rows)]
        return (PlanContext(before: before, owedNow: owed, currency: "SAR"), PlanDraftRow.rows(of: before))
    }

    @Test("the plan sheet, over what is owed, and Record payment on a row")
    func screens() async throws {
        guard let dir = SnapshotTests.outputDir else { return }
        let job = try PaymentPlanTests.order("J-1025", price: 2120, paid: 1373.34)
        let a = Self.state(price: 2120, paid: 1373.34, base: 1000, rows: [
            Self.row("A", 373.34, "2026-12-18", paid: true, recorded: true, paidAt: "2026-11-18", method: "mada"),
            Self.row("B", 373.33, "2027-01-18"), Self.row("C", 373.33, "2027-02-18"),
        ], owed: 746.66)
        let b = Self.state(price: 2000, paid: 1000, base: 0, rows: [
            Self.row("A", 500, "2026-11-03", paid: true, paidAt: "2026-11-03"),
            Self.row("B", 500, "2026-12-03"), Self.row("C", 1200, "2027-01-03"),
        ], owed: 1000)
        for lang in ["en", "ar"] {
            let shop = Shop()
            await shop.load(.sample)
            await shop.words.load(lang, engine: try KhaytEngine())
            for dark in [false, true] {
                try Self.capture(AnyView(PaymentPlanSheet(shop: shop, job: job, preset: a)),
                                 name: "A-plan", lang: lang, dark: dark, dir: dir)
                try Self.capture(AnyView(PaymentPlanSheet(shop: shop, job: job, preset: b)),
                                 name: "B-over-owed", lang: lang, dark: dark, dir: dir)
                try Self.capture(AnyView(PlanRecordSheet(shop: shop, amount: 373.33, currency: "SAR",
                                                         record: { _, _ in }, cancel: {})),
                                 name: "C-record", lang: lang, dark: dark, dir: dir)
            }
        }
    }

    /// Synchronous: `RunLoop.run` is unavailable from async code.
    static func capture(_ view: AnyView, name: String, lang: String, dark: Bool, dir: URL) throws {
        let size = CGSize(width: 640, height: 760)
        let rtl = lang == "ar"
        let host = NSHostingView(rootView: VStack(alignment: .leading, spacing: 0) {
            view.environment(\.photographFlat, true)
            Spacer(minLength: 0)
        }
        .frame(width: size.width, height: size.height, alignment: .topLeading)
        .environment(\.layoutDirection, rtl ? .rightToLeft : .leftToRight)
        .environment(\.colorScheme, dark ? .dark : .light)
        .background(Khayt.ground))
        host.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        host.userInterfaceLayoutDirection = rtl ? .rightToLeft : .leftToRight
        host.frame = NSRect(origin: .zero, size: size)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        host.layoutSubtreeIfNeeded()
        guard let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { return }
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try #require(rep.representation(using: .png, properties: [:]))
        try png.write(to: dir.appending(path: "plan-\(name)-\(lang)-\(dark ? "dark" : "light").png"))
    }
}
