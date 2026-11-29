import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// `await load(...)` returns with the book as it now is on screen, even when a
/// newer load overtook it (the root of two load flakes, Nov 30:
/// `HeadActualsTests.khaytSentPrintGetsItsFigures` and
/// `olderReloadFinishingLast`). An overtaken load used to return at once —
/// before the newer one had put anything up — so a caller that wrote, awaited
/// its reload and then read `orderRows` read the rows from BEFORE its own
/// write. Every "write, then await the reload" path in the app had it; the
/// full suite's crowded main thread is what made the background reloads
/// (part ids, slicer figures) land in that window.
/// In `LibraryEditPerfTests`, which is `@Suite(.serialized)`: it sets the
/// support folder and the load hooks, both shared statics.
extension LibraryEditPerfTests {
    @Test("an overtaken load returns only once the newer one has put the book up")
    @MainActor func overtakenLoadWaitsForTheNewer() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 20)) { shop, url in
            // The book moves on: a job the screen does not have yet.
            try StoreWriter.update(storeURL: url, owns: { true }, whoHasIt: { nil }) { root in
                root["printLog"] = .array(Shop.rows(root, "printLog") + [
                    .object(["id": .string("JWRITTEN"), "project": .string("Just written"), "status": .string("queued")])])
            }
            // While this load works, a newer one starts — and is slow to read.
            Shop.whileLoadingForTests = {
                Shop.whileLoadingForTests = nil
                Shop.afterBookReadForTests = {
                    Shop.afterBookReadForTests = nil
                    try? await Task.sleep(for: .milliseconds(400))
                }
                Task { await shop.load(shop.source) }
                // Let the newer load begin (and so overtake this one).
                for _ in 0..<5 { await Task.yield() }
            }
            await shop.load(shop.source)
            Shop.whileLoadingForTests = nil
            Shop.afterBookReadForTests = nil
            #expect(shop.orderRows.contains { Shop.recordId($0) == "JWRITTEN" },
                    "the awaited reload returned before any load had put the written book up")
            await shop.settleLibraryWrites()
        }
    }
}
