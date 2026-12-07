import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The Mac LAN server audit of Dec 6 (at 4f63ba4), through the real server
/// where it can be: items 2, 4, 5 and 6. Item 1 (a read token writing
/// machines) is the shared rule's, held by `test/fixtures/api-token-scopes-vectors.json`.
/// Sample data only.
@MainActor
@Suite(.serialized)
struct LanAuditDec6Tests {

    // MARK: - 2 · a token never borrows a phone's name

    @Test("a token's payment is recorded as the token, whatever device header it sends")
    func tokenCannotForgeTheActor() async throws {
        let bench = try await LanManagerRoutesTests.bench()
        defer { bench.stop() }
        let owner = try PhoneRolesTests.codePaired(bench.devices, role: "owner", name: "Owner")
        let token = LanRestTests.withToken(bench, scopes: ["orders:write"])
        var headers = LanRestTests.bearer(token)
        headers["x-khayt-device"] = owner.id            // sniffed, unsigned
        headers["Content-Type"] = "application/json"
        let r = try await bench.send("POST", "/api/orders/PAY1/payment",
                                     body: Data(#"{"amount":10,"method":"cash"}"#.utf8), headers: headers)
        let job = try #require(LanManagerRoutesTests.row(bench, "printLog", "PAY1"))
        guard r.status == 200 else {
            Issue.record("expected the token payment to land: \(r.status) \(r.text)")
            #expect(job["paymentAudit"] == nil, Comment(rawValue: r.text))
            return
        }
        guard case .array(let audit)? = job["paymentAudit"], case .object(let line)? = audit.last else {
            Issue.record("no audit line"); return
        }
        #expect(line["device"] != .string(owner.id), "the header named the owner's phone")
        #expect(line["role"] == .string("token"))
        guard case .string(let who)? = line["device"] else { Issue.record("no device"); return }
        #expect(who.hasPrefix("api-token:tok_") && who.contains("(Test)"), Comment(rawValue: who))
    }

    // MARK: - 4 · guesses counted per /64, everywhere

    @Test("wrong guesses at a secret count per /64 for any IPv6 address; the connection cap keeps full on-link addresses")
    func guessesPerPrefix() {
        #expect(LanServer.guessKey("fe80::1%en0") == LanServer.guessKey("fe80::2:3:4:5%en1"))
        #expect(LanServer.guessKey("fd00:1:2:3::a") == LanServer.guessKey("fd00:1:2:3:ffff::b"))
        #expect(LanServer.guessKey("2001:db8:5:6::a") != LanServer.guessKey("2001:db8:5:7::a"))
        #expect(LanServer.guessKey("::ffff:192.168.1.5") == "192.168.1.5")
        #expect(LanServer.guessKey("192.168.1.5") == "192.168.1.5")
        #expect(LanServer.pinThrottleKey("fe80::9") == LanServer.guessKey("fe80::9"))
        // The connection cap and intake budgets: on-link stays per address (Oct 2026).
        #expect(LanServer.throttleKey("fe80::1%en0", onLink: []) != LanServer.throttleKey("fe80::2%en0", onLink: []))
    }

    @Test("every failure counter is keyed by guessKey, none by throttleKey")
    func failureCountersUseTheGuessKey() {
        let server = MenuCoverageTests.source("LanServer.swift")
        let rest = MenuCoverageTests.source("LanServer+Rest.swift")
        let slicer = MenuCoverageTests.source("LanServer+SlicerUpload.swift")
        for (text, needle) in [(rest, #"Self.guessKey(request.remote) + ":apitok""#),
                               (rest, #"Self.guessKey(request.remote) + ":wh:printer""#),
                               (server, #"Self.guessKey(request.remote) + ":wh:" + source"#),
                               (server, #"Self.guessKey(request.remote) + ":wh:" + carrier"#),
                               (slicer, "let visitor = Self.guessKey(remote)")] {
            #expect(text.contains(needle), Comment(rawValue: needle))
        }
        #expect(!(server + rest + slicer).contains(#"throttleKey(request.remote) + ":"#))
    }

    @Test("the intake form's waiting requests are counted, and past the cap the write refuses")
    func waitingListCapped() {
        func row(_ source: String, _ status: String) -> JSONValue {
            .object(["source": .string(source), "status": .string(status)])
        }
        let list = Array(repeating: row("intake_form", "active"), count: 3)
            + [row("intake_form", "taken"), row("manual", "active")]
        #expect(LanServer.waitingFromIntake(list) == 3)
        #expect(LanServer.maxWaitingFromIntake == 500 && LanServer.maxIntakeSessions == 500)
        let source = MenuCoverageTests.source("LanServer.swift")
        #expect(source.contains("if LanServer.waitingFromIntake(list) >= LanServer.maxWaitingFromIntake { throw LanServer.IntakeFull() }"))
        #expect(source.contains("catch is IntakeFull {\n            return .open(503"))
        #expect(source.contains("if out.count >= maxIntakeSessions {"), "the global cap, in makingRoom")
        #expect(LanServer.maxSessionsPerVisitor == 20)
        #expect(source.contains("sessions = Self.makingRoom(sessions, for: ip)"))
    }

    // MARK: - 5 · a sniffed device id stops getting large heads

    @Test("forgeries of a phone's id from another address strike only that address; the phone's own 1.2 MB upload lands")
    func sniffedIdStruckAtTheHead() async throws {
        let bench = try await PhoneRolesTests.bench()
        defer { bench.stop() }
        let phone = try PhoneRolesTests.codePaired(bench.devices, role: "owner", name: "P")
        let big = Data(repeating: 0x41, count: 1_200_000)
        let target = "/api/orders/x/photos"
        func forged(from remote: String) -> LanServer.Request {
            var h = phone.headers("POST", target, body: Data())
            h["x-khayt-mac"] = Data((0..<32).map { _ in UInt8.random(in: 0...255) }).base64EncodedString()
            return LanServer.Request(method: "POST", path: target, query: [:], headers: h, body: big, remote: remote)
        }
        func head(from remote: String) -> LanServer.Request {
            let h = phone.headers("POST", target, body: Data())
            return LanServer.Request(method: "POST", path: target, query: [:], headers: h, body: Data(), remote: remote)
        }
        let stranger = "10.9.9.9"
        // Two forged bodies from the stranger: each refused, each a strike there.
        for _ in 0..<LanServer.headStrikeLimit {
            let refused = await bench.server.pinGate(forged(from: stranger))
            #expect(refused?.status == 401)
        }
        // The stranger's next head is 429 (retry, never "pair again")...
        let struck = await bench.server.pinGate(head(from: stranger), headOnly: true)
        #expect(struck?.status == 429)
        let struckBody = struck.map { String(decoding: $0.body, as: UTF8.self) } ?? ""
        #expect(struckBody.contains("device-busy"))
        // ...and the phone, from its own address, is not touched.
        #expect(await bench.server.pinGate(head(from: "127.0.0.1"), headOnly: true) == nil)
        // A bare request with the id and no signature is never a strike.
        let bare = LanServer.Request(method: "GET", path: "/api/queue", query: [:],
                                     headers: ["x-khayt-device": phone.id], body: Data(), remote: "10.8.8.8")
        for _ in 0..<5 { _ = await bench.server.pinGate(bare) }
        #expect(await bench.server.pinGate(head(from: "10.8.8.8"), headOnly: true) == nil)
        // The genuine phone's own large upload goes through the head and is read.
        let reply = try await LanConnectorRoutesTests.call(bench, phone, "POST", target, body: big,
                                                           extra: ["Content-Type": "image/jpeg"])
        #expect(reply.status != 429 && reply.status != 401, Comment(rawValue: "\(reply.status) \(reply.text)"))
    }

    @Test("a strike is cleared when that id from that address verifies in full")
    func strikeCleared() async throws {
        let bench = try await PhoneRolesTests.bench()
        defer { bench.stop() }
        let phone = try PhoneRolesTests.codePaired(bench.devices, role: "owner", name: "P")
        let key = LanServer.headStrikeKey(phone.id, "127.0.0.1")
        bench.server.headStrikes[key] = (LanServer.headStrikeLimit, Date())
        let (ok, _) = try await PhoneRolesTests.status(bench, phone, "GET", "/api/queue")
        #expect(ok == 200)
        #expect(bench.server.headStrikes[key] == nil)
    }

    @Test("a right token, slicer key or long printer token passes a lockout; a wrong one meets it")
    func rightSecretPassesLockout() {
        let rest = MenuCoverageTests.source("LanServer+Rest.swift")
        let slicer = MenuCoverageTests.source("LanServer+SlicerUpload.swift")
        // The token is verified before the lockout is read, and the lockout is
        // read only on its failure branch.
        guard let verify = rest.range(of: "guard let token = ApiTokens.verify("),
              let lock = rest.range(of: "lanIsLockedOut(record, now: now)) == true {\n                return .open(429") else {
            Issue.record("apiTokenGate shape not found"); return
        }
        #expect(verify.lowerBound < lock.lowerBound)
        #expect(slicer.contains("if !right, (try? await host.engine.lanIsLockedOut(slicerFailures[visitor], now: now)) == true {"))
        #expect(rest.contains("if lockedOut && !(right && token.count >= Self.webhookTokenPassesLockout) {"))
        #expect(LanServer.webhookTokenPassesLockout >= 16)
    }

    @Test("the estimate's hourly allowance is looked at from the head, before 32 MB is read")
    func estimateLimitAtTheHead() {
        let source = MenuCoverageTests.source("LanServer.swift")
        guard let head = source.range(of: "func largeUploadRefusal("),
              let end = source.range(of: "nonisolated static func openToAnyOrigin", range: head.upperBound..<source.endIndex) else {
            Issue.record("largeUploadRefusal not found"); return
        }
        let body = source[head.upperBound..<end.lowerBound]
        #expect(body.contains("estimatesSpent(probe, now: host.now())"))
        // Auth before the allowance, and the allowance before any body.
        let auth = try? #require(body.range(of: "hasSession(probe"))
        let spent = try? #require(body.range(of: "estimatesSpent("))
        if let auth, let spent { #expect(auth.lowerBound < spent.lowerBound) }
    }

    // MARK: - 6 · nothing said before auth

    @Test("an unconfigured carrier webhook answers as a wrong signature and is counted")
    func carrierUnconfigured() {
        let source = MenuCoverageTests.source("LanServer.swift")
        #expect(!source.contains("webhook secret not configured"))
        #expect(!source.contains("Carrier webhook secret not configured"))
        #expect(source.components(separatedBy: "let signingKey = secret.isEmpty ? Self.launchKey : secret").count == 3,
                "both webhooks sign under the launch key when unset, so timing says nothing")
        #expect(LanServer.launchKey.count == 64)
    }

    // MARK: - #105 · sessions per full address; loopback by the global cap only

    typealias Sessions = [String: (created: Date, ip: String)]
    static func sessions(_ ips: [String], from start: Int = 0) -> Sessions {
        var out: Sessions = [:]
        for (i, ip) in ips.enumerated() {
            out["s\(start + i)"] = (created: Date(timeIntervalSince1970: TimeInterval(1_000 + start + i)), ip: ip)
        }
        return out
    }

    @Test("every phone on the Wi-Fi is its own visitor: one link-local device filling its 20 evicts only its own")
    func linkLocalPhonesAreSeparate() {
        let others = Self.sessions((1...10).map { "fe80::\($0)%en0" })
        let mine = Self.sessions(Array(repeating: "fe80::99%en0", count: 20), from: 100)
        let all = others.merging(mine) { a, _ in a }
        let next = LanServer.makingRoom(all, for: "fe80::99%en0", onLink: [])
        #expect(next.count == all.count - 1, "its own oldest went")
        #expect(next["s100"] == nil)
        for k in others.keys { #expect(next[k] != nil, "another phone's session is kept") }
        // A different phone on the same /64 is not held to the first one's 20.
        let other = LanServer.makingRoom(all, for: "fe80::5%en0", onLink: [])
        #expect(other.count == all.count, "nothing evicted for a phone with one session")
    }

    @Test("customers through a tunnel on this Mac (loopback) have no per-visitor cap; the global cap still bounds them")
    func loopbackIsNotOneVisitor() {
        #expect(LanServer.isLoopback("127.0.0.1") && LanServer.isLoopback("::1") && LanServer.isLoopback("::ffff:127.0.0.1"))
        #expect(!LanServer.isLoopback("192.168.1.5") && !LanServer.isLoopback("fe80::1"))
        let tunnel = Self.sessions(Array(repeating: "127.0.0.1", count: 60))
        #expect(LanServer.makingRoom(tunnel, for: "127.0.0.1", onLink: []).count == 60, "sixty customers, none evicted")
        let full = Self.sessions(Array(repeating: "127.0.0.1", count: LanServer.maxIntakeSessions))
        #expect(LanServer.makingRoom(full, for: "127.0.0.1", onLink: []).count == LanServer.maxIntakeSessions - 1)
    }

    @Test("at the global cap, the /64 holding the most loses its oldest: a stranger minting addresses fills only its own prefix")
    func globalCapEvictsTheBiggestPrefix() {
        let stranger = Self.sessions((1...(LanServer.maxIntakeSessions - 5)).map { "2001:db8:9:9::\(String($0, radix: 16))" })
        let phones = Self.sessions((1...5).map { "192.168.1.\($0)" }, from: 10_000)
        let all = stranger.merging(phones) { a, _ in a }
        #expect(all.count == LanServer.maxIntakeSessions)
        let next = LanServer.makingRoom(all, for: "192.168.1.200", onLink: [])
        #expect(next.count == LanServer.maxIntakeSessions - 1)
        for k in phones.keys { #expect(next[k] != nil, "the shop's own customers are kept") }
    }
}
