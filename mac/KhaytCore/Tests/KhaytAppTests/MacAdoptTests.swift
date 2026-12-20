import Testing
import Foundation
@testable import KhaytCore
@testable import KhaytApp

/// Phone jobs numbered on this Mac instead (adopt, `Shop+Adopt.swift`): the
/// first-sight record beside the book, the day's wait, and the write that gives
/// exactly the numbers the shop was shown or nothing.
@MainActor
@Suite(.serialized)
struct MacAdoptTests {

    static let gone = "pc-gone"
    static let day: Double = 24 * 60 * 60 * 1000

    static func book(jobs: [[String: JSONValue]], linked: [JSONValue] = []) -> [String: JSONValue] {
        var book = PerfBook.synthesize(models: 2)
        var settings: [String: JSONValue] = { if case .object(let s)? = book["settings"] { return s }; return [:] }()
        settings["invNumPrefix"] = .string("INV")
        settings["invNumNext"] = .number(42)
        settings["invNumFormat"] = .string("{prefix}-{year}-{seq4}")
        settings["invNumYear"] = .number(Double(Calendar.book.component(.year, from: Date())))
        if !linked.isEmpty { settings["printLibrary"] = .object(["linked": .array(linked)]) }
        book["settings"] = .object(settings)
        book["printLog"] = .array(jobs.map(JSONValue.object))
        book["clients"] = .array([])
        return book
    }

    static func job(_ id: String, owedTo: String, made: String = "2026-12-10T09:00:00.000Z") -> [String: JSONValue] {
        ["id": .string(id), "status": .string("pending"), "numberOwed": .string(owedTo), "timestamp": .string(made),
         "rev": .number(1)]
    }

    static func disk(_ url: URL, _ id: String) throws -> [String: JSONValue]? {
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        for case .object(let o) in Shop.rows(root, "printLog") where o["id"] == .string(id) { return o }
        return nil
    }

    @Test("a job waiting on another computer is first seen on load, beside the book, 0600; not offered yet")
    func firstSightOnLoad() async throws {
        try await withPerfBook(Self.book(jobs: [Self.job("P1", owedTo: Self.gone)])) { shop, url in
            let file = Shop.owedSeenURL(url)
            let seen = Shop.readOwedSeen(file)
            let at = try #require(seen["P1"])
            #expect(abs(at - Shop.nowMs()) < 60_000, "first seen now, not when the phone made it")
            let mode = try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? Int
            #expect(mode == 0o600)
            let rows = shop.adoptRows()
            #expect(rows.map(\.computer) == [Self.gone])
            #expect(rows.first?.ready.isEmpty == true, "seen under a day ago: counted, not offered")
            // Not in the book: a book is the same on every computer, first sight is not.
            let text = try String(contentsOf: url, encoding: .utf8)
            #expect(!text.contains(Shop.owedSeenFileName))
        }
    }

    @Test("a day after first sight: the preview names the numbers and the write gives exactly those")
    func adoptsAfterADay() async throws {
        let book = Self.book(jobs: [Self.job("P2", owedTo: Self.gone, made: "2026-12-12T09:00:00.000Z"),
                                    Self.job("P1", owedTo: Self.gone)],
                             linked: [.object(["path": .string("/x"), "computer": .string(Self.gone),
                                               "label": .string(" Workshop PC ")])])
        try await withPerfBook(book) { shop, url in
            let file = Shop.owedSeenURL(url)
            try Shop.writeOwedSeen(["P1": Shop.nowMs() - 2 * Self.day, "P2": Shop.nowMs() - 2 * Self.day], to: file)
            await shop.load(shop.source)
            let row = try #require(shop.adoptRows().first)
            #expect(row.label == "Workshop PC")
            #expect(row.readyIds == ["P1", "P2"], "oldest first")
            let year = Calendar.book.component(.year, from: Date())
            let numbers = await shop.adoptPreview(row)
            #expect(numbers == ["INV-\(year)-0042", "INV-\(year)-0043"])
            let out = await shop.adopt(computer: row.computer, ids: row.readyIds, expect: numbers)
            #expect(out == .done([.init(id: "P1", number: "INV-\(year)-0042"), .init(id: "P2", number: "INV-\(year)-0043")]))
            let p1 = try #require(try Self.disk(url, "P1"))
            #expect(p1["invoiceNumber"] == .string("INV-\(year)-0042"))
            #expect(p1["numberOwed"] == nil)
            #expect(p1["numberedOnArrival"] == .bool(true))
            #expect(shop.adoptRows().isEmpty, "nothing left waiting")
            #expect(Shop.readOwedSeen(file).isEmpty, "numbered jobs leave the record in the same pass")
        }
    }

    @Test("numbers that are not the ones shown: nothing numbered, nothing written")
    func changedWritesNothing() async throws {
        try await withPerfBook(Self.book(jobs: [Self.job("P1", owedTo: Self.gone)])) { shop, url in
            try Shop.writeOwedSeen(["P1": Shop.nowMs() - 2 * Self.day], to: Shop.owedSeenURL(url))
            await shop.load(shop.source)
            let before = try Data(contentsOf: url)
            let out = await shop.adopt(computer: Self.gone, ids: ["P1"], expect: ["INV-1999-0001"])
            #expect(out == .changed)
            let after = try Data(contentsOf: url)
            #expect(after == before)
            let p1 = try Self.disk(url, "P1")
            #expect(p1?["numberOwed"] == .string(Self.gone))
        }
    }

    @Test("not yet a day: named in the ids, still not numbered")
    func notADayYet() async throws {
        try await withPerfBook(Self.book(jobs: [Self.job("P1", owedTo: Self.gone)])) { shop, url in
            let out = await shop.adopt(computer: Self.gone, ids: ["P1"], expect: [])
            #expect(out == .changed)
            let p1 = try Self.disk(url, "P1")
            #expect(p1?["invoiceNumber"] == nil)
        }
    }

    @Test("this Mac's own phone jobs are never listed: it numbers them on arrival")
    func ownJobsAreNotListed() async throws {
        let me = Shop.linkedComputerId()
        try await withPerfBook(Self.book(jobs: [Self.job("P1", owedTo: me)])) { shop, url in
            try Shop.writeOwedSeen(["P1": Shop.nowMs() - 2 * Self.day], to: Shop.owedSeenURL(url))
            await shop.load(shop.source)
            #expect(shop.adoptRows().isEmpty)
            #expect(Shop.readOwedSeen(Shop.owedSeenURL(url)).isEmpty, "never recorded")
        }
    }

    @Test("the rule never reads printLibrary: the app hands the linked folders in")
    func theRuleReadsNoLinkedFolders() throws {
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent()
        let src = try String(contentsOf: here.appending(path: "Sources/KhaytCore/OwedAdopt.swift"), encoding: .utf8)
        for k in ["printLibrary", "bizLogo", "libraryGroups"] { #expect(!src.contains("\"" + k + "\""), Comment(rawValue: k)) }
    }
}
