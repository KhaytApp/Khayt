import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A move's CUSTOMER messages are AT LEAST ONCE (Turki, Nov 30: a duplicate is
/// better than a missed message): recorded in the move's own write
/// (`settings.lanOwed`, the shared outbox, `lib/lan-owed.js`), sent after it by
/// `drainOwedMessages`, marked done only once sent, and drained again at launch.
/// In `LibraryEditPerfTests`, which is `@Suite(.serialized)`: a store-backed
/// shop sets the support folder.
extension LibraryEditPerfTests {

    /// A book whose move to Completed owes a Telegram message, moved — the
    /// write as the move makes it, before anything is sent.
    @MainActor static func movedBook() async throws -> [String: JSONValue] {
        var root = TelegramTests.book(TelegramTests.configured)
        _ = try await TelegramTests.move(&root, .completed)
        return root
    }

    @MainActor static func owed(_ settings: [String: JSONValue]) -> [[String: JSONValue]] {
        guard case .array(let list)? = settings["lanOwed"] else { return [] }
        return list.compactMap { entry -> [[String: JSONValue]]? in
            guard case .object(let e) = entry, case .array(let effects)? = e["effects"] else { return nil }
            return effects.compactMap { if case .object(let o) = $0 { return o }; return nil }
        }.flatMap { $0 }
    }

    @MainActor static func settingsOnDisk(_ url: URL) throws -> [String: JSONValue] {
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        if case .object(let s)? = root["settings"] { return s }
        return [:]
    }

    @Test("a move records the customer's message in its own write, with the shared stable id")
    @MainActor func recordedInTheWrite() async throws {
        let root = try await Self.movedBook()
        guard case .object(let settings)? = root["settings"] else { Issue.record("no settings"); return }
        let effects = Self.owed(settings)
        let telegram = try #require(effects.first { MoveJobTests.string($0["type"]) == "telegram" })
        let job = try #require(MoveJobTests.row(root, "printLog", "J1"))
        let expected = try await KhaytEngine().owedEffectId(order: .object(job), type: "telegram", event: nil)
        #expect(MoveJobTests.string(telegram["id"]) == expected)
        #expect(MoveJobTests.string(telegram["newStatus"]) == "completed")
        // Only the kind and the status: no token, no message text, in a list a phone is handed.
        #expect(telegram["botToken"] == nil && telegram["message"] == nil)
    }

    @Test("a crash between the write and the send: the next launch's drain sends it once and marks it done")
    @MainActor func crashBetweenThenLaunch() async throws {
        let root = try await Self.movedBook()
        try await withPerfBook(root) { shop, url in
            // The app went away after the write: the book holds the owed message.
            let before = try Self.settingsOnDisk(url)
            #expect(!Self.owed(before).isEmpty)
            var sent: [String] = []
            await shop.drainOwedMessages { one in
                if case .telegram(let m) = one { sent.append(m.chatId) }
                return true
            }
            #expect(sent == ["-100123456"], Comment(rawValue: "\(sent)"))
            let after = try Self.settingsOnDisk(url)
            #expect(Self.owed(after).isEmpty, "sent, and still owed")
            await shop.settleLibraryWrites()
        }
    }

    @Test("two drains at once send it once; one after it is done sends nothing")
    @MainActor func doubleDrain() async throws {
        let root = try await Self.movedBook()
        try await withPerfBook(root) { shop, url in
            var sends = 0
            let send: @MainActor (Shop.OwedSend) async -> Bool = { _ in
                sends += 1
                try? await Task.sleep(for: .milliseconds(50))
                return true
            }
            // Two drains at once, as a move's and a pass's can be.
            let first = Task { await shop.drainOwedMessages(send: send) }
            let second = Task { await shop.drainOwedMessages(send: send) }
            await first.value
            await second.value
            #expect(sends == 1, "a message was sent twice by two drains")
            await shop.load(shop.source)
            await shop.drainOwedMessages(send: send)
            #expect(sends == 1, "a message marked done was sent again")
            let after = try Self.settingsOnDisk(url)
            #expect(Self.owed(after).isEmpty)
            await shop.settleLibraryWrites()
        }
    }

    @Test("a send that fails stays owed and is counted; after the limit it is given up")
    @MainActor func failureStaysOwed() async throws {
        let root = try await Self.movedBook()
        try await withPerfBook(root) { shop, url in
            for round in 1...Shop.owedGiveUpAfter {
                await shop.drainOwedMessages { _ in false }
                await shop.load(shop.source)
                let left = Self.owed(try Self.settingsOnDisk(url)).filter { MoveJobTests.string($0["type"]) == "telegram" }
                if round < Shop.owedGiveUpAfter {
                    #expect(left.count == 1 && MoveJobTests.number(left.first?["macTries"]) == Double(round),
                            Comment(rawValue: "round \(round): \(left)"))
                } else {
                    #expect(left.isEmpty, "never given up")
                }
            }
            await shop.settleLibraryWrites()
        }
    }
}
