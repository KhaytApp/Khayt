import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A SYNC ON ITS WAY, AND THE CLOUD IS LOCKED, OR THE BOOK OR ITS SHOP CHANGES (GitHub, Dec 25): it stops. It
/// used to go on with the key, the shop and the folder it began with: it merged, noted another shop as the
/// one last synced with (and the open shop's sync paused itself), and kept the decrypted cloud after a lock.
extension SendMergesFirstTests {
    /// Holds the cloud's answer until the test lets it through.
    @MainActor private final class Held {
        private var waiter: CheckedContinuation<Void, Never>?
        var waits: Bool { waiter != nil }
        func hold() async { await withCheckedContinuation { waiter = $0 } }
        func letThrough() { waiter?.resume(); waiter = nil }
    }

    enum Left: String, CaseIterable, Sendable { case locked, anotherShop, anotherBook }

    /// Another device's edit waits in the cloud; the answer that carries it is held while `left` happens.
    static func whileOnItsWay(_ left: Left, _ b: Bench) async throws -> (before: Book, after: Book) {
        let a = try await b.other(), cloud = b.cloud, held = Held(), url = StoreReader.Build.shipped.storeURL
        a.edit("INV-2026-0042", late, note("typed elsewhere"))
        try await a.send()
        cloud.log = []
        b.shop.cloudFetchForTests = { request in
            let answer = try await cloud.answer(request)
            await held.hold()
            return answer
        }
        let run = Task { await b.shop.autoSyncNow() }
        while !held.waits { await Task.yield() }
        switch left {
        case .locked:
            // What `forgetCloudKey` does, without the Keychain of whoever runs the tests.
            b.shop.cloudDek = nil
            b.shop.forgetCloud()
        case .anotherShop:
            try await StoreWriter.updateOffMain(.shipped) { root in
                guard case .object(var settings)? = root["settings"], case .object(var c)? = settings["cloud"] else { return }
                c["shopId"] = .string("shop_another")
                settings["cloud"] = .object(c)
                root["settings"] = .object(settings)
            }
            await b.shop.load(b.shop.source)
        case .anotherBook:
            await b.shop.load(.sample)
        }
        // Whatever was noted before, so that only a late note can be found.
        try? FileManager.default.removeItem(at: SyncBaseline.url(for: url))
        let before = await b.book
        held.letThrough()
        await run.value
        return (before, await b.book)
    }

    @Test("a sync on its way stops when the cloud is locked, or the shop or the book changes",
          arguments: Left.allCases)
    func leftBehind(_ left: Left) async throws {
        try await Self.bench { b in
            let book = try await Self.whileOnItsWay(left, b)
            #expect(book.before == book.after, "nothing is merged any more")
            #expect(SyncBaseline.lastShop(for: StoreReader.Build.shipped.storeURL) == nil, "and no shop noted as the last one")
            #expect(b.cloud.log == ["GET 200"], "and nothing sent")
            #expect(b.shop.cloudSeen == nil && b.shop.cloudMerged == nil, "what it read is not kept")
            #expect(b.shop.cloudProblem == nil)
            if left == .locked { #expect(b.shop.syncStatus == .locked) }
        }
    }

    @Test("unlocked again, the next sync takes in what was waiting")
    func unlockedAgain() async throws {
        try await Self.bench { b in
            _ = try await Self.whileOnItsWay(.locked, b)
            let cloud = b.cloud
            b.shop.cloudDek = Self.dek
            b.shop.cloudFetchForTests = { try await cloud.answer($0) }
            #expect(await b.sync() == nil)
            #expect(Self.job(await b.book)["notes"] == .string("typed elsewhere"))
        }
    }
}
