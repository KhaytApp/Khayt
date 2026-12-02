import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The name sort and the sidebar's smart-folder counts after an edit, as a
/// real write leaves the library (changed ids passed). Parked in hang plan B
/// at 257 ms and 234 ms. The synthesized book by default;
/// `KHAYT_PERF_BOOK=/path/khayt-store.json` for a copy of a real one.
/// In `LibraryEditPerfTests`, which is `@Suite(.serialized)`: it sets the
/// support folder.
extension LibraryEditPerfTests {
    @Test("the kept name order is the compare's order, through added, renamed and removed models")
    @MainActor func nameRanksAgreeWithTheCompare() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 400)) { shop, _ in
            await shop.settleLibraryWrites()
            shop.shelf = .library(nil)
            shop.librarySort = .name
            @MainActor func expected() -> [String] { shop.files.sorted(by: LibrarySort.name.order).map(\.title) }
            #expect(shop.shownFiles.map(\.title) == expected())
            // A few new titles, placed one by one — including ones that sort
            // first, last, between neighbours, in Arabic and with numbers.
            var next = shop.files
            for (i, name) in ["aaa first", "zzz last", "Part 10", "Part 9", "قطعة", "part 2", "Part 2"].enumerated() {
                let copy = try JSONDecoder().decode(LibraryFile.self, from: JSONEncoder().encode(
                    ["id": "NEW\(i)", "name": name, "addedAt": "2026-11-30T00:00:00Z"]))
                next.append(copy)
                shop.showLibraryFiles(next, changed: [copy.id])
                #expect(shop.shownFiles.map(\.title) == expected(), "after adding \(name)")
            }
            // Removed again: what is left keeps its order.
            next.removeAll { $0.id.hasPrefix("NEW") && $0.id != "NEW3" }
            shop.showLibraryFiles(next, changed: ["NEW0", "NEW1"])
            #expect(shop.shownFiles.map(\.title) == expected())
            await shop.settleLibraryWrites()
        }
    }

    @Test("the name sort and the smart-folder counts after an edit, on the main thread")
    @MainActor func sortAndCountsCost() async throws {
        try await withPerfBook(try ReloadCost.book()) { shop, _ in
            await shop.settleLibraryWrites()
            shop.shelf = .library(nil)
            await ReloadCost.drawn(shop)
            ReloadCost.say("sortcount: \(shop.files.count) models, \(shop.librarySmartRows.count) smart folders")
            @MainActor func edit(_ n: Int) {
                var next = shop.files
                guard next.count > n else { return }
                let gone = next.remove(at: n)
                shop.showLibraryFiles(next, changed: [gone.id])
            }
            shop.librarySort = .name
            _ = shop.shownFiles
            for round in 1...3 {
                edit(round)
                let builds = shop.libraryMemo.work.factBuilds
                defer { ReloadCost.say("sortcount round \(round): facts rebuilt \(shop.libraryMemo.work.factBuilds - builds)") }
                let meter = MainStallMeter()
                meter.start()
                var t = ContinuousClock.now
                _ = shop.shownFiles
                let sort = ms(ContinuousClock.now - t)
                t = .now
                var each: [String] = []
                for row in shop.librarySmartRows {
                    let r = ContinuousClock.now
                    _ = shop.libraryCount(row.query)
                    each.append(String(format: "%.0f", ms(ContinuousClock.now - r)))
                }
                let counts = ms(ContinuousClock.now - t)
                await Task.yield()
                ReloadCost.say(String(format: "sortcount round %d: name sort %.0f ms, smart counts %.0f ms [%@], worst stall %.0f ms",
                                      round, sort, counts, each.joined(separator: " "), await meter.stop()))
            }
        }
    }
}
