import CoreSpotlight
import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The Spotlight ledger kept across launches, trusted only when the index's own
/// client state vouches for it (hang plan, Nov 29: every launch re-described
/// every model). Against a FAKE index: no test writes into a real Mac's
/// Spotlight.
@Suite(.serialized)
@MainActor
struct SpotlightLedgerTests {
    class FakeIndex: Spotlight.Index, @unchecked Sendable {
        private let lock = NSLock()
        var state: Data?
        var inBatch = false
        var calls: [String] = []
        var added = 0
        private func note(_ s: String) { lock.lock(); calls.append(s); lock.unlock() }
        func deleteDomain(_ domain: String) -> String? { note("deleteDomain"); state = nil; return nil }
        func delete(identifiers: [String]) -> String? { note("delete \(identifiers.count)"); return nil }
        func add(_ items: [CSSearchableItem]) -> String? { note("add \(items.count)"); added += items.count; return nil }
        func beginBatch() { inBatch = true; note("begin") }
        func endBatch(clientState: Data) -> String? { inBatch = false; state = clientState; note("end"); return nil }
        func lastClientState() -> Data? { state }
        func reset() { lock.lock(); calls = []; added = 0; lock.unlock() }
    }

    static func files(_ n: Int, renamed: Int? = nil) -> [LibraryFile] {
        let rows: [JSONValue] = (0..<n).map { i in
            .object(["id": .string("pf\(i)"), "name": .string(i == renamed ? "Renamed \(i)" : "Model \(i)"),
                     "folder": .string(""), "tags": .array([]), "colors": .array([])])
        }
        return Shop.decodeFiles(["printFiles": .array(rows)]).items
    }

    /// A fake index and a ledger file of the test's own, put back after — with
    /// Spotlight's queue held throughout, so another suite's withdrawal (a
    /// sample-shop load anywhere in the process) cannot reach the fake, the
    /// ledger or its file while they are this test's.
    static func rig(_ body: (FakeIndex) throws -> Void) throws {
        try Spotlight.withQueueHeldForTests { try rigHeld(body) }
    }

    private static func rigHeld(_ body: (FakeIndex) throws -> Void) throws {
        let fake = FakeIndex()
        let savedIndex = Spotlight.index, savedURL = Spotlight.ledgerURL
        let dir = FileManager.default.temporaryDirectory.appending(path: "khayt-spot-\(UUID().uuidString)")
        Spotlight.index = fake
        Spotlight.ledgerURL = dir.appending(path: "ledger.json")
        Spotlight.relaunchForTests()
        defer {
            Spotlight.index = savedIndex
            Spotlight.ledgerURL = savedURL
            Spotlight.relaunchForTests()
            try? FileManager.default.removeItem(at: dir)
        }
        try body(fake)
    }

    static func launchPass(_ files: [LibraryFile], book: String = "khayt") -> String? {
        Spotlight.restoreLedger(book: book)
        return Spotlight.pass(files: files, book: book, printed: [:], roots: nil)
    }

    @Test("the first launch is a full pass, in a batch ended with the token the saved ledger carries")
    func firstLaunch() throws {
        try Self.rig { fake in
            #expect(Self.launchPass(Self.files(3)) == nil)
            #expect(fake.calls == ["deleteDomain", "begin", "add 3", "end"])
            #expect(!fake.inBatch)
            let saved = try JSONDecoder().decode(Spotlight.SavedLedger.self,
                                                 from: Data(contentsOf: Spotlight.ledgerURL))
            #expect(Data(saved.token.utf8) == fake.state && saved.indexed.count == 3 && saved.book == "khayt")
        }
    }

    @Test("another suite's withdrawal while the fake is in place never reaches it (the double deleteDomain)")
    func otherSuitesWait() throws {
        try Self.rig { fake in
            // What a sample-shop load anywhere in the process does: withdraw,
            // on Spotlight's own queue. Given time to land, it used to.
            Spotlight.shared.forget()
            Thread.sleep(forTimeInterval: 0.05)
            #expect(Self.launchPass(Self.files(3)) == nil)
            #expect(fake.calls == ["deleteDomain", "begin", "add 3", "end"], Comment(rawValue: "\(fake.calls)"))
        }
    }

    @Test("a relaunch the index vouches for re-describes nothing; one change re-describes one")
    func relaunchIsIncremental() throws {
        try Self.rig { fake in
            _ = Self.launchPass(Self.files(3))
            Spotlight.relaunchForTests(); fake.reset()
            #expect(Self.launchPass(Self.files(3)) == nil)
            #expect(fake.calls.isEmpty, "an unchanged library after a relaunch did work: \(fake.calls)")
            Spotlight.relaunchForTests(); fake.reset()
            #expect(Self.launchPass(Self.files(3, renamed: 1)) == nil)
            #expect(fake.calls == ["begin", "add 1", "end"], "\(fake.calls)")
        }
    }

    @Test("after Spotlight lost its index (no client state), or for another book, the pass is full again")
    func unvouchedIsFull() throws {
        try Self.rig { fake in
            _ = Self.launchPass(Self.files(3))
            fake.state = nil                       // Spotlight reset: the token is gone with the index
            Spotlight.relaunchForTests(); fake.reset()
            _ = Self.launchPass(Self.files(3))
            #expect(fake.calls.first == "deleteDomain" && fake.added == 3)
            Spotlight.relaunchForTests(); fake.reset()
            _ = Self.launchPass(Self.files(3), book: "khayt-beta")
            #expect(fake.calls.first == "deleteDomain" && fake.added == 3, "another book's ledger was trusted")
        }
    }

    @Test("a pass that fails leaves no ledger to trust at the next launch")
    func failureForgets() throws {
        final class Failing: FakeIndex {
            override func add(_ items: [CSSearchableItem]) -> String? { "no room" }
        }
        // Held like `rig`: the same globals, swapped the same way.
        Spotlight.withQueueHeldForTests {
            let fake = Failing()
            let savedIndex = Spotlight.index, savedURL = Spotlight.ledgerURL
            let dir = FileManager.default.temporaryDirectory.appending(path: "khayt-spot-\(UUID().uuidString)")
            Spotlight.index = fake
            Spotlight.ledgerURL = dir.appending(path: "ledger.json")
            Spotlight.relaunchForTests()
            defer { Spotlight.index = savedIndex; Spotlight.ledgerURL = savedURL; Spotlight.relaunchForTests()
                    try? FileManager.default.removeItem(at: dir) }
            #expect(Self.launchPass(Self.files(2)) == "no room")
            #expect(!fake.inBatch, "the batch was left open")
            #expect(!FileManager.default.fileExists(atPath: Spotlight.ledgerURL.path))
        }
    }

    @Test("the Khayt-side cost of a full launch pass, against the incremental one (16k models)")
    func launchPassCost() throws {
        try Self.rig { _ in
            let files = Self.files(16_000)
            var t = ContinuousClock.now
            _ = Self.launchPass(files)
            let full = ms(ContinuousClock.now - t)
            Spotlight.relaunchForTests()
            t = ContinuousClock.now
            _ = Self.launchPass(files)
            let again = ms(ContinuousClock.now - t)
            FileHandle.standardError.write(Data(String(format: "spotlight: launch pass, 16k models: full %.0f ms, vouched-for relaunch %.0f ms\n", full, again).utf8))
        }
    }
}
