import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// Stock ledger Phase 0.2 on the Mac (item 14, build plan §2): the book KEEPS `stockMoves` and
/// `stockSuperseded` without reading them. A save never tombstones a ledger record, a phone's
/// ledger records are accepted (so its batch is never "dropped" and lost, Fable blocker 5), a
/// phone's ledger tombstone is ignored and answered as delivered (never `dropped`, which would hold
/// the phone's outbox), a ledger record already in the book is never replaced (append-only: the
/// stale check skips the ledger, so this is its guard), and the stale check skips the ledger. The
/// shared half is test/stock-ledger-carry.test.js.
struct StockLedgerCarryTests {
    static let move: JSONValue = .object([
        "id": .string("checkpoint|S1|w0"), "kind": .string("checkpoint"),
        "setTo": .object(["spoolId": .string("S1"), "dg": .number(10000)]), "covers": .array([]), "after": .object([:]),
        "by": .string("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"), "n": .number(1),
        "localDate": .string("2026-12-09"), "at": .string("2026-12-09T10:00:00.000Z"), "rev": .number(1),
    ])
    static let stub: JSONValue = .object([
        "id": .string("job|J0|finish|1|aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa|9"), "of": .string("job|J0|finish|1"),
        "by": .string("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"), "n": .number(9), "fp": .string(String(repeating: "a", count: 64)), "rev": .number(1),
    ])
    static func tombs(_ root: [String: JSONValue]) -> [String] {
        guard case .array(let t)? = root["tombstones"] else { return [] }
        return t.compactMap { if case .object(let o) = $0, case .string(let c)? = o["collection"] { return c }; return nil }
    }

    @Test("a save that leaves the ledger out writes no tombstone for it; an ordinary record still gets one")
    func noLedgerTombstones() {
        let before: [String: JSONValue] = [
            "stockMoves": .array([Self.move]), "stockSuperseded": .array([Self.stub]),
            "clients": .array([.object(["id": .string("C1"), "rev": .number(2)])]), "tombstones": .array([]),
        ]
        var after = before
        after["stockMoves"] = .array([]); after["stockSuperseded"] = nil; after["clients"] = .array([])
        StoreWriter.recordDeletions(before: before, after: &after)
        #expect(Self.tombs(after) == ["clients"], "a ledger tombstone would erase the record on every device")
        #expect(StoreWriter.neverDeleted == ["stockMoves", "stockSuperseded"])
    }

    @Test("the stale check skips the append-only ledger, delta or tombstone")
    func staleSkipsLedger() {
        let root: [String: JSONValue] = ["stockMoves": .array([Self.move])]
        let payload: [String: JSONValue] = [
            "deltas": .array([.object(["collection": .string("stockMoves"), "baseRev": .number(7),
                                       "record": Self.move])]),
            "tombstones": .array([.object(["collection": .string("stockMoves"), "id": .string("checkpoint|S1|w0"),
                                           "baseRev": .number(7)])]),
        ]
        #expect(Shop.staleWrites(payload, root: root).isEmpty)
    }

    @Test("a phone's ledger records reach the book; its ledger tombstone is ignored, delivered, and the record stays")
    @MainActor func phoneCarries() async throws {
        #expect(LanServer.phoneWritable.isSuperset(of: ["stockMoves", "stockSuperseded"]))
        let bench = try await LanServerTests.Bench(foldsDeltas: true)
        defer { bench.stop() }
        bench.book.value["stockMoves"] = .array([Self.move])
        let outbox = #"""
        {"deltas":[
          {"collection":"stockSuperseded","record":{"id":"job|J0|finish|1|aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa|9","of":"job|J0|finish|1",
            "by":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","n":9,"fp":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","rev":1}}],
         "tombstones":[{"collection":"stockMoves","id":"checkpoint|S1|w0","rev":5}],"cursor":null}
        """#
        let reply = try await bench.post("/api/store/deltas", json: outbox, headers: ["x-khayt-pin": "24682468"])
        #expect(reply.status == 200, Comment(rawValue: reply.text))
        #expect(reply.text.contains("\"applied\":1"), Comment(rawValue: reply.text))
        // Delivered, not dropped: the phone marks nothing synced while anything is dropped, so a
        // dropped ledger tombstone would hold its outbox for ever (#3189 review 3).
        #expect(reply.text.contains("\"dropped\":0"), Comment(rawValue: reply.text))
        #expect(reply.text.contains("\"skipped\":1"), Comment(rawValue: reply.text))
        guard case .array(let moves)? = bench.book.value["stockMoves"] else { Issue.record("the ledger went missing"); return }
        #expect(moves.count == 1, "a phone's tombstone erased a ledger record")
        guard case .array(let stubs)? = bench.book.value["stockSuperseded"] else { Issue.record("the stub did not land"); return }
        #expect(stubs.count == 1)
    }

    /// #3189 review 2: the route folds with the ledger APPEND-ONLY. A phone's copy of a record the
    /// book already holds, even at a higher rev and with other figures, never replaces it.
    @Test("a phone's ledger record with an id already in the book never replaces it, whatever its rev")
    @MainActor func phoneNeverOverwritesLedger() async throws {
        let bench = try await LanServerTests.Bench(foldsDeltas: true)
        defer { bench.stop() }
        bench.book.value["stockMoves"] = .array([Self.move])
        let outbox = #"""
        {"deltas":[
          {"collection":"stockMoves","record":{"id":"checkpoint|S1|w0","kind":"checkpoint",
            "setTo":{"spoolId":"S1","dg":1},"covers":[],"after":{},"by":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","n":4,
            "localDate":"2026-12-09","at":"2026-12-09T11:00:00.000Z","rev":9}}],
         "tombstones":[],"cursor":null}
        """#
        let reply = try await bench.post("/api/store/deltas", json: outbox, headers: ["x-khayt-pin": "24682468"])
        #expect(reply.status == 200, Comment(rawValue: reply.text))
        #expect(reply.text.contains("\"dropped\":0"), Comment(rawValue: reply.text))
        guard case .array(let moves)? = bench.book.value["stockMoves"] else { Issue.record("the ledger went missing"); return }
        #expect(moves == [Self.move], "a ledger record was replaced by a phone's copy")
    }

    /// The engine fold every LAN delta goes through, directly: append-only for the ledger, and an
    /// ordinary collection still takes the later rev.
    @Test("foldDeltas keeps the ledger append-only and still updates an ordinary record")
    func foldIsAppendOnlyForLedger() async throws {
        let engine = try KhaytEngine()
        let base: [String: JSONValue] = ["stockMoves": .array([Self.move]),
                                         "clients": .array([.object(["id": .string("C1"), "name": .string("old"), "rev": .number(1)])])]
        var later = { () -> [String: JSONValue] in if case .object(let o) = Self.move { return o }; return [:] }()
        later["rev"] = .number(9); later["setTo"] = .object(["spoolId": .string("S1"), "dg": .number(1)])
        let payload: [String: JSONValue] = ["deltas": .array([
            .object(["collection": .string("stockMoves"), "record": .object(later)]),
            .object(["collection": .string("clients"), "record": .object(["id": .string("C1"), "name": .string("new"), "rev": .number(2)])]),
        ]), "tombstones": .array([])]
        let folded = try await engine.foldDeltas(base: base, deltas: [payload])
        #expect(folded.store["stockMoves"] == .array([Self.move]))
        guard case .array(let clients)? = folded.store["clients"], case .object(let c)? = clients.first else { Issue.record("no clients"); return }
        #expect(c["name"] == .string("new"), "append-only is the ledger's alone")
    }
}
