import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// The Mac's side of the signed and sealed `/api/store` contract (#3151), on a real server: the flag
/// read from the raw target the request MAC verified, the book sealed for the phone that asked, every
/// answer to a verified device signed over the bytes on the wire, and `device-clock` signed only after
/// the request's own MAC passed.
@Suite(.serialized) @MainActor
struct LanStoreSealServerTests {
    typealias Peer = LanConnectorRoutesTests.Peer

    static func requestRows() throws -> [[String: Any]] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/lan-store-seal-vectors.json")
        let v = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        return try #require(v["request"] as? [[String: Any]])
    }

    static func ask(_ bench: LanServerTests.Bench, _ peer: Peer, _ target: String,
                    tamper: ((inout [String: String]) -> Void)? = nil) async throws -> (LanServerTests.Bench.Reply, String) {
        var headers = peer.headers("GET", target)
        tamper?(&headers)
        let reply = try await bench.send("GET", target, headers: headers, timeout: 30)
        return (reply, headers["x-khayt-nonce"] ?? "")
    }

    static func signed(_ reply: LanServerTests.Bench.Reply, _ peer: Peer, nonce: String) -> Bool {
        reply.headers["x-khayt-reply-mac"] == LanStoreSeal.replyMac(key: peer.key, nonce: nonce, status: reply.status, body: reply.body)
    }

    @Test("the request MAC covers the raw target: every shared request case, stripped, changed and reordered")
    func requestVectors() throws {
        let rows = try Self.requestRows()
        #expect(rows.count >= 5)
        for r in rows {
            let name = r["name"] as? String ?? ""
            let canonical = LanDevices.canonical(method: r["method"] as? String ?? "", target: r["target"] as? String ?? "",
                                                 time: r["time"] as? String ?? "", nonce: r["nonce"] as? String ?? "",
                                                 body: Data(), bodyHash: nil)
            #expect(canonical == r["canonical"] as? String, Comment(rawValue: name))
            let mac = LanDevices.mac(key: Data(base64Encoded: r["deviceKey"] as? String ?? "") ?? Data(), canonical: canonical).base64EncodedString()
            #expect((mac == r["mac"] as? String) == (r["verdict"] as? String == "verified"), Comment(rawValue: name))
        }
    }

    @Test("asked with ?seal=1: sealed for this request, signed over the envelope; settings too; other params pass")
    func sealedWhenAsked() async throws {
        let bench = try await PhoneRolesTests.bench()
        let owner = try PhoneRolesTests.codePaired(bench.devices, role: "owner", name: "W")
        for target in ["/api/store?seal=1", "/api/store/settings?seal=1", "/api/store?seal=1&scope=whole"] {
            let (reply, nonce) = try await Self.ask(bench, owner, target)
            #expect(reply.status == 200, Comment(rawValue: target))
            #expect(Self.signed(reply, owner, nonce: nonce), Comment(rawValue: target))
            let verdict = LanStoreSeal.phoneVerdict(deviceKey: owner.key, method: "GET", target: target, nonce: nonce, status: 200,
                                                    replyMacHeader: reply.headers["x-khayt-reply-mac"], body: reply.body)
            guard case .accept(true, let book) = verdict else { Issue.record("\(target): \(verdict)"); continue }
            #expect((try? JSONSerialization.jsonObject(with: book)) is [String: Any], Comment(rawValue: target))
            #expect(!String(decoding: reply.body, as: UTF8.self).contains("printLog"), "nothing of the book in the clear")
            #expect(reply.headers["Cache-Control"] == "no-store" || reply.headers["cache-control"] == "no-store")
        }
        // The same book, plain, for a shipped phone: signed now, and the same bytes the sealed one opens to.
        let (plain, nonce) = try await Self.ask(bench, owner, "/api/store")
        #expect(plain.status == 200 && Self.signed(plain, owner, nonce: nonce))
        #expect(plain.headers["x-khayt-sealed"] == nil)
        #expect(LanStoreSeal.phoneVerdict(deviceKey: owner.key, method: "GET", target: "/api/store", nonce: nonce, status: 200,
                                          replyMacHeader: plain.headers["x-khayt-reply-mac"], body: plain.body)
                == .accept(sealed: false, book: plain.body))
        let (zero, _) = try await Self.ask(bench, owner, "/api/store?seal=0")
        #expect(zero.status == 200 && zero.headers["x-khayt-sealed"] == nil)
    }

    @Test("an unclear flag is 400 bad-seal, signed, and no book; a flag stripped on the way is 401")
    func refusals() async throws {
        let bench = try await PhoneRolesTests.bench()
        let owner = try PhoneRolesTests.codePaired(bench.devices, role: "owner", name: "W")
        for target in ["/api/store?seal=1&seal=0", "/api/store?seal=1&seal=1", "/api/store?seal=", "/api/store?seal",
                       "/api/store?seal=true", "/api/store?seal=%31", "/api/store/settings?seal=2"] {
            let (reply, nonce) = try await Self.ask(bench, owner, target)
            #expect(reply.status == 400 && reply.json["reason"] as? String == "bad-seal", Comment(rawValue: target))
            #expect(Self.signed(reply, owner, nonce: nonce), Comment(rawValue: target))
        }
        // Signed for ?seal=1, sent without it (stripped on the path): the MAC fails first. Never the book.
        var headers = owner.headers("GET", "/api/store?seal=1")
        var reply = try await bench.send("GET", "/api/store", headers: headers, timeout: 30)
        #expect(reply.status == 401 && reply.json["reason"] as? String == "device-auth")
        #expect(reply.headers["x-khayt-reply-mac"] == nil)
        // Changed to seal=0, or reordered: the same.
        headers = owner.headers("GET", "/api/store?seal=1")
        reply = try await bench.send("GET", "/api/store?seal=0", headers: headers, timeout: 30)
        #expect(reply.status == 401)
        headers = owner.headers("GET", "/api/store?seal=1&scope=whole")
        reply = try await bench.send("GET", "/api/store?scope=whole&seal=1", headers: headers, timeout: 30)
        #expect(reply.status == 401, "the raw target, never a normalised one")
        // The PIN, no device key: asking for a seal is 400, never the book in the clear; asking nothing is as before.
        reply = try await bench.send("GET", "/api/store?seal=1", headers: ["x-khayt-pin": PhoneRolesTests.pin], timeout: 30)
        #expect(reply.status == 400 && reply.json["reason"] as? String == "bad-seal" && reply.headers["x-khayt-reply-mac"] == nil)
        reply = try await bench.send("GET", "/api/store", headers: ["x-khayt-pin": PhoneRolesTests.pin], timeout: 30)
        #expect(reply.status == 200 && reply.headers["x-khayt-reply-mac"] == nil && reply.headers["x-khayt-sealed"] == nil)
    }

    @Test("the signed devices/self says store-seal to a role that reads the book, and only to one")
    func advertised() async throws {
        let bench = try await PhoneRolesTests.bench()
        for (role, want) in [("owner", true), ("manager", true), ("operator", false), ("viewer", false)] {
            let peer = try PhoneRolesTests.codePaired(bench.devices, role: role, name: role)
            let (reply, nonce) = try await Self.ask(bench, peer, "/api/devices/self")
            #expect(reply.status == 200 && Self.signed(reply, peer, nonce: nonce), Comment(rawValue: role))
            #expect(((reply.json["can"] as? [String]) ?? []).contains("store-seal") == want, Comment(rawValue: role))
        }
    }

    /// #3225 review (MEDIUM): the key was looked up again after the book was cut, so a phone removed in
    /// that window (Remove, a PIN change, an eviction) got the plain book, unsigned, for `seal=1`: 140 of
    /// 240 rounds in the review's probe. Now the key is captured with the flag; whatever happens to the
    /// device list meanwhile, the answer is sealed under it, or refused. Never the book in the clear.
    @Test("seal=1 never yields the plain book, even when the phone is removed mid-request")
    func revokedMidRequest() async throws {
        let bench = try await PhoneRolesTests.bench()
        var leaks = 0, sealed = 0, refused = 0
        for round in 0..<120 {
            let owner = try PhoneRolesTests.codePaired(bench.devices, role: "owner", name: "W\(round)")
            let devices = bench.devices
            let id = owner.id
            let delayMicros = (round % 60) * 250          // 0 … 15 ms
            DispatchQueue.global().asyncAfter(deadline: .now() + .microseconds(delayMicros)) { devices.remove(id) }
            let headers = owner.headers("GET", "/api/store?seal=1")
            let reply = try await bench.send("GET", "/api/store?seal=1", headers: headers, timeout: 30)
            let text = String(decoding: reply.body, as: UTF8.self)
            if reply.status == 200, text.contains("\"settings\"") || text.contains("printLog") { leaks += 1 }
            else if reply.status == 200 {
                // Sealed: and it opens under the key the phone held, for this very request.
                #expect(reply.headers["x-khayt-sealed"] == "1", "round \(round)")
                let verdict = LanStoreSeal.phoneVerdict(deviceKey: owner.key, method: "GET", target: "/api/store?seal=1",
                                                        nonce: headers["x-khayt-nonce"] ?? "", status: 200,
                                                        replyMacHeader: reply.headers["x-khayt-reply-mac"], body: reply.body)
                if case .accept(true, _) = verdict { sealed += 1 } else { Issue.record("round \(round): \(verdict)") }
            } else { refused += 1 }
            devices.remove(id)
        }
        #expect(leaks == 0, "seal=1 answered with the plain book \(leaks) time(s) (sealed \(sealed), refused \(refused))")
        #expect(sealed + refused == 120)
    }

    @Test("a role refusal and the whole-book refusal stay signed and are never sealed")
    func refusalsSignedNotSealed() async throws {
        let bench = try await PhoneRolesTests.bench()
        let op = try PhoneRolesTests.codePaired(bench.devices, role: "operator", name: "O")
        let manager = try PhoneRolesTests.codePaired(bench.devices, role: "manager", name: "M")
        var (reply, nonce) = try await Self.ask(bench, op, "/api/store?seal=1")
        #expect(reply.status == 403 && Self.signed(reply, op, nonce: nonce) && reply.headers["x-khayt-sealed"] == nil)
        #expect(reply.json["reason"] as? String == "role-scope")
        (reply, nonce) = try await Self.ask(bench, manager, "/api/store?seal=1&scope=whole")
        #expect(reply.status == 403 && Self.signed(reply, manager, nonce: nonce) && reply.headers["x-khayt-sealed"] == nil)
        #expect(LanStoreSeal.phoneVerdict(deviceKey: manager.key, method: "GET", target: "/api/store?seal=1&scope=whole", nonce: nonce,
                                          status: 403, replyMacHeader: reply.headers["x-khayt-reply-mac"], body: reply.body) == .refusal)
    }

    @Test("device-clock is signed for the phone whose MAC verified, and for nobody who only names it")
    func clockSigned() async throws {
        let bench = try await PhoneRolesTests.bench()
        let owner = try PhoneRolesTests.codePaired(bench.devices, role: "owner", name: "W")
        func headers(time: Int, key: Data) -> [String: String] {
            let nonce = String(repeating: "ab", count: 16)
            let canonical = LanDevices.canonical(method: "GET", target: "/api/store?seal=1", time: String(time), nonce: nonce,
                                                 body: Data(), bodyHash: nil)
            return ["x-khayt-device": owner.id, "x-khayt-time": String(time), "x-khayt-nonce": nonce,
                    "x-khayt-mac": LanDevices.mac(key: key, canonical: canonical).base64EncodedString()]
        }
        let late = LanConnectorRoutesTests.now - 3600
        var reply = try await bench.send("GET", "/api/store?seal=1", headers: headers(time: late, key: owner.key), timeout: 30)
        #expect(reply.status == 401 && reply.json["reason"] as? String == "device-clock" && reply.json["now"] != nil)
        #expect(reply.headers["x-khayt-reply-mac"] == LanStoreSeal.replyMac(key: owner.key, nonce: String(repeating: "ab", count: 16),
                                                                          status: 401, body: reply.body))
        #expect(LanStoreSeal.phoneVerdict(deviceKey: owner.key, method: "GET", target: "/api/store?seal=1",
                                          nonce: String(repeating: "ab", count: 16), status: 401,
                                          replyMacHeader: reply.headers["x-khayt-reply-mac"], body: reply.body) == .refusal)
        // The same clock with a MAC under another key: device-auth, unsigned (the MAC is checked before the clock).
        reply = try await bench.send("GET", "/api/store?seal=1", headers: headers(time: late, key: Data(repeating: 3, count: 32)), timeout: 30)
        #expect(reply.status == 401 && reply.json["reason"] as? String == "device-auth" && reply.headers["x-khayt-reply-mac"] == nil)
    }
}
