import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// What one `GET /api/library` from a paired phone costs the main thread
/// (hang plan E: it is answered on the main actor, for every page the phone
/// asks for). In `LibraryEditPerfTests`: it sets the support folder.
extension LibraryEditPerfTests {
    @Test("a phone's library page, timed")
    @MainActor func phoneLibraryPage() async throws {
        try await withPerfBook(try ReloadCost.book()) { shop, _ in
            await shop.settleLibraryWrites()
            let folder = shop.files.first { !($0.groupName ?? "").isEmpty }?.groupName ?? ""
            for (label, q, f) in [("first page", "", ""), ("search \"p\"", "p", ""), ("a folder", "", folder),
                                  ("first page again", "", "")] {
                let meter = MainStallMeter()
                meter.start()
                let t = ContinuousClock.now
                _ = await shop.phoneLibrary(q: q, folder: Shop.folderPath(f), offset: 0, limit: 60)
                let took = ms(ContinuousClock.now - t)
                ReloadCost.say(String(format: "phone library %@: %.0f ms, worst main stall %.0f ms",
                                      label, took, await meter.stop()))
            }
        }
    }
}
