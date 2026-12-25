import Foundation
import Observation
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

    enum Left: String, CaseIterable, Sendable { case locked, lockedAndUnlocked, anotherShop, anotherBook }

    /// What `forgetCloudKey` does, without the Keychain of whoever runs the tests.
    static func lock(_ shop: Shop) {
        shop.cloudDek = nil
        shop.forgetCloud()
    }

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
            lock(b.shop)
        case .lockedAndUnlocked:
            lock(b.shop)
            b.shop.cloudDek = dek
            // Asks for a sync of its own, which waits for the old one to end.
            await b.shop.autoSyncNow()
            #expect(cloud.log == ["GET 200"], "never two at once")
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
            if left == .lockedAndUnlocked {
                #expect(b.shop.syncStatus == .idle, "not \"synced\"")
                #expect(b.shop.syncTask != nil, "a new sync is on its way")
            }
            b.shop.syncTask?.cancel()
        }
    }

    @Test("unlocked again, the next sync takes in what was waiting", arguments: [Left.locked, .lockedAndUnlocked])
    func unlockedAgain(_ left: Left) async throws {
        try await Self.bench { b in
            _ = try await Self.whileOnItsWay(left, b)
            b.shop.syncTask?.cancel()
            let cloud = b.cloud
            b.shop.cloudDek = Self.dek
            b.shop.cloudFetchForTests = { try await cloud.answer($0) }
            #expect(await b.sync() == nil)
            #expect(Self.job(await b.book)["notes"] == .string("typed elsewhere"))
        }
    }

    @Test("locked after the claim went up and before the number was written: one number, the next sync's")
    func claimedThenLocked() async throws {
        typealias N = NumberClaimOnSyncTests
        try await N.bench(N.accepted()) { b in
            let cloud = b.cloud, held = Held()
            try await N.claim(b)
            cloud.log = []
            b.shop.cloudFetchForTests = { request in
                let answer = try await cloud.answer(request)
                if request.httpMethod != "GET" { await held.hold() }
                return answer
            }
            let run = Task { await b.shop.autoSyncNow() }
            while !held.waits { await Task.yield() }
            Self.lock(b.shop)
            held.letThrough()
            await run.value
            #expect(cloud.log.last == "POSTd 200", "the claim is in the cloud: \(cloud.log)")
            #expect(!InvoiceNumberOwed.hasNumber(Self.job(await b.book, N.id)), "no number after the lock")

            b.shop.cloudDek = Self.dek
            b.shop.cloudFetchForTests = { try await cloud.answer($0) }
            #expect(await b.sync() == nil)
            #expect(await b.sync() == nil)
            let mine = Self.job(await b.book, N.id), there = Self.job(try await cloud.book(b.engine), N.id)
            let number = try #require(N.text(mine["invoiceNumber"]), "not lost")
            #expect(there["invoiceNumber"] == .string(number), "the same one in the cloud")
            #expect(mine["voidedNumbers"] == nil && there["voidedNumbers"] == nil, "and no second one")
            #expect(mine["pendingNumber"] != .bool(true))
            #expect(b.kept.isEmpty)
            let a = try await b.other()
            #expect(Self.job(a.book, N.id)["invoiceNumber"] == .string(number))
        }
    }

    @Test("locked just after the merge was written: the book is whole, and nothing is noted beyond it")
    func lockedAfterTheMerge() async throws {
        try await Self.bench { b in
            let a = try await b.other(), shop = b.shop, url = StoreReader.Build.shipped.storeURL
            a.edit("INV-2026-0042", Self.early, Self.pay)
            try await a.send()
            let before = Self.rows(await b.book).count
            b.cloud.log = []
            // Set the moment the merge is on disk (`takeInCloud`); this runs at the sync's next wait.
            let seen = AtLock()
            withObservationTracking { _ = shop.cloudPulled } onChange: {
                Task { @MainActor in
                    Self.lock(shop)
                    seen.book = await Shop.readBookOffMain(url)
                }
            }
            await shop.autoSyncNow()
            while seen.book == nil { await Task.yield() }
            let atLock = try #require(seen.book)
            #expect(Self.job(atLock)["paidAmount"] == Self.paid, "the lock came after the write")

            let book = await b.book
            #expect(Self.job(book)["paidAmount"] == Self.paid && Self.rows(book).count == before)
            #expect(b.cloud.log == ["GET 200"], "nothing sent")
            #expect(shop.syncStatus == .locked)
            #expect(shop.cloudSeen == nil && shop.cloudMerged == nil)
            let records = BookRecords.index(book)
            let noted = SyncBaseline.load(for: url, shopId: try #require(shop.cloudShopId))
            #expect(!noted.revs.isEmpty)
            for (key, rev) in noted.revs { #expect(rev <= BookRecords.rev(records[key]), "\(key) is noted ahead of the book") }

            shop.cloudDek = Self.dek
            #expect(await b.sync() == nil)
            #expect(Self.job(await b.book)["paidAmount"] == Self.paid)
            #expect(b.kept.isEmpty, "the payment is neither lost nor said twice")
        }
    }

    @Test("a model on its way to the vault: nothing more is asked after a lock, unlocked again or not")
    func vaultStops() async throws {
        let shop = Shop()
        shop.cloudDek = Self.dek
        let turn = shop.cloudTurn
        let asked = Counted()
        let client = VaultClient(connection: .init(url: "https://cloud.example.com", shopId: "s1", storedToken: ""), token: "t",
                                 fetch: { _ in await asked.one(); throw URLError(.badServerResponse) },
                                 gate: { try await shop.stillUnlocked(turn) })
        _ = try? await client.usage()
        #expect(asked.n == 1)
        // Through another transport too, as the library's backup sends it.
        let bounded = client.with(fetch: { _ in await asked.one(); throw URLError(.badServerResponse) })
        shop.cloudDek = nil
        await #expect(throws: Shop.LeftTheShop.self) { try await bounded.usage() }
        shop.cloudDek = Self.dek
        await #expect(throws: Shop.LeftTheShop.self) { try await bounded.usage() }
        #expect(asked.n == 1)
        #expect(MenuCoverageTests.source("Shop+Vault.swift").contains("gate: { try await self.stillUnlocked(turn) })"))
    }

    @MainActor private final class AtLock { var book: Book? }

    @MainActor private final class Counted {
        var n = 0
        func one() { n += 1 }
    }
}

extension LibraryEditPerfTests {
    @Test("a phone's command that arrives while Khayt Cloud is being locked is not run, nor used up")
    @MainActor func commandAfterALock() async throws {
        try await Self.withCommandWaiting { shop, commands, cloud in
            cloud.onAsk = { shop.cloudDek = nil }
            await commands.pollIfDue(shop: shop)
            for _ in 0..<50 { await Task.yield() }
            #expect(cloud.asked == 1 && cloud.answered == 0)
            #expect(commands.handled.isEmpty)
        }
    }
}
