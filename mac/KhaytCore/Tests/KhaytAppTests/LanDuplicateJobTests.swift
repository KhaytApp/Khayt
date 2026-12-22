import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// `POST /api/orders/{id}/duplicate` at the door (~/Khayt-proposals/duplicate-job-lan.md §4–5):
/// a signed, enrolled phone only; the gate asks `orders:write`, or `quote:write`
/// for a quote's copy and for a job it cannot find; EVERY answer is signed over
/// the request's own nonce, the idempotency layer's included; a retry with the
/// same key replays the first copy and never makes a second; a book not read
/// yet is 503 busy and never kept. The copy itself is `DuplicateJobVectorTests`.
@MainActor
struct LanDuplicateJobTests {

    static func bench() async throws -> LanServerTests.Bench {
        let bench = try await PhoneRolesTests.bench()
        bench.book.put(["id": .string("J1"), "status": .string("pending"), "project": .string("Bracket")])
        bench.book.put(["id": .string("Q1"), "status": .string("quote"), "project": .string("Sign")])
        return bench
    }

    static func json(_ reply: LanServerTests.Bench.Reply) -> [String: Any] {
        (try? JSONSerialization.jsonObject(with: reply.body) as? [String: Any]) ?? [:]
    }

    @Test("the path names one job and nothing else")
    func paths() {
        #expect(LanServer.duplicatePath("/api/orders/J1/duplicate") == "J1")
        #expect(LanServer.duplicatePath("/api/orders/J%201/duplicate") == "J 1")
        for other in ["/api/orders//duplicate", "/api/orders/J1/duplicate/", "/api/orders/J1/duplicates",
                      "/api/orders/J1", "/api/orders/duplicate", "/api/order/J1/duplicate", "api/orders/J1/duplicate"] {
            #expect(LanServer.duplicatePath(other) == nil, Comment(rawValue: other))
        }
    }

    @Test("the PIN alone is refused unsigned, nothing at all is 401, and the hook is never reached")
    func pinIsNotEnough() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let pin = try await bench.post("/api/orders/J1/duplicate", json: "{}", headers: ["x-khayt-pin": LanDeviceKeysTests.pin])
        #expect(pin.status == 403 && pin.text.contains("device-key-required"))
        #expect(pin.headers["x-khayt-reply-mac"] == nil)
        #expect(try await bench.post("/api/orders/J1/duplicate", json: "{}").status == 401)
        #expect(bench.dupCalls.calls.isEmpty)
    }

    @Test("a job's copy is orders:write, a quote's (and an unknown job's) quote:write; can says so")
    func roles() async throws {
        for (role, job, quote) in [("viewer", false, false), ("operator", true, false), ("manager", true, true), ("owner", true, true)] {
            let bench = try await Self.bench()
            defer { bench.stop() }
            let phone = try PhoneRolesTests.codePaired(bench.devices, role: role, name: role)
            let (j, jBody) = try await PhoneRolesTests.status(bench, phone, "POST", "/api/orders/J1/duplicate", body: Data("{}".utf8))
            #expect(j == (job ? 201 : 403), "\(role) J1 \(j)")
            if !job { #expect(jBody["required"] as? String == "orders:write", Comment(rawValue: role)) }
            let (q, qBody) = try await PhoneRolesTests.status(bench, phone, "POST", "/api/orders/Q1/duplicate", body: Data("{}".utf8))
            #expect(q == (quote ? 201 : 403), "\(role) Q1 \(q)")
            if !quote { #expect(qBody["required"] as? String == "quote:write", Comment(rawValue: role)) }
            // A job the book does not have asks the stricter scope: the gate refuses first.
            let (n, nBody) = try await PhoneRolesTests.status(bench, phone, "POST", "/api/orders/nope/duplicate", body: Data("{}".utf8))
            if !quote { #expect(n == 403 && nBody["required"] as? String == "quote:write", "\(role) nope \(n)") }
            let reached = (job ? ["J1 {}"] : []) + (quote ? ["Q1 {}", "nope {}"] : [])
            #expect(bench.dupCalls.calls == reached, "\(role): \(bench.dupCalls.calls)")
            let (_, me) = try await PhoneRolesTests.status(bench, phone, "GET", "/api/devices/self")
            #expect(((me["can"] as? [String]) ?? []).contains("duplicate-job") == job, Comment(rawValue: role))
        }
    }

    /// One signed request, with its key; the reply and the nonce it was signed over.
    static func send(_ bench: LanServerTests.Bench, _ phone: LanConnectorRoutesTests.Peer, _ body: String,
                     key: String?) async throws -> (LanServerTests.Bench.Reply, String) {
        let path = "/api/orders/J1/duplicate"
        let data = Data(body.utf8)
        var headers = phone.headers("POST", path, body: data)
        if let key { headers["idempotency-key"] = key }
        let reply = try await bench.send("POST", path, body: data, headers: headers)
        return (reply, headers["x-khayt-nonce"] ?? "")
    }

    static func signedRight(_ reply: LanServerTests.Bench.Reply, _ phone: LanConnectorRoutesTests.Peer, _ nonce: String) -> Bool {
        reply.headers["x-khayt-reply-mac"] == LanServer.replyMac(key: phone.key, nonce: nonce, status: reply.status, body: reply.body)
    }

    @Test("signed, every answer: the copy, its refusal, its replay, a key used for another body, and busy")
    func signedAndKept() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let phone = try PhoneRolesTests.codePaired(bench.devices, role: "operator", name: "Op")

        // The copy, and its retry with the same key: replayed (signed over the
        // RETRY's nonce), and the hook reached once.
        let (made, n1) = try await Self.send(bench, phone, "{}", key: "dup-1")
        #expect(made.status == 201 && Self.signedRight(made, phone, n1))
        let (again, n2) = try await Self.send(bench, phone, "{}", key: "dup-1")
        #expect(again.status == 201 && again.body == made.body && Self.signedRight(again, phone, n2))
        #expect(again.headers["idempotency-replayed"] == "true")
        #expect(bench.dupCalls.calls == ["J1 {}"])

        // The same key for another body: 422, signed.
        let (reused, n3) = try await Self.send(bench, phone, #"{"project":"Other"}"#, key: "dup-1")
        #expect(reused.status == 422 && Self.signedRight(reused, phone, n3))
        // A malformed key: 400, signed.
        let (badKey, n4) = try await Self.send(bench, phone, "{}", key: "no spaces allowed")
        #expect(badKey.status == 400 && Self.signedRight(badKey, phone, n4))

        // The rule's own refusal: signed, and kept (a retry gets the same answer).
        bench.dupAnswers.next = [(400, #"{"code":"bad_field","error":"Not a field a copy takes","field":"price"}"#)]
        let (refused, n5) = try await Self.send(bench, phone, #"{"price":5}"#, key: "dup-2")
        #expect(refused.status == 400 && Self.signedRight(refused, phone, n5))
        _ = try await Self.send(bench, phone, #"{"price":5}"#, key: "dup-2")
        #expect(bench.dupCalls.calls.count == 2)

        // Not read yet: 503 busy with Retry-After, signed, and NOT kept: the
        // retry with the same key runs and makes the copy.
        bench.dupAnswers.next = [(503, #"{"ok":false,"reason":"busy"}"#)]
        let (busy, n6) = try await Self.send(bench, phone, "{}", key: "dup-3")
        #expect(busy.status == 503 && busy.headers["retry-after"] == "2" && Self.signedRight(busy, phone, n6))
        let (after, n7) = try await Self.send(bench, phone, "{}", key: "dup-3")
        #expect(after.status == 201 && Self.signedRight(after, phone, n7))
        #expect(bench.dupCalls.calls.count == 4)
    }

    @Test("a copy is keyed, and kept as money: 48 h, its own pool")
    func keyed() {
        #expect(LanServer.keyedActionPath("/api/orders/J1/duplicate"))
        #expect(LanServer.appliesKey(method: "POST", path: "/api/orders/J1/duplicate"))
        #expect(LanServer.isMoneyWrite(method: "POST", path: "/api/orders/J1/duplicate"))
        #expect(!LanServer.isMoneyWrite(method: "POST", path: "/api/orders/J1/ship"))
    }
}
