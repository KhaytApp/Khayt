import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The library's chip counts (`readLibraryFacets`) recounted cold, after an
/// edit, n times over: for a `sample` of where the main thread goes (hang plan
/// B: 335 ms, worst stall 443 ms on a 15,930-model book). Off unless
/// `KHAYT_FACET_LOOP=n`. In `LibraryEditPerfTests`: it sets the support folder.
extension LibraryEditPerfTests {
    @Test(.enabled(if: ProcessInfo.processInfo.environment["KHAYT_FACET_LOOP"] != nil))
    @MainActor func facetRecountLoop() async throws {
        let n = Int(ProcessInfo.processInfo.environment["KHAYT_FACET_LOOP"] ?? "") ?? 10
        try await withPerfBook(try ReloadCost.book()) { shop, _ in
            await shop.settleLibraryWrites()
            shop.shelf = .library(nil)
            await shop.readLibraryFacets()
            var worst = 0.0, total = 0.0
            for i in 0..<n {
                // An edit as the write paths make one: they say what they touched.
                var next = shop.files
                let gone = next.remove(at: i % next.count).id
                shop.showLibraryFiles(next, changed: [gone])
                let meter = MainStallMeter()
                meter.start()
                let t = ContinuousClock.now
                await shop.readLibraryFacets()
                total += ms(ContinuousClock.now - t)
                worst = max(worst, await meter.stop())
            }
            ReloadCost.say(String(format: "facets: %d cold recounts, mean %.0f ms, worst main stall %.0f ms", n, total / Double(n), worst))
        }
    }
}
