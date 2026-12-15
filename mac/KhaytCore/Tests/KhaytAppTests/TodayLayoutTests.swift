import Testing
@testable import KhaytApp

/// Today's lower half as frame 410:223 draws it (UI review C3b).
@MainActor @Suite("Today layout")
struct TodayLayoutTests {
    @Test("Needs you and Due this week are two equal columns from 900 pt, and stack below")
    func twoUp() {
        let screen = MenuCoverageTests.source("Dashboard.swift")
        #expect(screen.contains("private static let twoColumnFrom: CGFloat = 900"))
        // Equal: both columns flexible, no fixed side column left over.
        #expect(!screen.contains(".frame(width: 372"))
        #expect(screen.contains("VStack(alignment: .leading, spacing: 22) { theWork(items: items) }\n                                .frame(maxWidth: .infinity"))
        #expect(screen.contains("VStack(alignment: .leading, spacing: 22) { sideColumn(due) }\n                                .frame(maxWidth: .infinity"))
    }

    @Test("Expected to miss their due date is Due this week's last group, not a block of its own")
    func runningOutInsideDue() {
        let screen = MenuCoverageTests.source("Dashboard.swift")
        let pieces = MenuCoverageTests.source("TodayPieces.swift")
        // Not drawn by the work column any more…
        #expect(!screen.contains("        RunningOut(shop: shop)\n"))
        // …but inside the Due this week card, after its rows.
        #expect(pieces.contains("let late = RunningOut(shop: shop)"))
        #expect(pieces.contains("if late.hasRows {"))
        // And without a section or card of its own.
        #expect(!screen.contains("TodaySection(shop.words.callIt(\"mac.will_be_late\")"))
    }

    @Test("machine rows are a grid, so the bars line up")
    func machineBarsAlign() {
        let card = MenuCoverageTests.source("TodayCards.swift")
        #expect(card.contains("Grid(alignment: .leading"))
        #expect(card.contains("GridRow {"))
    }
}
