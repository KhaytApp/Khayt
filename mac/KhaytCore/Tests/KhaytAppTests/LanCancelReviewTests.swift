import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The #3409 review of J11 B2, on the Mac: the cancel and the Delivered answer a phone that acts on
/// them, so every answer is signed over the request's own nonce, a replay's included (#3); a PATCH
/// on an order's sub-path is no move (#1, the shared vectors hold the rule); the cancel is judged
/// again on the job inside the write (#2); and a phone's Delivered writes the activity line and owes
/// the WhatsApp milestone, as `Shop.markDelivered` does (#4). Sample data only.
@MainActor
@Suite(.serialized)
struct LanCancelReviewTests {
    typealias Peer = LanConnectorRoutesTests.Peer
    typealias Reply = LanServerTests.Bench.Reply

    static func bench() async throws -> LanServerTests.Bench {
        let bench = try await LanManagerRoutesTests.bench()
        bench.book.put(["id": .string("C1"), "status": .string("printing"), "project": .string("Hook"), "price": .number(60)])
        bench.book.put(["id": .string("C2"), "status": .string("printing"), "project": .string("Peg"), "price": .number(40)])
        bench.book.put(["id": .string("QC1"), "status": .string("qc"), "project": .string("Inspect"), "price": .number(40)])
        bench.book.put(["id": .string("V1"), "status": .string("completed"), "project": .string("Void"), "price": .number(40),
                        "voidedAt": .string("2026-12-02")])
        return bench
    }

    @Test("EVERY answer from the cancel and from Delivered is signed over the request's own nonce (#3408 requires it)")
    func everyAnswerSigned() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let mgr = try Self.ticked(bench)
        let plain = try PhoneRolesTests.codePaired(bench.devices, role: "manager", name: "P")
        let op = try PhoneRolesTests.codePaired(bench.devices, role: "operator", name: "O")
        let viewer = try PhoneRolesTests.codePaired(bench.devices, role: "viewer", name: "V")
        let owner = try PhoneRolesTests.codePaired(bench.devices, role: "owner", name: "Own")
        let cancel = #"{"status":"cancelled"}"#
        let cases: [(String, Peer, String, String, String, String?, Int)] = [
            ("cancel 200", mgr, "PATCH", "/api/orders/C1", cancel, "sig-c-1", 200),
            ("cancel replay", mgr, "PATCH", "/api/orders/C1", cancel, "sig-c-1", 200),
            ("cancel again (no write)", mgr, "PATCH", "/api/orders/C1", cancel, nil, 200),
            ("cancel 403 role-scope", plain, "PATCH", "/api/orders/C2", cancel, nil, 403),
            // An unknown job's cancel is the owner's by the rule: the 404 is an owner's phone's.
            ("cancel 404", owner, "PATCH", "/api/orders/nope", cancel, nil, 404),
            ("cancel 409 qc_fail_not_cancel", mgr, "PATCH", "/api/orders/QC1", cancel, nil, 409),
            ("cancel 409 not_cancellable", mgr, "PATCH", "/api/orders/V1", cancel, nil, 409),
            ("cancel 400 bad JSON", mgr, "PATCH", "/api/orders/C2", #"{"status":"#, nil, 400),
            ("cancel 422 key reused", mgr, "PATCH", "/api/orders/C1", #"{"status":"printing"}"#, "sig-c-1", 422),
            ("delivered 200", op, "POST", "/api/orders/SHIP1/delivered", "{}", "sig-d-1", 200),
            ("delivered replay", op, "POST", "/api/orders/SHIP1/delivered", "{}", "sig-d-1", 200),
            ("delivered unchanged", op, "POST", "/api/orders/SHIP1/delivered", "{}", nil, 200),
            ("delivered 403 role-scope", viewer, "POST", "/api/orders/SHIP1/delivered", "{}", nil, 403),
            ("delivered 404", op, "POST", "/api/orders/nope/delivered", "{}", nil, 404),
            ("delivered 409 not_completed", op, "POST", "/api/orders/C2/delivered", "{}", nil, 409),
            ("delivered 400 bad JSON", op, "POST", "/api/orders/SHIP1/delivered", "{", nil, 400),
        ]
        for (label, peer, method, path, body, key, status) in cases {
            let (reply, nonce) = try await Self.send(bench, peer, method, path, body, key: key)
            #expect(reply.status == status, Comment(rawValue: "\(label): \(reply.status) \(reply.text)"))
            #expect(LanDuplicateJobTests.signedRight(reply, peer, nonce), Comment(rawValue: "\(label): signed over this nonce"))
        }
    }

    /// One signed request; the reply and the nonce it was signed over.
    static func send(_ bench: LanServerTests.Bench, _ peer: Peer, _ method: String, _ path: String, _ json: String,
                     key: String? = nil) async throws -> (Reply, String) {
        let body = Data(json.utf8)
        var headers = peer.headers(method, path, body: body)
        headers["Content-Type"] = "application/json"
        if let key { headers["idempotency-key"] = key }
        let reply = try await bench.send(method, path, body: body, headers: headers)
        return (reply, headers["x-khayt-nonce"] ?? "")
    }

    static func status(_ bench: LanServerTests.Bench, _ id: String) -> String? {
        guard case .string(let s)? = LanManagerRoutesTests.row(bench, "printLog", id)?["status"] else { return nil }
        return s
    }

    static func ticked(_ bench: LanServerTests.Bench) throws -> Peer {
        let mgr = try PhoneRolesTests.codePaired(bench.devices, role: "manager", name: "M")
        #expect(bench.devices.setGrant(mgr.id, "orders:cancel", on: true))
        return mgr
    }

    @Test("the cancel and its replay are signed over each request's own nonce")
    func cancelSigned() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let mgr = try Self.ticked(bench)
        let (first, n1) = try await Self.send(bench, mgr, "PATCH", "/api/orders/C1", #"{"status":"cancelled"}"#, key: "rv-cancel-1")
        #expect(first.status == 200, Comment(rawValue: first.text))
        #expect(LanDuplicateJobTests.signedRight(first, mgr, n1), "the cancel is signed")
        #expect(Self.status(bench, "C1") == "cancelled", Comment(rawValue: "\(first.text) row: \(String(describing: LanManagerRoutesTests.row(bench, "printLog", "C1")))"))
        let (again, n2) = try await Self.send(bench, mgr, "PATCH", "/api/orders/C1", #"{"status":"cancelled"}"#, key: "rv-cancel-1")
        #expect(again.status == 200 && again.headers["idempotency-replayed"] == "true")
        #expect(LanDuplicateJobTests.signedRight(again, mgr, n2), "the replay is signed over the new nonce")
        // A refusal the rule makes (a manager without the grant) is the gate's, and signed too.
        let plain = try PhoneRolesTests.codePaired(bench.devices, role: "manager", name: "P")
        let (refused, n3) = try await Self.send(bench, plain, "PATCH", "/api/orders/C2", #"{"status":"cancelled"}"#)
        #expect(refused.status == 403 && LanDuplicateJobTests.signedRight(refused, plain, n3))
        #expect(Self.status(bench, "C2") == "printing")
    }

    @Test("Delivered: the 200, the unchanged repeat, the 409 and a replay are all signed")
    func deliveredSigned() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let op = try PhoneRolesTests.codePaired(bench.devices, role: "operator", name: "O")
        let (ok, n1) = try await Self.send(bench, op, "POST", "/api/orders/SHIP1/delivered", "{}", key: "rv-del-1")
        #expect(ok.status == 200 && LanDuplicateJobTests.signedRight(ok, op, n1), Comment(rawValue: ok.text))
        let (replay, n2) = try await Self.send(bench, op, "POST", "/api/orders/SHIP1/delivered", "{}", key: "rv-del-1")
        #expect(replay.headers["idempotency-replayed"] == "true" && LanDuplicateJobTests.signedRight(replay, op, n2))
        let (same, n3) = try await Self.send(bench, op, "POST", "/api/orders/SHIP1/delivered", "{}")
        #expect(same.status == 200 && same.json["unchanged"] as? Bool == true && LanDuplicateJobTests.signedRight(same, op, n3))
        let (early, n4) = try await Self.send(bench, op, "POST", "/api/orders/C2/delivered", "{}")
        #expect(early.status == 409 && LanDuplicateJobTests.signedRight(early, op, n4))
    }

    @Test("a PATCH on an order's sub-path is no move, even from a ticked manager")
    func subPathIsNoMove() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let mgr = try Self.ticked(bench)
        for sub in ["delivered", "photos", "ship", "payment", "approve"] {
            let (r, _) = try await Self.send(bench, mgr, "PATCH", "/api/orders/C2/\(sub)", #"{"status":"cancelled"}"#)
            #expect(r.status != 200, Comment(rawValue: "\(sub): \(r.status) \(r.text)"))
        }
        let (q, _) = try await Self.send(bench, mgr, "PATCH", "/api/orders/Q1/photos", #"{"status":"pending"}"#)
        #expect(q.status != 200)
        #expect(Self.status(bench, "C2") == "printing" && Self.status(bench, "Q1") == "quote")
    }

    @Test("judged again inside the write: a Decline that lost the race to the customer's yes is refused")
    func raceRefused() async throws {
        let engine = OperatorLockTests.sharedEngine
        let ctx: JSONValue = .object(["nowMs": .number(1_800_000_000_000)])
        let body: JSONValue = .object(["status": .string("cancelled")])
        // The gate saw a quote (quote:write); by the write the customer had said yes.
        let accepted: JSONValue = .object(["printLog": .array([.object(["id": .string("Q1"), "status": .string("pending"),
                                                                        "project": .string("Ask"), "hasQuote": .bool(true),
                                                                        "quoteAcceptedAt": .string("2026-12-16")])])])
        let out = try await engine.lanRest("orderPatch", store: accepted, args: [.string("Q1"), body, ctx])
        #expect(out.status == 403 && out.changed == nil)
        #expect(out.body == .object(["reason": .string("role-scope"), "required": .string("orders:cancel")]))
        // Still a quote: a decline needs no cancel scope.
        let quote: JSONValue = .object(["printLog": .array([.object(["id": .string("Q1"), "status": .string("quote"), "project": .string("Ask")])])])
        #expect(try await engine.lanRest("orderPatch", store: quote, args: [.string("Q1"), body, ctx]).status == 200)
    }

    @Test("a phone's Delivered writes the activity line and owes the WhatsApp milestone, as the Mac's own does")
    func deliveredOwes() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        var root = bench.book.value
        let ctx: JSONValue = .object(["nowMs": .number(1_800_000_000_000)])
        let done = try await Shop.applyLanRestWrite(into: &root, engine: bench.engine, words: bench.shop.words,
                                                    op: "orderDelivered", args: [.string("SHIP1"), ctx])
        #expect(done.outcome.status == 200)
        #expect(done.owed?.whatsApp == true && done.owed?.jobId == "SHIP1")
        #expect(done.owed?.before != nil, "the job as it was, for the milestone")
        guard case .array(let log)? = root["auditLog"] else { Issue.record("no activity log"); return }
        let lines = log.compactMap { row -> String? in
            if case .object(let o) = row, case .string(let d)? = o["detail"] { return d }
            return nil
        }
        #expect(lines.contains("SHIP1 → delivered"), Comment(rawValue: "\(lines)"))
        // Refused (not finished): nothing owed, no line.
        var other = bench.book.value
        let early = try await Shop.applyLanRestWrite(into: &other, engine: bench.engine, words: bench.shop.words,
                                                     op: "orderDelivered", args: [.string("C2"), ctx])
        #expect(early.outcome.status == 409 && early.owed == nil)
    }
}
