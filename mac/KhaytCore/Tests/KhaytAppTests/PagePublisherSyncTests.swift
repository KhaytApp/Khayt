import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Who published a customer's page last, through real merges and sends (`PagePublisher`).
extension SendMergesFirstTests {
    private nonisolated static let jobId = "INV-2026-0042"
    private nonisolated static func by(_ id: String, _ at: String) -> JSONValue { .object(["id": .string(id), "at": .string(at)]) }
    private nonisolated static let older = "2026-12-24T09:00:00.000Z", newer = "2026-12-24T10:00:00.000Z"

    @Test("a newer copy without the publisher, or with an earlier one, doesn't take it out of this book")
    func publisherStaysThroughAMerge() async throws {
        for theirs in [nil, Self.by("pc-b", Self.older)] {
            try await Self.bench { b in
                try await b.edit { $0[PagePublisher.key] = Self.by("mac-a", Self.newer) }
                let a = try await b.other()
                a.edit(Self.jobId, Self.late) { $0["notes"] = .string("theirs"); $0[PagePublisher.key] = theirs }
                try await a.send()
                #expect(await b.sync() == nil)
                let mine = Self.job(await b.book)
                #expect(mine["notes"] == .string("theirs"))
                #expect(PagePublisher.mark(mine)?.id == "mac-a")
                #expect(b.kept.isEmpty, "a publish is nobody's lost edit")
                // The cloud's copy stays exactly what was sent.
                #expect(Self.job(try await b.cloud.book(b.engine))[PagePublisher.key] == theirs)
            }
        }
    }

    @Test("a later publish on another computer comes in with its edit")
    func laterPublisherComesIn() async throws {
        try await Self.bench { b in
            try await b.edit { $0[PagePublisher.key] = Self.by("mac-a", Self.older) }
            let a = try await b.other()
            a.edit(Self.jobId, Self.late) { $0["notes"] = .string("theirs"); $0[PagePublisher.key] = Self.by("pc-b", Self.newer) }
            try await a.send()
            #expect(await b.sync() == nil)
            #expect(PagePublisher.mark(Self.job(await b.book))?.id == "pc-b")
        }
    }

    @Test("the whole book goes up with the cloud's publisher on a job at the cloud's version, and ours stays here")
    func wholeBookAsServerHas() async throws {
        try await Self.bench { b in
            try await b.edit { $0[PagePublisher.key] = Self.by("mac-a", Self.newer) }
            // Something else in the book, so there is a send; the chain is closed, so it is the whole book.
            try await b.edit("INV-2026-0043") { $0["notes"] = .string("lamp") }
            b.cloud.state = .closed
            #expect(await b.sync() == nil)
            let there = try await b.cloud.book(b.engine)
            #expect(b.cloud.base.rev > 1)
            #expect(Self.job(there, "INV-2026-0043")["notes"] == .string("lamp"))
            #expect(Self.job(there)[PagePublisher.key] == nil, "an older Khayt would call it a replaced edit")
            #expect(PagePublisher.mark(Self.job(await b.book))?.id == "mac-a")
            // It goes along with the job's next change.
            try await b.edit("one")
            #expect(await b.sync() == nil)
            #expect(PagePublisher.mark(Self.job(try await b.cloud.book(b.engine)))?.id == "mac-a")
        }
    }

    @Test("a phone's change that comes by the cloud: its page is looked at as soon as it is here")
    func owedPageAfterMerge() async throws {
        try await Self.bench { b in
            let phone = try await b.other()
            // Another computer's page, so nothing is sent from here yet: its wait starts.
            phone.edit(Self.jobId, Self.late) {
                Self.pay(&$0)
                $0["cloudPublished"] = .bool(true); $0["trackingToken"] = .string("tok-1")
                $0["portalRepublishOwed"] = .bool(true); $0[PagePublisher.key] = Self.by("pc-b", Self.older)
            }
            try await phone.send()
            #expect(b.shop.pageWaits.isEmpty)
            #expect(await b.sync() == nil)
            await b.shop.mergedPages?.value
            #expect(b.shop.pageWaits[Shop.owedPageKey(Self.jobId)] != nil)
            #expect(await b.shop.pullBeforeTakingOver(), "the cloud answered a moment ago")
            b.shop.stopWatchingPortal()
        }
    }

    @Test("a restore, and an edit put back, keep the later publisher; the mark alone is no change")
    func publisherThroughARestore() throws {
        func job(_ rev: Double, _ note: String, _ mark: JSONValue) -> [String: JSONValue] {
            ["id": .string("J"), "rev": .number(rev), "notes": .string(note), PagePublisher.key: mark]
        }
        func book(_ j: [String: JSONValue]) -> [String: JSONValue] { ["printLog": .array([.object(j)])] }
        let was = job(3, "restored", Self.by("mac-a", Self.older)), now = job(5, "today", Self.by("pc-b", Self.newer))
        let out = Self.rows(RestoreGuard.prevail(book(was), over: book(now), restored: ["printLog:J"]))
        #expect(out.first?["notes"] == .string("restored") && out.first?["rev"] == .number(6))
        #expect(out.first?[PagePublisher.key] == now[PagePublisher.key])

        var root = book(now)
        SyncLosses.putBack(SyncLoss(kind: .replaced, collection: "printLog", recordId: "J", record: .object(was), replacedBy: .object(now)), into: &root)
        #expect(Self.rows(root).first?["notes"] == .string("restored"))
        #expect(Self.rows(root).first?[PagePublisher.key] == now[PagePublisher.key])

        var published = now; published[PagePublisher.key] = Self.by("mac-a", Self.late)
        #expect(ReplacedByOurs.same(now, published, collection: "printLog"))
        #expect(RestoreGuard.changedKeys(restored: book(now), replaced: book(published)).isEmpty)
    }

    @Test("without the cloud's answer a page is taken over only after 15 minutes")
    func takeOverNeedsAnAnswer() {
        let minute = 60_000.0
        #expect(Shop.mayTakeOver(answered: true, seenAt: 0, nowMs: 6 * minute))
        #expect(!Shop.mayTakeOver(answered: false, seenAt: 0, nowMs: 14 * minute))
        #expect(Shop.mayTakeOver(answered: false, seenAt: 0, nowMs: 15 * minute))
        #expect(!Shop.mayTakeOver(answered: false, seenAt: nil, nowMs: 15 * minute))
    }
}
