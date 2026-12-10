import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// The doors on a phone's LAN write (Mac audit M3), on a real server: an invalid ledger row and a record
/// with an unsafe id are left out and NAMED; the rest lands; a write over a cap is refused whole (413),
/// nothing applied; and what is left out is skipped, never `dropped` (a phone marks nothing synced while
/// anything is dropped: the sync wedge #3220's review designed out).
@Suite(.serialized) @MainActor
struct LanLedgerDoorTests {
    static let goodMove = #"{"id":"waste|w1","kind":"waste","wasteId":"w1","draws":[{"spoolId":"s1","dg":-125}],"after":{},"by":"6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b","n":1,"localDate":"2026-12-09","at":"2026-12-09T10:00:00.000Z","rev":1}"#
    static let badMove = #"{"id":"waste|w2","kind":"receipt","wasteId":"w2","draws":[{"spoolId":"s1","dg":-125}],"after":{},"by":"6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b","n":2,"localDate":"2026-12-09","at":"2026-12-09T10:00:00.000Z","rev":1}"#

    static func reply(_ text: String) throws -> [String: Any] {
        try #require(try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
    }

    static func ids(_ value: JSONValue?) -> [String] {
        guard case .array(let rows)? = value else { return [] }
        return rows.compactMap { if case .object(let o) = $0, case .string(let id)? = o["id"] { return id }; return nil }
    }

    @Test("an invalid ledger row and an unsafe id are left out and named; the rest lands; nothing is dropped")
    func leftOutAndNamed() async throws {
        let bench = try await LanServerTests.Bench(foldsDeltas: true)
        defer { bench.stop() }
        let outbox = """
        {"deltas":[
          {"collection":"stockMoves","record":\(Self.goodMove)},
          {"collection":"stockMoves","record":\(Self.badMove)},
          {"collection":"clients","record":{"id":"C<1>","name":"Unsafe","rev":1}},
          {"collection":"clients","record":{"id":"C2","name":"Safe","rev":1}}],
         "tombstones":[{"collection":"clients","id":"C\\u00073","rev":2}],"cursor":null}
        """
        let r = try await bench.post("/api/store/deltas", json: outbox, headers: ["x-khayt-pin": "24682468"])
        #expect(r.status == 200, Comment(rawValue: r.text))
        let json = try Self.reply(r.text)
        #expect(json["dropped"] as? Int == 0, "a row the door leaves out is never `dropped`: the phone's outbox would wedge")
        let ledger = json["ledgerRefused"] as? [[String: Any]] ?? []
        #expect(ledger.count == 1 && ledger.first?["id"] as? String == "waste|w2" && ledger.first?["reason"] as? String == "kind_mismatch",
                Comment(rawValue: r.text))
        let unsafe = json["idRefused"] as? [[String: Any]] ?? []
        #expect(Set(unsafe.compactMap { $0["id"] as? String }) == ["C<1>", "C\u{7}3"], Comment(rawValue: r.text))
        #expect(unsafe.allSatisfy { $0["reason"] as? String == "unsafe_id" })
        #expect(Self.ids(bench.book.value["stockMoves"]) == ["waste|w1"], "the valid move lands, the invalid one does not")
        #expect(Self.ids(bench.book.value["clients"]) == ["C2"], "the safe record lands, the unsafe one does not")
    }

    @Test("a ledger row past COVERS_CAP × 512 bytes refuses the whole LAN write: 413, nothing applied")
    func overCapRefusesWhole() async throws {
        let bench = try await LanServerTests.Bench(foldsDeltas: true)
        defer { bench.stop() }
        let pad = String(repeating: "x", count: LedgerDoor.rowBytes)
        let outbox = """
        {"deltas":[
          {"collection":"stockMoves","record":\(Self.goodMove)},
          {"collection":"clients","record":{"id":"C2","name":"Safe","rev":1}},
          {"collection":"stockSuperseded","record":{"id":"big","of":"x","pad":"\(pad)"}}],
         "tombstones":[],"cursor":null}
        """
        let r = try await bench.post("/api/store/deltas", json: outbox, headers: ["x-khayt-pin": "24682468"])
        #expect(r.status == 413, Comment(rawValue: String(r.text.prefix(200))))
        let json = try Self.reply(r.text)
        #expect(json["reason"] as? String == "ledger-too-large" && json["collection"] as? String == "stockSuperseded")
        #expect(Self.ids(bench.book.value["stockMoves"]).isEmpty && Self.ids(bench.book.value["clients"]).isEmpty,
                "nothing of a refused write is applied")
    }

    @Test("a clean write answers as before: no refusal lists in the reply")
    func cleanWriteUnchanged() async throws {
        let bench = try await LanServerTests.Bench(foldsDeltas: true)
        defer { bench.stop() }
        let outbox = #"{"deltas":[{"collection":"clients","record":{"id":"C2","name":"Safe","rev":1}}],"tombstones":[],"cursor":null}"#
        let r = try await bench.post("/api/store/deltas", json: outbox, headers: ["x-khayt-pin": "24682468"])
        let json = try Self.reply(r.text)
        #expect(r.status == 200 && json["applied"] as? Int == 1 && json["dropped"] as? Int == 0)
        #expect(json["ledgerRefused"] == nil && json["idRefused"] == nil, Comment(rawValue: r.text))
    }

    @Test("the cloud door: an oversized or invalid row is skipped from the merge and named; the round goes on")
    func cloudQuarantine() {
        let good = try! JSONDecoder().decode(JSONValue.self, from: Data(Self.goodMove.utf8))
        let bad = try! JSONDecoder().decode(JSONValue.self, from: Data(Self.badMove.utf8))
        let big: JSONValue = .object(["id": .string("big"), "of": .string("x"), "pad": .string(String(repeating: "x", count: LedgerDoor.rowBytes))])
        let book: [String: JSONValue] = ["stockMoves": .array([good, bad]), "stockSuperseded": .array([big]),
                                         "clients": .array([.object(["id": .string("C2")])])]
        let door = LedgerDoor.quarantineBook(book)
        #expect(Self.ids(door.book["stockMoves"]) == ["waste|w1"])
        #expect(Self.ids(door.book["stockSuperseded"]).isEmpty)
        #expect(door.book["clients"] == book["clients"], "other collections are untouched")
        #expect(door.refused == [.init(collection: "stockMoves", id: "waste|w2", reason: "kind_mismatch"),
                                 .init(collection: "stockSuperseded", id: "big", reason: "too_large")])
        // A clean book comes back as it was.
        let clean: [String: JSONValue] = ["stockMoves": .array([good])]
        #expect(LedgerDoor.quarantineBook(clean).book == clean && LedgerDoor.quarantineBook(clean).refused.isEmpty)
    }

    @Test("the cloud merge's own safe-id check reaches this app: an unsafe id is left out and named in idRefused (#3222)")
    func cloudIdRefusedDecodes() async throws {
        let engine = try KhaytEngine()
        let server: [String: JSONValue] = ["clients": .array([
            .object(["id": .string("C<1>"), "name": .string("Unsafe"), "rev": .number(1)]),
            .object(["id": .string("C2"), "name": .string("Safe"), "rev": .number(1)]),
        ])]
        let merged = try await engine.mergeFromCloud(local: ["clients": .array([])], server: server)
        let refused = merged.idRefused ?? []
        #expect(refused.count == 1, "the inbox's idRefused did not reach Merged")
        if case .object(let o)? = refused.first {
            #expect(o["id"] == .string("C<1>") && o["reason"] == .string("unsafe_id") && o["collection"] == .string("clients"))
        }
        #expect(Self.ids(merged.store["clients"]) == ["C2"], "the unsafe record was merged")
    }

    @Test("each skipped record is said once a session, however many pulls see it again")
    func saidOnce() {
        var seen: Set<String> = []
        let rows: [LedgerDoor.Refused] = [.init(collection: "stockMoves", id: "waste|w2", reason: "kind_mismatch"),
                                          .init(collection: "stockSuperseded", id: "big", reason: "too_large")]
        #expect(Shop.newlySkipped(rows, seen: &seen) == 2)
        #expect(Shop.newlySkipped(rows, seen: &seen) == 0, "the next pull sees the same rows: nothing new to say")
        #expect(Shop.newlySkipped(rows + [.init(collection: "clients", id: "C<1>", reason: "unsafe_id")], seen: &seen) == 1)
    }
}
