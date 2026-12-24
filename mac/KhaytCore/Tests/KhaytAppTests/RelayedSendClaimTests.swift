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
        init(_ shop: Shop, _ word: String) {
            self.shop = shop
            self.word = word
            shop.phoneSends = PhoneSendLog(memoryOnly: true)
            shop.reachesOutOnLoad = false
            shop.phoneSendClock = { [weak self] in self?.clock ?? Date() }
            shop.uploadInstead = { [weak self] _, start, _ in
                self?.uploads += 1
                if self?.uploadFails == true { throw CocoaError(.fileReadUnknown) }
                return PrinterSend.Sent(remoteName: "khayt.gcode", started: start)
            }
            idle(true)
        }
        /// The printer as last heard: idle, or printing.
        func idle(_ yes: Bool) {
            let row = #"{"state":"\#(yes ? "IDLE" : "PRINTING")","progress":0,"filename":"","type":"moonraker"}"#
            guard let status = try? JSONDecoder().decode(KhaytEngine.PrinterStatus.self, from: Data(row.utf8)) else {
                Issue.record("no status"); return
            }
            shop.printers.setReadingForTesting("PM1", .init(status: status, problem: nil, at: Date()))
        }
        func run(_ command: CloudPrinterCommands.Command, on cloud: Cloud) async {
            await CloudPrinterCommands.run(command, shop: shop, now: Date(), dek: RelayedSendClaimTests.dek, word: word,
                                           post: { await cloud.post($0, $1) })
        }
        /// Every upload that was begun is over.
        func settle() async {
            for _ in 0..<500 {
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
        #expect(turns.count == 12)
        for v in turns {
            let note = V.note(v)
            try await Self.shops(["one"]) { macs, cloud, file in
                let mac = macs[0]
                if v["bedBefore"] != nil { mac.idle(false) }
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
        #expect(src.contains("await Self.run(command, shop: shop, now: at, dek: dek)"))
        #expect(!src.contains("ShopEventPublisher.send("), "an answer without its id can hide another computer's")
    }
}
