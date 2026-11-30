import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A LAN write answers the phone once the write has committed; what it owes
/// the outside world (WhatsApp, Telegram, email, the portal, webhooks) is sent
/// after (`Shop.sendLanOutward`). Each of those may take 10 s to give up and
/// the phone gives up at 15, so a slow mail server made a written move read
/// as a failure on the phone (Nov 30).
@MainActor
struct LanOutwardTests {

    @Test("the reply does not wait for the messages, which still go out, in order")
    func afterTheReply() async throws {
        let shop = Shop()
        var said: [String] = []
        var release: CheckedContinuation<Void, Never>?
        // A first write whose message is slow — held until released.
        shop.sendLanOutward { _ in
            await withCheckedContinuation { release = $0 }
            said.append("first")
        }
        shop.sendLanOutward { _ in said.append("second") }
        // Back at once, with nothing sent yet: the reply is not held.
        #expect(said.isEmpty)
        for _ in 0..<20 { await Task.yield() }
        #expect(said.isEmpty, "the second write's message overtook the first's")
        release?.resume()
        await shop.settleLanOutward()
        #expect(said == ["first", "second"])
    }

    @Test("no LAN write path waits for its messages before answering")
    func noPathAwaitsThem() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        for file in ["LanServer+Rest.swift", "LanServer.swift"] {
            let text = try String(contentsOf: dir.appending(path: file), encoding: .utf8)
            for line in text.split(separator: "\n") {
                let t = line.trimmingCharacters(in: .whitespaces)
                guard !t.hasPrefix("//"), !t.hasPrefix("///") else { continue }
                #expect(!t.hasPrefix("await deliverMove("), Comment(rawValue: "\(file): \(t)"))
                #expect(!t.contains("{ await afterLanApproval("), Comment(rawValue: "\(file): \(t)"))
            }
        }
    }
}
