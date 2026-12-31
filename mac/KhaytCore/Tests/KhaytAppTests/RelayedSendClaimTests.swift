import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// One computer per relayed send, run through the app: the `turns` of
/// test/fixtures/relayed-send-turn-vectors.json (the desktop's own are in
/// test/relayed-send-turn.test.js), and two Macs with one computer id on one stand-in
/// cloud. The printer is a public address behind `uploadInstead`: nothing is reached.
@MainActor
@Suite(.serialized)
struct RelayedSendClaimTests {
    typealias T = LanPhonePrinterSendTests
    typealias V = PhoneStartVectorTests
    static let dek = CloudPrinterCommandsTests.dek
    static let relayed = "account:acct-1"

    /// Khayt Cloud's `POST /events`: an id once, and the second is a `duplicate`.
    @MainActor final class Cloud {
        var posts: [(id: String?, reply: [String: JSONValue])] = []
        /// What the phone could read: a duplicate is not kept.
        var kept: [(id: String?, reply: [String: JSONValue])] = []
        private var ids: Set<String> = []
        /// Instead of the cloud's own answer, for a claim.
        var claimSays: RelayedSendTurn.Outcome?
        /// Taken, and its reply lost, once.
        var loseReply = false
        var onClaim: (() async -> Void)?

        func post(_ reply: [String: JSONValue], _ id: String?) async -> (status: Int, body: JSONValue?) {
            posts.append((id, reply))
            if id?.hasPrefix("s.") == true {
                await onClaim?()
                switch claimSays {
                case .elsewhere: return (200, .object(["ok": .bool(true), "duplicate": .bool(true)]))
                case .unchecked: return (503, .object([:]))
                case .go, nil: break
                }
            }
            if let id, !ids.insert(id).inserted { return (200, .object(["ok": .bool(true), "duplicate": .bool(true)])) }
            kept.append((id, reply))
            if loseReply { loseReply = false; return (0, nil) }
            return (200, .object(["ok": .bool(true), "id": .number(Double(kept.count))]))
        }
    }

    /// One Mac on the book, its uploads counted.
    @MainActor final class Mac {
        let shop: Shop, word: String
        var uploads = 0, uploadFails = false
        var clock = Date()
        /// What the printer says when it is asked, and prints.
        var state = "IDLE", prints = ""
        /// What was sent to it, and the file each Stop met.
        var did: [PrinterVerb] = [], stops: [String] = []
        var onUpload: (() async throws -> Void)?
        var onCommand: ((PrinterVerb) async -> Void)?
        init(_ shop: Shop, _ word: String) {
            self.shop = shop
            self.word = word
            shop.phoneSends = PhoneSendLog(memoryOnly: true)
            shop.reachesOutOnLoad = false
            shop.phoneSendClock = { [weak self] in self?.clock ?? Date() }
            shop.uploadInstead = { [weak self] _, start, _ in
                self?.uploads += 1
                if let on = self?.onUpload { try await on() }
                if self?.uploadFails == true { throw CocoaError(.fileReadUnknown) }
                return PrinterSend.Sent(remoteName: "khayt.gcode", started: start)
            }
            shop.printers.asking = { [weak self] _, _, _, _ in try Mac.says(self?.state ?? "IDLE", self?.prints ?? "") }
            shop.commandInstead = { [weak self] verb, _ in
                guard let self else { return }
                did.append(verb)
                await onCommand?(verb)
                if verb == .cancel, state == "PRINTING" { stops.append(prints); state = "IDLE"; prints = "" }
            }
            let turns = shop.phoneTurns
            turns.stopLook = .milliseconds(5)
            turns.stopSay = .milliseconds(400)
            idle(true)
        }
        static func says(_ state: String, _ file: String) throws -> KhaytEngine.PrinterStatus {
            try JSONDecoder().decode(KhaytEngine.PrinterStatus.self, from: Data(
                #"{"state":"\#(state)","progress":0,"filename":"\#(file)","type":"moonraker"}"#.utf8))
        }
        func printing(_ file: String) { state = "PRINTING"; prints = file }
        /// The printer as last heard: idle, or printing.
        func idle(_ yes: Bool) {
            state = yes ? "IDLE" : "PRINTING"
            guard let status = try? Self.says(state, "") else { Issue.record("no status"); return }
            shop.printers.setReadingForTesting("PM1", .init(status: status, problem: nil, at: Date(), lastOkAt: Date()))
        }
        /// How long each held answer was to wait, and whether it is then said.
        var held: [Duration] = [], saysHeld = false
        /// The printer as this Mac has it: last heard long ago, or never.
        func unseen(ever: Bool = true) {
            guard ever, let status = try? Self.says("IDLE", "") else { return shop.printers.forgetReadingForTesting("PM1") }
            let old = Date().addingTimeInterval(-600)
            shop.printers.setReadingForTesting("PM1", .init(status: status, problem: nil, at: old, lastOkAt: old))
        }
        func run(_ command: CloudPrinterCommands.Command, on cloud: Cloud) async {
            await CloudPrinterCommands.run(command, shop: shop, now: Date(), dek: RelayedSendClaimTests.dek, word: word,
                                           held: { self.held.append($0); return self.saysHeld },
                                           post: { await cloud.post($0, $1) })
        }
        /// Every upload that was begun is over.
        func settle() async {
            for _ in 0..<6000 {   // a minute at most: the whole suite runs beside it
                if !shop.phoneSends.entries.values.contains(where: { $0.state == "sending" }), shop.sendingTo.isEmpty { return }
                try? await Task.sleep(for: .milliseconds(10))
            }
            Issue.record("a send never ended")
        }
    }

    static func command(_ id: String, start: Bool, file: String, sendId: String = T.sendId) -> CloudPrinterCommands.Command {
        .init(id: id, machineId: "PM1", action: .send(body: T.body(start: .bool(start), file: file, sendId: sendId), at: Date(),
                                                      computer: Shop.linkedComputerId()), role: "owner", account: "acct-1")
    }

    /// The book of one job with one sliced file for this printer, and as many Macs on it.
    static func shops(_ words: [String], _ body: ([Mac], Cloud, String) async throws -> Void) async throws {
        var root = PerfBook.synthesize(models: 1)
        root["printLog"] = .array([.object(["id": .string("S-1041"), "project": .string("P"), "status": .string("pending"),
                                            "parts": .array([.object(["id": .string("PT1"), "name": .string("a"), "printFileId": .string("pf000000000000")])])])])
        try await withPerfBook(root) { shop, _ in
            let row = #"{"id":"PM1","name":"Big one","printerModelName":"Snapmaker U1","clearsOwnBed":true,"printerApi":{"type":"moonraker","host":"8.8.8.8"}}"#
            shop.phoneSends = PhoneSendLog(memoryOnly: true)
            try await T.inBook(shop, printer: row)
            let library = try #require(shop.libraryRoots?.roots.first)
            let folder = URL(fileURLWithPath: library).appending(path: LibraryLocation.itemDirName("pf000000000000"))
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try Data(ForeignPrinterTests.u1.utf8).write(to: folder.appending(path: "a.gcode"))
            var macs = [Mac(shop, words[0])]
            for word in words.dropFirst() {
                let other = Shop()
                other.owedWakeScheduler = { _, _ in }
                other.reachesOutOnLoad = false
                await other.load(shop.source)
                macs.append(Mac(other, word))
            }
            let job = try #require(shop.phoneSendJob("S-1041"))
            let file = try #require(shop.phoneSendFiles(for: job).first { $0.url.lastPathComponent == "a.gcode" }?.id)
            try await body(macs, Cloud(), file)
            for mac in macs { await mac.settle(); await mac.shop.settleLibraryWrites() }
        }
    }

    static func said(_ o: [String: JSONValue]) -> String? {
        V.str(o["reason"]) == "elsewhere" || V.str(o["reason"]) == "not-claimed" || o["ok"] != .bool(true)
            ? V.str(o["reason"]) : V.str(o["state"])
    }

    @Test("each turn of the shared file: what is uploaded, posted, and said later")
    func turns() async throws {
        let turns = try V.section("relayed-send-turn-vectors", "turns")
        #expect(turns.count == 13)
        for v in turns {
            let note = V.note(v)
            try await Self.shops(["one"]) { macs, cloud, file in
                let mac = macs[0]
                if v["bedBefore"] != nil { mac.idle(false) }
                if v["unseen"] == .bool(true) { mac.unseen() }
                mac.uploadFails = v["uploadFails"] == .bool(true)
                cloud.claimSays = V.str(v["claim"]).flatMap(RelayedSendTurn.Outcome.init(rawValue:))
                cloud.onClaim = {
                    if v["bedAfter"] != nil { mac.idle(false) }
                    if v["lateAfter"] == .bool(true) { mac.clock += 45 }
                }
                let start = v["start"] == .bool(true)
                let name = v["file"] == nil ? file : "f" + String(repeating: "0", count: 31)
                await mac.run(Self.command("c1", start: start, file: name), on: cloud)
                await mac.settle()
                let uploads = Int(V.num(v["uploads"]) ?? -1)
                #expect(mac.uploads == uploads, note)
                let posts = cloud.posts.map { [$0.id == "s." + T.sendId ? "claim" : "own", Self.said($0.reply) ?? "?"] }
                var want: [[String]] = []
                if case .array(let rows)? = v["posts"] {
                    want = rows.map { if case .array(let r) = $0 { return r.compactMap { V.str($0) } }; return [] }
                }
                #expect(posts == want, note)
                #expect(cloud.posts.allSatisfy { $0.id == "s." + T.sendId || $0.id == "r.c1.one" }, note)
                // Asked later through the relay, and sent again over the shop's Wi-Fi.
                let status = T.json(mac.shop.phonePrinterSendStatus(T.sendId, who: Self.relayed).1)
                #expect((status["ok"] == .bool(true) ? V.str(status["state"]) : nil) == V.str(v["relayStatus"]), note)
                let retry = await mac.shop.phonePrinterSend("PM1", body: T.body(start: .bool(start), file: name), who: T.me)
                #expect(Self.said(T.json(retry.1)) == V.str(v["wifiRetry"]), note)
                await mac.settle()
                #expect(mac.uploads == uploads, note)
            }
        }
    }

    @Test("two Macs with one computer id ask at the same moment: one upload, one answer", arguments: [true, false])
    func bothAtOnce(start: Bool) async throws {
        try await Self.shops(["one", "two"]) { macs, cloud, file in
            // Both have finished their checks before either claim is answered.
            var waiting = 0
            cloud.onClaim = {
                waiting += 1
                for _ in 0..<500 where waiting < 2 { try? await Task.sleep(for: .milliseconds(10)) }
            }
            let command = Self.command("c1", start: start, file: file)
            async let a: Void = macs[0].run(command, on: cloud)
            async let b: Void = macs[1].run(command, on: cloud)
            _ = await (a, b)
            for mac in macs { await mac.settle() }
            #expect(waiting == 2)
            #expect(macs[0].uploads + macs[1].uploads == 1)
            #expect(cloud.kept.map { V.str($0.reply["state"]) } == ["sending"])
            // How it went is said by the one that sent it, and by no other.
            let told = macs.map { $0.shop.phonePrinterSendStatus(T.sendId, who: Self.relayed).0 }
            #expect(told.sorted() == [200, 404])
            let sender = macs[0].uploads == 1 ? 0 : 1
            #expect(told[sender] == 200)
        }
    }

    @Test("one after the other, and a retry as a new command: the second Mac never sends it")
    func oneAfterTheOther() async throws {
        try await Self.shops(["one", "two"]) { macs, cloud, file in
            await macs[0].run(Self.command("c1", start: true, file: file), on: cloud)
            await macs[0].settle()
            await macs[1].run(Self.command("c2", start: true, file: file), on: cloud)
            await macs[1].settle()
            #expect(macs.map(\.uploads) == [1, 0])
            #expect(cloud.kept.map(\.id) == ["s." + T.sendId])
        }
    }

    @Test("the claim taken and its reply lost: nothing is sent by either, and it is not posted twice")
    func replyLost() async throws {
        try await Self.shops(["one", "two"]) { macs, cloud, file in
            cloud.loseReply = true
            let command = Self.command("c1", start: true, file: file)
            await macs[0].run(command, on: cloud)
            await macs[1].run(command, on: cloud)
            #expect(macs.map(\.uploads) == [0, 0])
            #expect(cloud.posts.map(\.id) == ["s." + T.sendId, "r.c1.one", "s." + T.sendId])
        }
    }

    @Test("no such file on one leaves the send to the other; a sendId too long to claim sends nothing; nobody to ask, nothing")
    func leftFree() async throws {
        try await Self.shops(["one", "two"]) { macs, cloud, file in
            let gone = Self.command("c1", start: true, file: "f" + String(repeating: "1", count: 31))
            for mac in macs { await mac.run(gone, on: cloud) }
            #expect(cloud.kept.map(\.id) == ["r.c1.one", "r.c1.two"], "neither answer hides the other")
            let long = String(repeating: "a", count: 64)
            await macs[0].run(Self.command("c2", start: false, file: file, sendId: long), on: cloud)
            #expect(cloud.kept.last?.id == "r.c2.one" && Self.said(cloud.kept.last?.reply ?? [:]) == "not-claimed")
            // A relayed send answered without a claim to ask (a caller that forgot it).
            let id = UUID().uuidString
            let answer = await CloudPrinterCommands.answer(Self.command("c3", start: false, file: file, sendId: id), shop: macs[0].shop)
            #expect(answer?["reason"] == .string("not-claimed"))
            #expect(macs.map(\.uploads) == [0, 0])
        }
    }

    @Test("a send another Mac took, and one that is this one's, are both known after a restart")
    func acrossARestart() throws {
        let dir = try T.sendLogFolder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appending(path: "sends.json")
        let now = Date()
        func entry(_ id: String) -> PhoneSendLog.Entry {
            .init(machineId: "PM1", body: .init(sendId: id, jobId: "S-1", file: "f3", start: true), who: Self.relayed,
                  state: "sending", at: now, relayed: true)
        }
        let log = T.logOn(file)
        for (id, turn) in [("theirs", RelayedSendTurn.Outcome.elsewhere), ("ours", .go), ("asking", .unchecked)] {
            #expect(log.put(id, entry(id)))
            log.settleTurn(id, entry(id), turn)
        }
        let again = T.logOn(file)
        #expect(again.entries["theirs"]?.state == PhoneSendLog.elsewhere && again.entries["theirs"]?.unclaimed == true)
        #expect(again.entries["ours"]?.message == "interrupted" && again.entries["ours"]?.unclaimed == false)
        #expect(again.entries["asking"]?.message == "interrupted" && again.entries["asking"]?.unclaimed == true)
    }

    @Test("the claim goes out under its id, and the cloud's `duplicate` is read; every answer of the poll has an id")
    func onTheWire() async throws {
        var seen: URLRequest?
        let got = try await ShopEventPublisher.post(ShopEventsTests.connection, token: "tok", dek: Self.dek, kind: "cmd-result",
                                                    at: "2026-12-24T10:00:00Z", payload: ["ok": .bool(true)], id: "s.abc", timeout: 15) { request in
            seen = request
            return (Data(#"{"ok":true,"duplicate":true}"#.utf8),
                    HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        #expect(RelayedSendTurn.outcome(status: got?.status ?? 0, body: got?.body) == .elsewhere)
        let body = try JSONDecoder().decode([String: JSONValue].self, from: try #require(seen?.httpBody))
        #expect(body["id"] == .string("s.abc") && seen?.timeoutInterval == 15)
        #expect(CloudPrinterCommands.word.count == 8)
        let src = try #require(try SendPathsAreCheckedTests.sources().first { $0.name == "CloudPrinterCommands.swift" }?.text)
        #expect(src.contains("await Self.run(command, shop: shop, now: at, dek: dek, held: held)"))
        #expect(!src.contains("ShopEventPublisher.send("), "an answer without its id can hide another computer's")
    }

    // MARK: - Who speaks first

    @Test("a start refused without seeing the printer takes the send from nobody: the Mac beside it sends it")
    func unseenLeavesItFree() async throws {
        try await Self.shops(["away", "shop"]) { macs, cloud, file in
            macs[0].unseen()
            for mac in macs { await mac.run(Self.send(1, "c1", file: file), on: cloud); await mac.settle() }
            #expect(macs.map(\.uploads) == [0, 1])
            #expect(cloud.posts.map(\.id) == ["s." + T.sendId], "the refusal was held, and claimed nothing")
            #expect(macs[0].held.count == 1 && macs[1].held.isEmpty)
            // Asked again: held again, for the same reason.
            macs[0].idle(true)
            await macs[0].run(Self.send(3, "c3", file: file), on: cloud)
            #expect(macs[0].held.count == 2 && macs[0].uploads == 0)
        }
    }

    @Test("the only Mac, and it can't see the printer: the refusal is said in the end, under its own id")
    func unseenAlone() async throws {
        try await Self.shops(["one"]) { macs, cloud, file in
            macs[0].unseen(ever: false)
            macs[0].saysHeld = true
            await macs[0].run(Self.send(1, "c1", file: file), on: cloud)
            #expect(cloud.posts.map(\.id) == ["r.c1.one"] && Self.told(cloud, "c1") == ["not-idle"])
        }
    }

    @Test("a Stop after a send this Mac refused without a claim is answered: nothing prints, or how the printer took it")
    func stopAfterAFreeRefusal() async throws {
        try await Self.shops(["one"]) { macs, cloud, file in
            let mac = macs[0]
            await mac.run(Self.send(1, "c1", file: "f" + String(repeating: "1", count: 31)), on: cloud)
            await mac.run(Self.stop(2), on: cloud)
            #expect(Self.told(cloud, "c2") == ["not-printing"] && mac.did.isEmpty)
            mac.printing("other.gcode")
            await mac.run(Self.stop(3, "c3"), on: cloud)
            #expect(Self.told(cloud, "c3") == ["IDLE"] && mac.stops == ["other.gcode"])
        }
    }

    /// The desktop's case (test/cloud-printer-relay.test.js): tapped long ago, tried on the
    /// shop's Wi-Fi, in the cloud for 2 s. From the tap it was said after 5 s, before the
    /// computer beside the printer had asked. 35 s: at 40 the start is too old and says so.
    @Test("a held refusal counts from when the cloud got the send, not from the tap")
    func heldFromTheCloud() async throws {
        try await Self.shops(["one"]) { macs, cloud, file in
            let mac = macs[0]
            mac.unseen(ever: false)
            for (tap, got, from) in [(35.0, 2.0 as Double?, 2.0), (10, nil, 10)] {
                var late = CloudPrinterCommands.Command(id: "h\(Int(tap))", machineId: "PM1", action: .send(
                    body: T.body(start: .bool(true), file: file),
                    at: Date().addingTimeInterval(-tap), computer: Shop.linkedComputerId()), role: "owner", account: "acct-1")
                late.said = Date().addingTimeInterval(-tap)
                late.received = got.map { Date().addingTimeInterval(-$0) }
                mac.held = []
                await mac.run(late, on: cloud)
                let wait = try #require(mac.held.first) / .seconds(1)
                #expect(wait <= 20 - from && wait > 16 - from, "\(tap): \(wait)")
            }
            #expect(cloud.posts.isEmpty)
        }
        // The server's stamp is read off the row; without one there is none.
        typealias C = CloudPrinterCommandsTests
        let read = CloudPrinterCommands.commands([try C.event("c1", ago: 40, receivedAgo: 2), try C.event("c2", ago: 10)],
                                                 dek: C.dek, now: C.now, handled: [])
        #expect(read.map { $0.heldFrom.map { C.now.timeIntervalSince($0).rounded() } } == [2, 10])
    }

    @Test("a Stop that failed at a Mac that has not heard the printer lately is held; a file list is left to the other")
    func notHeard() async throws {
        try await Self.shops(["one"]) { macs, cloud, _ in
            let mac = macs[0]
            mac.unseen()
            mac.shop.commandInstead = { _, _ in throw CocoaError(.fileReadUnknown) }
            // An old reading is asked for again before a Stop: this printer answers nothing here.
            mac.shop.printers.asking = { _, _, _, _ in throw CocoaError(.fileReadUnknown) }
            await mac.run(Self.stop(1), on: cloud)
            #expect(cloud.posts.isEmpty && mac.held.count == 1)
            mac.unseen()
            var files = CloudPrinterCommands.Command(id: "c4", machineId: "PM1", action: .files(jobId: nil), role: "owner", account: "acct-1")
            files.order = 4
            await mac.run(files, on: cloud)
            #expect(cloud.posts.isEmpty && mac.held.count == 1)
            // Who asked may not: said at once, whatever was heard.
            let viewer = CloudPrinterCommands.Command(id: "c5", machineId: "PM1", verb: .cancel, role: "viewer", account: "acct-1")
            await mac.run(viewer, on: cloud)
            #expect(Self.told(cloud, "c5") == ["role-scope"])
        }
    }

    // MARK: - A Stop while the start is under way (the desktop's cases, test/relayed-send-turn.test.js)

    /// A door that stays shut until the test opens it.
    @MainActor final class Gate {
        private let latch = PhoneLatch<Bool>()
        func open() { latch.open(true) }
        func pass() async { await latch.wait(atMost: .seconds(20)) }
    }
    static func stop(_ order: Int, _ id: String = "c2", ago: TimeInterval = 0) -> CloudPrinterCommands.Command {
        var c = CloudPrinterCommands.Command(id: id, machineId: "PM1", verb: .cancel, role: "owner", account: "acct-1")
        c.said = Date().addingTimeInterval(-ago)
        c.order = order
        return c
    }
    static func send(_ order: Int, _ id: String, start: Bool = true, file: String, sendId: String = T.sendId) -> CloudPrinterCommands.Command {
        var c = command(id, start: start, file: file, sendId: sendId)
        c.order = order
        return c
    }
    /// Starts a page's commands as the poll does: each without waiting for the one before.
    @MainActor static func page(_ mac: Mac, _ cloud: Cloud, _ commands: [CloudPrinterCommands.Command]) -> Task<Void, Never> {
        let all = commands.map { c in Task { @MainActor in await mac.run(c, on: cloud) } }
        return Task { @MainActor in for t in all { await t.value } }
    }
    /// Until `yes`, for five seconds at most.
    @MainActor static func until(_ what: Comment, _ yes: () -> Bool) async {
        for _ in 0..<1000 { if yes() { return }; try? await Task.sleep(for: .milliseconds(5)) }
        Issue.record(what)
    }
    /// What the phone was told, by command: how it ended, or why not.
    static func told(_ cloud: Cloud, _ id: String) -> [String] {
        cloud.kept.filter { $0.reply["id"] == .string(id) }
            .map { V.str($0.reply["why"]) ?? V.str($0.reply["reason"]) ?? V.str($0.reply["state"]) ?? "?" }
    }

    @Test("a Stop behind the send on one page: nothing starts, and the cancelled start takes the claim")
    func stopBehind() async throws {
        try await Self.shops(["one"]) { macs, cloud, file in
            let mac = macs[0]
            await Self.page(mac, cloud, [Self.send(1, "c1", file: file), Self.stop(2)]).value
            await mac.settle()
            #expect(mac.uploads == 0 && mac.did.isEmpty)
            #expect(Self.told(cloud, "c1") == ["stopped"] && Self.told(cloud, "c2") == ["IDLE"])
            #expect(cloud.kept.first { $0.reply["id"] == .string("c1") }?.id == "s." + T.sendId)
            // The same send again, over both roads: told the same, and never started.
            await mac.run(Self.send(3, "c3", file: file), on: cloud)
            let retry = await mac.shop.phonePrinterSend("PM1", body: T.body(start: .bool(true), file: file), who: T.me)
            #expect(T.json(retry.1)["reason"] == .string("stopped") && mac.uploads == 0)
        }
    }

    @Test("a Stop before the send on one page leaves that send alone, and is done with the printer first")
    func stopBefore() async throws {
        try await Self.shops(["one"]) { macs, cloud, file in
            let mac = macs[0], gate = Gate()
            mac.onCommand = { _ in await gate.pass() }
            let page = Self.page(mac, cloud, [Self.stop(1, "c0"), Self.send(2, "c1", file: file)])
            await Self.until("the Stop went") { mac.did == [.cancel] }
            try? await Task.sleep(for: .milliseconds(100))
            #expect(mac.uploads == 0, "the earlier Stop is still with the printer")
            gate.open()
            await page.value
            await mac.settle()
            #expect(mac.uploads == 1 && mac.did == [.cancel])
        }
    }

    @Test("a Stop while the claim hangs: it says nothing yet, and nothing is uploaded")
    func stopDuringClaim() async throws {
        try await Self.shops(["one"]) { macs, cloud, file in
            let mac = macs[0], gate = Gate()
            cloud.onClaim = { await gate.pass() }
            let first = Self.page(mac, cloud, [Self.send(1, "c1", file: file)])
            await Self.until("the claim is out") { !cloud.posts.isEmpty }
            let next = Self.page(mac, cloud, [Self.stop(2)])
            try? await Task.sleep(for: .milliseconds(50))
            #expect(cloud.posts.count == 1, "whose the send is, is not known yet")
            gate.open()
            await first.value; await next.value
            await mac.settle()
            #expect(mac.uploads == 0 && mac.did.isEmpty)
            #expect(Self.told(cloud, "c1") == ["sending", "stopped"] && Self.told(cloud, "c2") == ["IDLE"])
        }
    }

    @Test("a claim not answered in time: nothing is sent, and a claim taken later changes nothing")
    func claimGivenUp() async throws {
        #expect(CloudPrinterCommands.claimWait == .seconds(8))
        try await Self.shops(["one"]) { macs, cloud, file in
            let mac = macs[0], gate = Gate()
            cloud.onClaim = { await gate.pass() }
            await CloudPrinterCommands.run(Self.send(1, "c1", file: file), shop: mac.shop, now: Date(), dek: Self.dek, word: "one",
                                           claimWait: .milliseconds(50), post: { await cloud.post($0, $1) })
            #expect(Self.told(cloud, "c1") == ["not-claimed"])
            gate.open()
            try? await Task.sleep(for: .milliseconds(50))
            #expect(mac.uploads == 0)
        }
    }

    /// A start that is going out: its upload is held until `gate` opens, then `ends`.
    @MainActor static func goingOut(_ mac: Mac, _ cloud: Cloud, _ file: String, _ ends: @escaping () throws -> Void) async -> Gate {
        let gate = Gate()
        mac.onUpload = { await gate.pass(); try ends() }
        await mac.run(send(1, "c1", file: file), on: cloud)
        await until("the upload began") { mac.uploads == 1 }
        return gate
    }

    @Test("the start is going out: the Stop waits for the upload, then stops the print")
    func stopAfterUpload() async throws {
        try await Self.shops(["one"]) { macs, cloud, file in
            let mac = macs[0]
            mac.shop.phoneTurns.stopSay = .seconds(10)
            let gate = await Self.goingOut(mac, cloud, file) { mac.printing("a.gcode") }
            let stop = Self.page(mac, cloud, [Self.stop(2)])
            try? await Task.sleep(for: .milliseconds(50))
            #expect(mac.did.isEmpty, "an idle printer has nothing to stop yet")
            gate.open()
            await stop.value
            #expect(mac.stops == ["a.gcode"] && Self.told(cloud, "c2") == ["IDLE"])
            await mac.settle()
        }
    }

    @Test("the printer already prints it: stopped before the upload returns")
    func stopDuringUpload() async throws {
        try await Self.shops(["one"]) { macs, cloud, file in
            let mac = macs[0]
            mac.shop.phoneTurns.stopSay = .seconds(10)
            let gate = await Self.goingOut(mac, cloud, file) {}
            mac.printing("/gcodes/A.gcode")
            await mac.run(Self.stop(2), on: cloud)
            #expect(mac.stops == ["/gcodes/A.gcode"])
            gate.open()
            await mac.settle()
        }
    }

    @Test("the upload fails and the print starts after all: not known, then stopped; another file, a minute later or a newer start: dropped",
          arguments: ["ours", "other", "minute", "newer"])
    func uploadFails(_ then: String) async throws {
        try await Self.shops(["one"]) { macs, cloud, file in
            let mac = macs[0]
            let gate = await Self.goingOut(mac, cloud, file) { throw CocoaError(.fileReadUnknown) }
            await mac.run(Self.stop(2), on: cloud)
            #expect(Self.told(cloud, "c2") == ["stopping"])
            gate.open()
            await mac.settle()
            #expect(mac.did.isEmpty)
            switch then {
            case "other": mac.printing("other.gcode")
            case "minute": mac.clock += 61
            case "newer": mac.shop.phoneTurns.lastOut["PM1"] = 1_000
            default: break
            }
            try? await Task.sleep(for: .milliseconds(60))
            mac.printing("a.gcode")
            if then == "ours" {
                await Self.until("the print was stopped") { mac.stops == ["a.gcode"] }
            } else {
                try? await Task.sleep(for: .milliseconds(100))
                #expect(mac.did.isEmpty)
            }
        }
    }
    @Test("a Stop never touches a file sent without a start")
    func fileAlone() async throws {
        try await Self.shops(["one"]) { macs, cloud, file in
            let mac = macs[0]
            await Self.page(mac, cloud, [Self.send(1, "c1", start: false, file: file), Self.stop(2)]).value
            await mac.settle()
            #expect(mac.uploads == 1 && mac.did == [.cancel])
        }
    }

    @Test("a Stop over the Wi-Fi reaches a relayed start, and a relayed Stop one from the Wi-Fi")
    func bothRoads() async throws {
        try await Self.shops(["one"]) { macs, cloud, file in
            let mac = macs[0], gate = Gate()
            cloud.onClaim = { await gate.pass() }
            let first = Self.page(mac, cloud, [Self.send(1, "c1", file: file)])
            await Self.until("the claim is out") { !cloud.posts.isEmpty }
            async let stopped = mac.shop.phonePrinterCommand("PM1", .cancel)
            try? await Task.sleep(for: .milliseconds(30))
            gate.open()
            let said = await stopped.1
            #expect(T.json(said)["state"] == .string("IDLE"))
            await first.value
            // The other way round: both begin in this turn of the main actor.
            let other = "send-dddddddddddddddd"
            let sent = Task { @MainActor in
                await mac.shop.phonePrinterSend("PM1", body: T.body(start: .bool(true), file: file, sendId: other), who: T.me)
            }
            await Self.page(mac, cloud, [Self.stop(2)]).value
            let told = await sent.value.1
            #expect(T.json(told)["reason"] == .string("stopped"))
            await mac.settle()
            #expect(mac.uploads == 0 && mac.did.isEmpty)
        }
    }

    @Test("two Macs, the Stop reaches both while the claims are out: one says stopped, the other nothing")
    func stopAtBoth() async throws {
        try await Self.shops(["one", "two"]) { macs, cloud, file in
            let gate = Gate()
            cloud.onClaim = { await gate.pass() }
            let first = macs.map { Self.page($0, cloud, [Self.send(1, "c1", file: file)]) }
            await Self.until("both claims are out") { cloud.posts.count == 2 }
            let next = macs.map { Self.page($0, cloud, [Self.stop(2)]) }
            try? await Task.sleep(for: .milliseconds(50))
            gate.open()
            for t in first + next { await t.value }
            for mac in macs { await mac.settle() }
            #expect(macs.allSatisfy { $0.uploads == 0 && $0.did.isEmpty })
            #expect(Self.told(cloud, "c1") == ["sending", "stopped"] && Self.told(cloud, "c2") == ["IDLE"])
        }
    }

    @Test("two Macs: a Stop said after the other took the send is not answered from here")
    func stopAfterTheOther() async throws {
        try await Self.shops(["one", "two"]) { macs, cloud, file in
            for mac in macs { await mac.run(Self.send(1, "c1", file: file), on: cloud) }
            await macs[0].settle()
            macs[0].printing("a.gcode")
            await macs[1].run(Self.stop(2), on: cloud)
            #expect(Self.told(cloud, "c2").isEmpty)
            await macs[0].run(Self.stop(2), on: cloud)
            #expect(Self.told(cloud, "c2") == ["IDLE"] && macs[0].stops == ["a.gcode"])
        }
    }

    @Test("two starts for one printer on one page: the first said has it; Pause then Resume keep their order; a Stop calls a Resume off")
    func order() async throws {
        try await Self.shops(["one"]) { macs, cloud, file in
            let mac = macs[0]
            await Self.page(mac, cloud, [Self.send(1, "c1", file: file),
                                         Self.send(2, "c2", file: file, sendId: "send-ffffffffffffffff")]).value
            await mac.settle()
            #expect(mac.uploads == 1 && Self.told(cloud, "c1") == ["sending"] && Self.told(cloud, "c2") == ["not-idle"])
            let gate = Gate()
            mac.printing("a.gcode")
            mac.onCommand = { if $0 == .pause { await gate.pass() } }
            async let paused = mac.shop.phonePrinterCommand("PM1", .pause)
            await Self.until("the Pause went") { mac.did == [.pause] }
            async let resumed = mac.shop.phonePrinterCommand("PM1", .resume)
            try? await Task.sleep(for: .milliseconds(50))
            #expect(mac.did == [.pause])
            async let stopped = mac.shop.phonePrinterCommand("PM1", .cancel)
            await Self.until("the Stop went past both") { mac.did == [.pause, .cancel] }
            gate.open()
            let after = await resumed.1
            #expect(T.json(after)["why"] == .string("stopped"))
            #expect(await stopped.0 == 200)
            #expect(await paused.0 == 200)
            #expect(mac.did == [.pause, .cancel])
        }
    }
}
