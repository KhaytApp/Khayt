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
}
