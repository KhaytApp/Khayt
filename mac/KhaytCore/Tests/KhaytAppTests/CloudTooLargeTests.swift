import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A 413 ON THE WHOLE BOOK STOPS THE SYNC (Dec 25 2026).
///
/// It went on the backoff: a backup, a merge and the whole book on the wire every five minutes for good,
/// for the same answer, while the line said "trying again".
@MainActor extension SendMergesFirstTests {

    private static func puts(_ b: Bench) -> Int { b.cloud.log.filter { $0.hasPrefix("PUT") }.count }

    @Test("too large: said with its size, not on a backoff, and the change stays in the book")
    func tooLargeStops() async throws {
        try await Self.bench { b in
            b.cloud.state = .full
            b.cloud.bookTooLarge = #"{"error":"Store exceeds your plan’s size limit","reason":"plan-size"}"#
            try await b.edit("one")
            await b.shop.autoSyncNow()
            b.shop.syncTask?.cancel()

            #expect(Self.puts(b) == 1)
            #expect(b.shop.syncStatus == .tooLarge)
            #expect(b.shop.syncFailures == 0, "no backoff")
            #expect(b.shop.syncLine.tone == .attention)
            let held = try #require(b.shop.cloudTooLarge)
            #expect(held.size.reason == .plan)
            #expect(held.size.bytes > 1000)
            let said = try #require(b.shop.cloudTooLargeText)
            #expect(said.contains(Format.fileSize(Int64(held.size.bytes))), "\(said)")
            #expect(Self.job(await b.book)["notes"] == .string("one"), "nothing here is given up")

            // A reload keeps it said, and another edit waits its turn.
            b.shop.refreshSyncStatus()
            #expect(b.shop.syncStatus == .tooLarge)
            try await b.edit("two")
            await b.shop.autoSyncNow()
            #expect(Self.puts(b) == 1, "not twice within a quarter of an hour")
            #expect(b.shop.syncStatus == .tooLarge)
            b.shop.syncTask?.cancel()
        }
    }

    @Test("after the wait: the same changes are not sent again, a new edit is, and a book that fits clears it")
    func tooLargeAfterTheWait() async throws {
        try await Self.bench { b in
            b.cloud.state = .full
            b.cloud.bookTooLarge = "{}"
            try await b.edit("one")
            await b.shop.autoSyncNow()
            #expect(Self.puts(b) == 1)

            b.shop.cloudTooLarge?.at = .now - .seconds(AutoSync.wholeBookFloor + 1)
            await b.shop.autoSyncNow()
            #expect(Self.puts(b) == 1, "nothing changed, so the answer would be the same")
            #expect(b.shop.syncStatus == .tooLarge)

            try await b.edit("two")
            await b.shop.autoSyncNow()
            #expect(Self.puts(b) == 2)
            #expect(b.shop.cloudTooLarge.map { $0.wait() > .zero } == true, "and the wait starts again")

            b.cloud.bookTooLarge = nil
            b.shop.cloudTooLarge?.at = nil
            try await b.edit("three")
            await b.shop.autoSyncNow()
            #expect(b.shop.cloudTooLarge == nil)
            #expect(Self.job(try await b.cloud.book(b.engine))["notes"] == .string("three"))
            guard case .synced = b.shop.syncStatus else { Issue.record("still \(b.shop.syncStatus)"); return }
            b.shop.syncTask?.cancel()
        }
    }

    @Test("while it is too large, what another computer sends still comes in")
    func tooLargeStillReceives() async throws {
        try await Self.bench { b in
            b.cloud.state = .full
            b.cloud.bookTooLarge = "{}"
            try await b.edit("one")
            await b.shop.autoSyncNow()
            let a = try await b.other()
            a.edit("INV-2026-0043", Self.late, Self.note("theirs"))
            try await a.send()
            await b.shop.autoSyncNow(look: true)
            #expect(Self.job(await b.book, "INV-2026-0043")["notes"] == .string("theirs"))
            #expect(Self.puts(b) == 1)
            #expect(b.shop.syncStatus == .tooLarge)
            b.shop.syncTask?.cancel()
        }
    }

    @Test("sending by hand goes at once")
    func tooLargeByHand() async throws {
        try await Self.bench { b in
            b.shop.pretendsControl = true
            b.cloud.state = .full
            b.cloud.bookTooLarge = "{}"
            try await b.edit("one")
            await b.shop.autoSyncNow()
            await b.shop.sendToCloud()
            #expect(Self.puts(b) == 2)
            #expect(b.shop.cloudProblem == b.shop.cloudTooLargeText)
            b.cloud.bookTooLarge = nil
            await b.shop.sendToCloud()
            #expect(b.shop.cloudTooLarge == nil)
            b.shop.syncTask?.cancel()
        }
    }

    @Test("changes too large for one request: the whole book is tried once, and may fit")
    func changesTooLargeSendsTheBook() async throws {
        try await Self.bench { b in
            b.cloud.changesTooLarge = true
            try await b.edit("one")
            #expect(await b.sync() == nil)
            #expect(Self.puts(b) == 1)
            #expect(Self.job(try await b.cloud.book(b.engine))["notes"] == .string("one"))
            #expect(b.shop.cloudTooLarge == nil)
        }
    }

    @Test("a changed plan is a reason to try again; the same plan read again is not")
    func tooLargePlan() async {
        let shop = await CloudSignInAgainTests.shop()
        shop.cloudTooLarge = .init(size: .init(reason: .plan, bytes: 7_000_000), at: .now, refused: "x")
        shop.noteCloudPlan("free")
        shop.noteCloudPlan("free")
        #expect(shop.cloudTooLarge?.refused == "x")
        shop.noteCloudPlan("shop")
        #expect(shop.cloudTooLarge?.refused == "")
        #expect(shop.cloudTooLarge?.wait() == .zero)
        shop.cloudTooLarge = .init(size: .init(reason: .plan, bytes: 7_000_000), at: .now, refused: "x")
        shop.noteCloudPlan("shop", chosen: true)
        #expect(shop.cloudTooLarge?.wait() == .zero, "chosen here, before Settings had read the old one")
        shop.syncTask?.cancel()
    }

    @Test("another computer changed the cloud: the same changes get one try, after the wait")
    func tooLargeCloudMoved() async throws {
        try await Self.bench { b in
            b.cloud.state = .full
            b.cloud.bookTooLarge = "{}"
            try await b.edit("one")
            await b.shop.autoSyncNow()
            #expect(Self.puts(b) == 1)
            let a = try await b.other()
            a.edit("INV-2026-0043", Self.late, Self.note("theirs"))
            try await a.send()
            await b.shop.autoSyncNow(look: true)
            #expect(Self.puts(b) == 1, "the wait holds")
            // The look above already took the other computer's change in: nothing new to read, and still a try.
            b.shop.cloudTooLarge?.at = .now - .seconds(AutoSync.wholeBookFloor + 1)
            b.cloud.bookTooLarge = nil
            await b.shop.autoSyncNow(look: true)
            #expect(Self.puts(b) == 2)
            #expect(b.shop.cloudTooLarge == nil)
            let there = try await b.cloud.book(b.engine)
            #expect(Self.job(there)["notes"] == .string("one"))
            #expect(Self.job(there, "INV-2026-0043")["notes"] == .string("theirs"))
            b.shop.syncTask?.cancel()
        }
    }

    @Test("the wait: a quarter of an hour; then the same changes go again for a new revision, or once a day")
    func tooLargeWait() {
        let now = ContinuousClock.now
        func hold(_ ago: TimeInterval?, rev: Int? = 7) -> AutoSync.TooLargeHold {
            .init(size: .init(reason: .unsaid, bytes: 1), at: ago.map { now - .seconds($0) }, refused: "x", cloudRev: rev)
        }
        let floor = AutoSync.wholeBookFloor
        #expect(hold(0).wait(now: now) == .seconds(floor))
        #expect(hold(floor).delay(now: now) == AutoSync.debounce)
        #expect(!hold(0).mayTryAgain(rev: 8, now: now), "never inside the wait")
        #expect(hold(floor).mayTryAgain(rev: 8, now: now))
        #expect(!hold(floor).mayTryAgain(rev: 7, now: now))
        #expect(!hold(floor, rev: nil).mayTryAgain(rev: 7, now: now))
        #expect(hold(86_400).mayTryAgain(rev: 7, now: now))
        var request = hold(floor)
        request.size = .init(reason: .body, bytes: 1)
        #expect(!request.mayTryAgain(rev: 8, now: now), "another computer's book makes no room in one request")
        request.at = now - .seconds(86_400)
        #expect(request.mayTryAgain(rev: 8, now: now))
        #expect(hold(nil).mayTryAgain(rev: 7, now: now), "after a plan change")
    }
}
