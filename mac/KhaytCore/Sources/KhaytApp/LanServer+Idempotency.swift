import CryptoKit
import Foundation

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

/// One server's keys. Main actor, as the server is.
@MainActor
final class LanIdempotencyStore {
    struct Entry {
        let fingerprint: String
        var answer: LanServer.Response?
        var finishedAt: Date?
    }

    static let keep: TimeInterval = 600
    static let cap = 2000

    private(set) var entries: [String: Entry] = [:]
    private var order: [String] = []

    /// Forget what has outlived `keep`.
    func sweep(now: Date) {
        for (id, e) in entries {
            if let done = e.finishedAt, now.timeIntervalSince(done) > Self.keep {
                entries[id] = nil
                order.removeAll { $0 == id }
            }
        }
    }

    enum Begin { case run, replay(LanServer.Response), reused, inFlight }

    func begin(_ id: String, fingerprint: String, now: Date) -> Begin {
        sweep(now: now)
        if let e = entries[id] {
            guard e.fingerprint == fingerprint else { return .reused }
            if let answer = e.answer { return .replay(answer) }
            return .inFlight
        }
        entries[id] = Entry(fingerprint: fingerprint, answer: nil, finishedAt: nil)
        order.append(id)
        // Over the cap: the oldest FINISHED entries go, never one in flight.
        var i = 0
        while entries.count > Self.cap, i < order.count {
            let old = order[i]
            if entries[old]?.finishedAt != nil, old != id {
                entries[old] = nil
                order.remove(at: i)
            } else {
                i += 1
            }
        }
        return .run
    }

    func finish(_ id: String, _ answer: LanServer.Response, now: Date) {
        entries[id]?.answer = answer
        entries[id]?.finishedAt = now
    }

    /// Kept nothing: a 5xx, or a run that never answered. A retry runs again.
    func abort(_ id: String) {
        entries[id] = nil
        order.removeAll { $0 == id }
    }
}

extension LanServer {

    nonisolated static let idempotentPaths: Set<String> = ["/api/orders", "/api/inventory", "/api/waste", "/api/expense"]

    /// The create routes, and the phone's "which spool is in this head"
    /// (`POST /api/printer/{id}/trays/{head}/spool`), which may ADD a spool:
    /// a retry made a second one, relinked the head to it and orphaned the
    /// first (pre-release review M3, Dec 2). That route is the Mac's own; the
    /// desktop does not serve it.
    nonisolated static func idempotent(_ path: String) -> Bool {
        idempotentPaths.contains(path) || trayLinkPath(path) != nil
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
    func once(_ request: Request, path: String, _ handler: () async -> Response) async -> Response {
        guard request.method == "POST", Self.idempotent(path),
              let key = request.headers["idempotency-key"] else { return await handler() }
        guard Self.validIdempotencyKey(key) else {
            return .json(400, #"{"error":"bad_idempotency_key"}"#)
        }
        // The gate has passed: a signed request here is a verified one. A
        // scoped API token stands in for the PIN, as on the desktop.
        let signed = !request.tokenScoped && LanDevices.isSigned(request.headers)
        let scope = Self.idempotencyScope(verified: signed, deviceId: request.headers["x-khayt-device"])
        // With the route in it (`lib/lan-idempotency.js keyOf`, #2840): one
        // key on two routes is two entries, not a 422 on the second.
        let id = scope + "|" + Self.idempotencyKeyOf("POST", path, key)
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
            let answer = await handler()
            if answer.status >= 500 {
                idempotency.abort(id)
            } else {
                idempotency.finish(id, answer, now: host.now())
            }
            return answer
        }
    }
}
