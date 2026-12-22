import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// UI review Dec 13, O5–O8: the Arabic layouts that broke.
@MainActor
struct ArabicLayoutTests {

    static func source(_ file: String) throws -> String {
        try String(contentsOf: URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp/\(file)"), encoding: .utf8)
    }

    @Test("O7: five stages or fewer are all named; seven name the current one and its neighbours only")
    func stepperLabels() {
        #expect((0..<5).allSatisfy { StageTrack.labelled($0, current: 2, count: 5) })
        let seven = (0..<7).filter { StageTrack.labelled($0, current: 3, count: 7) }
        #expect(seven == [2, 3, 4])
        // At either end there is one neighbour, so two names.
        #expect((0..<7).filter { StageTrack.labelled($0, current: 0, count: 7) } == [0, 1])
        #expect((0..<7).filter { StageTrack.labelled($0, current: 6, count: 7) } == [5, 6])
    }

    @Test("O8: the sidebar's tax line is short in Arabic and keeps the rate; the full sentence stays")
    func taxShort() async throws {
        let engine = try KhaytEngine()
        let ar = Words(); await ar.load("ar", engine: engine)
        let short = ar.callIt("mac.tax_short_inclusive", ["name": .string("ضريبة القيمة المضافة"), "pct": .string("15")])
        #expect(short == "شامل الضريبة 15%", "\(short)")
        #expect(short.count < 20, "short enough for the sidebar")
        let full = ar.callIt("mac.tax_inclusive", ["name": .string("ضريبة القيمة المضافة"), "pct": .string("15")])
        #expect(full.contains("15") && full.count > short.count)
        let sidebar = try Self.source("Sidebar.swift")
        #expect(sidebar.contains("Label(shop.taxShort ?? tax"), "the short form shows, the full one is the tooltip")
        #expect(sidebar.contains(".help(tax)"))
    }

    @Test("O5 and O6: no monospaced face on the invoice's words; the stage pill never wraps; no shrunk stage label")
    func wiring() throws {
        let invoice = try Self.source("InvoiceBlock.swift")
        #expect(!invoice.contains(".monospaced()"), "the system monospaced face has no Arabic")
        let job = try Self.source("JobPage.swift")
        #expect(job.contains(".lineLimit(1).fixedSize()"))
        #expect(!job.contains("minimumScaleFactor(0.8)"))
    }
}
