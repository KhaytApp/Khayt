import CryptoKit
import Foundation
import KhaytCore

// ── IDEMPOTENCY-KEY: A RETRY THAT CREATES NOTHING NEW ────────────────────
//
// A floor phone holds no book, so a POST that timed out after this Mac had
// taken it was sent again and created twice (the iPhone lane's audit, Nov
// 30). With an `Idempotency-Key` header, a repeat of the same request replays
// the first answer instead. The contract is the desktop's (#2818,
// `lib/lan-idempotency.js`, agreed Nov 30), mirrored here in Swift — not run
// on the window's engine — and pinned to the same vectors:
//
//   routes      POST /api/orders, /api/inventory, /api/waste, /api/expense
//               (and /v1); no header, no change
//   key         1-64 of [A-Za-z0-9-]; anything else 400 bad_idempotency_key,
//               nothing written
//   scope       device:<id> for a request whose device signature verified,
//               else "pin": one key from two devices is two entries
//   order       after the gate (PIN or signature) and the role; a refused
//               request stores nothing
//   fingerprint SHA-256 of the raw body bytes as received
//   first use   the route runs; its status and body are kept, unless 5xx
//   repeat      the kept status and body, byte for byte, application/json,
//               `Idempotency-Replayed: true`; nothing is created
//   other body  422 idempotency_key_reused
//   in flight   409 idempotency_in_flight, Retry-After: 1
//   kept        10 minutes from the first answer; memory only (a restart
//               forgets); 2000 at most, the oldest FINISHED one goes first
//   money       (Dec 4, #2975 read) a write that adds money each time it
//               runs — a new job, a job's payment, a new expense (`lib/lan-idempotency.js
//               MONEY_ACTIONS`) — is kept 48 h, in its own pool of 500: a phone
//               that lost a payment's answer and retried after an app
//               restart, 11 minutes on, ran it again

/// One server's keys. Main actor, as the server is.
@MainActor
final class LanIdempotencyStore {
    struct Entry {
        let fingerprint: String
        var answer: LanServer.Response?
        var finishedAt: Date?
        /// A money write's key: kept `moneyKeep`, counted against `moneyCap`.
        var money = false
    }

    static let keep: TimeInterval = 600
    static let cap = 2000
    /// `lib/lan-idempotency.js MONEY_TTL_MS` and `MONEY_MAX`.
    static let moneyKeep: TimeInterval = 48 * 3600
    static let moneyCap = 500

    private(set) var entries: [String: Entry] = [:]
    private var order: [String] = []

    // ── THE MONEY POOL OUTLIVES A RESTART ─────────────────────────────────
    //
    // 48 h in memory held only while the Mac stayed open: a payment whose
    // answer the phone lost, then a Mac restart, then the phone's retry, ran
    // the payment again (Dev Hub, Dec 4). So the FINISHED money entries — at
    // most `moneyCap`, small — are written to this Mac's own file beside the
    // book after each change, atomically, and read back at launch with what
    // is past 48 h dropped. The ordinary pool stays in memory: a create
    // repeated after a restart is a duplicate to tidy, not money twice.
    // Never in the book: what one machine has answered is not something to
    // sync. Nil (tests, no book) keeps everything in memory.
    var file: URL?

    private struct Kept: Codable {
        let id: String
        let fingerprint: String
        let status: Int
        let body: Data
        let at: Double
    }

    /// Read the money pool back, dropping what is past `moneyKeep`. What is
    /// already in memory wins: nothing a running server answered is replaced.
    func load(now: Date) {
        guard let file, let data = try? Data(contentsOf: file),
              let rows = try? JSONDecoder().decode([Kept].self, from: data) else { return }
        var loaded: [String] = []
        for row in rows.sorted(by: { $0.at < $1.at }) where entries[row.id] == nil {
            let at = Date(timeIntervalSince1970: row.at)
            guard now.timeIntervalSince(at) <= Self.moneyKeep, Self.isMoneyId(row.id) else { continue }
            let answer = LanServer.Response(status: row.status, headers: ["Content-Type": "application/json"], body: row.body)
            entries[row.id] = Entry(fingerprint: row.fingerprint, answer: answer, finishedAt: at, money: true)
            loaded.append(row.id)
        }
        // Oldest first, ahead of anything this run has seen: the cap drops them first.
        order = Array(loaded.suffix(Self.moneyCap)) + order
        for id in loaded.dropLast(Self.moneyCap) { entries[id] = nil }
    }

    /// Write the finished money entries. Not fatal: a Mac that cannot write
    /// here still replays in memory, as it did before.
    func save() {
        guard let file else { return }
        let rows: [Kept] = order.compactMap { id in
            guard let e = entries[id], e.money, let answer = e.answer, let at = e.finishedAt else { return nil }
            return Kept(id: id, fingerprint: e.fingerprint, status: answer.status, body: answer.body,
                        at: at.timeIntervalSince1970)
        }
        guard let data = try? JSONEncoder().encode(rows) else { return }
        // Owner-only (0600), as the book: the bodies replayed are answers —
        // a job's carries its customer, phone and price.
        try? StoreWriter.writePrivate(data, to: file)
    }

    /// Whether an id (`scope|METHOD path key`) is a money write's.
    static func isMoneyId(_ id: String) -> Bool {
        let tail = id.split(separator: "|", maxSplits: 1).last.map(String.init) ?? id
        let parts = tail.split(separator: " ", omittingEmptySubsequences: false)
        guard parts.count >= 3 else { return false }
        return LanServer.isMoneyWrite(method: String(parts[0]), path: String(parts[1]))
    }

    /// Forget what has outlived its keep: 48 h for money, 10 minutes else.
    func sweep(now: Date) {
        var moneyGone = false
        for (id, e) in entries {
            if let done = e.finishedAt, now.timeIntervalSince(done) > (e.money ? Self.moneyKeep : Self.keep) {
                entries[id] = nil
                order.removeAll { $0 == id }
                moneyGone = moneyGone || e.money
            }
        }
        if moneyGone { save() }
    }

    enum Begin { case run, replay(LanServer.Response), reused, inFlight }

    func begin(_ id: String, fingerprint: String, now: Date) -> Begin {
        sweep(now: now)
        if let e = entries[id] {
            guard e.fingerprint == fingerprint else { return .reused }
            if let answer = e.answer { return .replay(answer) }
            return .inFlight
        }
        let money = Self.isMoneyId(id)
        entries[id] = Entry(fingerprint: fingerprint, answer: nil, finishedAt: nil, money: money)
        order.append(id)
        // Each pool over its cap: the oldest FINISHED entries of THAT pool go,
        // never one in flight — so ordinary traffic cannot push a payment out.
        var evictedMoney = false
        for (pool, cap) in [(false, Self.cap), (true, Self.moneyCap)] {
            var count = entries.values.filter { $0.money == pool }.count
            var i = 0
            while count > cap, i < order.count {
                let old = order[i]
                if let e = entries[old], e.money == pool, e.finishedAt != nil, old != id {
                    entries[old] = nil
                    order.remove(at: i)
                    count -= 1
                    if pool { evictedMoney = true }
                } else {
                    i += 1
                }
            }
        }
        if evictedMoney { save() }
        return .run
    }

    func finish(_ id: String, _ answer: LanServer.Response, now: Date) {
        entries[id]?.answer = answer
        entries[id]?.finishedAt = now
        if entries[id]?.money == true { save() }
    }

    /// Kept nothing: a 5xx, or a run that never answered. A retry runs again.
    func abort(_ id: String) {
        entries[id] = nil
        order.removeAll { $0 == id }
    }
}

extension LanServer {
    /// Set by a route on an answer the Idempotency-Key must not keep; never sent.
    nonisolated static let notKeptHeader = "X-Khayt-Not-Kept"


    nonisolated static let idempotentPaths: Set<String> = ["/api/orders", "/api/inventory", "/api/waste", "/api/expense"]

    /// The create routes, and the phone's "which spool is in this head"
    /// (`POST /api/printer/{id}/trays/{head}/spool`), which may ADD a spool:
    /// a retry made a second one, relinked the head to it and orphaned the
    /// first (pre-release review M3, Dec 2). That route is the Mac's own; the
    /// desktop does not serve it.
    /// The manager phone's routes (manager-routes-contract.md) and "printed
    /// outside Khayt": a retry of a payment, a take from the waiting list or a
    /// care task must not happen twice, and the phone sends a key for each.
    /// Printed-outside used to ignore its key (Dec 3): harmless while the rule
    /// skips a finished job, but the key now does what it says.
    nonisolated static func keyedActionPath(_ path: String) -> Bool {
        if path == "/api/suppliers" { return true }
        if let (id, rest) = restSegment(path, under: "/api/orders/"), !id.isEmpty {
            // "" is the job itself (`PATCH /api/orders/:id`), which the phone keys.
            // "duplicate": a copy takes an invoice number, so a retry replays it (#3373).
            // "qc-fail": a retry must not fail the job twice (its key is required there).
            return ["", "payment", "shared", "ship", "shipped", "delivered", "printed-outside", "edit", "revise", "duplicate",
                    "qc-fail"].contains(rest)
        }
        if let (id, rest) = restSegment(path, under: "/api/waiting-list/"), !id.isEmpty { return rest == "take" }
        if let (id, rest) = restSegment(path, under: "/api/machines/care/"), !id.isEmpty {
            return rest == "done" || rest == "defer"
        }
        return false
    }

    /// `lib/lan-idempotency.js isMoney`: a write that adds money each time it
    /// runs — a job's payment, or a new expense. Its key is kept 48 h.
    nonisolated static func isMoneyWrite(method: String, path: String) -> Bool {
        guard ["POST", "PATCH", "PUT", "DELETE"].contains(method.uppercased()) else { return false }
        // A new job too (Dev Hub, Dec 4): a duplicate is money owed twice.
        if path == "/api/expense" || path == "/api/orders" { return true }
        // And a copy of a job: a new receivable each time it runs (#3373).
        if let (id, rest) = restSegment(path, under: "/api/orders/"), !id.isEmpty { return rest == "payment" || rest == "duplicate" }
        return false
    }

    /// `lib/lan-idempotency.js keyOf`: "POST /api/orders <key>".
    nonisolated static func idempotencyKeyOf(_ method: String, _ path: String, _ key: String) -> String {
        method.uppercased() + " " + path + " " + key
    }

    /// `lib/lan-idempotency.js validKey`: 1-64 of [A-Za-z0-9-].
    nonisolated static func validIdempotencyKey(_ key: String) -> Bool {
        guard (1...64).contains(key.unicodeScalars.count) else { return false }
        return key.unicodeScalars.allSatisfy {
            ("a"..."z").contains($0) || ("A"..."Z").contains($0) || ("0"..."9").contains($0) || $0 == "-"
        }
    }

    /// `lib/lan-idempotency.js scopeOf`: `device:<id>` for a verified device
    /// with an id, else "pin".
    nonisolated static func idempotencyScope(verified: Bool, deviceId: String?) -> String {
        guard verified, let deviceId, !deviceId.isEmpty else { return "pin" }
        return "device:" + deviceId
    }

    nonisolated static func fingerprint(_ body: Data) -> String {
        SHA256.hash(data: body).map { String(format: "%02x", $0) }.joined()
    }

    /// Run `handler` once for this request's key, AFTER the caller's gate has
    /// passed. No key, or not one of the routes: just the handler.
    /// `lib/lan-idempotency.js applies`: POST on the create routes, and ANY
    /// write method on the keyed actions (Dec 3, #2940 read): a payment sent
    /// again after a lost answer is not naturally a no-op.
    nonisolated static func appliesKey(method: String, path: String) -> Bool {
        let m = method.uppercased()
        if m == "POST", idempotentPaths.contains(path) || trayLinkPath(path) != nil { return true }
        return ["POST", "PATCH", "PUT", "DELETE"].contains(m) && keyedActionPath(path)
    }

    func once(_ request: Request, path: String, _ handler: () async -> Response) async -> Response {
        guard Self.appliesKey(method: request.method, path: path),
              let key = request.headers["idempotency-key"] else {
            // No key to keep against: the marker is still this server's own.
            var answer = await handler()
            answer.headers.removeValue(forKey: Self.notKeptHeader)
            return answer
        }
        guard Self.validIdempotencyKey(key) else {
            return .json(400, #"{"error":"bad_idempotency_key"}"#)
        }
        // The gate has passed: a signed request here is a verified one. A
        // scoped API token stands in for the PIN, as on the desktop.
        let signed = !request.tokenScoped && LanDevices.isSigned(request.headers)
        let scope = Self.idempotencyScope(verified: signed, deviceId: request.headers["x-khayt-device"])
        // With the route in it (`lib/lan-idempotency.js keyOf`, #2840): one
        // key on two routes is two entries, not a 422 on the second.
        // The method too: a PATCH and a POST with one key are two entries.
        let id = scope + "|" + Self.idempotencyKeyOf(request.method, path, key)
        switch idempotency.begin(id, fingerprint: Self.fingerprint(request.body), now: host.now()) {
        case .reused:
            return .json(422, #"{"error":"idempotency_key_reused"}"#)
        case .inFlight:
            var busy = Response.json(409, #"{"error":"idempotency_in_flight"}"#)
            busy.headers["Retry-After"] = "1"
            return busy
        case .replay(let answer):
            var again = Response(status: answer.status, headers: ["Content-Type": "application/json"], body: answer.body)
            again.headers["Idempotency-Replayed"] = "true"
            return again
        case .run:
            var answer = await handler()
            // Never kept: a server failure, or an answer its route marks as one
            // the next try must ask again (`notKeptHeader`, stripped here).
            if answer.status >= 500 || answer.headers.removeValue(forKey: Self.notKeptHeader) != nil {
                idempotency.abort(id)
            } else {
                idempotency.finish(id, answer, now: host.now())
            }
            return answer
        }
    }
}
