import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// Stock ledger Phase 0.2 on the Mac (item 14, build plan §2): the book KEEPS `stockMoves` and
/// `stockSuperseded` without reading them. A save never tombstones a ledger record, a phone's
/// ledger records are accepted (so its batch is never "dropped" and lost, Fable blocker 5), a
/// phone's ledger tombstone is dropped, and the stale check skips the append-only ledger. The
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

    @Test("a phone's ledger records reach the book; its ledger tombstone is dropped and the record stays")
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
        #expect(reply.text.contains("\"dropped\":1"), Comment(rawValue: reply.text))
        guard case .array(let moves)? = bench.book.value["stockMoves"] else { Issue.record("the ledger went missing"); return }
        #expect(moves.count == 1, "a phone's tombstone erased a ledger record")
        guard case .array(let stubs)? = bench.book.value["stockSuperseded"] else { Issue.record("the stub did not land"); return }
        #expect(stubs.count == 1)
    }
}
