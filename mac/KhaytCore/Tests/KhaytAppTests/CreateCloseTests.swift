import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Take the job closes the sheet when the job is written, not after the
/// reload that follows (Turki, Nov 30: "I pressed take a job and it froze, I
/// clicked twice"). In `LibraryEditPerfTests`, which is `@Suite(.serialized)`:
/// `afterBookReadForTests` is a shared static.
extension LibraryEditPerfTests {

    @Test("Take the job: the sheet is closed by the time the reload reads the book, and the new job is selected after")
    @MainActor func sheetClosesBeforeTheReload() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 50)) { shop, _ in
            await shop.settleLibraryWrites()
            shop.takingAJob = true
            var openDuringReload: Bool?
            Shop.afterBookReadForTests = { [weak shop] in
                if openDuringReload == nil { openDuringReload = shop?.takingAJob }
            }
            defer { Shop.afterBookReadForTests = nil }
            await shop.createJob(await Self.jobInput(shop), sheetKey: "close-1")
            #expect(shop.moveProblem == nil, Comment(rawValue: shop.moveProblem ?? ""))
            #expect(openDuringReload == false, "the sheet was still open while the book reloaded")
            let made = try #require(shop.lastCreated)
            #expect(shop.selection == made, "the new job is selected once it is on screen")
            #expect(!shop.creatingJob)
        }
    }

    @Test("a refused create leaves the sheet open, to say why")
    @MainActor func refusedCreateKeepsTheSheet() async throws {
        let shop = Shop()
        await shop.load(.sample)
        shop.takingAJob = true
        await shop.createJob(await Self.jobInput(shop), sheetKey: "close-2")
        #expect(shop.moveProblem != nil, "the sample refuses a write")
        #expect(shop.takingAJob, "closed on a refusal: the shop would never see why")
    }

    /// What Take the job costs, press to sheet closed and to done.
    /// MEASUREMENT ONLY, off unless `KHAYT_CREATE_COST` is set (its value is
    /// the book's model count).
    @Test("Take the job: press to sheet closed, press to done, and the window's worst freeze",
          .enabled(if: ProcessInfo.processInfo.environment["KHAYT_CREATE_COST"] != nil))
    @MainActor func createCost() async throws {
        let models = Int(ProcessInfo.processInfo.environment["KHAYT_CREATE_COST"] ?? "") ?? 16_000
        try await withPerfBook(PerfBook.synthesize(models: models)) { shop, _ in
            await shop.settleLibraryWrites()
            let input = await Self.jobInput(shop)
            for round in 1...3 {
                let meter = MainStallMeter()
                meter.start()
                let t = ContinuousClock.now
                shop.takingAJob = true
                // The moment the sheet closes: watched on the main actor,
                // which stays free while the book is written off it.
                let watcher = Task { @MainActor [weak shop] () -> Duration? in
                    while let shop, shop.takingAJob {
                        try? await Task.sleep(for: .milliseconds(5))
                        if Task.isCancelled { return nil }
                    }
                    return ContinuousClock.now - t
                }
                await shop.createJob(input, sheetKey: "cost-\(round)")
                let closedAt = await watcher.value
                let took = ms(ContinuousClock.now - t)
                ReloadCost.say(String(format: "createcost %d models, round %d: sheet closed by %.0f ms, done %.0f ms, worst main stall %.0f ms",
                                      models, round, closedAt.map(ms) ?? -1, took, await meter.stop()))
            }
            await shop.settleLibraryWrites()
        }
    }
}
