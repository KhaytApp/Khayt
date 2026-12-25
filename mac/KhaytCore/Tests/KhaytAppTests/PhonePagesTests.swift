import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A phone's change publishes the customer's page again, and only when the page changed.
struct PhonePagesTests {
    typealias Book = [String: JSONValue]

    static func job(_ id: String, _ more: Book = [:]) -> JSONValue {
        .object(["id": .string(id), "status": .string("pending"), "price": .number(100), "paidAmount": .number(0),
                 "paymentStatus": .string("unpaid"), "date": .string("2026-12-20"), "rev": .number(1),
                 "cloudPublished": .bool(true), "trackingToken": .string("tok-" + id)].merging(more) { $1 })
    }

    /// No address: a page that is sent fails before the network, and the failure is kept on its job.
    static func book(_ jobs: [JSONValue], clients: [JSONValue] = [], cloud: Bool = true, named: String = "") -> Book {
        ["settings": .object(["currency": .string("SAR"), "bizEn": .string(named),
                              "cloud": .object(["enabled": .bool(cloud), "shopId": .string("s"), "planActive": .bool(true)])]),
         "printLog": .array(jobs), "clients": .array(clients)]
    }

    @Test("the pages compared: the changed jobs, a changed customer's, and those a carry links to one")
    func toCompare() {
        let carries: Book = ["carriedFrom": .object(["jobId": .string("OLD"), "amount": .number(20)])]
        let ali: JSONValue = .object(["id": .string("c1"), "email": .string("a@example.com")])
        let ali2: JSONValue = .object(["id": .string("c1"), "email": .string("b@example.com")])
        let jobs = [Self.job("A"), Self.job("B", ["clientId": .string("c1")]), Self.job("OLD"),
                    Self.job("NEW", carries), Self.job("SIB", carries)]
        let before = Self.book(jobs, clients: [ali])
        func with(_ i: Int, _ job: JSONValue) -> Book { var j = jobs; j[i] = job; return Self.book(j, clients: [ali]) }

        #expect(PhonePages.toCompare(before: before, after: before) == [])
        #expect(PhonePages.toCompare(before: before, after: with(0, Self.job("A", ["paidAmount": .number(50)]))) == ["A"])
        #expect(PhonePages.toCompare(before: before, after: Self.book(jobs, clients: [ali2])) == ["B"])
        #expect(PhonePages.toCompare(before: before, after: Self.book(jobs)) == ["B"], "the customer was deleted")
        // The old job's money is what the carries count: every page that shares it.
        #expect(PhonePages.toCompare(before: before, after: with(2, Self.job("OLD", ["paidAmount": .number(5)]))) == ["NEW", "OLD", "SIB"])
        #expect(PhonePages.toCompare(before: before, after: with(3, Self.job("NEW"))) == ["NEW", "OLD", "SIB"], "the carry was taken out")
        var gone = jobs; gone.remove(at: 3)
        #expect(PhonePages.toCompare(before: before, after: Self.book(gone, clients: [ali])) == ["OLD", "SIB"], "the job was deleted")
        #expect(PhonePages.toCompare(before: Self.book([]), after: Self.book([Self.job("A")])) == ["A"], "a new job")
    }

    static func by(_ id: String, _ at: String = "2026-12-20T10:00:00.000Z") -> Book {
        ["portalPageBy": .object(["id": .string(id), "at": .string(at)])]
    }

    @Test("who published the page is no change to it, and is saved without a new version")
    func publisherIsNoEdit() {
        #expect(PhonePages.toCompare(before: Self.book([Self.job("A")]), after: Self.book([Self.job("A", Self.by("mac-other"))])) == [])
        var root = Self.book([Self.job("A"), Self.job("B")])
        _ = StoreWriter.changeRecord(&root, collection: "printLog", id: "A") { r in r["portalPageBy"] = Self.by("mac-me")["portalPageBy"] }
        _ = StoreWriter.changeRecord(&root, collection: "printLog", id: "B") { r in
            r["portalPageBy"] = Self.by("mac-me")["portalPageBy"]
            r["price"] = .number(5)
        }
        let rows = Shop.rows(root, "printLog")
        #expect(rows.first == Self.job("A", Self.by("mac-me")))
        guard case .object(let b)? = rows.last else { Issue.record("no B"); return }
        #expect(b["rev"] == .number(2))
        #expect(b["portalPageBy"] == Self.by("mac-me")["portalPageBy"])
    }

    @Test("nothing published, no link, or no cloud: nothing to compare")
    func notPublished() {
        let paid: Book = ["paidAmount": .number(50)]
        for off: Book in [["cloudPublished": .bool(false)], ["trackingToken": .string("")]] {
            #expect(PhonePages.toCompare(before: Self.book([Self.job("A", off)]),
                                         after: Self.book([Self.job("A", off.merging(paid) { $1 })])) == [])
        }
        #expect(PhonePages.toCompare(before: Self.book([Self.job("A")], cloud: false),
                                     after: Self.book([Self.job("A", paid)], cloud: false)) == [])
    }
}

/// Store-backed: in `LibraryEditPerfTests`, which is `@Suite(.serialized)`.
extension LibraryEditPerfTests {

    @Test("a phone's payment sends the page again; a note, a new version or an unpublished job doesn't")
    @MainActor func phonePaymentRepublishes() async throws {
        let jobs = [PhonePagesTests.job("PAID"), PhonePagesTests.job("NOTE"), PhonePagesTests.job("REV"),
                    PhonePagesTests.job("PRIVATE", ["cloudPublished": .bool(false)])]
        try await withPerfBook(PhonePagesTests.book(jobs, named: "Bracket Works")) { shop, url in
            func delta(_ id: String, _ more: [String: JSONValue]) -> JSONValue {
                guard case .object(let o) = PhonePagesTests.job(id, more) else { return .null }
                return .object(["collection": .string("printLog"), "record": .object(o.merging(["rev": .number(2)]) { $1 })])
            }
            let paid: [String: JSONValue] = ["paidAmount": .number(100), "paymentStatus": .string("paid")]
            _ = try await shop.foldFromPhone(["deltas": .array([
                delta("PAID", paid), delta("NOTE", ["internalNotes": .string("blue one")]), delta("REV", [:]),
                delta("PRIVATE", paid.merging(["cloudPublished": .bool(false)]) { $1 }),
            ]), "tombstones": .array([])])
            let sending = try #require(shop.phonePages)
            await sending.value

            let (_, root) = try StoreWriter.readBook(url)
            var tried: [String] = []
            for case .object(let o) in Shop.rows(root, "printLog") where o["portalRepublishOwed"] == .bool(true) {
                if case .string(let id)? = o["id"] { tried.append(id) }
            }
            // The cloud has no address here, so the one page that was sent failed, and is owed again.
            #expect(tried == ["PAID"])
            #expect(shop.moveProblem == nil, "nobody at this Mac asked: the failure is kept on the job, not said")
        }
    }
    @Test("a page another computer published is left to it for 5 to 8 minutes, then sent from here; its own goes at once")
    @MainActor func anotherComputersPage() async throws {
        let me = Shop.linkedComputerId()
        var root = PhonePagesTests.book([], named: "Bracket Works")
        // Built from the same shop details as this Mac's; OTHER's from others, and it is never taken over.
        let same = PagePublisher.print(of: Shop.settings(root)), at = "2026-12-20T10:00:00.000Z"
        func theirMark(_ shop: String) -> [String: JSONValue] {
            ["portalPageBy": .object(["id": .string("mac-another-one"), "at": .string(at), "shop": .string(shop), "pay": .string(same.pay)])]
        }
        let jobs = [PhonePagesTests.job("THEIRS", theirMark(same.shop)), PhonePagesTests.job("MINE", PhonePagesTests.by(me)),
                    PhonePagesTests.job("OTHER", theirMark("0123456789abcdef"))]
        root["printLog"] = .array(jobs)
        try await withPerfBook(root) { shop, url in
            func delta(_ job: JSONValue) -> JSONValue {
                guard case .object(var o) = job else { return .null }
                // A phone's copy, from before it knew of the mark.
                o["portalPageBy"] = nil
                o["rev"] = .number(2); o["paidAmount"] = .number(100); o["paymentStatus"] = .string("paid")
                return .object(["collection": .string("printLog"), "record": .object(o)])
            }
            func row(_ id: String) throws -> [String: JSONValue] {
                let (_, now) = try StoreWriter.readBook(url)
                for case .object(let o) in Shop.rows(now, "printLog") where o["id"] == .string(id) { return o }
                return [:]
            }
            _ = try await shop.foldFromPhone(["deltas": .array(jobs.map(delta)), "tombstones": .array([])])
            let sending = try #require(shop.phonePages)
            await sending.value

            // Tried here and failed (the book has no cloud address), against only owed.
            let mine = try row("MINE"), theirs = try row("THEIRS")
            #expect(mine["portalRepublishTries"] == .number(1))
            #expect(theirs["portalRepublishOwed"] == .bool(true) && theirs["portalRepublishTries"] == nil)
            #expect(theirs["portalPageBy"] == theirMark(same.shop)["portalPageBy"], "the phone took nothing out")

            #expect(shop.phonePageLook != nil, "the look is set by the phone's own write, nobody had to look first")
            let start = Date(timeIntervalSince1970: try #require(shop.pageWaits[Shop.owedPageKey("THEIRS")]) / 1000)
            let mineIn = 300 + PagePublisher.phoneExtraMs(of: me) / 1000
            await shop.drainPortalRepublish(now: start.addingTimeInterval(mineIn - 1), pull: { true })
            let early = try row("THEIRS")
            #expect(early["portalRepublishTries"] == nil)
            // The cloud didn't answer: another computer may have sent it a moment ago, so not yet.
            await shop.drainPortalRepublish(now: start.addingTimeInterval(mineIn + 1), pull: { false })
            #expect(try row("THEIRS")["portalRepublishTries"] == nil)
            await shop.drainPortalRepublish(now: start.addingTimeInterval(mineIn + 1), pull: { true })
            let late = try row("THEIRS")
            #expect(late["portalRepublishTries"] == .number(1))
            #expect(PagePublisher.mark(late)?.id == me)
            #expect(try row("OTHER")["portalRepublishTries"] == nil, "other shop details: not from here")
            await shop.drainPortalRepublish(now: start.addingTimeInterval(20 * 60), pull: { true })
            #expect(try row("OTHER")["portalRepublishTries"] == nil)
            #expect(shop.pagesLeft == ["OTHER"], "and Today says so")
            shop.stopWatchingPortal()
            #expect(shop.phonePageLook == nil)
        }
    }

    @Test("without a shop name this Mac can't send another computer's page: after 8 minutes Today says so")
    @MainActor func pageIsBehind() async throws {
        let job = PhonePagesTests.job("THEIRS", PhonePagesTests.by("mac-another-one").merging(["portalRepublishOwed": .bool(true)]) { $1 })
        // Nobody known, as on every page up to 4.17.2: it isn't sent as "Khayt" either.
        let nobodys = PhonePagesTests.job("NOBODYS", ["portalRepublishOwed": .bool(true)])
        try await withPerfBook(PhonePagesTests.book([job, nobodys])) { shop, _ in
            let start = Date()
            await shop.drainPortalRepublish(now: start)
            await shop.drainPortalRepublish(now: start.addingTimeInterval(7 * 60))
            #expect(shop.pagesLeft.isEmpty)
            await shop.drainPortalRepublish(now: start.addingTimeInterval(8 * 60 + 1))
            #expect(shop.pagesLeft == ["THEIRS", "NOBODYS"])
            #expect(shop.portalRecord("NOBODYS")?["portalRepublishTries"] == nil, "never tried")
            #expect(shop.pageLeftKey("NOBODYS") == "jp.portal_no_name" && shop.pageLeftKey("THEIRS") == "jp.portal_other_computer")
            let rows = shop.attention?.items.filter { $0.kind == "portal" } ?? []
            #expect(rows.count == (shop.facts == nil ? 0 : 2))
            // A Mac that may no longer send pages says nothing about them, though nobody looked again.
            _ = try await StoreWriter.updateOffMain(.shipped) { root in
                guard case .object(var settings)? = root["settings"], case .object(var cloud)? = settings["cloud"] else { return }
                cloud["role"] = .string("viewer"); settings["cloud"] = .object(cloud); root["settings"] = .object(settings)
            }
            await shop.load(shop.source)
            #expect(!shop.cloudRoleCanWrite)
            #expect(shop.attention?.items.contains { $0.kind == "portal" } != true)
            shop.stopWatchingPortal()
        }
    }
}
