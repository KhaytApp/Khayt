import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// A job deleted on another device: the page THIS Mac sent last comes down, and no other.
extension SendMergesFirstTests {

    nonisolated static func paged(_ id: String, by computer: String?, _ more: Book = [:]) -> Book {
        var o: Book = ["id": .string(id), "project": .string("Job " + id), "status": .string("quote"), "rev": .number(5),
                       "updatedAt": .string(early), "date": .string("2026-12-01"), "client": .string(""),
                       "price": .number(10), "paidAmount": .number(0), "parts": .array([]),
                       "trackingToken": .string("tok" + id), "cloudPublished": .bool(true)]
        if let computer { o["portalPageBy"] = .object(["id": .string(computer), "at": .string("2026-12-25T08:00:00.000Z")]) }
        for (k, v) in more { o[k] = v }
        return o
    }

    @Test("sync brings a delete: this Mac's own page goes on the list, quietly, and nobody else's")
    func syncedDelete_ownPage() async throws {
        let me = Shop.linkedComputerId()
        try await Self.bench(adding: [.object(Self.paged("P-MINE", by: me)), .object(Self.paged("P-THEIRS", by: "pc-B"))]) { b in
            let a = try await b.other()
            a.delete("P-MINE")
            let first = a.book["tombstones"]
            a.delete("P-THEIRS")
            if case .array(let x)? = first, case .array(let y)? = a.book["tombstones"] { a.book["tombstones"] = .array(x + y) }
            try await a.send()
            #expect(await b.sync() == nil)
            let left = Self.rows(await b.book).compactMap { $0["id"] }
            #expect(!left.contains(.string("P-MINE")) && !left.contains(.string("P-THEIRS")))
            let list = try PagesToTakeDown.load(beside: StoreReader.Build.shipped.storeURL)
            #expect(list.map(\.token) == ["tokP-MINE"])
            #expect(list.first?.name == "Job P-MINE")
            #expect(list.first?.wasQuote == true)
            #expect(b.shop.moveProblem == nil, "nobody here pressed Delete")
        }
    }

    @Test("which pages: the desktop's cases")
    func syncedDelete_rule() {
        let jobs = [Self.paged("mine", by: "pc-A"), Self.paged("theirs", by: "pc-B"), Self.paged("nobody", by: nil),
                    Self.paged("down", by: "pc-A", ["cloudPublished": .bool(false)]), Self.paged("stays", by: "pc-A"),
                    Self.paged("vanished", by: "pc-A"), Self.paged("undone", by: "pc-A"),
                    Self.paged("pending", by: "pc-A", ["cloudPublished": .bool(false), "portalTakedownPending": .bool(true)])]
        func tomb(_ id: String, _ list: String = "printLog") -> JSONValue {
            .object(["collection": .string(list), "id": .string(id), "rev": .number(5)])
        }
        let before: Book = ["printLog": .array(jobs.map(JSONValue.object))]
        // "undone" came back from a backup under a new id and keeps its page.
        let back = Self.paged("undone-2", by: "pc-A", ["trackingToken": .string("tokundone"), "cloudPublished": .bool(false)])
        let after: Book = ["printLog": .array([.object(jobs[4]), .object(back)]),
                           "tombstones": .array(["mine", "theirs", "nobody", "down", "undone", "pending"].map { tomb($0) }
                                                + [tomb("vanished", "clients")])]
        func gone(_ me: String) -> [JSONValue?] { Shop.pagesGone(before: before, after: after, me: me).map { $0["id"] } }
        #expect(gone("pc-A") == [.string("mine"), .string("pending")])
        #expect(gone("pc-B") == [.string("theirs")])
        #expect(gone("pc-C").isEmpty)
        #expect(gone("").isEmpty)
    }

    @Test("a phone in the shop's Wi-Fi deletes the job: the same")
    func phoneDelete_ownPage() async throws {
        let me = Shop.linkedComputerId()
        try await Self.bench(adding: [.object(Self.paged("P-WIFI", by: me))]) { b in
            _ = try await b.shop.foldFromPhone(["deltas": .array([]), "tombstones": .array([
                .object(["collection": .string("printLog"), "id": .string("P-WIFI"), "rev": .number(9),
                         "deletedAt": .string("2099-01-01T00:00:00.000Z")])])])
            #expect(!Self.rows(await b.book).contains { $0["id"] == .string("P-WIFI") })
            #expect(try PagesToTakeDown.load(beside: StoreReader.Build.shipped.storeURL).map(\.token) == ["tokP-WIFI"])
        }
    }

    @MainActor private final class Taken { var tokens: [String] = [] }

    static func onList() throws -> [PagesToTakeDown.Entry] {
        try PagesToTakeDown.load(beside: StoreReader.Build.shipped.storeURL)
    }

    /// One turn of the ten-minute loop, with the cloud's two answers made up. Returns what it took down.
    static func turn(_ b: Bench) async -> [String] {
        let taken = Taken()
        await b.shop.takeDownDeletedPages(look: { .array([]) }, unpublish: { token in taken.tokens.append(token); return nil })
        return taken.tokens
    }

    /// Deleted on the other computer, the delete is here, its page is on the list.
    static func deletedThere(_ id: String, _ b: Bench) async throws {
        let a = try await b.other()
        a.delete(id)
        try await a.send()
        #expect(await b.sync() == nil)
        #expect(try onList().map(\.token) == ["tok" + id])
    }

    @Test("the job is back before the ten minutes are over, by an Undo or a restore: its page stays",
          arguments: ["P-BACK", "P-another-id"])
    func syncedDelete_backInTime(as id: String) async throws {
        let mine = Self.paged("P-BACK", by: Shop.linkedComputerId())
        try await Self.bench(adding: [.object(mine)]) { b in
            try await Self.deletedThere("P-BACK", b)
            // An Undo brings the id back, a restore the same job under a new one.
            try await StoreWriter.updateOffMain(.shipped) { root in
                var back = mine
                back["id"] = .string(id)
                back["rev"] = .number(9)
                root["printLog"] = .array(Self.rows(root).map(JSONValue.object) + [.object(back)])
            }
            await b.shop.load(b.shop.source)
            #expect(await Self.turn(b).isEmpty)
            #expect(try Self.onList().isEmpty, "and it is not taken down later either")
        }
    }

    @Test("deleted at 9:00, its page taken down here at 9:10, the job restored on the other computer at 9:30: its page is owed again, once")
    func syncedDelete_backTooLate() async throws {
        let mine = Self.paged("P-LATE", by: Shop.linkedComputerId())
        try await Self.bench(adding: [.object(mine), .object(Self.paged("P-CONTROL", by: Shop.linkedComputerId()))]) { b in
            try await Self.deletedThere("P-LATE", b)
            #expect(await Self.turn(b) == ["tokP-LATE"])
            // As the other computer's restore sends it: a new id, and still "published". Written, not synced:
            // a merge would send the owed page to a cloud that isn't there.
            try await StoreWriter.updateOffMain(.shipped) { root in
                var back = mine
                back["id"] = .string("P-LATE~2")
                back["rev"] = .number(9)
                root["printLog"] = .array(Self.rows(root).map(JSONValue.object) + [.object(back)])
            }
            await b.shop.load(b.shop.source)
            #expect(await Self.turn(b).isEmpty, "it stays up from here")
            var book = await b.book
            #expect(PortalRepublish.due(Self.job(book, "P-LATE~2"), nowMs: Shop.nowMs(Date())))
            #expect(Self.job(book, "P-CONTROL")["portalRepublishOwed"] == nil, "a page that never came down is not sent")

            // Sent: not owed a second time by the same take-down.
            _ = try await StoreWriter.updateRecordOffMain(.shipped, collection: "printLog", id: "P-LATE~2") { PortalRepublish.settled.apply(to: &$0) }
            await b.shop.load(b.shop.source)
            #expect(await Self.turn(b).isEmpty)
            book = await b.book
            #expect(Self.job(book, "P-LATE~2")["portalRepublishOwed"] == nil)
        }
    }

    @Test("signed in to a branch, with a copy of the book: the main shop's page is left alone, and waits for the main shop")
    func syncedDelete_otherShop() async throws {
        try await Self.bench(adding: [.object(Self.paged("P-MAIN", by: Shop.linkedComputerId()))]) { b in
            try await Self.deletedThere("P-MAIN", b)
            let main = b.shop.pagesShop
            let entry = try Self.onList()
            #expect(entry.map(\.shop) == [main])
            guard case .string(let shopId)? = Restore.value(at: ["settings", "cloud", "shopId"], in: await b.book) else {
                Issue.record("no shop"); return
            }
            try await Self.signedIn(to: "shop_branch", b)
            #expect(b.shop.pagesShop != main)
            #expect(await Self.turn(b).isEmpty)
            #expect(try Self.onList() == entry)
            // The control: back in the main shop, it comes down.
            try await Self.signedIn(to: shopId, b)
            #expect(await Self.turn(b) == ["tokP-MAIN"])
            #expect(try Self.onList().isEmpty)
        }
    }

    static func signedIn(to shopId: String, _ b: Bench) async throws {
        try await StoreWriter.updateOffMain(.shipped) { root in
            guard case .object(var settings)? = root["settings"], case .object(var cloud)? = settings["cloud"] else { return }
            cloud["shopId"] = .string(shopId)
            settings["cloud"] = .object(cloud)
            root["settings"] = .object(settings)
        }
        await b.shop.load(b.shop.source)
    }
}
