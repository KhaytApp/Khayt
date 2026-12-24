import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Two copies of Khayt can be open on one book. Only the one that owns it asks the cloud for a
/// phone's printer commands and answers them. No printer is reached: the shop lets an operator
/// see printers only, so the answer is a refusal, and every request goes through the `fetch` seam.
extension LibraryEditPerfTests {

    /// The fake cloud: one command waiting, and what was posted back.
    @MainActor final class CommandCloud {
        let page: Data
        var asked = 0, answered = 0
        var onAsk: () throws -> Void = {}
        init(_ page: Data) { self.page = page }
        func fetch(_ r: URLRequest) throws -> (Data, URLResponse) {
            var body = Data(#"{"ok":true}"#.utf8)
            if r.httpMethod == "GET" { asked += 1; body = page; try onAsk() } else { answered += 1 }
            return (body, HTTPURLResponse(url: r.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
    }

    /// The lock as another copy of Khayt, running on this Mac, writes it.
    static func otherCopyTakesTheBook() throws {
        let now = Date().timeIntervalSince1970 * 1000
        let theirs = StoreLock.Record(app: "Khayt", pid: Int(getppid()), host: StoreLock.currentHost(),
                                      takenAt: now, heartbeat: now)
        try JSONEncoder().encode(theirs).write(to: StoreLock.lockURL(for: .shipped), options: .atomic)
    }

    static func weTakeItBack() throws {
        try FileManager.default.removeItem(at: StoreLock.lockURL(for: .shipped))
        _ = try #require(StoreLock.take(for: .shipped))
    }

    @MainActor static func withCommandWaiting(_ body: (Shop, CloudPrinterCommands, CommandCloud) async throws -> Void) async throws {
        var root = PerfBook.synthesize(models: 2)
        guard case .object(var settings)? = root["settings"] else { Issue.record("no settings"); return }
        settings["cloud"] = .object(LiveActivityPushTests.connected)
        settings["roleLimits"] = .object(["operator": .object(["printers": .object(["control": .bool(false)])])])
        root["settings"] = .object(settings)
        let dek = Data(repeating: 7, count: 32)
        let at = ShopEventPublisher.stamp(Date())
        let sealed = try SyncCrypto.seal(["id": .string("c1"), "machineId": .string("M1"), "verb": .string("pause"),
                                          "at": .string(at)], dek: dek)
        let blob = String(decoding: try JSONEncoder().encode(sealed), as: UTF8.self)
        let page = #"{"now":"\#(at)","events":[{"id":1,"kind":"cmd-printer","at":"\#(at)","ciphertext":\#(blob),"by":{"role":"operator","account":"a1"}}]}"#
        let suite = "khayt.test.cmdlock.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        try await withPerfBook(root) { shop, _ in
            shop.cloudDek = dek
            try #require(!shop.relayedRoleAllows("operator", verb: "control"), "the fixture must refuse, never reach a printer")
            let cloud = CommandCloud(Data(page.utf8))
            let commands = CloudPrinterCommands(defaults: defaults)
            commands.fetch = { r in try await cloud.fetch(r) }
            try await body(shop, commands, cloud)
        }
    }

    @MainActor static func settle(_ done: () -> Bool) async {
        for _ in 0..<500 where !done() { try? await Task.sleep(for: .milliseconds(10)) }
    }

    @Test("a copy of Khayt that does not own the book neither asks for phone commands nor answers them")
    @MainActor func commandsNeedTheLock() async throws {
        try await Self.withCommandWaiting { shop, commands, cloud in
            try Self.otherCopyTakesTheBook()
            await commands.pollIfDue(shop: shop)
            #expect(cloud.asked == 0)
            #expect(commands.handled.isEmpty)
            // The book is ours again: the same command is asked for and answered, once. The poll
            // that was refused did not use up the 15 seconds.
            try Self.weTakeItBack()
            await commands.pollIfDue(shop: shop)
            await Self.settle { cloud.answered > 0 }
            #expect(cloud.asked == 1)
            #expect(cloud.answered == 1)
        }
    }

    @Test("over the Wi-Fi too: a copy that does not own the book sends nothing, and remembers nothing")
    @MainActor func directSendNeedsTheLock() async throws {
        try await Self.withCommandWaiting { shop, _, _ in
            // No such printer: with the book, the answer is about the printer; no printer is reached either way.
            let body: JSONValue = .object(["sendId": .string("0123456789abcdef0123456789abcdef"), "jobId": .string("J1"),
                                           "file": .string("F1"), "start": .bool(false)])
            guard case .ok(let read) = PhonePrinterSend.readBody(body) else { Issue.record("the fixture's body is not read"); return }
            try Self.otherCopyTakesTheBook()
            let refused = await shop.phonePrinterSend("nowhere", body: body, who: "device:d1")
            #expect(refused.0 == 503 && refused.1.contains("busy"))
            #expect(refused.1.contains(#""why":"other-copy""#), "the phone can say what it is waiting for")
            #expect(shop.phoneSends.entry(read.sendId, now: Date()) == nil)
            try Self.weTakeItBack()
            let owned = await shop.phonePrinterSend("nowhere", body: body, who: "device:d1")
            #expect(owned.0 != 503)
        }
    }

    /// No test may reach a printer, so where the book is asked about again is read from the source.
    @Test("asked again before the upload is handed over, and once more right before the start")
    func directSendAsksAgain() throws {
        let src = MenuCoverageTests.source("Shop+PhonePrinterSend.swift")
        func at(_ text: String, after: String.Index) throws -> String.Index {
            try #require(src.range(of: text, range: after..<src.endIndex), Comment(rawValue: text)).lowerBound
        }
        let door = try at("if otherCopy() { return Self.refuse(503", after: src.startIndex)
        let claim = try at("await turn(sending)", after: door)
        let second = try at("if otherCopy() { return await refuse(503", after: claim)
        let handed = try at("handedOver = true", after: second)
        let gate = try at("gate = {", after: handed)
        let third = try at("if otherCopy() { return Self.otherCopyWhy }", after: gate)
        let start = try at("start.out = true", after: third)
        #expect(!src[second..<handed].contains("await turn("))
        #expect(!src[third..<start].contains("await "))
    }

    @Test("a book taken over between the poll and the command: this copy leaves it to the new owner")
    @MainActor func handOverMidPoll() async throws {
        try await Self.withCommandWaiting { shop, commands, cloud in
            cloud.onAsk = { try Self.otherCopyTakesTheBook() }
            await commands.pollIfDue(shop: shop)
            await Self.settle { commands.handled.isEmpty }
            #expect(cloud.asked == 1)
            #expect(cloud.answered == 0)
            #expect(commands.handled.isEmpty, "a command nobody ran must not be remembered as run")
        }
    }
}
