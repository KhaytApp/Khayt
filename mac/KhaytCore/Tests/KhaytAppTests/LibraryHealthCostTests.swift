import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Library Health, phase by phase (hang plan B: 948 ms, worst main stall
/// 415 ms on a copy of a 15,930-model book). Which part holds the main thread
/// is measured before anything is moved.
/// In `LibraryEditPerfTests`: it sets the test support folder.
extension LibraryEditPerfTests {
    @Test("Library Health's phases, each timed")
    @MainActor func libraryHealthPhases() async throws {
        try await withPerfBook(try ReloadCost.book()) { shop, _ in
            await shop.settleLibraryWrites()
            let files = shop.files
            @MainActor func time(_ label: String, _ body: () -> Void) {
                let t = ContinuousClock.now
                body()
                ReloadCost.say(String(format: "health %@: %.0f ms", label, ms(ContinuousClock.now - t)))
            }
            let index = shop.syncIndex, remote = shop.libraryRemoteId
            var online = Set<String>()
            time("online set (main)") {
                online = Set(files.lazy.filter { index?.state($0.id, remote: remote) == .online }.map(\.id))
            }
            var presence: [String: LibraryHealth.Presence] = [:]
            time("presence (already off main)") {
                presence = Shop.healthPresence(files, roots: shop.libraryRoots?.roots, online: online,
                                               linkedRoots: shop.linkedFolders, indexPending: false,
                                               linkedOnline: shop.linkedIsOnline)
            }
            var models: [LibraryHealth.Model] = []
            time("health models (main)") {
                models = files.map { Shop.healthModel($0, presence: presence[$0.id] ?? .here) }
            }
            var machines: [LibraryHealth.Machine] = []
            time("machines (main)") { machines = shop.healthMachines }
            var products: [LibraryHealth.Product] = []
            time("products (main)") { products = Shop.healthProducts(shop.productRows) }
            time("groups (main)") { _ = LibraryHealth.groups(models: models, machines: machines, products: products) }
            let meter = MainStallMeter()
            meter.start()
            let t = ContinuousClock.now
            await shop.checkLibraryHealth()
            ReloadCost.say(String(format: "health whole: %.0f ms, worst main stall %.0f ms",
                                  ms(ContinuousClock.now - t), await meter.stop()))
        }
    }
}
