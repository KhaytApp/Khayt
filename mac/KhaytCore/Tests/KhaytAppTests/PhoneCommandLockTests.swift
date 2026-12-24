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
