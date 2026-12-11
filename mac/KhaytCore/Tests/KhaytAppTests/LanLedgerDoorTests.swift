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

    @Test("each skipped record is said once, however many pulls see it again; id-less ones count one each")
    func saidOnce() {
        var seen: Set<String> = []
        let rows: [LedgerDoor.Refused] = [.init(collection: "stockMoves", id: "waste|w2", reason: "kind_mismatch"),
                                          .init(collection: "stockSuperseded", id: "big", reason: "too_large")]
        #expect(Shop.newlySkipped(rows, seen: &seen) == 2)
        #expect(Shop.newlySkipped(rows, seen: &seen) == 0, "the next pull sees the same rows: nothing new to say")
        #expect(Shop.newlySkipped(rows + [.init(collection: "clients", id: "C<1>", reason: "unsafe_id")], seen: &seen) == 1)
        // Two records with no id are two, not one (#3237 review LOW).
        let idless: [LedgerDoor.Refused] = [.init(collection: "stockMoves", id: nil, reason: "bad_id"),
                                            .init(collection: "stockMoves", id: nil, reason: "bad_id")]
        #expect(Shop.newlySkipped(idless, seen: &seen) == 2)
        #expect(Shop.newlySkipped(idless, seen: &seen) == 0)
    }

    @Test("what was said is remembered across launches; stock records and unsafe ids have words of their own")
    func rememberedAcrossLaunches() async throws {
        let suite = "khayt.test.door." + UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let ledger: [LedgerDoor.Refused] = [.init(collection: "stockMoves", id: "waste|w2", reason: "kind_mismatch")]
        let ids: [JSONValue] = [.object(["collection": .string("clients"), "id": .string("C<1>"), "reason": .string("unsafe_id")])]
        let first = Shop()
        first.ledgerSkippedDefaults = defaults
        first.noteLedgerSkipped(ledger, idRefused: ids, shop: "S1")
        let said = try #require(first.ledgerSkippedNote)
        #expect(said.contains(first.words.callIt("sync.ledger_skipped", ["n": .string("1")])))
        #expect(said.contains(first.words.callIt("mac.ids_skipped", ["n": .string("1")])),
                "a client with an unsafe id is not a stock record")
        // The next launch: a new Shop, the same rows from the cloud. Nothing to say.
        let next = Shop()
        next.ledgerSkippedDefaults = defaults
        next.noteLedgerSkipped(ledger, idRefused: ids, shop: "S1")
        #expect(next.ledgerSkippedNote == nil, "the banner came back on the next launch")
        // Another shop on this Mac has its own memory: the same row there is news.
        let other = Shop()
        other.ledgerSkippedDefaults = defaults
        other.noteLedgerSkipped(ledger, idRefused: nil, shop: "S2")
        #expect(other.ledgerSkippedNote != nil, "one shop's memory silenced another's")
    }

    @Test("more refused rows than the cap: said once, never again on later pulls")
    func overTheCapSaidOnce() {
        let rows = (0..<6000).map { LedgerDoor.Refused(collection: "stockMoves", id: "m\($0)", reason: "too_large") }
        let first = Shop.remember(ledger: rows, ids: [], before: [])
        #expect(first.ledger == 6000)
        let second = Shop.remember(ledger: rows, ids: [], before: first.after)
        #expect(second.ledger == 0, "the banner came back with every pull")
        let third = Shop.remember(ledger: rows, ids: [], before: second.after)
        #expect(third.ledger == 0)
    }

    @Test("a full memory of old rows never pushes out a row still refused")
    func liveRowsOutliveStaleOnes() {
        // 5,000 old keys that sort high, no longer refused; 3 live rows that sort low.
        let stale = (0..<5000).map { "stockMoves|=z\($0)|too_large" }
        let live = (0..<3).map { LedgerDoor.Refused(collection: "stockMoves", id: "a\($0)", reason: "too_large") }
        let first = Shop.remember(ledger: live, ids: [], before: stale)
        #expect(first.ledger == 3)
        #expect(first.after.count == 5003, "this pull's 3, then the 5,000 most recent")
        var memory = first.after
        for _ in 0..<3 {
            let again = Shop.remember(ledger: live, ids: [], before: memory)
            #expect(again.ledger == 0, "a live row was forgotten and said again")
            memory = again.after
        }
        #expect(memory.prefix(3).allSatisfy { $0.hasPrefix("stockMoves|=a") })
    }

    @Test("byte counts are JSON.stringify's: numbers as JavaScript writes them; a cut id is never over 64 units")
    func bytesAndIds() {
        #expect(LedgerDoor.jsonBytes(.number(1e21)) == 5, "1e+21")
        #expect(LedgerDoor.jsonBytes(.number(0.1)) == 3)
        #expect(LedgerDoor.jsonBytes(.number(1e16)) == 17, "10000000000000000, not 1e+16")
        #expect(LedgerDoor.jsonBytes(.object(["a": .string("x/y")])) == 11, "slashes are not escaped")
        let split = String(repeating: "a", count: 63) + "😀"   // 65 UTF-16 units; 64 would halve the emoji
        let cut = LedgerDoor.idForReply(.string(split))
        #expect((cut?.utf16.count ?? 99) <= 64)
        #expect(cut == String(repeating: "a", count: 63))
    }

    @Test("every deltas reply is signed for a key-paired phone, the refusals and the 413 included; devices/self says so")
    func signedForThePhone() async throws {
        let bench = try await LanServerTests.Bench(pin: PhoneRolesTests.pin, foldsDeltas: true, rest: true)
        defer { bench.stop() }
        let owner = try PhoneRolesTests.codePaired(bench.devices, role: "owner", name: "Owner")
        func post(_ text: String) async throws -> (LanServerTests.Bench.Reply, [String: String]) {
            let body = Data(text.utf8)
            var headers = owner.headers("POST", "/api/store/deltas", body: body)
            headers["content-type"] = "application/json"
            return (try await bench.send("POST", "/api/store/deltas", body: body, headers: headers, timeout: 30), headers)
        }
        let refusals = """
        {"deltas":[{"collection":"stockMoves","record":\(Self.badMove)},
                   {"collection":"clients","record":{"id":"C<1>","name":"Unsafe","rev":1}}],"tombstones":[],"cursor":null}
        """
        let pad = String(repeating: "x", count: LedgerDoor.rowBytes)
        let tooLarge = #"{"deltas":[{"collection":"stockSuperseded","record":{"id":"big","of":"x","pad":"\#(pad)"}}],"tombstones":[],"cursor":null}"#
        for (text, status) in [(refusals, 200), (tooLarge, 413)] {
            let (reply, headers) = try await post(text)
            #expect(reply.status == status, Comment(rawValue: String(reply.text.prefix(200))))
            let mac = reply.headers["x-khayt-reply-mac"]
            #expect(mac != nil && mac == LanServer.replyMac(key: owner.key, nonce: headers["x-khayt-nonce"] ?? "",
                                                             status: reply.status, body: reply.body),
                    "a \(status) deltas reply went out unsigned")
        }
        // A PIN-only push is never signed.
        let pinOnly = try await bench.post("/api/store/deltas", json: refusals, headers: ["x-khayt-pin": PhoneRolesTests.pin])
        #expect(pinOnly.headers["x-khayt-reply-mac"] == nil)
        // And the phone is told, on its signed devices/self, that this Mac signs deltas.
        let me = try await LanOwnerViewsTests.ask(bench, owner, "/api/devices/self")
        #expect(((me.json["can"] as? [String]) ?? []).contains("signs-deltas"))
    }
}
