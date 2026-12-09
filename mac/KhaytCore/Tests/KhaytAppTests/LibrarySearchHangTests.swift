import Foundation
import AppKit
import SwiftUI
import Testing
import KhaytCore
@testable import KhaytApp

/// THE LIBRARY-SEARCH HANG (Dec 4, beta.44): the owner's Mac spun in SwiftUI
/// layout on a library search. This puts a big book in the WHOLE window, on
/// the Library screen, at each tile size, and types a search one keystroke at
/// a time, timing what each keystroke costs to lay out. Keystrokes that bring
/// a new screenful of tiles ("12", "123", "2") are the expensive ones: every
/// view in a new tile is made under everything the window wraps around it
/// (see `View.windowSheets`).
///
/// The synthesized book by default; `KHAYT_PERF_BOOK=/copy/khayt-store.json`
/// for a scrubbed local copy of a real one (never committed; `withPerfBook`
/// refuses one that can still reach a printer). `KHAYT_SEARCH_SPIN=1` adds
/// fast typing, `KHAYT_SEARCH_BIG=1` a 2560×1400 window, `KHAYT_SEARCH_LOOP=<s>`
/// keeps typing so the process can be sampled. In `LibraryEditPerfTests`,
/// which CI runs alone in its perf shard.
extension LibraryEditPerfTests {

    /// One display cycle's worth of layout, the way AppKit runs it.
    static func settle(_ host: NSView) {
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.02))
        host.layoutSubtreeIfNeeded()
    }

    /// The run loop left to itself for `seconds`, as between two keystrokes.
    static func idle(_ seconds: Double) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
    }

    @Test("typing a library search in the whole window: every keystroke lays out in bounded time",
          .timeLimit(.minutes(8)))
    @MainActor func librarySearchKeystrokes() async throws {
        try await withPerfBook(try ReloadCost.book()) { shop, _ in
            await shop.settleLibraryWrites()
            shop.shelf = .library(nil)
            let size = ProcessInfo.processInfo.environment["KHAYT_SEARCH_BIG"] != nil ? CGSize(width: 2560, height: 1400) : CGSize(width: 1440, height: 900)
            let host = NSHostingView(rootView: ShopWindow(shop: shop).frame(width: size.width, height: size.height))
            let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                                  styleMask: [.titled, .resizable], backing: .buffered, defer: false)
            window.contentView = host
            host.frame = NSRect(origin: .zero, size: size)
            let saved = LibraryDisplay.shared.tileSize
            defer { LibraryDisplay.shared.tileSize = saved; window.contentView = nil }
            var report: [String] = ["models: \(shop.files.count), machines: \(shop.machines.count)"]
            var worst = Duration.zero
            for tile in [LibraryTileSize.medium, .large] {
                LibraryDisplay.shared.tileSize = tile
                shop.search = ""
                let open = ContinuousClock.now
                Self.settle(host)
                report.append("\(tile) open: \(ContinuousClock.now - open)")
                for typed in ["p", "pa", "par", "part", "part ", "part 1", "1", "12", "123", "2", "23", "234"] {
                    shop.search = typed
                    let start = ContinuousClock.now
                    Self.settle(host)
                    let took = ContinuousClock.now - start
                    worst = max(worst, took)
                    report.append("\(tile) \"\(typed)\": \(took), \(shop.shownEntries.count) shown")
                }
            }
            // KHAYT_SEARCH_SPIN=1: typed QUICKLY — a keystroke every 30 ms and
            // no forced layout between — at large tiles, on All models and
            // then with a group chosen (which opens every group row in the
            // sidebar), timed until the window settles.
            if ProcessInfo.processInfo.environment["KHAYT_SEARCH_SPIN"] != nil {
                LibraryDisplay.shared.tileSize = .large
                let group = shop.groups.first
                for shelf in [Shop.Shelf.library(nil), .library(group)] {
                    shop.shelf = shelf
                    shop.search = ""
                    Self.settle(host)
                    let start = ContinuousClock.now
                    for typed in ["1", "12", "123", "2", "23", "234", "p", "pa", "par"] {
                        shop.search = typed
                        Self.idle(0.03)
                    }
                    let typedBy = ContinuousClock.now - start
                    Self.settle(host)
                    report.append("spin \(shelf == .library(nil) ? "all" : "group(\(shop.groups.count) groups)"): typed in \(typedBy), settled at \(ContinuousClock.now - start)")
                }
                shop.shelf = .library(nil)
            }
            if let loop = ProcessInfo.processInfo.environment["KHAYT_SEARCH_LOOP"].flatMap(Double.init) {
                LibraryDisplay.shared.tileSize = .medium
                let until = Date().addingTimeInterval(loop)
                var n = 0
                while Date() < until {
                    shop.search = n % 2 == 0 ? "12" : "2"
                    Self.settle(host)
                    n += 1
                }
                report.append("loop: \(n) keystrokes in \(loop) s")
            }
            shop.search = ""
            ReloadCost.say("LIBRARY SEARCH TIMINGS\n" + report.joined(separator: "\n"))
            // Printed on every run, CI included, so the trend is visible.
            print("LIBRARY SEARCH TIMINGS (worst \(worst))\n" + report.joined(separator: "\n"))
            // The budget holds only for a local measurement of a real book:
            // a shared CI runner lays SwiftUI out 20–40× slower (9.95 s for
            // a 0.25 s keystroke, Dec 4), so a wall-clock budget there is a
            // coin toss. The regression itself is held by the deterministic
            // `WindowSheetsPlacementTests`.
            if ProcessInfo.processInfo.environment["KHAYT_PERF_BOOK"] != nil {
                #expect(worst < .seconds(2), Comment(rawValue: report.joined(separator: "\n")))
            }
        }
    }

    /// A real shop reaches out — printers, cameras, the cloud key, backups.
    /// The switch exists for test harnesses only: if it defaulted off, or
    /// app code turned it off, a real book would silently stop restoring the
    /// cloud key and polling its printers.
    @Test("a real Shop reaches out on load; nothing in the app turns that off")
    @MainActor func realShopReachesOut() throws {
        #expect(Shop().reachesOutOnLoad == true)
        let dir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let names = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".swift") }
        #expect(names.count > 100, "the app's sources were not found")
        var setters: [String] = []
        for name in names {
            let text = try String(contentsOf: dir.appending(path: name), encoding: .utf8)
            for line in text.split(separator: "\n") where line.contains("reachesOutOnLoad =")
                && !line.contains("var reachesOutOnLoad = true") {
                setters.append("\(name): \(line.trimmingCharacters(in: .whitespaces))")
            }
        }
        #expect(setters.isEmpty, Comment(rawValue: "only a test harness may turn it off:\n" + setters.joined(separator: "\n")))
    }

    /// The harness book that started this: a copy of a real one, its
    /// printers' connections still in it. `withPerfBook` must refuse it.
    /// Moved onto a background `Color.clear`, the chain's `.task`s must still
    /// run — a `.task` on a view SwiftUI never makes (an empty `Group`) does
    /// not, and nothing would say so. `pendingLibraryDelete`'s task works out
    /// the delete plan; nothing else does, so a plan appearing is the task
    /// running. Plans only: nothing is deleted, and the question is NEVER
    /// presented (`asksDeleteQuestions`): presented, it put a "Delete print
    /// file… cannot be undone" dialog on the screen of whoever ran the suite
    /// (Dec 6).
    @Test("WindowSheets' tasks still run from the background view")
    @MainActor func windowSheetsTasksRun() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 20)) { shop, _ in
            shop.asksDeleteQuestions = false
            defer { shop.asksDeleteQuestions = true }
            let size = CGSize(width: 1200, height: 800)
            let host = NSHostingView(rootView: ShopWindow(shop: shop).frame(width: size.width, height: size.height))
            let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                                  styleMask: [.titled, .resizable], backing: .buffered, defer: false)
            window.contentView = host
            host.frame = NSRect(origin: .zero, size: size)
            defer { window.contentView = nil; shop.pendingLibraryDelete = nil; shop.deletePlan = nil }
            Self.settle(host)
            let file = try #require(shop.files.first)
            #expect(shop.deletePlan == nil)
            shop.pendingLibraryDelete = file
            for _ in 0..<100 where shop.deletePlan == nil {
                Self.settle(host)
                try await Task.sleep(for: .milliseconds(10))
            }
            #expect(shop.deletePlan?.ids == [file.id], "the WindowSheets task never ran")
        }
    }

    @Test("a harness book that says how to reach a printer or camera is refused")
    func reachableBookRefused() throws {
        let reachable: [String: JSONValue] = ["machines": .array([.object([
            "id": .string("M-1"), "name": .string("U1"),
            "printerApi": .object(["type": .string("klipper"), "host": .string("printer.invalid")]),
            "webcam": .object(["snapshotUrl": .string("http://printer.invalid/snap")])])])]
        #expect(PerfBook.reachableMachineFields(reachable) == ["machines[0].printerApi", "machines[0].webcam"])
        let nested: [String: JSONValue] = ["machines": .array([.object([
            "id": .string("M-1"), "extra": .object(["streamUrl": .string("x")])])])]
        #expect(PerfBook.reachableMachineFields(nested) == ["machines[0].extra.streamUrl"])
        let neutral: [String: JSONValue] = ["machines": .array([.object([
            "id": .string("M-1"), "name": .string("U1"), "vendor": .string("Snapmaker"),
            "toolheads": .number(4), "webcam": .null])])]
        #expect(PerfBook.reachableMachineFields(neutral).isEmpty)
    }

    /// A shop told not to reach out loads a real book and asks no printer.
    /// The positive control: the SAME seam sees the printer asked once the
    /// watcher is started by hand — so the silence is the seam, not a sweep
    /// that never looks.
    @Test("a load with reachesOutOnLoad off asks no printer")
    @MainActor func loadReachesNothing() async throws {
        let root: [String: JSONValue] = ["printFiles": .array([]), "machines": .array([.object([
            "id": .string("M-1"), "name": .string("U1"), "vendor": .string("Snapmaker"),
            "printerApi": .object(["type": .string("moonraker"), "host": .string("printer.invalid")])])])]
        let support = try PerfBook.install(root)
        let spotlight = UserDefaults.standard.object(forKey: Spotlight.defaultsKey)
        UserDefaults.standard.set(false, forKey: Spotlight.defaultsKey)
        let keySource = Secrets.keySource, keyMaker = Secrets.keyMaker
        Secrets.keySource = { _ in nil }
        Secrets.keyMaker = { _ in nil }
        let shop = Shop()
        shop.owedWakeScheduler = { _, _ in }
        shop.reachesOutOnLoad = false
        final class Asked: @unchecked Sendable { var ids: [String] = [] }
        let asked = Asked()
        shop.printers.asking = { machine, _, _, _ in
            await MainActor.run { asked.ids.append(machine.id) }
            throw URLError(.cannotConnectToHost)
        }
        await shop.load(.store(.shipped))
        try await Task.sleep(for: .milliseconds(600))
        #expect(asked.ids.isEmpty, "the load asked a printer: \(asked.ids)")
        shop.printers.start(shop: shop)
        for _ in 0..<50 where asked.ids.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
        #expect(asked.ids.contains("M-1"), "positive control: the seam never saw a sweep")
        shop.printers.stop()
        await shop.settleLibraryWrites()
        await shop.load(.sample)
        StoreReader.Build.supportFolderForTests = nil
        Secrets.keySource = keySource
        Secrets.keyMaker = keyMaker
        UserDefaults.standard.set(spotlight, forKey: Spotlight.defaultsKey)
        try? FileManager.default.removeItem(at: support.deletingLastPathComponent())
    }
}

/// The hang's cause, held in place: the window's sheets and dialogs hang
/// BESIDE its content, never around it. Around it, every one of the eighty-odd
/// presentation modifiers is an ancestor of every tile, and each view a
/// search brings on screen pays for all of them (1.2–1.6 s of layout a
/// keystroke on a 17,794-model book; 0.4 s once moved).
// Serialized: this file also sets `Secrets.keySource`/`keyMaker` (in
// `LibraryEditPerfTests`, serial too) — `SharedStateIsSerializedTests`.
@Suite(.serialized)
struct WindowSheetsPlacementTests {

    static func appSources() throws -> [(name: String, text: String)] {
        let dir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let names = try FileManager.default.contentsOfDirectory(atPath: dir.path)
            .filter { $0.hasSuffix(".swift") }.sorted()
        return try names.map { ($0, try String(contentsOf: dir.appending(path: $0), encoding: .utf8)) }
    }

    @Test("WindowSheets is applied only on the background view of windowSheets(_:)")
    func onlyOnABackground() throws {
        let sources = try Self.appSources()
        #expect(sources.count > 100, "the app's sources were not found")
        var uses: [String] = []
        for (name, text) in sources {
            for line in text.split(separator: "\n", omittingEmptySubsequences: false)
            where line.contains("WindowSheets(shop:") {
                uses.append("\(name): \(line.trimmingCharacters(in: .whitespaces))")
            }
        }
        #expect(uses == ["ShopWindow.swift: background { Color.clear.modifier(WindowSheets(shop: shop)) }"],
                Comment(rawValue: uses.joined(separator: "\n")))
        let window = sources.first { $0.name == "ShopWindow.swift" }?.text ?? ""
        // Both shells — the navy one and the classic — take it that way.
        #expect(window.components(separatedBy: ".windowSheets(shop)").count - 1 == 2)
    }
}
