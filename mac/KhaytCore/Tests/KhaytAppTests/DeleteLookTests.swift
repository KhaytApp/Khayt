import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Before a published job is deleted, its page is looked at for an answer
/// this Mac has not seen (desktop: `answersBeforeDelete`).
///
/// The cases are the desktop's (test/deleted-job-page-down.test.js), on a real
/// book. In `LibraryEditPerfTests`, which is `@Suite(.serialized)`.
/// Counts looks from inside the closure a delete is given.
@MainActor private final class Looks { var n = 0 }

extension LibraryEditPerfTests {

    static func publishedQuote(_ id: String = "Q1", _ over: [String: JSONValue] = [:]) -> [String: JSONValue] {
        var q = DepositsAndRemindersTests.quote()
        q["id"] = .string(id)
        q["trackingToken"] = .string("tok" + id)
        q["cloudDeposit"] = nil
        return q.merging(over) { $1 }
    }

    /// Connected, with an address nothing can be sent to.
    static func lookBook(_ jobs: [[String: JSONValue]], connected: Bool = true) -> [String: JSONValue] {
        DepositsAndRemindersTests.book(jobs, settings: .object([
            "currency": .string("SAR"),
            "cloud": .object(["enabled": .bool(connected), "verified": .bool(connected),
                              "shopId": .string("s1"), "url": .string("")]),
        ]))
    }

    static func page(_ token: String, action: String? = nil, paid: String? = nil, more: [String: JSONValue] = [:]) -> JSONValue {
        var o: [String: JSONValue] = ["token": .string(token), "kind": .string("quote"), "action": .null]
        if let action { o["action"] = .object(["type": .string(action), "at": .string("2026-12-24T10:00:00Z")]) }
        if let paid {
            o["payment"] = .object(["status": .string("paid"), "amount": .string(paid), "ref": .string("moyasar:p" + token),
                                    "at": .number((Date().timeIntervalSince1970 * 1000).rounded())])
        }
        return .object(o.merging(more) { $1 })
    }

    static func idsOnDisk(_ url: URL) throws -> [String] {
        let (_, root) = try StoreWriter.readBook(url)
        return Shop.rows(root, "printLog").compactMap { Shop.recordId($0) }
    }

    @Test("the customer has just approved: the quote stays, moves on, and the shop is told")
    @MainActor func look_approved() async throws {
        try await withPerfBook(Self.lookBook([Self.publishedQuote()])) { shop, url in
            await shop.deleteJobs(["Q1"]) { .array([Self.page("tokQ1", action: "approve")]) }
            let job = try DepositsAndRemindersTests.onDisk(url, "Q1")
            #expect(job["status"] == .string("pending"))
            #expect(job["cloudPublished"] == .bool(true), "its page is still up")
            #expect(shop.moveNotices == [shop.words.callIt("oe.just_approved")])
        }
    }

    @Test("the customer has just paid: the payment is recorded and the job stays")
    @MainActor func look_paid() async throws {
        try await withPerfBook(Self.lookBook([Self.publishedQuote("Q1", ["cloudDeposit": .number(300)])])) { shop, url in
            await shop.deleteJobs(["Q1"]) { .array([Self.page("tokQ1", paid: "300")]) }
            let job = try DepositsAndRemindersTests.onDisk(url, "Q1")
            #expect(job["paidAmount"] == .number(300))
            #expect(shop.moveNotices == [shop.words.callIt("oe.just_paid")])
        }
    }

    @Test("nothing new, a decline, an older version's answer, another job's answer: deleted as before")
    @MainActor func look_nothingNew() async throws {
        let looks: [(String, @MainActor @Sendable () async throws -> JSONValue)] = [
            ("nothing new", { .array([Self.page("tokQ1")]) }),
            ("a decline", { .array([Self.page("tokQ1", action: "reject")]) }),
            ("a lapsed approval", { .array([Self.page("tokQ1", more: [
                "actionStale": .bool(true), "lapsedAction": .object(["type": .string("approve")])])]) }),
            ("another job's approval", { .array([Self.page("other", action: "approve")]) }),
        ]
        for (why, look) in looks {
            try await withPerfBook(Self.lookBook([Self.publishedQuote()])) { shop, url in
                await shop.deleteJobs(["Q1"], look: look)
                #expect(try Self.idsOnDisk(url).isEmpty, Comment(rawValue: why))
            }
        }
    }

    @Test("the look failed: a job with a page stays, page and all, and one without a page goes")
    @MainActor func look_failed() async throws {
        struct Offline: Error {}
        let looks: [@MainActor @Sendable () async throws -> JSONValue] = [{ .null }, { throw Offline() }]
        for look in looks {
            let jobs = [Self.publishedQuote("A"), Self.publishedQuote("B", ["cloudPublished": .bool(false)])]
            try await withPerfBook(Self.lookBook(jobs)) { shop, url in
                await shop.deleteJobs(["A", "B"], look: look)
                #expect(try Self.idsOnDisk(url) == ["A"])
                #expect(try DepositsAndRemindersTests.onDisk(url, "A")["cloudPublished"] == .bool(true))
                #expect(shop.moveNotices.last == shop.saidKept(["A": .unchecked], ofOne: false))
                await shop.deleteJobs(["A"], look: look)
                #expect(shop.moveNotices == [shop.words.callIt("oe.not_checked")])
                // The cloud answers again: nothing new, so it goes.
                await shop.deleteJobs(["A"]) { .array([Self.page("tokA")]) }
                #expect(try Self.idsOnDisk(url).isEmpty)
            }
        }
    }

    @Test("while the automatic look waits out a refusal, a person's delete still asks once")
    @MainActor func look_backingOff() async throws {
        try await withPerfBook(Self.lookBook([Self.publishedQuote()])) { shop, url in
            let looks = Looks()
            shop.portalWatchNotBefore = Date().addingTimeInterval(60)
            await shop.deleteJobs(["Q1"]) { looks.n += 1; return .array([Self.page("tokQ1")]) }
            #expect(looks.n == 1)
            #expect(try Self.idsOnDisk(url).isEmpty)
        }
    }

    @Test("a cloud that does not answer holds the delete up no longer than the wait")
    @MainActor func look_noAnswerInTime() async throws {
        try await withPerfBook(Self.lookBook([Self.publishedQuote()])) { shop, _ in
            let from = ContinuousClock.now
            let kept = await shop.answersBeforeDelete(["Q1"], wait: .milliseconds(50)) {
                // Ignores being cancelled, as a request stuck in the system can.
                let end = ContinuousClock.now + .seconds(20)
                while ContinuousClock.now < end { try? await Task.sleep(for: .milliseconds(20)); if Task.isCancelled { break } }
                return .array([Self.page("tokQ1", action: "approve")])
            }
            #expect(kept == ["Q1": .unchecked])
            #expect(ContinuousClock.now - from < .seconds(10))
        }
    }

    @Test("a quote nobody here may move on is held up once; the second delete goes through")
    @MainActor func look_onceOnly() async throws {
        try await withPerfBook(Self.lookBook([Self.publishedQuote("Q1", ["status": .string("quote")])])) { shop, url in
            // The answer was told already, as after a first delete that could
            // not move the job: the page still says approved.
            shop.deleteAnswersSaid = ["tokQ1|2026-12-24T10:00:00Z"]
            let kept = await shop.answersBeforeDelete(["Q1"]) { .array([Self.page("tokQ1", action: "approve")]) }
            #expect(kept.isEmpty)
            #expect(try Self.idsOnDisk(url) == ["Q1"])
        }
    }

    @Test("the automatic look took the answer in while this one waited: the job stays all the same")
    @MainActor func look_takenInMeanwhile() async throws {
        try await withPerfBook(Self.lookBook([Self.publishedQuote("Q1", ["cloudDeposit": .number(300)])])) { shop, url in
            let items: JSONValue = .array([Self.page("tokQ1", paid: "300")])
            await shop.deleteJobs(["Q1"]) {
                await shop.recordPortalDeposit("Q1", items: items, token: "tokQ1", quiet: true)
                return items
            }
            #expect(try Self.idsOnDisk(url) == ["Q1"])
            #expect(shop.moveNotices == [shop.words.callIt("oe.just_paid")])
        }
    }

    @Test("no page, or no cloud: nothing is asked")
    @MainActor func look_notAsked() async throws {
        let looks = Looks()
        try await withPerfBook(Self.lookBook([Self.publishedQuote("Q1", ["cloudPublished": .bool(false)])])) { shop, url in
            await shop.deleteJobs(["Q1"]) { looks.n += 1; return .array([]) }
            #expect(try Self.idsOnDisk(url).isEmpty)
        }
        try await withPerfBook(Self.lookBook([Self.publishedQuote()], connected: false)) { shop, url in
            await shop.deleteJobs(["Q1"]) { looks.n += 1; return .array([]) }
            #expect(try Self.idsOnDisk(url).isEmpty)
        }
        #expect(looks.n == 0)
    }

    @Test("several at once: one look, the answered ones stay and are counted, the rest go")
    @MainActor func look_several() async throws {
        let jobs = ["A", "B", "C", "D"].map { Self.publishedQuote($0, ["cloudDeposit": .number(300)]) }
        try await withPerfBook(Self.lookBook(jobs)) { shop, url in
            let looks = Looks()
            await shop.deleteJobs(["A", "B", "C", "D"]) {
                looks.n += 1
                return .array([Self.page("tokA", action: "approve"), Self.page("tokB", paid: "300"), Self.page("tokC")])
            }
            #expect(looks.n == 1)
            #expect(try Self.idsOnDisk(url).sorted() == ["A", "B"])
            #expect(shop.moveNotices.last == shop.saidKept(["A": .approved, "B": .paid], ofOne: false))
        }
    }
}
