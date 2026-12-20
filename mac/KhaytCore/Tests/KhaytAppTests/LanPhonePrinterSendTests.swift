import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Send to printer from a phone (docs/LAN_API.md; `Shop+PhonePrinterSend`).
/// Every printer here is a stub: the route is driven through the bench's hooks,
/// the rules on the sample book (which reaches no printer), and the send log
/// and the relay on their own. A real upload is Dev Hub's check; a real start
/// is Turki's, at the printer.
@MainActor
@Suite(.serialized)
struct LanPhonePrinterSendTests {
    static let sendId = "7f3c2a10-5b4e-4d7a-9c1e-2f6b8a9d0e11"

    static func body(start: JSONValue? = nil, file: String = "f3", sendId: String = sendId) -> JSONValue {
        var o: [String: JSONValue] = ["sendId": .string(sendId), "jobId": .string("S-1041"), "file": .string(file)]
        if let start { o["start"] = start }
        return .object(o)
    }

    static func json(_ text: String) -> [String: JSONValue] {
        guard case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) else { return [:] }
        return o
    }

    // MARK: - Paths

    @Test("each path names one thing, and none is another's")
    func paths() {
        #expect(LanServer.printerFilesPath("/api/printer/M1/files") == "M1")
        #expect(LanServer.printerSendPath("/api/printer/M%201/send") == "M 1")
        #expect(LanServer.printerSendStatusPath("/api/printer/sends/\(Self.sendId)") == Self.sendId)
        for bad in ["/api/printer//files", "/api/printer/M1/files/x", "/api/printers/M1/send", "/api/printer/M1",
                    "/api/printer/sends/files", "/api/printer/sends/send"] {
            #expect(LanServer.printerFilesPath(bad) == nil && LanServer.printerSendPath(bad) == nil, "\(bad)")
        }
        #expect(LanServer.printerSendStatusPath("/api/printer/sends/") == nil)
        // Not a printer command, and a command is not these.
        #expect(LanServer.printerPath("/api/printer/M1/send") == nil)
        #expect(LanServer.printerPath("/api/printer/M1/files") == nil)
        #expect(LanServer.printerSendPath("/api/printer/M1/pause") == nil)
        // The shop's per-printer limit asked for these is "send"; for the rest, "control".
        #expect(LanServer.printerVerb(forPath: "/api/printer/M1/send") == "send")
        #expect(LanServer.printerVerb(forPath: "/api/printer/M1/files") == "send")
        #expect(LanServer.printerVerb(forPath: "/api/printer/sends/\(Self.sendId)") == "send")
        #expect(LanServer.printerVerb(forPath: "/api/printer/M1/pause") == "control")
    }

    // MARK: - The route: who may

    @Test("the PIN alone, or nothing, never reaches a hook")
    func pinIsNotEnough() async throws {
        let bench = try await LanServerTests.Bench()
        defer { bench.stop() }
        let pin = ["x-khayt-pin": LanDeviceKeysTests.pin]
        let send = try await bench.post("/api/printer/M1/send", json: "{}", headers: pin)
        #expect(send.status == 403 && send.text.contains("device-key-required"))
        let files = try await bench.get("/api/printer/M1/files?job=S-1", headers: pin)
        #expect(files.status == 403 && files.text.contains("device-key-required"))
        let status = try await bench.get("/api/printer/sends/\(Self.sendId)", headers: pin)
        #expect(status.status == 403 && status.text.contains("device-key-required"))
        #expect(try await bench.post("/api/printer/M1/send", json: "{}").status == 401)
        #expect(bench.sendCalls.calls.isEmpty)
    }

    @Test("a viewer's phone is refused, signed, with the scope it lacked; and is not told printer-send")
    func viewer() async throws {
        let bench = try await PhoneRolesTests.bench()
        defer { bench.stop() }
        let phone = try PhoneRolesTests.codePaired(bench.devices, role: "viewer", name: "V")
        for (method, path) in [("POST", "/api/printer/M1/send"), ("GET", "/api/printer/M1/files?job=S-1"),
                               ("GET", "/api/printer/sends/\(Self.sendId)")] {
            let reply = try await LanConnectorRoutesTests.call(bench, phone, method, path,
                                                              body: method == "POST" ? Data("{}".utf8) : Data())
            #expect(reply.status == 403, "\(path)")
            #expect(reply.json["reason"] as? String == "role-scope")
            #expect(reply.json["required"] as? String == "machines:control")
            #expect(reply.headers["x-khayt-reply-mac"] != nil, "signed back: the phone acts on it")
        }
        #expect(bench.sendCalls.calls.isEmpty)
        let me = try await PhoneRolesTests.status(bench, phone, "GET", "/api/devices/self")
        #expect(!((me.1["can"] as? [String]) ?? []).contains("printer-send"))
    }

    @Test("an operator's phone reaches all three, signed, and is told printer-send")
    func operatorReaches() async throws {
        let bench = try await PhoneRolesTests.bench()
        defer { bench.stop() }
        let phone = try PhoneRolesTests.codePaired(bench.devices, role: "operator", name: "O")
        let body = try JSONEncoder().encode(Self.body(start: .bool(true)))
        let send = try await LanConnectorRoutesTests.call(bench, phone, "POST", "/api/printer/M1/send", body: body)
        #expect(send.status == 202)
        #expect(send.headers["x-khayt-reply-mac"] != nil)
        let files = try await LanConnectorRoutesTests.call(bench, phone, "GET", "/api/printer/M1/files?job=S-1041")
        #expect(files.status == 200)
        let status = try await LanConnectorRoutesTests.call(bench, phone, "GET", "/api/printer/sends/\(Self.sendId)")
        #expect(status.status == 200)
        #expect(bench.sendCalls.calls.count == 3)
        #expect(bench.sendCalls.calls.first?.hasPrefix("send M1 {") == true)
        #expect(bench.sendCalls.calls.first?.contains(#""start":true"#) == true)
        #expect(bench.sendCalls.calls.dropFirst().first == "files M1 S-1041")
        #expect(bench.sendCalls.calls.last == "status \(Self.sendId)")
        let me = try await PhoneRolesTests.status(bench, phone, "GET", "/api/devices/self")
        #expect(((me.1["can"] as? [String]) ?? []).contains("printer-send"))
    }

    @Test("a shop that took Send away from operators is obeyed; Pause stays theirs")
    func shopLimit() async throws {
        let bench = try await PhoneRolesTests.bench()
        defer { bench.stop() }
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = bench.book.value["settings"] { settings = s }
        settings["roleLimits"] = .object(["operator": .object(["printers": .object(["send": .bool(false)])])])
        bench.book.value["settings"] = .object(settings)
        let phone = try PhoneRolesTests.codePaired(bench.devices, role: "operator", name: "O")
        let body = try JSONEncoder().encode(Self.body())
        let send = try await LanConnectorRoutesTests.call(bench, phone, "POST", "/api/printer/M1/send", body: body)
        #expect(send.status == 403 && send.json["reason"] as? String == "role-scope")
        let files = try await LanConnectorRoutesTests.call(bench, phone, "GET", "/api/printer/M1/files?job=S-1")
        #expect(files.status == 403)
        #expect(bench.sendCalls.calls.isEmpty)
        #expect(try await PhoneRolesTests.status(bench, phone, "POST", "/api/printer/M1/pause").0 == 200)
    }

    @Test("a body over 4 KB, or not JSON, reaches the hook as nothing, which readBody refuses")
    func bodyCap() async throws {
        let bench = try await PhoneRolesTests.bench()
        defer { bench.stop() }
        let phone = try PhoneRolesTests.codePaired(bench.devices, role: "owner", name: "W")
        let big = Data(("{\"sendId\":\"" + String(repeating: "a", count: 5000) + "\"}").utf8)
        _ = try await LanConnectorRoutesTests.call(bench, phone, "POST", "/api/printer/M1/send", body: big)
        _ = try await LanConnectorRoutesTests.call(bench, phone, "POST", "/api/printer/M1/send", body: Data("nope".utf8))
        #expect(bench.sendCalls.calls == ["send M1 nil", "send M1 nil"])
        #expect(PhonePrinterSend.readBody(nil) == .bad(field: nil))
    }

    // MARK: - The rules, on the sample book (no printer is reached)

    static func sampleShop() async -> Shop {
        let shop = Shop()
        shop.useEngine(OperatorLockTests.sharedEngine)
        shop.phoneSends = PhoneSendLog(defaults: nil)
        await shop.load(.sample)
        return shop
    }

    @Test("refused in order: a loose body, then once-per-sendId, then a stale relayed start, then the machine")
    func refusals() async throws {
        let starting = Shop()
        if starting.engine == nil {
            #expect(await starting.phonePrinterSend("M1", body: Self.body()).0 == 503)
            #expect(await starting.phonePrinterFiles("M1", jobId: "S-1").0 == 503)
        }
        let shop = await Self.sampleShop()
        let now = Date()
        // start as a string is never read as true.
        let loose = await shop.phonePrinterSend("no-such", body: Self.body(start: .string("true")))
        #expect(loose.0 == 400 && Self.json(loose.1)["field"] == .string("start"))
        // A stale relayed START sends nothing; an upload-only one is not refused for age.
        let stale = await shop.phonePrinterSend("no-such", body: Self.body(start: .bool(true)),
                                                relayedAt: now.addingTimeInterval(-61), now: now)
        #expect(stale.0 == 409 && Self.json(stale.1)["reason"] == .string("stale"))
        let fresh = await shop.phonePrinterSend("no-such", body: Self.body(start: .bool(true)),
                                                relayedAt: now.addingTimeInterval(-59), now: now)
        #expect(Self.json(fresh.1)["reason"] == .string("not-found"))
        let uploadOnly = await shop.phonePrinterSend("no-such", body: Self.body(start: .bool(false)),
                                                     relayedAt: now.addingTimeInterval(-600), now: now)
        #expect(Self.json(uploadOnly.1)["reason"] == .string("not-found"))
        #expect(shop.phoneSends.entries.isEmpty, "nothing refused is held as a send")
        // A machine the book has: refused before any file is looked at, sending nothing.
        if let machine = shop.machinesInUse.first {
            let (status, text) = await shop.phonePrinterSend(machine.id, body: Self.body(start: .bool(true)))
            let reason = Self.json(text)["reason"]
            #expect(status == 409, "\(text)")
            #expect([.string("not-connected"), .string("not-watched"), .string("read-only")].contains(reason))
        }
        #expect(await shop.phonePrinterFiles("no-such", jobId: "S-1").0 == 404)
        #expect(shop.phoneSends.entries.isEmpty)
    }

    @Test("a sendId already used: the same body is told how it went, another body is 409 changed")
    func oncePerSendId() async throws {
        let shop = await Self.sampleShop()
        let now = Date()
        let body = try #require({ if case .ok(let b) = PhonePrinterSend.readBody(Self.body(start: .bool(true))) { return b }; return nil }())
        shop.phoneSends.put(Self.sendId, .init(machineId: "M1", body: body, state: "sending", at: now))
        shop.phoneSends.finish(Self.sendId, .sent(started: true))
        // Answered from the log, whatever the machine is now (it is not in this book).
        let again = await shop.phonePrinterSend("M1", body: Self.body(start: .bool(true)), now: now)
        #expect(again.0 == 200)
        #expect(Self.json(again.1)["state"] == .string("printing"))
        for other in [Self.body(start: .bool(false)), Self.body(start: .bool(true), file: "f4")] {
            let changed = await shop.phonePrinterSend("M1", body: other, now: now)
            #expect(changed.0 == 409 && Self.json(changed.1)["reason"] == .string("changed"))
        }
        let elsewhere = await shop.phonePrinterSend("M2", body: Self.body(start: .bool(true)), now: now)
        #expect(Self.json(elsewhere.1)["reason"] == .string("changed"))
        // The status route reads the same entry; a day later it is gone.
        #expect(shop.phonePrinterSendStatus(Self.sendId, now: now).0 == 200)
        #expect(shop.phonePrinterSendStatus(Self.sendId, now: now.addingTimeInterval(24 * 3600 + 1)).0 == 404)
        #expect(shop.phonePrinterSendStatus("not-a-send-id", now: now).1.contains("unknown-send"))
    }

    // MARK: - The send log

    @Test("the log outlives a restart, forgets after 24 hours, and a failed upload never reads as printing")
    func log() throws {
        let suite = "khayt-test-phone-sends-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let body = PhonePrinterSend.Body(sendId: Self.sendId, jobId: "S-1", file: "f3", start: true)
        let log = PhoneSendLog(defaults: defaults)
        log.put(Self.sendId, .init(machineId: "M1", body: body, state: "sending", at: now))
        let restarted = PhoneSendLog(defaults: defaults)
        #expect(restarted.entry(Self.sendId, now: now)?.body == body)
        #expect(restarted.entry(Self.sendId, now: now.addingTimeInterval(24 * 3600)) == nil)

        let cases: [(Shop.SendOutcome, String, String?)] = [
            (.sent(started: true), "printing", nil), (.sent(started: false), "sent", nil),
            (.failed("timed out"), "failed", "send-failed"), (.blocked("empty head"), "failed", "refused"),
            (.startRefused("bed-not-clear"), "failed", "refused"), (.notSent, "failed", "send-failed"),
        ]
        for (outcome, state, reason) in cases {
            let l = PhoneSendLog(defaults: nil)
            l.put(Self.sendId, .init(machineId: "M1", body: body, state: "sending", at: now))
            l.finish(Self.sendId, outcome)
            let e = try #require(l.entry(Self.sendId, now: now))
            #expect(e.state == state && e.reason == reason, "\(outcome)")
        }
        // An old entry is dropped when the next is written.
        let l = PhoneSendLog(defaults: nil)
        l.put("old-send-id-0000000", .init(machineId: "M1", body: body, state: "sent", at: now))
        l.put(Self.sendId, .init(machineId: "M1", body: body, state: "sending", at: now.addingTimeInterval(25 * 3600)))
        #expect(Array(l.entries.keys) == [Self.sendId])
    }

    // MARK: - The one door, and the gate inside it

    @Test("the start gate is asked inside sendToPrinter, after the checks and before the upload")
    func gateIsInsideTheDoor() throws {
        let all = try SendPathsAreCheckedTests.sources()
        let printers = try #require(all.first { $0.name == "Shop+Printers.swift" }?.text)
        let body = try #require(printers.range(of: "    func sendToPrinter(").map { String(printers[$0.lowerBound...]) })
        let check = try #require(body.range(of: "blockingCheck(file, on: machine"))
        let gate = try #require(body.range(of: "if let why = startGate?() { return .startRefused(why) }"))
        let send = try #require(body.range(of: "PrinterSend.send("))
        #expect(check.lowerBound < gate.lowerBound && gate.lowerBound < send.lowerBound)
        // The phone's send goes through it with the gate, and the real server wires the routes to the shop.
        let mine = try #require(all.first { $0.name == "Shop+PhonePrinterSend.swift" }?.text)
        #expect(mine.contains("await self.sendToPrinter(url, machineId: machine.id, startPrint: start, jobId: jobId,"))
        #expect(mine.contains("startGate: gate)"))
        let server = try #require(all.first { $0.name == "LanServer.swift" }?.text)
        #expect(server.contains("await self?.phonePrinterSend(id, body: body)"))
        #expect(server.contains("await self?.phonePrinterFiles(id, jobId: job)"))
        #expect(server.contains("self?.phonePrinterSendStatus(id)"))
    }

    @Test("a file id is never a path, and is stable for one file")
    func fileIds() {
        let a = URL(fileURLWithPath: "/tmp/x/Dragon.gcode")
        let id = Shop.phoneFileId(a)
        #expect(PhonePrinterSend.isFileId(id) && id.count == 32)
        #expect(id == Shop.phoneFileId(URL(fileURLWithPath: "/tmp/x/../x/Dragon.gcode")))
        #expect(id != Shop.phoneFileId(URL(fileURLWithPath: "/tmp/y/Dragon.gcode")))
        #expect(!id.contains("/") && !id.contains("."))
    }

    // MARK: - The relay

    static func event(_ id: String, _ payload: [String: JSONValue], ago: TimeInterval = 10) throws -> CloudPrinterCommands.Event {
        var p = payload
        p["id"] = .string(id)
        p["machineId"] = .string("M1")
        if p["at"] == nil { p["at"] = .string(CloudPrinterCommandsTests.stamp(ago)) }
        let blob = try SyncCrypto.seal(p, dek: CloudPrinterCommandsTests.dek)
        return .init(id: "ev-" + id, kind: "cmd-printer", at: CloudPrinterCommandsTests.stamp(ago), ciphertext: blob)
    }

    @Test("the relay reads files, send and send-status; a send carries only its own fields and when it was said")
    func relay() throws {
        let events = [
            try Self.event("c1", ["verb": .string("files"), "jobId": .string("S-1")]),
            try Self.event("c2", ["verb": .string("send"), "sendId": .string(Self.sendId), "jobId": .string("S-1"),
                                  "file": .string("f3"), "start": .bool(true)], ago: 70),
            try Self.event("c3", ["verb": .string("send-status"), "sendId": .string(Self.sendId)]),
            try Self.event("c4", ["verb": .string("send-status")]),
            try Self.event("c5", ["verb": .string("print-everything")]),
        ]
        let run = CloudPrinterCommands.commands(events, dek: CloudPrinterCommandsTests.dek,
                                                now: CloudPrinterCommandsTests.now, handled: [])
        #expect(run.map(\.id) == ["c1", "c2", "c3"])
        #expect(run.first?.action == .files(jobId: "S-1"))
        guard case .send(let body, let at)? = run.dropFirst().first?.action else {
            Issue.record("no send"); return
        }
        #expect(body == Self.body(start: .bool(true), file: "f3").replacingJob("S-1"))
        #expect(abs(CloudPrinterCommandsTests.now.timeIntervalSince(at) - 70) < 1.5)
        #expect(run.last?.action == .sendStatus(sendId: Self.sendId))
        // The old verbs still mean what they meant.
        let old = CloudPrinterCommands.commands([try CloudPrinterCommandsTests.event("c9", verb: "stop")],
                                                dek: CloudPrinterCommandsTests.dek, now: CloudPrinterCommandsTests.now,
                                                handled: [])
        #expect(old == [.init(id: "c9", machineId: "M1", verb: .cancel)])
    }

    @Test("a relayed start 70 s old is stale on the Mac and sends nothing")
    func relayedStale() async throws {
        let shop = await Self.sampleShop()
        let now = Date()
        let (status, text) = await shop.phonePrinterSend("M1", body: Self.body(start: .bool(true)),
                                                         relayedAt: now.addingTimeInterval(-70), now: now)
        #expect(status == 409 && Self.json(text)["reason"] == .string("stale"))
        #expect(PhonePrinterSend.replyKey(.object(Self.json(text))) == "send.why.stale")
        #expect(shop.phoneSends.entries.isEmpty)
    }
}

private extension JSONValue {
    func replacingJob(_ job: String) -> JSONValue {
        guard case .object(var o) = self else { return self }
        o["jobId"] = .string(job)
        return .object(o)
    }
}
