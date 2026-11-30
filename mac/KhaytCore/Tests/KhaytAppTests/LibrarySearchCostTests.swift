import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A keystroke in the Library's search box, n times over, three models chosen
/// (hang plan B: the first keystroke cost ~340 ms on a 15,930-model book with
/// nothing left to fold). For a `sample`, and the timings. Off unless
/// `KHAYT_SEARCH_LOOP=n`. In `LibraryEditPerfTests`: it sets the support folder.
extension LibraryEditPerfTests {
    @Test(.enabled(if: ProcessInfo.processInfo.environment["KHAYT_SEARCH_LOOP"] != nil))
    @MainActor func searchKeystrokeLoop() async throws {
        let n = Int(ProcessInfo.processInfo.environment["KHAYT_SEARCH_LOOP"] ?? "") ?? 10
        try await withPerfBook(try ReloadCost.book()) { shop, _ in
            await shop.settleLibraryWrites()
            shop.shelf = .library(nil)
            await ReloadCost.drawn(shop)
            shop.fileSelection = Set(shop.files.prefix(3).map(\.id))
            var worst = 0.0, total = 0.0
            for i in 0..<n {
                let typed = ["p", "pa", "s", "st", "m"][i % 5]
                let t = ContinuousClock.now
                shop.search = typed                  // the keystroke, as the box sets it
                _ = shop.shownFiles                  // and the grid's next draw
                let took = ms(ContinuousClock.now - t)
                total += took; worst = max(worst, took)
                shop.search = ""
                _ = shop.shownFiles
            }
            ReloadCost.say(String(format: "search: %d keystrokes, mean %.0f ms, worst %.0f ms", n, total / Double(n), worst))
        }
    }
}
