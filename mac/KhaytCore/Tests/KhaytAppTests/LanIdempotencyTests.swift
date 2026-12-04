import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// `Idempotency-Key` on the LAN writes (`LanServer+Idempotency`): a floor
/// phone's retry after a timeout creates nothing new. The desktop's contract
/// (#2818), pinned to its shared vectors
/// (`test/fixtures/lan-idempotency-vectors.json`).
@MainActor
struct LanIdempotencyTests {
    typealias Bench = LanServerTests.Bench

    // MARK: - The shared vectors

    /// `validKey`, copied from the shared fixture (null and a number, which
    /// a header cannot carry, are left to the JavaScript side).
    static let validKey: [(String, Bool)] = [
        ("a", true), ("3f2b9c1e-7d4a-4c8e-9b1f-2a6d5e8c0b3a", true), ("ORDER-2026-11-30-0001", true),
        ("0123456789012345678901234567890123456789012345678901234567890123", true),
        ("01234567890123456789012345678901234567890123456789012345678901234", false),
        ("", false), ("has space", false), ("under_score", false), ("dot.key", false), ("slash/key", false),
        ("colon:key", false), ("ünïcode", false), ("tab\tkey", false), ("newline\n", false),
    ]

    @Test("a key is 1-64 of A-Z a-z 0-9 and hyphen, as the shared rule says")
    func keys() {
        for (key, valid) in Self.validKey {
            #expect(LanServer.validIdempotencyKey(key) == valid, Comment(rawValue: key.debugDescription))
        }
    }

    @Test("a verified device with an id is its own scope; anything else is the PIN's")
    func scopes() {
        #expect(LanServer.idempotencyScope(verified: true, deviceId: "dev-test-0001") == "device:dev-test-0001")
        #expect(LanServer.idempotencyScope(verified: false, deviceId: "dev-test-0001") == "pin")
        #expect(LanServer.idempotencyScope(verified: true, deviceId: nil) == "pin")
        #expect(LanServer.idempotencyScope(verified: true, deviceId: "") == "pin")
    }

    @Test("the copied vectors match the shared fixture, once it is on this branch")
    func fixture() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/lan-idempotency-vectors.json")
        guard let data = try? Data(contentsOf: file) else { return }   // before #2818 lands
        let root = try JSONDecoder().decode([String: JSONValue].self, from: data)
        guard case .array(let rows)? = root["validKey"] else { Issue.record("no validKey"); return }
        let strings: [(String, Bool)] = rows.compactMap { row in
            guard case .object(let o) = row, case .string(let k)? = o["key"], case .bool(let v)? = o["valid"] else { return nil }
            return (k, v)
        }
        #expect(strings.map(\.0) == Self.validKey.map(\.0) && strings.map(\.1) == Self.validKey.map(\.1),
                "the Mac's copy of the vectors has drifted from the shared file")
    }

    /// The money writes, read from the shared fixture itself (`money`), so
    /// the Mac and `lib/lan-idempotency.js isMoney` cannot disagree.
    @Test("money writes are the shared fixture's, and keep their key 48 h")
    func moneyVectors() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/lan-idempotency-vectors.json")
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: file))
        guard case .array(let rows)? = root["money"] else { Issue.record("no money vectors"); return }
        #expect(rows.count >= 10)
        for row in rows {
            guard case .object(let o) = row, case .string(let m)? = o["method"], case .string(let p)? = o["path"],
                  case .bool(let money)? = o["money"] else { Issue.record("bad row"); continue }
            #expect(LanServer.isMoneyWrite(method: m, path: p) == money, Comment(rawValue: "\(m) \(p)"))
        }
        #expect(LanIdempotencyStore.moneyKeep == 48 * 3600)
    }

    @Test("a payment retried 11 minutes on replays; an ordinary key is gone; 48 h is the limit")
    func moneyKeptLonger() {
        let store = LanIdempotencyStore()
        let t0 = Date(timeIntervalSince1970: 1_796_000_000)
        let pay = "device:d|" + LanServer.idempotencyKeyOf("POST", "/api/orders/A1/payment", "pay-1")
        let job = "device:d|" + LanServer.idempotencyKeyOf("POST", "/api/inventory", "spool-1")
        for id in [pay, job] {
            _ = store.begin(id, fingerprint: "f", now: t0)
            store.finish(id, .json(200, "{}"), now: t0)
        }
        let later = t0.addingTimeInterval(11 * 60)
        guard case .replay = store.begin(pay, fingerprint: "f", now: later) else {
            Issue.record("a payment retried at 11 minutes would run again"); return
        }
        guard case .run = store.begin(job, fingerprint: "f", now: later) else { Issue.record("an ordinary key outlived 10 minutes"); return }
        guard case .replay = store.begin(pay, fingerprint: "f", now: t0.addingTimeInterval(48 * 3600 - 1)) else {
            Issue.record("forgotten before 48 h"); return
        }
        guard case .run = store.begin(pay, fingerprint: "f", now: t0.addingTimeInterval(48 * 3600 + 1)) else {
            Issue.record("kept past 48 h"); return
        }
    }

    @Test("money keys are their own pool: a full ordinary pool never pushes a payment out")
    func moneyPool() {
        let store = LanIdempotencyStore()
        let t0 = Date(timeIntervalSince1970: 1_796_000_000)
        let pay = "pin|" + LanServer.idempotencyKeyOf("POST", "/api/orders/A1/payment", "pay-1")
        _ = store.begin(pay, fingerprint: "f", now: t0)
        store.finish(pay, .json(200, "{}"), now: t0)
        for i in 0...LanIdempotencyStore.cap {
            _ = store.begin("pin|k\(i)", fingerprint: "f", now: t0)
            store.finish("pin|k\(i)", .json(201, "{}"), now: t0)
        }
        #expect(store.entries[pay] != nil, "ordinary keys evicted a payment's")
        #expect(store.entries["pin|k0"] == nil, "the ordinary pool kept more than its cap")
        #expect(store.entries.values.filter { !$0.money }.count <= LanIdempotencyStore.cap)
    }

    /// Dev Hub, Dec 4: a payment whose answer the phone lost, then a Mac
    /// restart, then the retry — the money pool is on disk, so it replays.
    /// The file format, from the shared fixture (`persisted`): the desktop's
    /// money pool reads and writes the same rows, so the two cannot drift.
    @Test("the persisted rows load as the shared fixture says")
    func persistedVector() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let fixture = try JSONSerialization.jsonObject(
            with: Data(contentsOf: root.appending(path: "test/fixtures/lan-idempotency-vectors.json"))) as? [String: Any]
        let p = try #require(fixture?["persisted"] as? [String: Any])
        let now = try #require(p["now"] as? Double)
        let kept = try #require(p["kept"] as? [String])
        let folder = FileManager.default.temporaryDirectory
            .appending(path: "khayt-idem-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }   // scratch
        let file = folder.appending(path: "khayt-mac-idempotency.json")
        try JSONSerialization.data(withJSONObject: try #require(p["rows"])).write(to: file)
        let store = LanIdempotencyStore()
        store.file = file
        store.load(now: Date(timeIntervalSince1970: now))
        #expect(Set(store.entries.keys) == Set(kept))
        guard case .replay(let answer) = store.begin(kept[0], fingerprint: "f1", now: Date(timeIntervalSince1970: now)) else {
            Issue.record("the kept payment does not replay"); return
        }
        #expect(answer.status == 200 && answer.body == Data(#"{"paid":70}"#.utf8))
        // And what this store writes reads back as the same rows.
        store.save()
        let again = LanIdempotencyStore()
        again.file = file
        again.load(now: Date(timeIntervalSince1970: now))
        #expect(Set(again.entries.keys) == Set(kept))
    }

    @Test("the money pool outlives a restart; past 48 h and ordinary keys do not")
    func moneySurvivesRestart() throws {
        let folder = FileManager.default.temporaryDirectory
            .appending(path: "khayt-idem-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }   // scratch
        let file = folder.appending(path: "khayt-mac-idempotency.json")
        let t0 = Date(timeIntervalSince1970: 1_796_000_000)
        let pay = "device:d|" + LanServer.idempotencyKeyOf("POST", "/api/orders/A1/payment", "pay-1")
        let old = "device:d|" + LanServer.idempotencyKeyOf("POST", "/api/orders/A2/payment", "pay-0")
        let job = "device:d|" + LanServer.idempotencyKeyOf("POST", "/api/inventory", "spool-1")

        let before = LanIdempotencyStore()
        before.file = file
        _ = before.begin(old, fingerprint: "f", now: t0)
        before.finish(old, .json(200, #"{"paid":10}"#), now: t0)
        let paidAt = t0.addingTimeInterval(47 * 3600)
        for id in [pay, job] {
            _ = before.begin(id, fingerprint: "f", now: paidAt)
            before.finish(id, .json(200, #"{"paid":70}"#), now: paidAt)
        }
        // A payment still in flight is not an answer, and is not written.
        let running = "device:d|" + LanServer.idempotencyKeyOf("POST", "/api/orders/A3/payment", "pay-2")
        _ = before.begin(running, fingerprint: "f", now: paidAt)
        #expect(FileManager.default.fileExists(atPath: file.path))
        // Owner-only, as the book (#2987 read): the bodies are answers, and a
        // job's carries its customer, phone and price.
        let mode = try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? Int
        #expect(mode == 0o600, "the replay file is \(String(mode ?? 0, radix: 8)), readable by others")

        // The Mac restarts 49 h after t0, 2 h after the payment.
        let after = LanIdempotencyStore()
        after.file = file
        after.load(now: t0.addingTimeInterval(49 * 3600))
        guard case .replay(let answer) = after.begin(pay, fingerprint: "f", now: t0.addingTimeInterval(49 * 3600)) else {
            Issue.record("a payment retried after a restart would run again"); return
        }
        #expect(answer.status == 200 && answer.body == Data(#"{"paid":70}"#.utf8))
        #expect(after.entries[old] == nil, "a key past 48 h came back")
        #expect(after.entries[job] == nil, "an ordinary key was written to disk")
        #expect(after.entries[running] == nil, "an answer that never finished was written")
        // Another body under the same key is still refused after the restart.
        guard case .reused = after.begin(pay, fingerprint: "other", now: t0.addingTimeInterval(49 * 3600)) else {
            Issue.record("the fingerprint did not survive"); return
        }
        // A missing or broken file is no file: memory only, nothing thrown.
        try Data("not json".utf8).write(to: file)
        let broken = LanIdempotencyStore()
        broken.file = file
        broken.load(now: t0)
        #expect(broken.entries.isEmpty)
    }

    // MARK: - On the wire

    static let pin = ["x-khayt-pin": "24682468"]
    static func orders(_ bench: Bench) -> Int { LanRestTests.rows(bench, "printLog").count }

    @Test("the same key twice: one job, and the second answer is the first, replayed")
    func replay() async throws {
        let bench = try await Bench(rest: true)
        defer { bench.stop() }
        let before = Self.orders(bench)
        let body = Data(#"{"project":"Bracket"}"#.utf8)
        let key = Self.pin.merging(["Idempotency-Key": "order-0001"]) { a, _ in a }
        let first = try await bench.send("POST", "/api/orders", body: body, headers: key)
        let again = try await bench.send("POST", "/api/orders", body: body, headers: key)
        #expect(first.status == 201 || first.status == 200, Comment(rawValue: first.text))
        #expect(Self.orders(bench) == before + 1, "a retry created a second job")
        #expect(again.status == first.status && again.body == first.body, "the replay is not the first answer")
        #expect(again.headers["idempotency-replayed"] == "true")
        #expect(first.headers["idempotency-replayed"] == nil)
        // Through /v1 too: the same route, the same key, still one job.
        _ = try await bench.send("POST", "/v1/orders", body: body, headers: key)
        #expect(Self.orders(bench) == before + 1)
    }

    /// Dev Hub, Dec 4: a create's key is a money key, so a phone that lost
    /// the answer and retries 11 minutes on (past the ordinary 10) gets the
    /// first job back, not a second. The LAN create takes no deposit
    /// (`lib/lan-rest.js orderCreate`), so nothing is paid on either.
    @Test("a new job retried at 11 minutes replays: one job, nothing paid twice")
    func createRetriedLate() async throws {
        let bench = try await Bench(rest: true)
        defer { bench.stop() }
        let before = Self.orders(bench)
        // The fixture's own jobs carry payments; only what the creates add counts.
        let paidTotal = {
            LanRestTests.rows(bench, "printLog").reduce(0.0) { sum, row in
                sum + JSSemantics.number(row["paidAmount"] ?? .number(0))
            }
        }
        let paidBefore = paidTotal()
        let body = Data(#"{"project":"Bracket","price":120}"#.utf8)
        let key = Self.pin.merging(["Idempotency-Key": "order-late-1"]) { a, _ in a }
        let first = try await bench.send("POST", "/api/orders", body: body, headers: key)
        #expect(first.status == 201 || first.status == 200, Comment(rawValue: first.text))
        bench.box.now = bench.box.now.addingTimeInterval(11 * 60)
        let again = try await bench.send("POST", "/api/orders", body: body, headers: key)
        #expect(again.headers["idempotency-replayed"] == "true", "a create retried at 11 minutes ran again")
        #expect(again.body == first.body)
        #expect(Self.orders(bench) == before + 1, "a second job was made")
        #expect(paidTotal() == paidBefore, "the creates recorded \(paidTotal() - paidBefore) paid")
    }

    @Test("the same key with another body is 422, and writes nothing")
    func reused() async throws {
        let bench = try await Bench(rest: true)
        defer { bench.stop() }
        let key = Self.pin.merging(["Idempotency-Key": "order-0002"]) { a, _ in a }
        _ = try await bench.send("POST", "/api/orders", body: Data(#"{"project":"A"}"#.utf8), headers: key)
        let before = Self.orders(bench)
        let other = try await bench.send("POST", "/api/orders", body: Data(#"{"project":"B"}"#.utf8), headers: key)
        #expect(other.status == 422 && other.text.contains("idempotency_key_reused"), Comment(rawValue: other.text))
        #expect(Self.orders(bench) == before)
    }

    @Test("a bad key is 400 and writes nothing; no key is as before (each POST creates)")
    func badAndNone() async throws {
        let bench = try await Bench(rest: true)
        defer { bench.stop() }
        let before = Self.orders(bench)
        let bad = try await bench.send("POST", "/api/orders", body: Data(#"{"project":"A"}"#.utf8),
                                       headers: Self.pin.merging(["Idempotency-Key": "under_score"]) { a, _ in a })
        #expect(bad.status == 400 && bad.text.contains("bad_idempotency_key"), Comment(rawValue: bad.text))
        #expect(Self.orders(bench) == before)
        _ = try await bench.send("POST", "/api/orders", body: Data(#"{"project":"A"}"#.utf8), headers: Self.pin)
        _ = try await bench.send("POST", "/api/orders", body: Data(#"{"project":"A"}"#.utf8), headers: Self.pin)
        #expect(Self.orders(bench) == before + 2)
    }

    @Test("a refused request stores nothing: the same key with the PIN then runs")
    func refusedStoresNothing() async throws {
        let bench = try await Bench(rest: true)
        defer { bench.stop() }
        let before = Self.orders(bench)
        let body = Data(#"{"project":"A"}"#.utf8)
        let refused = try await bench.send("POST", "/api/orders", body: body, headers: ["Idempotency-Key": "order-0003"])
        #expect(refused.status == 401)
        let ran = try await bench.send("POST", "/api/orders", body: body,
                                       headers: Self.pin.merging(["Idempotency-Key": "order-0003"]) { a, _ in a })
        #expect(ran.headers["idempotency-replayed"] == nil, "a refusal was kept and replayed")
        #expect(Self.orders(bench) == before + 1)
    }

    // MARK: - The store

    @Test("kept ten minutes from the answer; past the cap the oldest FINISHED goes, never one in flight")
    func store() {
        let store = LanIdempotencyStore()
        let t0 = Date(timeIntervalSince1970: 1_796_000_000)
        guard case .run = store.begin("pin|a", fingerprint: "f", now: t0) else { Issue.record("first use did not run"); return }
        guard case .inFlight = store.begin("pin|a", fingerprint: "f", now: t0) else { Issue.record("not in flight"); return }
        store.finish("pin|a", .json(201, "{}"), now: t0)
        guard case .replay = store.begin("pin|a", fingerprint: "f", now: t0.addingTimeInterval(599)) else {
            Issue.record("forgotten within ten minutes"); return
        }
        guard case .run = store.begin("pin|a", fingerprint: "f", now: t0.addingTimeInterval(601)) else {
            Issue.record("kept past ten minutes"); return
        }
        // The cap: one still in flight, then 2000 finished ones.
        let cap = LanIdempotencyStore()
        _ = cap.begin("held", fingerprint: "f", now: t0)
        for i in 0..<LanIdempotencyStore.cap {
            _ = cap.begin("k\(i)", fingerprint: "f", now: t0)
            cap.finish("k\(i)", .json(201, "{}"), now: t0)
        }
        #expect(cap.entries.count <= LanIdempotencyStore.cap)
        #expect(cap.entries["held"] != nil, "an entry in flight was evicted")
        #expect(cap.entries["k0"] == nil, "the oldest finished one was kept")
        // A 5xx keeps nothing: the retry runs again.
        let five = LanIdempotencyStore()
        _ = five.begin("pin|b", fingerprint: "f", now: t0)
        five.abort("pin|b")
        guard case .run = five.begin("pin|b", fingerprint: "f", now: t0) else { Issue.record("an aborted key was kept"); return }
    }
}
