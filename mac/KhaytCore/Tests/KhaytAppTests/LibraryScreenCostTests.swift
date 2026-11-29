import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// What the Library screen's own figures cost on the main thread, each timed
/// on its own (Mac hang plan B, Nov 29: "library maths off main").
///
/// The audit named them; this measures them before anything is moved: the
/// grid's list (filter + sort), the chip counts, the duplicate groups, the
/// sidebar's smart-folder counts, a search keystroke with a selection, and
/// Library Health. Each COLD: after a library edit, the state every write
/// leaves, since a warm memo costs nothing.
///
/// The synthesized book by default; `KHAYT_PERF_BOOK=/path/khayt-store.json`
/// for a copy of a real one (a local run only, never committed).
/// In `LibraryEditPerfTests`: it sets the test support folder.
extension LibraryEditPerfTests {

    @Test("the library screen's figures, each timed cold on the main thread")
    @MainActor func libraryScreenCost() async throws {
        try await withPerfBook(try ReloadCost.book()) { shop, _ in
            await shop.settleLibraryWrites()
            shop.shelf = .library(nil)
            await ReloadCost.drawn(shop)
            ReloadCost.say("screen: \(shop.files.count) models")

            /// A library edit, as a write leaves it: one model deleted on screen.
            @MainActor func edit(_ n: Int) {
                var next = shop.files
                guard next.count > n else { return }
                next.remove(at: n)
                shop.showLibraryFiles(next)
            }
            @MainActor func timed(_ label: String, _ body: () -> Void) {
                let t = ContinuousClock.now
                body()
                ReloadCost.say(String(format: "screen %@: %.0f ms", label, ms(ContinuousClock.now - t)))
            }
            @MainActor func timedAsync(_ label: String, _ body: () async -> Void) async {
                let meter = MainStallMeter()
                meter.start()
                let t = ContinuousClock.now
                await body()
                let total = ms(ContinuousClock.now - t)
                ReloadCost.say(String(format: "screen %@: %.0f ms, worst main stall %.0f ms",
                                      label, total, await meter.stop()))
            }

            for sort in [LibrarySort.added, .name] {
                shop.librarySort = sort
                edit(1)
                timed("shown list, sorted \(sort)") { _ = shop.shownFiles }
                timed("shown list again (warm)") { _ = shop.shownFiles }
            }
            edit(2)
            timed("duplicate groups") { _ = Shop.duplicateGroups(shop.files) }
            edit(3)
            await timedAsync("chip counts (readLibraryFacets)") { await shop.readLibraryFacets() }
            edit(4)
            timed("sidebar smart-folder counts (\(shop.librarySmartRows.count))") {
                for row in shop.librarySmartRows { _ = shop.libraryCount(row.query) }
            }
            // A keystroke in the search box, three models chosen.
            shop.fileSelection = Set(shop.files.prefix(3).map(\.id))
            for (i, typed) in ["p", "pa", "par", "part 1"].enumerated() {
                let folds = shop.libraryMemo.work.folds
                timed("search keystroke \(i + 1) (\"\(typed)\")") { shop.search = typed }
                ReloadCost.say("screen   models folded by it: \(shop.libraryMemo.work.folds - folds)")
            }
            shop.search = ""
            // An edit, a breath (the refold runs off the main thread), then a
            // keystroke: what typing after a save costs once the library has
            // been folded again in the background (`refoldLibrary`).
            edit(6)
            try? await Task.sleep(for: .milliseconds(1500))
            let settledFolds = shop.libraryMemo.work.folds
            timed("search keystroke after the background refold") { shop.search = "part" }
            ReloadCost.say("screen   models folded by it: \(shop.libraryMemo.work.folds - settledFolds)")
            shop.search = ""
            edit(5)
            await timedAsync("library health") { await shop.checkLibraryHealth() }
        }
    }
}
