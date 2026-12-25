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
@MainActor private final class Names { var all: [String] = [] }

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

    nonisolated static func page(_ token: String, action: String? = nil, paid: String? = nil, more: [String: JSONValue] = [:]) -> JSONValue {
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

    @Test("more than 20 jobs in a shop that syncs: a backup that holds them first, and none deleted without it")
    @MainActor func many_backupFirst() async throws {
        let ids = (1...21).map { "J\($0)" }
        let jobs = ids.map { id in Self.publishedQuote(id, ["cloudPublished": .bool(false)]) }
        func files(_ dir: URL) throws -> [URL] {
            guard FileManager.default.fileExists(atPath: dir.path) else { return [] }
            return try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
        }
        try await withPerfBook(Self.lookBook(jobs)) { shop, url in
            let dir = url.deletingLastPathComponent().appending(path: "backups")
            let before = Set(try files(dir))
            #expect(!shop.deletesEverywhere(20) && shop.deletesEverywhere(21))
            shop.askToDeleteJobs(ids)
            #expect(shop.pendingJobDelete?.message.contains(shop.words.callIt("mac.delete_jobs_everywhere")) == true)
            shop.askToDeleteJobs(Array(ids.prefix(20)))
            #expect(shop.pendingJobDelete?.message.contains(shop.words.callIt("mac.delete_jobs_everywhere")) == false)
            shop.pendingJobDelete = nil
            await shop.deleteJobs(ids) { .array([]) }
            let left = try Self.idsOnDisk(url)
            #expect(left.isEmpty)
            let new = try files(dir).filter { !before.contains($0) }
            #expect(new.count == 1)
            let copy = try #require(new.first)
            let held = try Self.idsOnDisk(copy)
            #expect(Set(held) == Set(ids), "the copy holds what went")
        }
        // No backup possible: a file stands where the folder should be.
        try await withPerfBook(Self.lookBook(jobs)) { shop, url in
            let dir = url.deletingLastPathComponent().appending(path: "backups")
            if FileManager.default.fileExists(atPath: dir.path) { try FileManager.default.removeItem(at: dir) }
            try Data("x".utf8).write(to: dir)
            await shop.deleteJobs(ids) { .array([]) }
            let left = try Self.idsOnDisk(url)
            #expect(left.count == 21)
            #expect(shop.moveProblem != nil)
        }
        // One of them went on another device since it was chosen: that is the reason said, no file name.
        try await withPerfBook(Self.lookBook(jobs)) { shop, url in
            var (_, root) = try StoreWriter.readBook(url)
            root["printLog"] = .array(Shop.rows(root, "printLog").filter { Shop.recordId($0) != "J21" })
            try JSONEncoder().encode(root).write(to: url, options: .atomic)
            await shop.deleteJobs(ids) { .array([]) }
            let left = try Self.idsOnDisk(url)
            #expect(left.count == 20, "nothing was deleted")
            #expect(shop.moveProblem == shop.words.callIt("mac.delete_jobs_gone"))
            #expect(shop.orderRow("J21") == nil, "the list is the book's again")
        }
    }

    @Test("refunded at the store: the owner says it wasn't paid, for the question they were shown only")
    @MainActor func storeNotPaid_everyState() async throws {
        let job = Self.publishedQuote("R1", ["status": .string("pending"), "cloudPublished": .bool(false),
                                             "paidAmount": .number(0), "storePaymentState": .string("refunded")])
        try await withPerfBook(Self.lookBook([job])) { shop, url in
            let row = try #require(Shop.asObject(shop.orderRow("R1") ?? .null))
            let said = try #require(StorePaidBlock.said(row))
            #expect(said.what == "pay.store_state_refunded" && said.hint == "store.check_first")
            let asked = StorePaymentAnswer.notPaidWords(row)
            #expect(asked == ["store.not_paid_refunded", "store.not_paid_again"])
            #expect(asked.allSatisfy { shop.words.callIt($0) != $0 })
            // Asked about a cancelled order, and it is a refunded one by now: nothing is written.
            await shop.storeOrderNotPaid("R1", asked: ["store.not_paid_cancelled", "store.not_paid_again"])
            let kept = try DepositsAndRemindersTests.onDisk(url, "R1")
            #expect(kept["storePaymentState"] == .string("refunded"))
            await shop.storeOrderNotPaid("R1", asked: asked)
            let done = try DepositsAndRemindersTests.onDisk(url, "R1")
            #expect(done["storePaymentState"] == nil)
            #expect(done["price"] == job["price"] && done["paidAmount"] == .number(0), "nothing but the mark")
            #expect(shop.storeAllows("R1", .payLink))
        }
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

    @Test("approved at a lower price than the job asks now: it stays a quote, and Today and the job say why")
    @MainActor func look_approvedAtAnEarlierPrice() async throws {
        func seen(_ amount: String, _ code: String = "SAR") -> JSONValue {
            .array([Self.page("tokQ1", more: ["actionStale": .bool(false), "action": .object([
                "type": .string("approve"), "at": .string("2026-12-24T10:00:00Z"),
                "priceSeen": .object(["amount": .string(amount), "currency": .string(code), "code": .string(code)])])])])
        }
        try await withPerfBook(Self.lookBook([Self.publishedQuote("Q1", ["price": .number(900)])])) { shop, url in
            let engine = try #require(shop.engine)
            func look(_ items: JSONValue) async throws -> KhaytEngine.PortalResponse {
                try #require(await shop.takeInAnswer("Q1", token: "tokQ1", items: items, engine: engine, quiet: true)).said
            }
            for items in [seen("1.00"), seen("1000000.00", "USD")] {
                let said = try await look(items)
                #expect(said.held == "behind" && !said.advance)
                #expect(try DepositsAndRemindersTests.onDisk(url, "Q1")["status"] == .string("quote"))
                #expect(shop.heldApprovalLine("Q1") == shop.words.callIt("cloud.portal_approved_behind"))
            }
            // The last answer asked in dollars; one at a price they saw moves it, and the line is gone.
            let said = try await look(seen("1000000.00"))
            #expect(said.advance)
            #expect(try DepositsAndRemindersTests.onDisk(url, "Q1")["status"] == .string("pending"))
            #expect(shop.heldApprovals.isEmpty && shop.heldApprovalLine("Q1") == nil)
        }
    }

    @Test("a quote whose approval waits is a line on Today, and goes with the quote")
    @MainActor func look_waitingApprovalOnToday() async throws {
        try await withPerfBook(Self.lookBook([Self.publishedQuote()])) { shop, _ in
            _ = try #require(shop.attention, "Today's list was not worked out")
            #expect(shop.attention?.items.contains { $0.kind == "approval_held" } == false)
            shop.heldApprovals = ["Q1": "cloud.portal_approved_unpriced", "GONE": "cloud.portal_approved_behind"]
            let lines = shop.attention?.items.filter { $0.kind == "approval_held" } ?? []
            #expect(lines.map(\.id) == ["Q1"])
            #expect(lines.first?.variant == shop.words.callIt("cloud.portal_approved_unpriced"))
            await shop.moveJob("Q1", to: .pending)
            #expect(shop.attention?.items.contains { $0.kind == "approval_held" } == false)
        }
    }

    @Test("a Salla order that may have the tax twice is said on Today, until the shop has checked it")
    @MainActor func storeOver_todayAndChecked() async throws {
        var order = Self.publishedQuote("S1", ["source": .string("salla"), "status": .string("pending"), "price": .number(115)])
        order["cloudPublished"] = nil
        var book = Self.lookBook([order])
        var settings = Shop.settings(book)
        settings["tax"] = .object(["name": .string("Tax"), "mode": .string("exclusive"), "rates": .array([
            .object(["id": .string("t"), "label": .string("Tax"), "percent": .number(15)])])])
        book["settings"] = .object(settings)
        try await withPerfBook(book) { shop, url in
            let over = try #require(shop.storeOver["S1"])
            #expect(over.reported == 115 && over.billed == 132.25)
            let line = try #require(shop.attention?.items.first { $0.kind == "store_over" })
            #expect(line.id == "S1")
            #expect(line.variant?.contains("132.25") == true && line.variant?.contains("{") == false)
            await shop.storeTotalChecked("S1")
            #expect(shop.storeOver.isEmpty)
            #expect(shop.attention?.items.contains { $0.kind == "store_over" } == false)
            let saved = try DepositsAndRemindersTests.onDisk(url, "S1")
            #expect(saved["price"] == .number(115), "nothing but the mark changed")
            #expect(saved[StoreBilledOver.checkedKey] != nil)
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
                let ids1 = try Self.idsOnDisk(url)
                #expect(ids1.isEmpty, Comment(rawValue: why))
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
                let left = try Self.idsOnDisk(url)
                #expect(left == ["A"])
                let stays = try DepositsAndRemindersTests.onDisk(url, "A")
                #expect(stays["cloudPublished"] == .bool(true))
                #expect(shop.moveNotices.last == shop.saidKept(["A": .unchecked], ofOne: false))
                await shop.deleteJobs(["A"], look: look)
                #expect(shop.moveNotices == [shop.words.callIt("oe.not_checked")])
                // The cloud answers again: nothing new, so it goes.
                await shop.deleteJobs(["A"]) { .array([Self.page("tokA")]) }
                let after = try Self.idsOnDisk(url)
                #expect(after.isEmpty)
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
            let ids2 = try Self.idsOnDisk(url)
            #expect(ids2.isEmpty)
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
            let ids3 = try Self.idsOnDisk(url)
            #expect(ids3 == ["Q1"])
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
            let ids4 = try Self.idsOnDisk(url)
            #expect(ids4 == ["Q1"])
            #expect(shop.moveNotices == [shop.words.callIt("oe.just_paid")])
        }
    }

    @Test("no page, or no cloud: nothing is asked")
    @MainActor func look_notAsked() async throws {
        let looks = Looks()
        try await withPerfBook(Self.lookBook([Self.publishedQuote("Q1", ["cloudPublished": .bool(false)])])) { shop, url in
            await shop.deleteJobs(["Q1"]) { looks.n += 1; return .array([]) }
            let ids5 = try Self.idsOnDisk(url)
            #expect(ids5.isEmpty)
        }
        try await withPerfBook(Self.lookBook([Self.publishedQuote()], connected: false)) { shop, url in
            await shop.deleteJobs(["Q1"]) { looks.n += 1; return .array([]) }
            let ids6 = try Self.idsOnDisk(url)
            #expect(ids6.isEmpty)
            // The job may go; its page waits on this Mac's list, and nothing took it down unseen.
            #expect(try PagesToTakeDown.load(beside: url).map(\.token) == ["tokQ1"])
            #expect(shop.moveProblem == shop.words.callIt("mac.delete_page_later"))
        }
        #expect(looks.n == 0)
    }

    private static func parked(_ id: String, quote: Bool = true, paid: Bool = false) -> PagesToTakeDown.Entry {
        .init(shop: "|s1", token: "tok" + id, jobId: id, name: "Job " + id, wasQuote: quote, hadPayment: paid)
    }

    @Test("the page of a deleted job is looked at before it comes down, and an answer there is said with its name")
    @MainActor func deletedPages_looked() async throws {
        try await withPerfBook(Self.lookBook([Self.publishedQuote("Q9")])) { shop, url in
            let other = PagesToTakeDown.Entry(shop: "x|s2", token: "tokA", jobId: "A", name: "A", wasQuote: true, hadPayment: false)
            // Q9 is in the book with its page: wanted, so it leaves the list and stays up.
            try PagesToTakeDown.save(["A", "B", "C", "D", "Q9"].map { Self.parked($0) } + [other], beside: url)
            let down = Looks(), names = Names()
            // No look, nothing comes down.
            struct Offline: Error {}
            await shop.takeDownDeletedPages(look: { throw Offline() }, unpublish: { _ in down.n += 1; return nil })
            #expect(down.n == 0)
            await shop.takeDownDeletedPages(look: {
                .array([Self.page("tokA", action: "approve"), Self.page("tokB", paid: "300"), Self.page("tokC")])
            }, unpublish: { token in
                if token == "tokC" { throw Offline() }
                names.all.append(token)
                return nil
            })
            #expect(names.all == ["tokA", "tokB", "tokD"])
            #expect(try PagesToTakeDown.load(beside: url).map(\.token) == ["tokC", "tokA"])
            let said = [shop.words.callIt("oe.deleted_was_approved", ["name": .string(Figure.isolated("Job A"))]),
                        shop.words.callIt("oe.deleted_was_paid", ["name": .string(Figure.isolated("Job B"))])]
            #expect(shop.moveNotices == said)
            let (_, root) = try StoreWriter.readBook(url)
            let log = Shop.rows(root, "auditLog").compactMap { row -> String? in
                guard case .object(let o) = row, case .string(let s)? = o["detail"] else { return nil }
                return s
            }
            #expect(log.suffix(2) == said[...])
        }
    }

    @Test("paid between the look and the take-down: the cloud's last word is said, once, and by id once the customer is erased")
    @MainActor func deletedPages_heldAsTheyWent() async throws {
        try await withPerfBook(Self.lookBook([Self.publishedQuote("Q9")])) { shop, url in
            var erased = Self.parked("B"); erased.customerId = "gone"
            // Q9's page under another job's name on the list: Q9 is published, so its page stays.
            var stolen = Self.parked("Q9"); stolen.jobId = "OLD"
            try PagesToTakeDown.save([Self.parked("A"), erased, stolen], beside: url)
            let names = Names()
            await shop.takeDownDeletedPages(look: { .array([Self.page("tokA"), Self.page("tokB")]) }, unpublish: { token in
                names.all.append(token)
                return Self.page(token, paid: "300")
            })
            #expect(names.all == ["tokA", "tokB"])
            #expect(try PagesToTakeDown.load(beside: url).isEmpty)
            #expect(shop.moveNotices == ["Job A", "B"].map {
                shop.words.callIt("oe.deleted_was_paid", ["name": .string(Figure.isolated($0))])
            })
        }
    }

    @Test("undone, and its payment has no readable amount: the page stays for the next look")
    @MainActor func deletedPages_unwrittenPayment() async throws {
        try await withPerfBook(Self.lookBook([Self.publishedQuote("Q1", ["cloudPublished": .bool(false)])])) { shop, url in
            try PagesToTakeDown.save([Self.parked("Q1")], beside: url)
            let down = Looks()
            await shop.takeDownDeletedPages(look: { .array([Self.page("tokQ1", paid: "?")]) },
                                            unpublish: { _ in down.n += 1; return nil })
            #expect(down.n == 0)
            #expect(try PagesToTakeDown.load(beside: url).map(\.token) == ["tokQ1"])
        }
    }

    @Test("a payment that can't be written is said with the job's id once its page is gone, for a job in the book too",
          arguments: [false, true])
    @MainActor func heldPayment_notAdded(erased: Bool) async throws {
        // An earlier payment on the same page, which says nothing about this one.
        let job = Self.publishedQuote("Q1", ["cloudPublished": .bool(false)])
        try await withPerfBook(Self.lookBook([job])) { shop, url in
            let build = try #require(shop.source.build), engine = try #require(shop.engine)
            let held = Self.page("tokQ1", action: "approve", paid: "?")
            for _ in 0..<2 {
                if erased { await shop.takeErasedPayment("Q1", token: "tokQ1", held: held, build: build) }
                else { await shop.heldAsItWentDown(Self.parked("Q1", paid: true), held: held, engine: engine, build: build) }
            }
            let line = shop.words.callIt("mac.page_payment_not_added", ["job": .string(Figure.isolated("Q1"))])
            #expect(shop.moveNotices.filter { $0 == line }.count == 1)
            #expect(!shop.moveNotices.contains { $0.contains("deleted") })
            let (_, root) = try StoreWriter.readBook(url)
            let logged = Shop.rows(root, "auditLog").compactMap { Shop.asObject($0) }.filter { $0["detail"] == .string(line) }
            #expect(logged.count == 1 && logged.first?["ref"] == .string("Q1"))
        }
    }

    @Test("the activity log says an answer once, a restart in between or not")
    func portalNoteOnce() throws {
        var root: [String: JSONValue] = [:]
        try Shop.notePortalOnce(&root, "paid", ref: "Q1")
        #expect(throws: NothingToWrite.self) { try Shop.notePortalOnce(&root, "paid", ref: "Q1") }
        try Shop.notePortalOnce(&root, "paid", ref: "Q2")
        #expect(Shop.rows(root, "auditLog").count == 2)
    }

    @Test("a full erase takes what the customer typed out of the waiting questions, and keeps the payment")
    @MainActor func eraseForgetsAnswers() async throws {
        try await withPerfBook(Self.lookBook([])) { shop, url in
            func held(_ job: String) -> PortalQuestions.Entry {
                let item = Self.page("tok" + job, paid: "300", more: [
                    "action": .object(["type": .string("approve"), "note": .string("call my wife")]),
                    "lapsedAction": .object(["note": .string("old words")])])
                return .init(jobId: job, token: "tok" + job, key: "k" + job, amount: 300, currency: "SAR", day: "2026-12-24",
                             recordedOn: nil, item: item, askedAt: "2026-12-24T10:00:00Z")
            }
            var file = PortalQuestions.load(beside: url)
            for job in ["A", "B"] { file = PortalQuestions.holding(file, held(job)) }
            try PortalQuestions.save(file, beside: url)
            shop.refreshPortalQuestions()
            shop.forgetAnswersInQuestions(of: ["A"])
            let left = PortalQuestions.load(beside: url).entries
            #expect(left.count == 2)
            for e in left {
                guard case .object(let o) = e.item else { Issue.record("no item"); return }
                #expect(o["payment"] != nil)
                #expect((o["action"] == nil && o["lapsedAction"] == nil) == (e.jobId == "A"))
            }
        }
    }

    @Test("a full erase takes the customer's name off the list; the page still comes down")
    @MainActor func deletedPages_erasedName() async throws {
        try await withPerfBook(Self.lookBook([])) { shop, url in
            var theirs = Self.parked("A"); theirs.customerId = "c1"
            try PagesToTakeDown.save([theirs, Self.parked("B")], beside: url)
            shop.forgetNameOnPages(of: "c1")
            let list = try PagesToTakeDown.load(beside: url)
            #expect(list.map(\.name) == ["", "Job B"])
            #expect(list.map(\.token) == ["tokA", "tokB"])
        }
    }

    @Test("a damaged list is kept beside the book and said, not written over")
    @MainActor func deletedPages_damagedList() async throws {
        try await withPerfBook(Self.lookBook([])) { shop, url in
            try Data("[{".utf8).write(to: PagesToTakeDown.url(beside: url))
            shop.keepPagesToTakeDown([Self.parked("A")])
            #expect(try PagesToTakeDown.load(beside: url).map(\.token) == ["tokA"])
            let dir = url.deletingLastPathComponent()
            let aside = try FileManager.default.contentsOfDirectory(atPath: dir.path)
                .filter { $0.hasPrefix("pages-to-take-down.unreadable-") }
            #expect(aside.count == 1)
            let name = try #require(aside.first)
            #expect(try Data(contentsOf: dir.appending(path: name)) == Data("[{".utf8))
            #expect(shop.moveNotices.last == shop.words.callIt("mac.pages_list_damaged", ["file": .string(Figure.isolated(name))]))
        }
    }

    @Test("an answer the job already had is no news")
    @MainActor func deletedPages_known() {
        #expect(PagesToTakeDown.news(Self.parked("A", paid: true), page: Self.page("tokA", paid: "5")) == nil)
        #expect(PagesToTakeDown.news(Self.parked("A", quote: false), page: Self.page("tokA", action: "approve")) == nil)
        #expect(PagesToTakeDown.news(Self.parked("A"), page: Self.page("tokA", action: "reject")) == nil)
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
            let ids7 = try Self.idsOnDisk(url)
            #expect(ids7.sorted() == ["A", "B"])
            #expect(shop.moveNotices.last == shop.saidKept(["A": .approved, "B": .paid], ofOne: false))
        }
    }
}
