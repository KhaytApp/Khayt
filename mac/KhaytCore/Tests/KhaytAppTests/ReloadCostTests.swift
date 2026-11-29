import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// What a reload that changes NOTHING costs (Mac hang plan, Nov 29: "the app
/// hangs a lot"). Almost every write ends in `load()`. A load that put the
/// library back up moved its revisions, which threw away every library memo
/// and the chip counts, so the next draw re-sorted every model on the main
/// thread; it worked out every model's figures again; and it cleared the
/// selection under the shop's hand.
///
/// On the synthesized book by default (no shop's data in the repository).
/// `KHAYT_PERF_BOOK=/path/khayt-store.json` measures a copy of a real book
/// instead: a local run only, from a scratch folder, never committed.
/// `KHAYT_RELOAD_LOOP=n` reloads n more times, each timed (and sample-able).
///
/// In `LibraryEditPerfTests` (`@Suite(.serialized)`): the one suite that may set
/// the test support folder and the load hooks, both globals.
@MainActor
enum ReloadCost {

    static func book() throws -> [String: JSONValue] {
        if let path = ProcessInfo.processInfo.environment["KHAYT_PERF_BOOK"], !path.isEmpty {
            return try JSONValue.decode([String: JSONValue].self, from: Data(contentsOf: URL(fileURLWithPath: path)))
        }
        return PerfBook.synthesize(models: 16_000)
    }

    static func say(_ s: String) { FileHandle.standardError.write(Data(("reloadcost: " + s + "\n").utf8)) }

    /// What a window showing the Library has already worked out: the grid's
    /// list, the groups, and the chip counts.
    static func drawn(_ shop: Shop) async {
        _ = shop.buildShownFiles(query: "")
        _ = shop.groups
        await shop.readLibraryFacets()
    }

    /// One reload, timed, with the longest the main thread went unserviced.
    static func timedReload(_ shop: Shop) async -> (total: Double, stall: Double) {
        let meter = MainStallMeter()
        meter.start()
        let t = ContinuousClock.now
        await shop.load(shop.source)
        let total = ms(ContinuousClock.now - t)
        return (total, await meter.stop())
    }

}

extension LibraryEditPerfTests {

    @Test("a reload that changes nothing keeps the library's revisions, its memos and the selection")
    func noOpReload() async throws {
        try await withPerfBook(try ReloadCost.book()) { shop, _ in
            await shop.settleLibraryWrites()
            await ReloadCost.drawn(shop)
            ReloadCost.say("\(shop.files.count) models, \(shop.orders.count) jobs")
            let chosen = Set(shop.files.prefix(3).map(\.id))
            shop.fileSelection = chosen
            let key = { [shop.filesRevision, shop.bookRevision, shop.libraryRowsRevision,
                         shop.fileRowsRevision, shop.libraryDerivedRevision, shop.facetMemoKey()] }
            let before = key()

            let first = await ReloadCost.timedReload(shop)
            ReloadCost.say(String(format: "no-op reload: %.0f ms, worst main stall %.0f ms", first.total, first.stall))
            #expect(key() == before, "a reload that changed nothing moved a revision the library's memos are keyed on")
            #expect(shop.fileSelection == chosen, "a reload that changed nothing let go of the selection")

            if let n = Int(ProcessInfo.processInfo.environment["KHAYT_RELOAD_LOOP"] ?? "") {
                for i in 0..<n {
                    let r = await ReloadCost.timedReload(shop)
                    ReloadCost.say(String(format: "loop %d: %.0f ms, worst main stall %.0f ms", i, r.total, r.stall))
                }
            }
        }
    }

    @Test("a reload that DOES change the library puts it up, and lets go only of the models that are gone")
    func changedReload() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 400)) { shop, url in
            await shop.settleLibraryWrites()
            await ReloadCost.drawn(shop)
            let ids = shop.files.map(\.id)
            let kept = ids[0], gone = ids[1]
            shop.fileSelection = [kept, gone]
            let revision = shop.filesRevision

            // Another app (or a phone, or a sync) changes the book on disk.
            var root = try JSONValue.decode([String: JSONValue].self, from: Data(contentsOf: url))
            guard case .array(var rows)? = root["printFiles"] else { Issue.record("no library"); return }
            rows.removeAll { if case .object(let r) = $0, case .string(gone)? = r["id"] { true } else { false } }
            if let at = rows.firstIndex(where: { if case .object(let r) = $0, case .string(kept)? = r["id"] { true } else { false } }),
               case .object(var r) = rows[at] {
                r["name"] = .string("Renamed elsewhere")
                rows[at] = .object(r)
            }
            root["printFiles"] = .array(rows)
            try JSONEncoder().encode(root).write(to: url)

            await shop.load(shop.source)
            #expect(shop.filesRevision != revision, "a changed library was not put up")
            #expect(shop.files.count == ids.count - 1)
            #expect(shop.files.first { $0.id == kept }?.name == "Renamed elsewhere")
            #expect(shop.fileSelection == [kept], "the model still here stays chosen; the one gone is let go")
        }
    }

    @Test("the stall watch counts only what is over its threshold")
    func stallWatchThreshold() {
        let stalls = MainStallWatch.stalls
        #expect(MainStallWatch.noted(MainStallWatch.threshold) == nil)
        #expect(MainStallWatch.noted(40) == nil)
        #expect(MainStallWatch.noted(MainStallWatch.threshold + 1) == MainStallWatch.threshold + 1)
        #expect(MainStallWatch.stalls == stalls + 1)
    }
}
