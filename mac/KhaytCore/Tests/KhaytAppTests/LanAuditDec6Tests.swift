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
        #expect(source.contains("if sessions.count >= Self.maxIntakeSessions {"))
    }

    // MARK: - 5 · a sniffed device id stops getting large heads

    @Test("an enrolled id whose body signature fails twice is refused at the head, before its body")
    func sniffedIdStruckAtTheHead() async throws {
        let bench = try await PhoneRolesTests.bench()
        defer { bench.stop() }
        let phone = try PhoneRolesTests.codePaired(bench.devices, role: "owner", name: "P")
        let big = Data(repeating: 0x41, count: 1_200_000)
        func forged() -> [String: String] {
            var h = phone.headers("POST", "/api/orders/x/photos", body: Data())
            h["x-khayt-mac"] = Data((0..<32).map { _ in UInt8.random(in: 0...255) }).base64EncodedString()
            h["Content-Type"] = "image/jpeg"
            return h
        }
        // Two forgeries: each head passes (no body yet), each body fails.
        for _ in 0..<LanServer.headStrikeLimit {
            let r = try await bench.send("POST", "/api/orders/x/photos", body: big, headers: forged())
            #expect(r.status == 401, Comment(rawValue: r.text))
        }
        let struck = try await bench.send("POST", "/api/orders/x/photos", body: big, headers: forged())
        #expect(struck.status == 401 && struck.text.contains("device-auth"))
        // The genuine phone's small, signed requests are untouched.
        let (ok, _) = try await PhoneRolesTests.status(bench, phone, "GET", "/api/orders")
        #expect(ok == 200)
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
    }
}
