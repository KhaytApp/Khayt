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

    /// One run: `busy` starts a whole-book `storeForCloud` of `book`, and once
    /// it is under way `cheap` asks a colour's name. Kept as INSTANTS, so the
    /// test asks about order — was the window's call answered before the
    /// merge ended? — which a loaded CI runner slows both sides of and keeps.
    /// It was `after.wait < 100 ms`, and #2785's queue run (46321589547)
    /// measured 273 ms on a shared runner with the property still true.
    struct Run {
        let began, asked, answered, mergeEnded: ContinuousClock.Instant
        var wait: Double { ms(answered - asked) }
        var merge: Double { ms(mergeEnded - began) }
    }

    static func waited(cheap ui: KhaytEngine, busy sync: KhaytEngine, book: [String: JSONValue]) async throws -> Run {
        let began = ContinuousClock.now
        let merge = Task { () -> ContinuousClock.Instant in
            _ = try? await sync.storeForCloud(book)
            return ContinuousClock.now
        }
        // Let the merge reach its thread first.
        try await Task.sleep(for: .milliseconds(20))
        let asked = ContinuousClock.now
        _ = try await ui.colourName(hex: "#0078BF", lang: "en")
        let answered = ContinuousClock.now
        return Run(began: began, asked: asked, answered: answered, mergeEnded: await merge.value)
    }

    @Test("a whole-book sync merge no longer holds the window's engine")
    func syncHasItsOwnEngine() async throws {
        let book = PerfBook.synthesize(models: 16_000)
        // The window's engine on a thread of its own HERE: a plain engine
        // runs on the shared pool, and in the full suite it waited 4.6 s for
        // a pool thread — longer than the merge — which stood in for the
        // very wait this test is about (Nov 30, the sort branch's full run).
        let ui = try KhaytEngine(dedicated: "khayt.ui.test")
        _ = try await ui.colourName(hex: "#000000", lang: "en")      // warm
        let before = try await Self.waited(cheap: ui, busy: ui, book: book)
        let sync = try KhaytEngine(dedicated: "khayt.sync.test")
        _ = try await sync.storeForCloud(["version": .number(1)])     // warm
        let after = try await Self.waited(cheap: ui, busy: sync, book: book)
        Self.say(String(format: "same engine: a colour's name waited %.0f ms behind a %.0f ms merge", before.wait, before.merge))
        Self.say(String(format: "own engine:  a colour's name waited %.0f ms beside a %.0f ms merge", after.wait, after.merge))
        // THE PROPERTY, as order: asked while sync's merge was still running,
        // the window's call was answered before that merge ended — it did
        // not queue behind it. On one engine it could not have been.
        #expect(after.asked < after.mergeEnded, "the merge was over before the window asked: nothing was tested")
        #expect(after.answered < after.mergeEnded, "the window's engine waited on sync's merge")
        // `before` is reported, not compared: whether its merge reached the
        // one engine ahead of the call is up to the scheduler, and under a
        // full suite it is not a promise. Putting sync back on the window's
        // engine fails the order above (checked, Nov 30).
    }

    /// Resident memory of this process, in MB.
    static func residentMB() -> Double {
        var info = mach_task_basic_info()
        var count = mach_msg_type_number_t(MemoryLayout<mach_task_basic_info>.size / MemoryLayout<natural_t>.size)
        let kr = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(MACH_TASK_BASIC_INFO), $0, &count)
            }
        }
        return kr == KERN_SUCCESS ? Double(info.resident_size) / 1_048_576 : -1
    }

    @Test("what sync's own engine costs in memory, and whether its heap comes back between syncs")
    func syncEngineMemory() async throws {
        let book = PerfBook.synthesize(models: 16_000)
        let start = Self.residentMB()
        let sync = try KhaytEngine(dedicated: "khayt.sync.memory")
        _ = try await sync.storeForCloud(["version": .number(1)])
        let made = Self.residentMB()
        for _ in 0..<3 { _ = try await sync.storeForCloud(book) }
        let busy = Self.residentMB()
        try await Task.sleep(for: .seconds(5))
        let rested = Self.residentMB()
        // Not given back: freed pages the allocator keeps for reuse, not a live
        // heap (an explicit JSGarbageCollect changed nothing, measured Nov 29).
        Self.say(String(format: "memory: engine made +%.0f MB; after 3 whole-book passes +%.0f MB; 5 s later +%.0f MB (from %.0f MB)",
                        made - start, busy - start, rested - start, start))
        #expect(made - start < 200, "a second engine alone should be small")
    }

    @Test("what a SECOND engine doing the same whole-book work adds, beside the first")
    func secondEngineAdds() async throws {
        let book = PerfBook.synthesize(models: 16_000)
        let start = Self.residentMB()
        let ui = try KhaytEngine()
        for _ in 0..<3 { _ = try await ui.storeForCloud(book) }
        let one = Self.residentMB()
        let sync = try KhaytEngine(dedicated: "khayt.sync.second")
        for _ in 0..<3 { _ = try await sync.storeForCloud(book) }
        let two = Self.residentMB()
        for _ in 0..<3 { _ = try await ui.storeForCloud(book); _ = try await sync.storeForCloud(book) }
        let both = Self.residentMB()
        Self.say(String(format: "memory: one engine, 3 passes +%.0f MB; a second engine, 3 passes, adds +%.0f MB; both again adds +%.0f MB (from %.0f MB)",
                        one - start, two - one, both - two, start))
    }

    @Test("a UI edit made while a sync merge runs on sync's engine is kept")
    @MainActor func editDuringMergeIsKept() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "khayt-syncedit-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let url = dir.appending(path: "khayt-store.json")
        try JSONEncoder().encode(["version": JSONValue.number(1),
                                  "clients": .array([.object(["id": .string("c1"), "name": .string("Before")])])])
            .write(to: url)
        let sync = try KhaytEngine(dedicated: "khayt.sync.edit")
        // The pull's shape: read, merge on sync's engine (seconds), write, all
        // inside one StoreWriter.update.
        let merge = Task { @MainActor in
            try await StoreWriter.update(storeURL: url, owns: { true }, whoHasIt: { nil }) { root in
                _ = try await sync.storeForCloud(root)
                try await Task.sleep(for: .milliseconds(300))
                var rows = Shop.rows(root, "clients")
                if !rows.contains(where: { Shop.recordId($0) == "c2" }) {
                    rows.append(.object(["id": .string("c2"), "name": .string("From the cloud")]))
                }
                root["clients"] = .array(rows)
            }
        }
        // The shop edits a customer while the merge is working.
        try await Task.sleep(for: .milliseconds(100))
        try await StoreWriter.update(storeURL: url, owns: { true }, whoHasIt: { nil }) { root in
            root["clients"] = .array(Shop.rows(root, "clients").map { row in
                guard case .object(var o) = row, Shop.recordId(row) == "c1" else { return row }
                o["name"] = .string("Edited during the pull")
                return .object(o)
            })
        }
        try await merge.value
        let after = try JSONValue.decode([String: JSONValue].self, from: Data(contentsOf: url))
        let clients = Shop.rows(after, "clients")
        let names = Dictionary(uniqueKeysWithValues: clients.compactMap { row -> (String, String)? in
            guard case .object(let o) = row, case .string(let id)? = o["id"], case .string(let n)? = o["name"] else { return nil }
            return (id, n)
        })
        #expect(names["c1"] == "Edited during the pull", "the merge wrote its older copy over the shop's edit")
        #expect(names["c2"] == "From the cloud", "the merge's own change was lost")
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
