import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// What the window waits for while cloud sync works on the whole book (hang
/// plan D; hang samples, Nov 29: for the whole of 8 of 9 samples the ONE
/// engine thread was inside `foldDeltas` / `storeForCloud`).
///
/// A cheap call the window makes — a colour's name — timed while a
/// whole-book `storeForCloud` of a 16,000-model book runs:
///   before: on the SAME engine (as sync used the window's engine);
///   after:  sync on `KhaytEngine(dedicated:)`, the window's call on its own.
struct SyncEngineTests {
    static func say(_ s: String) { FileHandle.standardError.write(Data(("syncengine: " + s + "\n").utf8)) }

    /// How long `cheap` waited while `busy` ran `storeForCloud` of `book`.
    static func waited(cheap ui: KhaytEngine, busy sync: KhaytEngine, book: [String: JSONValue]) async throws -> (wait: Double, merge: Double) {
        let started = ContinuousClock.now
        let merge = Task { () -> Double in
            _ = try? await sync.storeForCloud(book)
            return ms(ContinuousClock.now - started)
        }
        // Let the merge reach its thread first.
        try await Task.sleep(for: .milliseconds(20))
        let t = ContinuousClock.now
        _ = try await ui.colourName(hex: "#0078BF", lang: "en")
        let wait = ms(ContinuousClock.now - t)
        return (wait, await merge.value)
    }

    @Test("a whole-book sync merge no longer holds the window's engine")
    func syncHasItsOwnEngine() async throws {
        let book = PerfBook.synthesize(models: 16_000)
        let ui = try KhaytEngine()
        _ = try await ui.colourName(hex: "#000000", lang: "en")      // warm
        let before = try await Self.waited(cheap: ui, busy: ui, book: book)
        let sync = try KhaytEngine(dedicated: "khayt.sync.test")
        _ = try await sync.storeForCloud(["version": .number(1)])     // warm
        let after = try await Self.waited(cheap: ui, busy: sync, book: book)
        Self.say(String(format: "same engine: a colour's name waited %.0f ms behind a %.0f ms merge", before.wait, before.merge))
        Self.say(String(format: "own engine:  a colour's name waited %.0f ms beside a %.0f ms merge", after.wait, after.merge))
        #expect(after.wait < 100, "the window's engine waited on sync's merge")
        #expect(before.wait > after.wait)
    }

    @Test("a dedicated engine's thread ends with it")
    func dedicatedThreadEnds() async throws {
        weak var gone: KhaytEngine?
        do {
            let e = try KhaytEngine(dedicated: "khayt.sync.short")
            gone = e
            _ = try await e.colourName(hex: "#FFFFFF", lang: "en")
        }
        try await Task.sleep(for: .milliseconds(200))
        #expect(gone == nil)
    }
}
