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
    static let me = "device:phone-1"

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

    @Test("the shop's Send limit holds on every spelling the router takes: /v1, a trailing slash, files and a send's status (beta.48 review, H1)")
    func shopLimitEverySpelling() async throws {
        #expect(LanServer.printerVerb(forPath: LanServer.routePath("/v1/printer/M1/send")) == "send")
        #expect(LanServer.printerVerb(forPath: LanServer.routePath("/api/printer/M1/send/")) == "send")
        #expect(LanServer.printerVerb(forPath: LanServer.routePath("/v1/printer/M1/pause")) == "control")
        let bench = try await PhoneRolesTests.bench()
        defer { bench.stop() }
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = bench.book.value["settings"] { settings = s }
        settings["roleLimits"] = .object(["operator": .object(["printers": .object(["send": .bool(false)])])])
        bench.book.value["settings"] = .object(settings)
        let phone = try PhoneRolesTests.codePaired(bench.devices, role: "operator", name: "O")
        let body = try JSONEncoder().encode(Self.body())
        for path in ["/v1/printer/M1/send", "/api/printer/M1/send/", "/v1/printer/M1/send/"] {
            let send = try await LanConnectorRoutesTests.call(bench, phone, "POST", path, body: body)
            #expect(send.status == 403 && send.json["reason"] as? String == "role-scope", Comment(rawValue: path))
        }
        for path in ["/v1/printer/M1/files?job=S-1", "/api/printer/M1/files/?job=S-1",
                     "/v1/printer/sends/\(Self.sendId)", "/api/printer/sends/\(Self.sendId)/"] {
            let got = try await LanConnectorRoutesTests.call(bench, phone, "GET", path)
            #expect(got.status == 403 && got.json["reason"] as? String == "role-scope", Comment(rawValue: path))
        }
        #expect(bench.sendCalls.calls.isEmpty, "nothing reached the send hooks")
        // The same spellings DO route: a manager's phone reaches the send through /v1.
        let manager = try PhoneRolesTests.codePaired(bench.devices, role: "manager", name: "M")
        let viaV1 = try await LanConnectorRoutesTests.call(bench, manager, "POST", "/v1/printer/M1/send/", body: body)
        #expect(viaV1.status == 202)
        #expect(bench.sendCalls.calls.first?.hasPrefix("send M1") == true)
    }

    @Test("a phone's send is not asked this Mac's staff lock: the phone's role is (beta.48 review, M4)")
    func phoneSendSkipsMacLock() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 1)) { shop, _ in
            shop.phoneSends = PhoneSendLog(memoryOnly: true)
            shop.lockDefaults = UserDefaults(suiteName: "khayt.lock.test.\(UUID().uuidString)")!
            let staff = OperatorLockTests.staff()
            // With no address: nothing here can reach a printer.
            try await Self.inBook(shop, printer: #"{"id":"PM1","name":"P","printerApi":{"type":"moonraker"}}"#) { root in
                root["operators"] = .array(staff)
                Self.set(&root, ["operatorLockEnabled": .bool(true)])
            }
            #expect(shop.lockInForce && shop.signedIn == nil)
            #expect(!shop.printerAllows("send"), "the Mac's own lock still closes its own Send")
            // Past every role question, to the job: before, this was 403 role-scope.
            let (status, text) = await shop.phonePrinterSend("PM1", body: Self.body(), who: Self.me)
            #expect(status == 404 && Self.json(text)["reason"] == .string("no-job"), "\(text)")
            // The relayed role is the one asked: an operator with Send, yes; a shop that took it away, no.
            #expect(shop.relayedRoleAllows("operator", verb: "send"))
            try await Self.inBook(shop) { root in
                Self.set(&root, ["roleLimits": .object(["operator": .object(["printers": .object(["send": .bool(false)])])])])
            }
            #expect(!shop.relayedRoleAllows("operator", verb: "send"))
            let c = CloudPrinterCommands.Command(id: "r", machineId: "PM1", verb: .pause, role: "operator", account: "shop")
            #expect(c.printerVerb == "control")
        }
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

    /// What a test needs, in the test's own BOOK and read back from there, never only in
    /// memory: background work after a load (part ids, slicer figures) reloads the book when
    /// it is done, and on a slow machine that took away a printer put up by hand, in the
    /// middle of the test (CI, twice on Dec 22). Every reload keeps what is in the book.
    ///
    /// Written after `withPerfBook` opened it, which refuses a book that reaches a printer:
    /// its `reachesOutOnLoad` stays off, and `printer` has no address, or a public one that
    /// the upload refuses before any network.
    static func inBook(_ shop: Shop, printer: String? = nil,
                       _ change: @escaping @Sendable (inout [String: JSONValue]) -> Void = { _ in }) async throws {
        #expect(!shop.reachesOutOnLoad)
        let build = try #require(shop.source.build)
        let row = try printer.map { try JSONValue.decode(JSONValue.self, from: Data($0.utf8)) }
        try await StoreWriter.updateOffMain(build) { root in
            if let row { root["machines"] = .array([row]) }
            change(&root)
        }
        await shop.load(shop.source)
        if row != nil { try #require(shop.machines.count == 1 && shop.machineRows.count == 1) }
    }

    nonisolated static func set(_ root: inout [String: JSONValue], _ more: [String: JSONValue]) {
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = root["settings"] { settings = s }
        root["settings"] = .object(settings.merging(more) { $1 })
    }

    // MARK: - The rules, on the sample book (no printer is reached)

    static func sampleShop() async -> Shop {
        let shop = Shop()
        shop.useEngine(OperatorLockTests.sharedEngine)
        shop.phoneSends = PhoneSendLog(memoryOnly: true)
        await shop.load(.sample)
        return shop
    }

    @Test("refused in order: a loose body, then once-per-sendId, then a stale relayed start, then the machine")
    func refusals() async throws {
        let starting = Shop()
        if starting.engine == nil {
            #expect(await starting.phonePrinterSend("M1", body: Self.body(), who: Self.me).0 == 503)
            #expect(await starting.phonePrinterFiles("M1", jobId: "S-1").0 == 503)
        }
        let shop = await Self.sampleShop()
        let now = Date()
        // start as a string is never read as true.
        let loose = await shop.phonePrinterSend("no-such", body: Self.body(start: .string("true")), who: Self.me)
        #expect(loose.0 == 400 && Self.json(loose.1)["field"] == .string("start"))
        // A stale relayed START sends nothing; an upload-only one is not refused for age.
        let stale = await shop.phonePrinterSend("no-such", body: Self.body(start: .bool(true)), who: Self.me,
                                                relayedAt: now.addingTimeInterval(-61), now: now)
        #expect(stale.0 == 409 && Self.json(stale.1)["reason"] == .string("stale"))
        // The same send again, however fresh this time: told that it was refused.
        let repeated = await shop.phonePrinterSend("no-such", body: Self.body(start: .bool(true)), who: Self.me,
                                                   relayedAt: now, now: now)
        #expect(repeated.0 == stale.0 && repeated.1 == stale.1, "the same answer, not a new judgement")
        let status = Self.json(shop.phonePrinterSendStatus(Self.sendId, who: Self.me, now: now).1)
        #expect(status["state"] == .string("failed") && status["reason"] == .string("start-refused") && status["why"] == .string("stale"))
        shop.phoneSends.release(Self.sendId)
        let fresh = await shop.phonePrinterSend("no-such", body: Self.body(start: .bool(true)), who: Self.me,
                                                relayedAt: now.addingTimeInterval(-39), now: now)
        #expect(Self.json(fresh.1)["reason"] == .string("not-found"))
        shop.phoneSends.release(Self.sendId)
        let uploadOnly = await shop.phonePrinterSend("no-such", body: Self.body(start: .bool(false)), who: Self.me,
                                                     relayedAt: now.addingTimeInterval(-600), now: now)
        #expect(Self.json(uploadOnly.1)["reason"] == .string("not-found"))
        #expect(shop.phoneSends.entries.isEmpty, "a refused file is not held")
        // A machine the book has: refused before any file is looked at, sending nothing.
        if let machine = shop.machinesInUse.first {
            let (status, text) = await shop.phonePrinterSend(machine.id, body: Self.body(start: .bool(true)), who: Self.me)
            let reason = Self.json(text)["reason"]
            #expect(status == 409, "\(text)")
            #expect([.string("not-connected"), .string("not-watched"), .string("read-only")].contains(reason))
            #expect(shop.phoneSends.entries[Self.sendId]?.state == "failed")
        }
        #expect(await shop.phonePrinterFiles("no-such", jobId: "S-1").0 == 404)
    }

    @Test("a sendId already used: the same body is told how it went, another body is 409 changed")
    func oncePerSendId() async throws {
        let shop = await Self.sampleShop()
        let now = Date()
        let body = try #require({ if case .ok(let b) = PhonePrinterSend.readBody(Self.body(start: .bool(true))) { return b }; return nil }())
        shop.phoneSends.put(Self.sendId, .init(machineId: "M1", body: body, who: Self.me, state: "sending", at: now))
        shop.phoneSends.finish(Self.sendId, .sent(started: true))
        // Answered from the log, whatever the machine is now (it is not in this book).
        let again = await shop.phonePrinterSend("M1", body: Self.body(start: .bool(true)), who: Self.me, now: now)
        #expect(again.0 == 200)
        #expect(Self.json(again.1)["state"] == .string("printing"))
        for other in [Self.body(start: .bool(false)), Self.body(start: .bool(true), file: "f4")] {
            let changed = await shop.phonePrinterSend("M1", body: other, who: Self.me, now: now)
            #expect(changed.0 == 409 && Self.json(changed.1)["reason"] == .string("changed"))
        }
        let elsewhere = await shop.phonePrinterSend("M2", body: Self.body(start: .bool(true)), who: Self.me, now: now)
        #expect(Self.json(elsewhere.1)["reason"] == .string("changed"))
        // The status route reads the same entry; a start is known for 30 days, then gone.
        #expect(shop.phonePrinterSendStatus(Self.sendId, who: Self.me, now: now).0 == 200)
        #expect(shop.phonePrinterSendStatus(Self.sendId, who: Self.me, now: now.addingTimeInterval(24 * 3600 + 1)).0 == 200)
        #expect(shop.phonePrinterSendStatus(Self.sendId, who: Self.me, now: now.addingTimeInterval(PhonePrinterSend.keepStart + 1)).0 == 404)
        #expect(shop.phonePrinterSendStatus("not-a-send-id", who: Self.me, now: now).1.contains("unknown-send"))
    }

    // MARK: - The send log

    /// A log on a file of its own, read afresh as after a restart.
    static func logOn(_ file: URL, legacy: UserDefaults? = nil) -> PhoneSendLog {
        let log = PhoneSendLog(legacy: legacy)
        log.keep(in: file)
        return log
    }
    static func sendLogFolder() throws -> URL {
        let dir = FileManager.default.temporaryDirectory.appending(path: "khayt-phone-sends-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    @Test("clearing a damaged list starts a new one, keeps the damaged file aside, and touches a sound list never")
    func clearedList() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let body = PhonePrinterSend.Body(sendId: Self.sendId, jobId: "S-1", file: "f3", start: true)
        let entry = PhoneSendLog.Entry(machineId: "M1", body: body, who: Self.me, state: "sending", at: now)
        let dir = try Self.sendLogFolder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appending(path: "sends.json")
        try Data("{ cut off".utf8).write(to: file)
        let log = Self.logOn(file)
        #expect(log.damaged && !log.put(Self.sendId, entry))
        #expect(log.startAfresh())
        #expect(!log.damaged && !log.unreadable && log.entries.isEmpty)
        #expect(try Data(contentsOf: dir.appending(path: "sends.damaged.json")) == Data("{ cut off".utf8))
        #expect(log.put(Self.sendId, entry))
        #expect(Self.logOn(file).entries[Self.sendId] != nil, "the new list is on disk")
        // A sound list is never emptied by it.
        #expect(log.startAfresh())
        #expect(log.entries[Self.sendId] != nil)
    }

    @Test("a start refused at the last look says why as a code, for the phone's own words")
    func lateRefusalIsACode() {
        let body = PhonePrinterSend.Body(sendId: Self.sendId, jobId: "S-1", file: "f3", start: true)
        for why in ["not-idle", "bed-not-clear", "bed-unknown", "stale"] {
            let log = PhoneSendLog(memoryOnly: true, legacy: nil)
            log.put(Self.sendId, .init(machineId: "M1", body: body, who: Self.me, state: "sending", at: Date()))
            log.finish(Self.sendId, .startRefused(why))
            let said = log.entries[Self.sendId]?.answer(Self.sendId)
            #expect(said?["state"] == .string("failed") && said?["reason"] == .string("start-refused"))
            #expect(said?["why"] == .string(why) && said?["message"] == nil)
        }
    }

    @Test("a refused start stays refused: its repeat, across a restart too, never starts the print")
    func refusedStartIsKept() throws {
        let body = PhonePrinterSend.Body(sendId: Self.sendId, jobId: "S-1", file: "f3", start: true)
        let dir = try Self.sendLogFolder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appending(path: "sends.json")
        let log = Self.logOn(file)
        let now = Date()
        log.put(Self.sendId, .init(machineId: "M1", body: body, who: Self.me, state: "sending", at: now))
        log.finish(Self.sendId, .startRefused("bed-not-clear"))
        let again = Self.logOn(file).entry(Self.sendId, now: now.addingTimeInterval(20 * 3600))
        #expect(again?.body == body)
        #expect(again?.answer(Self.sendId)["state"] == .string("failed"))
        #expect(again?.why == "bed-not-clear" && again?.message == nil, "not \"interrupted\"")
    }

    @Test("refused for the wrong filament, then asked again: the same answer, across a restart, whatever is loaded now")
    func refusedForFilamentIsKept() async throws {
        let shop = await Self.sampleShop()
        let now = Date()
        guard case .ok(let body) = PhonePrinterSend.readBody(Self.body(start: .bool(true))) else { Issue.record("body"); return }
        let findings: JSONValue = .array([.object(["code": .string("wrong_material"), "severity": .string("block")])])
        let answer = Shop.jsonText(["ok": .bool(false), "reason": .string("blocked"), "findings": findings])
        let dir = try Self.sendLogFolder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appending(path: "sends.json")
        let log = Self.logOn(file)
        let claim = PhoneSendLog.Entry(machineId: "M1", body: body, who: Self.me, state: "sending", at: now)
        #expect(log.put(Self.sendId, claim))
        log.keepRefused(Self.sendId, claim, status: 422, answer: answer, reason: "blocked", ["findings": findings])
        // The next morning, on a Mac started again. "M1" is no machine here: judged afresh
        // it would be `not-found`, so this is the first answer and nothing was asked.
        shop.phoneSends = Self.logOn(file)
        let morning = now.addingTimeInterval(20 * 3600)
        let again = await shop.phonePrinterSend("M1", body: Self.body(start: .bool(true)), who: Self.me, relayedAt: morning, now: morning)
        #expect(again.0 == 422 && again.1 == answer)
        #expect(Self.json(shop.phonePrinterSendStatus(Self.sendId, who: Self.me, now: morning).1)["reason"] == .string("blocked"))
    }

    @Test("every refused start is kept but busy; a file alone is not; one that cannot be written down is held till a restart")
    func whichRefusalsAreKept() async throws {
        let shop = await Self.sampleShop()
        _ = await shop.phonePrinterSend("no-such", body: Self.body(start: .bool(true)), who: Self.me)
        #expect(shop.phoneSends.entries[Self.sendId]?.refused?.status == 404)
        shop.phoneSends.release(Self.sendId)
        _ = await shop.phonePrinterSend("no-such", body: Self.body(start: .bool(false)), who: Self.me)
        #expect(shop.phoneSends.entries.isEmpty)
        #expect(!Shop.keepsRefused(start: true, reason: "busy") && Shop.keepsRefused(start: true, reason: "blocked"))

        guard case .ok(let body) = PhonePrinterSend.readBody(Self.body(start: .bool(true))) else { Issue.record("body"); return }
        let dir = try Self.sendLogFolder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appending(path: "sends.json")
        try Data("not a log".utf8).write(to: file)
        let log = Self.logOn(file)
        #expect(log.damaged)
        let claim = PhoneSendLog.Entry(machineId: "M1", body: body, who: Self.me, state: "sending", at: Date())
        #expect(!log.put(Self.sendId, claim))
        log.keepRefused(Self.sendId, claim, status: 500, answer: "{}", reason: "send-failed", [:])
        #expect(log.startAfresh())
        #expect(log.entries[Self.sendId]?.state == "failed", "clearing the list does not let it start")
    }

    @Test("how a send ended is written again when the disk was full the first time")
    func endIsSavedLater() throws {
        let body = PhonePrinterSend.Body(sendId: Self.sendId, jobId: "S-1", file: "f3", start: true)
        let dir = try Self.sendLogFolder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appending(path: "sends.json")
        let log = Self.logOn(file)
        let now = Date()
        log.put(Self.sendId, .init(machineId: "M1", body: body, who: Self.me, state: "sending", at: now))
        // A folder in the way of the temporary file: the save fails.
        let block = file.appendingPathExtension("tmp")
        try? FileManager.default.removeItem(at: block)
        try FileManager.default.createDirectory(at: block, withIntermediateDirectories: false)
        log.finish(Self.sendId, .sent(started: true))
        try FileManager.default.removeItem(at: block)
        log.keep(in: file)
        #expect(Self.logOn(file).entry(Self.sendId, now: now)?.state == "printing")
    }

    @Test("a send that cannot be written down is refused, before anything is asked of the printer")
    func notSavedIsRefused() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let body = PhonePrinterSend.Body(sendId: Self.sendId, jobId: "S-1", file: "f3", start: true)
        let entry = PhoneSendLog.Entry(machineId: "M1", body: body, who: Self.me, state: "sending", at: now)
        let dir = try Self.sendLogFolder()
        defer { try? FileManager.default.removeItem(at: dir) }

        // A folder that is not there; then no file named at all.
        let gone = Self.logOn(dir.appending(path: "missing/sends.json"))
        #expect(!gone.put(Self.sendId, entry))
        #expect(gone.entries.isEmpty, "not kept, so not claimed")
        #expect(!PhoneSendLog(legacy: nil).put(Self.sendId, entry))

        // A file that is there and cannot be opened: nothing is sent, nothing is
        // written over it, and it is asked again on the next use.
        let file = dir.appending(path: "sends.json")
        #expect(Self.logOn(file).put(Self.sendId, entry))
        let held = try Data(contentsOf: file)
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: file.path)
        let log = Self.logOn(file)
        #expect(log.unreadable && !log.damaged)
        #expect(!log.put("another-send-id-0001", entry))
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        #expect(try Data(contentsOf: file) == held)
        log.keep(in: file)
        #expect(!log.unreadable)
        #expect(log.entry(Self.sendId, now: now) != nil)

        // Contents that are not a log: the same, never taken for an empty one.
        try Data("{ cut off".utf8).write(to: file)
        let damaged = Self.logOn(file)
        #expect(damaged.unreadable && damaged.damaged)
        #expect(!damaged.put(Self.sendId, entry))
        #expect(try Data(contentsOf: file) == Data("{ cut off".utf8))

        // In the route: the refusal comes before the machine, the job and the checks.
        let src = try #require(try SendPathsAreCheckedTests.sources()
            .first { $0.name == "Shop+PhonePrinterSend.swift" }?.text)
        let refusal = try #require(src.range(of: "return await refuse(PhonePrinterSend.notSavedStatus, PhonePrinterSend.notSavedReason"))
        let machine = try #require(src.range(of: "switch phoneSendMachine(machineId) {\n        case .failure(let r): return await refuse("))
        let send = try #require(src.range(of: "await self.sendToPrinter("))
        #expect(refusal.lowerBound < machine.lowerBound && machine.lowerBound < send.lowerBound)
    }

    @Test("the log kept in the defaults until beta.48 is read once, then only the file is")
    func legacyLogMoves() throws {
        let suite = "khayt-test-phone-sends-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let dir = try Self.sendLogFolder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appending(path: "sends.json")
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let body = PhonePrinterSend.Body(sendId: Self.sendId, jobId: "S-1", file: "f3", start: true)
        let old = [Self.sendId: PhoneSendLog.Entry(machineId: "M1", body: body, who: Self.me, state: "printing", at: now)]
        defaults.set(try JSONEncoder().encode(old), forKey: PhoneSendLog.legacyKey)
        #expect(Self.logOn(file, legacy: defaults).entry(Self.sendId, now: now)?.state == "printing")
        #expect(defaults.data(forKey: PhoneSendLog.legacyKey) == nil)
        #expect(Self.logOn(file).entry(Self.sendId, now: now)?.state == "printing")
    }

    @Test("the log outlives a restart, holds a start for 30 days and a file for 24 hours, and a failed upload never reads as printing")
    func log() throws {
        let dir = try Self.sendLogFolder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appending(path: "sends.json")
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let body = PhonePrinterSend.Body(sendId: Self.sendId, jobId: "S-1", file: "f3", start: true)
        let fileOnly = PhonePrinterSend.Body(sendId: "file-only-send-0001", jobId: "S-1", file: "f3", start: false)
        let day: TimeInterval = 24 * 3600
        let log = Self.logOn(file)
        #expect(log.put(Self.sendId, .init(machineId: "M1", body: body, who: Self.me, state: "sending", at: now)))
        #expect(log.put(fileOnly.sendId, .init(machineId: "M1", body: fileOnly, who: Self.me, state: "sent", at: now)))
        let restarted = Self.logOn(file)
        #expect(restarted.entry(Self.sendId, now: now)?.body == body)
        #expect(restarted.entry(Self.sendId, now: now.addingTimeInterval(30 * day - 1)) != nil)
        #expect(restarted.entry(Self.sendId, now: now.addingTimeInterval(30 * day)) == nil)
        #expect(restarted.entry(fileOnly.sendId, now: now.addingTimeInterval(day - 1)) != nil)
        #expect(restarted.entry(fileOnly.sendId, now: now.addingTimeInterval(day)) == nil)

        let cases: [(Shop.SendOutcome, String, String?)] = [
            (.sent(started: true), "printing", nil), (.sent(started: false), "sent", nil),
            (.failed("timed out"), "failed", "send-failed"), (.blocked("empty head"), "failed", "refused"),
            (.startRefused("bed-not-clear"), "failed", "start-refused"), (.notSent, "failed", "send-failed"),
        ]
        for (outcome, state, reason) in cases {
            let l = PhoneSendLog(memoryOnly: true)
            l.put(Self.sendId, .init(machineId: "M1", body: body, who: Self.me, state: "sending", at: now))
            l.finish(Self.sendId, outcome)
            let e = try #require(l.entry(Self.sendId, now: now))
            #expect(e.state == state && e.reason == reason, "\(outcome)")
        }
        // An old entry is dropped when the next is written.
        let l = PhoneSendLog(memoryOnly: true)
        l.put(fileOnly.sendId, .init(machineId: "M1", body: fileOnly, who: Self.me, state: "sent", at: now))
        l.put("old-start-id-000000", .init(machineId: "M1", body: body, who: Self.me, state: "printing", at: now))
        l.put(Self.sendId, .init(machineId: "M1", body: body, who: Self.me, state: "sending", at: now.addingTimeInterval(25 * 3600)))
        #expect(Set(l.entries.keys) == ["old-start-id-000000", Self.sendId], "the start is still held")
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
        #expect(mine.contains("await self.sendToPrinter(url, machineId: machine.id, startPrint: start != nil, jobId: jobId,"))
        #expect(mine.contains("startGate: gate, byPhone: true, phoneStart: start)"))
        // byPhone skips only this Mac's staff lock; nothing else in sendToPrinter reads it (beta.48, M4).
        #expect(body.contains("guard byPhone || permittedPrinter(\"send\")"))
        #expect(!mine.contains("printerAllows("), "a phone's send is not asked this Mac's lock")
        let server = try #require(all.first { $0.name == "LanServer.swift" }?.text)
        #expect(server.contains("await self?.phonePrinterSend(id, body: body, who: who)"))
        #expect(server.contains("await self?.phonePrinterFiles(id, jobId: job)"))
        #expect(server.contains("self?.phonePrinterSendStatus(id, who: who)"))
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

    static func event(_ id: String, _ payload: [String: JSONValue], ago: TimeInterval = 10,
                      by: CloudPrinterCommands.By? = .init(role: "operator", account: "acct-1"),
                      receivedAgo: TimeInterval? = nil) throws -> CloudPrinterCommands.Event {
        var p = payload
        p["id"] = .string(id)
        p["machineId"] = .string("M1")
        if p["at"] == nil { p["at"] = .string(CloudPrinterCommandsTests.stamp(ago)) }
        let blob = try SyncCrypto.seal(p, dek: CloudPrinterCommandsTests.dek)
        return .init(id: "ev-" + id, kind: "cmd-printer", at: CloudPrinterCommandsTests.stamp(ago), ciphertext: blob,
                     by: by, receivedAt: receivedAgo.map { CloudPrinterCommandsTests.stamp($0) })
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
        guard case .send(let body, let at, _)? = run.dropFirst().first?.action else {
            Issue.record("no send"); return
        }
        #expect(body == Self.body(start: .bool(true), file: "f3").replacingJob("S-1"))
        #expect(abs(CloudPrinterCommandsTests.now.timeIntervalSince(at) - 70) < 1.5)
        #expect(run.last?.action == .sendStatus(sendId: Self.sendId))
        // The old verbs still mean what they meant.
        let old = CloudPrinterCommands.commands([try CloudPrinterCommandsTests.event("c9", verb: "stop")],
                                                dek: CloudPrinterCommandsTests.dek, now: CloudPrinterCommandsTests.now,
                                                handled: [])
        #expect(old.map(\.withoutSaid) == [.init(id: "c9", machineId: "M1", verb: .cancel, role: "operator", account: "acct-1")])
    }

    @Test("a relayed start 70 s old is stale on the Mac and sends nothing")
    func relayedStale() async throws {
        let shop = await Self.sampleShop()
        let now = Date()
        let (status, text) = await shop.phonePrinterSend("M1", body: Self.body(start: .bool(true)), who: Self.me,
                                                         relayedAt: now.addingTimeInterval(-70), now: now)
        #expect(status == 409 && Self.json(text)["reason"] == .string("stale"))
        #expect(PhonePrinterSend.replyKey(.object(Self.json(text))) == "send.why.stale")
        #expect(shop.phoneSends.entries[Self.sendId]?.state == "failed", "kept, so a late repeat never starts it")
    }
}

/// Fable's review of #3504: the relay's role, once per sendId under a race,
/// a busy printer, a future stamp, and who may read a send.
@MainActor
@Suite(.serialized)
struct PhonePrinterSendReviewTests {
    typealias T = LanPhonePrinterSendTests
    static let dek = CloudPrinterCommandsTests.dek
    static let now = CloudPrinterCommandsTests.now

    static func send(_ id: String, start: Bool = true, ago: TimeInterval = 10, saidAhead: TimeInterval? = nil,
                     receivedAgo: TimeInterval? = nil, computer: String? = "mac-1",
                     by: CloudPrinterCommands.By? = .init(role: "operator", account: "acct-1")) throws -> CloudPrinterCommands.Event {
        var p: [String: JSONValue] = ["verb": .string("send"), "sendId": .string(T.sendId), "jobId": .string("S-1"),
                                      "file": .string("f3"), "start": .bool(start)]
        if let saidAhead { p["at"] = .string(CloudPrinterCommandsTests.stamp(-saidAhead)) }
        if let computer { p["computer"] = .string(computer) }
        return try T.event(id, p, ago: ago, by: by, receivedAgo: receivedAgo)
    }

    static func sealedWithoutAt(_ id: String) throws -> CloudPrinterCommands.Event {
        let p: [String: JSONValue] = ["id": .string(id), "machineId": .string("M1"), "verb": .string("pause")]
        let blob = try SyncCrypto.seal(p, dek: dek)
        return .init(id: "ev-" + id, kind: "cmd-printer", at: CloudPrinterCommandsTests.stamp(5), ciphertext: blob,
                     by: .init(role: "owner", account: "shop"))
    }

    // MARK: 1. The relay asks who sent it

    @Test("an unstamped command is never run, pause included, and is spent so it never runs later")
    func unstamped() throws {
        let events = [try CloudPrinterCommandsTests.event("p1", verb: "pause", by: nil),
                      try Self.send("s1", by: nil),
                      try CloudPrinterCommandsTests.event("p2", verb: "stop")]
        let read = CloudPrinterCommands.read(events, dek: Self.dek, now: Self.now, handled: [])
        #expect(read.run.map(\.id) == ["p2"])
        #expect(read.spent == ["p1", "s1", "p2"])
        // A role the cloud should never stamp (a viewer cannot post) is carried to
        // `answer`, which refuses it role-scope before anything runs (roleAsked).
        let viewer = try CloudPrinterCommandsTests.event("v1", verb: "pause", by: .init(role: "viewer", account: "a"))
        #expect(CloudPrinterCommands.commands([viewer], dek: Self.dek, now: Self.now, handled: []).map(\.role) == ["viewer"])
        // The server never stamps an empty role (it writes "owner"): an empty or
        // missing one is answered role-scope, never read as the owner (roleAsked).
        let blank = try CloudPrinterCommandsTests.event("o1", verb: "pause", by: .init(role: "", account: "shop"))
        let missing = try CloudPrinterCommandsTests.event("o2", verb: "pause", by: .init(role: nil, account: "shop"))
        #expect(CloudPrinterCommands.commands([blank, missing], dek: Self.dek, now: Self.now, handled: []).map(\.role) == ["", ""])
        let owner = try CloudPrinterCommandsTests.event("o3", verb: "pause", by: .init(role: "owner", account: "shop"))
        #expect(CloudPrinterCommands.commands([owner], dek: Self.dek, now: Self.now, handled: []).first?.role == "owner")
        // No sealed `at`: a replay could not be bounded, so it is not run.
        let unsaid = try Self.sealedWithoutAt("u1")
        #expect(CloudPrinterCommands.read([unsaid], dek: Self.dek, now: Self.now, handled: []).run.isEmpty)
    }

    @Test("the stamped role is asked against the shop's own per-printer limits, before any command runs")
    func roleAsked() async throws {
        let shop = await T.sampleShop()
        let rbac = try #require(shop.rbac)
        let noSend: JSONValue = .object(["operator": .object(["printers": .object(["send": .bool(false)])])])
        #expect(!rbac.canPrinter(role: "operator", verb: "send", lockEnabled: true, limits: noSend))
        #expect(rbac.canPrinter(role: "operator", verb: "control", lockEnabled: true, limits: noSend))
        #expect(rbac.canPrinter(role: "owner", verb: "send", lockEnabled: true, limits: noSend))
        // An empty, missing or unknown role is refused before anything is asked.
        for role in ["", "viewer", "admin"] {
            let c = CloudPrinterCommands.Command(id: "r", machineId: "M1", verb: .pause, role: role, account: "shop")
            let a = await CloudPrinterCommands.answer(c, shop: shop)
            #expect(a?["reason"] == .string("role-scope"), Comment(rawValue: role))
        }
        // The server's clock, when it sends one, is the poll's clock.
        let server = "2026-12-20T10:00:00Z"
        #expect(CloudPrinterCommands.clock(serverNow: server, local: Date(timeIntervalSince1970: 0)) == Calendar.instant(server))
        #expect(CloudPrinterCommands.clock(serverNow: nil, local: Self.now) == Self.now)
        #expect(CloudPrinterCommands.clock(serverNow: "nonsense", local: Self.now) == Self.now)
        // The verb each command is asked for.
        #expect(CloudPrinterCommands.Command(id: "a", machineId: "M1", verb: .pause).printerVerb == "control")
        #expect(CloudPrinterCommands.Command(id: "a", machineId: "M1", action: .sendStatus(sendId: T.sendId)).printerVerb == "send")
        #expect(CloudPrinterCommands.Command(id: "a", machineId: "M1", action: .files(jobId: nil)).printerVerb == "send")
        // Asked first, in the one place every relayed command is answered.
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appending(path: "../../Sources/KhaytApp/CloudPrinterCommands.swift").standardizedFileURL, encoding: .utf8)
        let answer = try #require(src.range(of: "static func answer(_ command: Command"))
        let body = String(src[answer.lowerBound...].prefix(1400))
        let role = try #require(body.range(of: "guard Self.roles.contains(command.role), shop.relayedRoleAllows(command.role, verb: command.printerVerb)"))
        let firstRun = try #require(body.range(of: "await shop.phonePrinterCommand("))
        #expect(role.lowerBound < firstRun.lowerBound)
        #expect(src.contains("await Self.run(command, shop: shop, now: at, dek: dek, held: held)"))
    }

    // MARK: 2. Once per sendId, under a race; and one Mac per send

    @Test("nothing awaits between the repeat check and the claim, and every refusal after gives it back or keeps it refused")
    func claimBeforeAwait() throws {
        let all = try SendPathsAreCheckedTests.sources()
        let src = try #require(all.first { $0.name == "Shop+PhonePrinterSend.swift" }?.text)
        let fn = try #require(src.range(of: "    func phonePrinterSend("))
        let body = String(src[fn.lowerBound...])
        let check = try #require(body.range(of: "if let held = phoneSends.entry(body.sendId, now: now)"))
        let claim = try #require(body.range(of: "let kept = phoneSends.put(sendId, claim)"))
        // Code only: the comments there say "await" on purpose.
        let code = body[check.lowerBound..<claim.lowerBound].split(separator: "\n")
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            // Leaving to wait for the first one's answer: it comes back through the check.
            .filter { !$0.contains("return await repeatedAfter(") }
        #expect(!code.contains { $0.contains("await") }, "an await here lets a second send in")
        let task = try #require(body.range(of: "Task { @MainActor"))
        let after = body[claim.upperBound..<task.lowerBound]
        // The one `Self.refuse` left is inside `refuse`, which settles the claim.
        #expect(!after.contains("return Self.refuse("), "a refusal after the claim must settle it")
        #expect(after.components(separatedBy: "Self.refuse(").count == 2)
        #expect(after.contains("phoneSends.keepRefused(sendId, claim, "))
        #expect(after.contains("phoneSends.release(sendId)"))
    }

    @Test("a repeat that arrives while the first is in flight is told sending, and sends nothing")
    func inFlightRepeat() async throws {
        let shop = await T.sampleShop()
        let now = Date()
        // The first request has claimed it and is awaiting its checks.
        guard case .ok(let body) = PhonePrinterSend.readBody(T.body(start: .bool(true))) else { Issue.record("body"); return }
        shop.phoneSends.put(T.sendId, .init(machineId: "M1", body: body, who: T.me, state: "sending", at: now))
        async let a = shop.phonePrinterSend("M1", body: T.body(start: .bool(true)), who: T.me, now: now)
        async let b = shop.phonePrinterSend("M1", body: T.body(start: .bool(true)), who: T.me, now: now)
        let (ra, rb) = await (a, b)
        for r in [ra, rb] {
            #expect(r.0 == 200 && T.json(r.1)["state"] == .string("sending"), "\(r.1)")
        }
        #expect(shop.printerBusy.isEmpty, "no send was started")
        // The same send over the other road (the relay's account) is a retry, told how it
        // went; only another body or another printer is `changed`.
        let road = await shop.phonePrinterSend("M1", body: T.body(start: .bool(true)), who: "account:acct-1", now: now)
        #expect(road.0 == 200 && T.json(road.1)["state"] == .string("sending"))
        let other = await shop.phonePrinterSend("M1", body: T.body(start: .bool(false)), who: "account:acct-1", now: now)
        #expect(other.0 == 409 && T.json(other.1)["reason"] == .string("changed"))
        // A refusal gives the claim back: the same sendId may then be used.
        _ = await shop.phonePrinterSend("no-such", body: T.body(start: .bool(false), sendId: "aaaaaaaa-bbbb-cccc-dddd"),
                                        who: T.me, now: now)
        #expect(shop.phoneSends.entry("aaaaaaaa-bbbb-cccc-dddd", now: now) == nil)
    }

    @Test("a relayed send names its Mac: another Mac stays quiet, a send naming none is refused")
    func oneMacPerSend() async throws {
        let shop = await T.sampleShop()
        let mine = Shop.linkedComputerId()
        let run = CloudPrinterCommands.commands([try Self.send("x1", start: false, computer: "some-other-mac"),
                                                 try Self.send("x2", start: false, computer: nil),
                                                 try Self.send("x3", start: false, computer: mine)],
                                                dek: Self.dek, now: Self.now, handled: [])
        #expect(run.count == 3)
        if case .send(let body, _, _) = run[0].action, case .object(let o) = body {
            #expect(o["computer"] == nil && o["at"] == nil && o["id"] == nil, "only the send's own fields reach readBody")
        }
        #expect(await CloudPrinterCommands.answer(run[0], shop: shop) == nil)
        let none = await CloudPrinterCommands.answer(run[1], shop: shop)
        #expect(none?["reason"] == .string("bad-body") && none?["field"] == .string("computer"))
        // Mine: it reaches the route (no machine M1 in the sample book: quiet, as for pause).
        #expect(await CloudPrinterCommands.answer(run[2], shop: shop) == nil)
    }

    // MARK: 3. A start never lands on a busy bed

    @Test("a printer this Mac is sending to is not idle, whatever it reports")
    func busyIsNotIdle() async throws {
        let shop = await T.sampleShop()
        let machine = try #require(shop.machinesInUse.first)
        let before = shop.phoneStartGate(machine)
        shop.printerBusy.insert(machine.id)
        defer { shop.printerBusy.remove(machine.id) }
        #expect(shop.phoneStartGate(machine) == "not-idle")
        _ = before
        // The bed rule reads the print runs the book holds (vectors: lastStarted, start).
        let src = try #require(try SendPathsAreCheckedTests.sources().first { $0.name == "Shop+PhonePrinterSend.swift" }?.text)
        #expect(src.contains("lastStartedByMachine: PhonePrinterSend.lastStartedByMachine(book)"))
        #expect(src.contains("busy: printerBusy.contains(id) || sendingTo[id] != nil"))
    }

    @Test("a completed or cancelled job offers no files and takes no send: 404 no-job, as on the desktop")
    func closedJobIsNoJob() async throws {
        let shop = await T.sampleShop()
        // The statuses print-runs.js writes no run on: the same list, or a send
        // lands on a printer and the job never says so.
        let lib = try String(contentsOf: LibraryLocationParityTests.repoRoot.appending(path: "lib/print-runs.js"), encoding: .utf8)
        #expect(lib.contains("const CLOSED = ['completed', 'cancelled'];"), "lib/print-runs.js CLOSED moved: update phoneSendClosed")
        #expect(Shop.phoneSendClosed == ["completed", "cancelled"])
        // The sample book holds every kind: each closed one refused, each other one found.
        for status in ["completed", "cancelled", "pending", "printing", "quote", "delivered"] {
            let job = try #require(shop.orders.first { $0.status == status }, "the sample book has a \(status) job")
            if Shop.phoneSendClosed.contains(status) {
                #expect(shop.phoneSendJob(job.id) == nil, "\(status)")
            } else {
                #expect(shop.phoneSendJob(job.id)?.id == job.id, "\(status)")
            }
        }
        #expect(shop.phoneSendJob("no-such") == nil)
        // Both routes ask it, and no other door to a job is left in the file.
        let src = try #require(try SendPathsAreCheckedTests.sources().first { $0.name == "Shop+PhonePrinterSend.swift" }?.text)
        #expect(src.components(separatedBy: "let job = phoneSendJob(").count == 3)
        #expect(src.components(separatedBy: "orders.first(where:").count == 2, "only inside phoneSendJob")
    }

    @Test("a quote-form visitor's machine file is never offered: the list reads only library models and their slices")
    func visitorMachineFileNeverOffered() async throws {
        // QuoteFormFile keeps a visitor's G-code, *.gcode.3mf and a renamed
        // sliced plate OUT of the library (QuoteFormTests: heldFolder,
        // slicedPlateIsHeld), with no printFileId on the job. The phone's list
        // is built only from the job's library files, so a held file cannot
        // reach it. Pin both halves of that.
        let src = try #require(try SendPathsAreCheckedTests.sources().first { $0.name == "Shop+PhonePrinterSend.swift" }?.text)
        let fn = try #require(src.range(of: "func phoneSendFiles(for job: Order)"))
        let body = String(src[fn.lowerBound...].prefix(400))
        #expect(body.contains("var urls = slicedFiles(for: job)"))
        #expect(body.contains("for model in modelFiles(for: job)"))
        #expect(!src.contains("heldFolder") && !src.contains("heldAt"))
        let prep = try #require(try SendPathsAreCheckedTests.sources().first { $0.name == "Shop+PrintPrep.swift" }?.text)
        #expect(prep.contains("guard let id = part.printFileId, let file = libraryFile(id: id)"))
        // The filing rule itself: a machine file is never a model kind, by name or by content.
        #expect(!QuoteFormFile.modelKinds.contains("gcode") && !QuoteFormFile.modelKinds.contains("bgcode"))
        #expect(QuoteFormFile.isSlicedPlate(name: "Benchy.gcode.3mf", data: Data()))
        #expect(QuoteFormFile.isSlicedPlate(name: "BENCHY.GCODE.3MF", data: Data()))
    }

    @Test("an unknown printer is not idle: a failed poll, a refused one, or an answer over 90 s old")
    func unknownIsNotIdle() async throws {
        let shop = await T.sampleShop()
        let machine = try #require(shop.machinesInUse.first)
        let idle = try JSONDecoder().decode(KhaytEngine.PrinterStatus.self, from: Data(#"{"state":"IDLE","progress":0,"filename":"","type":"bambu"}"#.utf8))
        let now = Date()
        // Fresh idle: judged by its bed, not refused as busy.
        shop.printers.setReadingForTesting(machine.id, .init(status: idle, problem: nil, at: now.addingTimeInterval(-10),
                                                             lastGood: idle, lastOkAt: now.addingTimeInterval(-10)))
        let fresh = shop.phoneStartGate(machine, now: now)
        #expect(fresh != "not-idle")
        // At the limit it still counts; one second past it, it does not.
        let edge = now.addingTimeInterval(-Shop.phoneStartFreshFor)
        shop.printers.setReadingForTesting(machine.id, .init(status: idle, problem: nil, at: edge, lastGood: idle, lastOkAt: edge))
        #expect(shop.phoneStartGate(machine, now: now) == fresh)
        let stale = now.addingTimeInterval(-Shop.phoneStartFreshFor - 1)
        shop.printers.setReadingForTesting(machine.id, .init(status: idle, problem: nil, at: stale, lastGood: idle, lastOkAt: stale))
        #expect(shop.phoneStartGate(machine, now: now) == "not-idle", "a Mac back from sleep holds an idle from before")
        // A poll that failed just now, after an idle: the last idle is kept as
        // lastGood for the screens, but the gate does not take it.
        shop.printers.setReadingForTesting(machine.id, .init(status: nil, problem: "no answer", at: now, consecutiveFailures: 1,
                                                             lastGood: idle, lastOkAt: now.addingTimeInterval(-10),
                                                             problemCode: "unreachable"))
        #expect(shop.phoneStartGate(machine, now: now) == "not-idle")
        // Refused (401): the same.
        shop.printers.setReadingForTesting(machine.id, .init(status: nil, problem: "refused", at: now, consecutiveFailures: 1,
                                                             lastGood: idle, lastOkAt: now.addingTimeInterval(-10),
                                                             problemCode: "access-refused", httpStatus: 401))
        #expect(shop.phoneStartGate(machine, now: now) == "not-idle")
        // Never heard at all.
        shop.printers.setReadingForTesting(machine.id, .init(status: nil, problem: nil, at: now))
        #expect(shop.phoneStartGate(machine, now: now) == "not-idle")
    }

    @Test("a pause mid-upload clears printerBusy, and a second start is still refused")
    func pauseMidUpload() async throws {
        let shop = await T.sampleShop()
        let machine = try #require(shop.machinesInUse.first)
        let idle = try JSONDecoder().decode(KhaytEngine.PrinterStatus.self, from: Data(#"{"state":"IDLE","progress":0,"filename":"","type":"bambu"}"#.utf8))
        shop.printers.setReadingForTesting(machine.id, .init(status: idle, problem: nil, at: Date()))
        let resting = shop.phoneStartGate(machine)
        #expect(resting != "not-idle", "an idle printer is judged by its bed, not as busy")
        // The upload begins (sendToPrinter), and a pause runs beside it.
        shop.printerBusy.insert(machine.id)
        shop.beginSending(machine.id)
        #expect(shop.phoneStartGate(machine) == "not-idle")
        shop.printerBusy.remove(machine.id)            // the pause's own defer
        #expect(shop.phoneStartGate(machine) == "not-idle", "the upload still runs")
        // Two uploads to one printer: the first ending leaves the second counted.
        shop.beginSending(machine.id)
        shop.endSending(machine.id)
        #expect(shop.phoneStartGate(machine) == "not-idle")
        shop.endSending(machine.id)
        #expect(shop.phoneStartGate(machine) == resting)
        #expect(shop.sendingTo.isEmpty)
        // And the upload is what counts it, around PrinterSend.send.
        let src = try #require(try SendPathsAreCheckedTests.sources().first { $0.name == "Shop+Printers.swift" }?.text)
        let fn = try #require(src.range(of: "    func sendToPrinter("))
        let body = String(src[fn.lowerBound...])
        let begin = try #require(body.range(of: "beginSending(machine.id)"))
        let send = try #require(body.range(of: "PrinterSend.send("))
        #expect(begin.lowerBound < send.lowerBound && body.contains("defer { endSending(machine.id) }"))
    }

    @Test("a send still sending when the Mac starts again is said as failed, not left waiting")
    func cutOffAtLaunch() throws {
        let dir = try T.sendLogFolder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appending(path: "sends.json")
        let now = Date()
        let body = PhonePrinterSend.Body(sendId: T.sendId, jobId: "S-1", file: "f3", start: true)
        let log = T.logOn(file)
        log.put(T.sendId, .init(machineId: "M1", body: body, who: T.me, state: "sending", at: now))
        log.put("done-send-id-000000", .init(machineId: "M1", body: body, who: T.me, state: "sending", at: now))
        log.finish("done-send-id-000000", .sent(started: false))
        let again = T.logOn(file)
        let cut = try #require(again.entry(T.sendId, now: now))
        #expect(cut.state == "failed" && cut.reason == "send-failed")
        #expect(again.entry("done-send-id-000000", now: now)?.state == "sent")
        #expect(T.logOn(file).entry(T.sendId, now: now)?.state == "failed", "and saved so")
    }

    @Test("each relayed command is judged at the time it runs, not when the poll was answered")
    func clockMovesOn() throws {
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appending(path: "../../Sources/KhaytApp/CloudPrinterCommands.swift").standardizedFileURL, encoding: .utf8)
        #expect(src.contains("let at = serverClock.addingTimeInterval(Date().timeIntervalSince(fetchedAt))"))
        #expect(src.contains("await Self.run(command, shop: shop, now: at, dek: dek, held: held)"))
    }

    // MARK: 4. No clock alone makes a start fresh

    @Test("a start stamped ahead is stale and spent; a fresh phone clock cannot hide an old server time")
    func futureStamp() async throws {
        let shop = await T.sampleShop()
        let mine = Shop.linkedComputerId()
        // The phone says 20 s ahead: inside the old 30 s skew, past the 5 s a start is allowed.
        let ahead = try Self.send("f1", saidAhead: 20, computer: mine)
        let read = CloudPrinterCommands.read([ahead], dek: Self.dek, now: Self.now, handled: [])
        #expect(read.spent == ["f1"])
        guard case .send(_, let at, _)? = read.run.first?.action else { Issue.record("not read"); return }
        #expect(at == .distantPast)
        let (status, text) = await shop.phonePrinterSend("M1", body: T.body(start: .bool(true)), who: "account:acct-1",
                                                         relayedAt: at, now: Date())
        #expect(status == 409 && T.json(text)["reason"] == .string("stale"))
        // Spent: read again once the clocks agree, it does not run.
        #expect(CloudPrinterCommands.commands([ahead], dek: Self.dek, now: Self.now.addingTimeInterval(30),
                                              handled: Set(read.spent)).isEmpty)
        // 4 s ahead is the phone's clock being a little fast: allowed.
        let near = CloudPrinterCommands.commands([try Self.send("f2", saidAhead: 4, computer: mine)],
                                                 dek: Self.dek, now: Self.now, handled: [])
        if case .send(_, let at, _)? = near.first?.action { #expect(at != .distantPast) } else { Issue.record("near") }
        // The server received it 70 s ago, whatever the phone's clocks say: the oldest wins.
        let late = CloudPrinterCommands.commands([try Self.send("f3", ago: 5, receivedAgo: 130, computer: mine)],
                                                 dek: Self.dek, now: Self.now, handled: [])
        #expect(late.isEmpty, "a server time past the relay's own two minutes is not even run")
        let slow = CloudPrinterCommands.commands([try Self.send("f4", ago: 5, receivedAgo: 65, computer: mine)],
                                                 dek: Self.dek, now: Self.now, handled: [])
        if case .send(_, let at, _)? = slow.first?.action {
            #expect(Self.now.timeIntervalSince(at) > Shop.relayedStartMaxAge, "65 s by the server's clock: stale")
        } else { Issue.record("slow") }
    }

    // MARK: 5. Who may read a send, and who is offered one

    @Test("a clean check is findings [], a check not asked leaves findings out, a model never has them")
    func findingsEmptyVsAbsent() throws {
        let row = PhonePrinterSend.Row(id: "f3", name: "a.gcode", kind: "gcode", slicedAt: nil, sendable: true, code: nil)
        let clean = Shop.fileRowJSON(row, findings: [])
        guard case .object(let c) = clean else { Issue.record("row"); return }
        #expect(c["findings"] == .array([]))
        guard case .object(let n) = Shop.fileRowJSON(row, findings: nil) else { Issue.record("row"); return }
        #expect(n["findings"] == nil)
        let warn = try JSONDecoder().decode(KhaytEngine.SendFinding.self, from: Data(#"{"code":"bed-unknown","severity":"info"}"#.utf8))
        guard case .object(let w) = Shop.fileRowJSON(row, findings: [warn]) else { Issue.record("row"); return }
        #expect(w["findings"] == .array([.object(["code": .string("bed-unknown"), "severity": .string("info")])]))
        let model = PhonePrinterSend.Row(id: "f2", name: "a.stl", kind: nil, slicedAt: nil, sendable: false, code: "not_sliced")
        guard case .object(let m) = Shop.fileRowJSON(model, findings: []) else { Issue.record("row"); return }
        #expect(m["findings"] == nil)
    }

    @Test("a send's state is told only to whoever made it")
    func statusByWho() async throws {
        let shop = await T.sampleShop()
        let now = Date()
        guard case .ok(let body) = PhonePrinterSend.readBody(T.body()) else { Issue.record("body"); return }
        shop.phoneSends.put(T.sendId, .init(machineId: "M1", body: body, who: T.me, state: "sent", at: now))
        #expect(shop.phonePrinterSendStatus(T.sendId, who: T.me, now: now).0 == 200)
        let other = shop.phonePrinterSendStatus(T.sendId, who: "device:phone-2", now: now)
        #expect(other.0 == 404 && other.1.contains("unknown-send"))
    }

    @Test("a shop that took Send away from operators does not offer it to an operator's phone")
    func notAdvertised() async throws {
        let bench = try await PhoneRolesTests.bench()
        defer { bench.stop() }
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = bench.book.value["settings"] { settings = s }
        settings["roleLimits"] = .object(["operator": .object(["printers": .object(["send": .bool(false)])])])
        bench.book.value["settings"] = .object(settings)
        let op = try PhoneRolesTests.codePaired(bench.devices, role: "operator", name: "O")
        let manager = try PhoneRolesTests.codePaired(bench.devices, role: "manager", name: "M")
        let opSelf = try await PhoneRolesTests.status(bench, op, "GET", "/api/devices/self")
        #expect(!((opSelf.1["can"] as? [String]) ?? []).contains("printer-send"))
        let mSelf = try await PhoneRolesTests.status(bench, manager, "GET", "/api/devices/self")
        #expect(((mSelf.1["can"] as? [String]) ?? []).contains("printer-send"))
    }
}

private extension JSONValue {
    func replacingJob(_ job: String) -> JSONValue {
        guard case .object(var o) = self else { return self }
        o["jobId"] = .string(job)
        return .object(o)
    }
}
