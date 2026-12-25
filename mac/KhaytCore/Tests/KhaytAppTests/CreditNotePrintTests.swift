import Foundation
import Testing
@testable import KhaytApp
import KhaytCore

/// A carried credit note is printed with a number of its own or not at all
/// (Dev Hub, Dec 24). It used to open as "CN-<job id>" whenever this Mac could
/// not number it, also when another computer already had.
///
/// In `LibraryEditPerfTests`: serialized, and it holds the harness book's folder.
extension LibraryEditPerfTests {
    static let printYear = Calendar.book.component(.year, from: Date())

    /// ORD-1 with one note on it.
    static func noteBook(number: String? = nil, carried: Bool = true, next: Double = 5) -> [String: JSONValue] {
        var root = OrderToolsTests.book()
        var jobs = Shop.rows(root, "printLog")
        if case .object(var o) = jobs[0] {
            var n: [String: JSONValue] = ["id": .string("cn-a"), "amount": .number(10), "reason": .string("defect"),
                                          "at": .string("2026-11-05T10:00:00.000Z")]
            if carried { n["carried"] = .bool(true) }
            if let number { n["number"] = .string(number) }
            o["creditNotes"] = .array([.object(n)])
            jobs[0] = .object(o)
        }
        root["printLog"] = .array(jobs)
        root["settings"] = .object(["cnNumYear": .number(Double(printYear)), "cnNumNext": .number(next)])
        return root
    }

    static func noteOnDisk(_ url: URL) throws -> JSONValue {
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        let row = try #require(Shop.rows(root, "printLog").first)
        return try #require(Shop.creditNote(in: row, id: "cn-a"))
    }

    @Test("a carried note takes the next number, on the paper and in the book")
    func carriedNoteIsNumbered() async throws {
        try await withPerfBook(Self.noteBook()) { shop, url in
            let row = try #require(shop.orderRow("ORD-1"))
            await shop.showCreditNote("ORD-1", note: try #require(Shop.creditNote(in: row, id: "cn-a")), reprint: true)
            #expect(shop.creditPaper?.number == "CN-\(Self.printYear)-0005")
            #expect(CreditNotes.number(jobId: "ORD-1", note: try Self.noteOnDisk(url)) == "CN-\(Self.printYear)-0005")
        }
    }

    @Test("numbered by another computer meanwhile: that number is printed, and kept")
    func numberedElsewhere() async throws {
        try await withPerfBook(Self.noteBook()) { shop, url in
            let row = try #require(shop.orderRow("ORD-1"))
            let old = try #require(Shop.creditNote(in: row, id: "cn-a"))
            try JSONEncoder().encode(Self.noteBook(number: "CN-\(Self.printYear)-0042")).write(to: url)
            await shop.showCreditNote("ORD-1", note: old, reprint: true)
            #expect(shop.creditPaper?.number == "CN-\(Self.printYear)-0042")
            #expect(shop.moveProblem == nil)
            #expect(CreditNotes.number(jobId: "ORD-1", note: try Self.noteOnDisk(url)) == "CN-\(Self.printYear)-0042")
        }
    }

    @Test("the book's number is the one printed, also when the window holds an older one")
    func renumberedElsewhere() async throws {
        try await withPerfBook(Self.noteBook(number: "CN-\(Self.printYear)-0007")) { shop, url in
            let row = try #require(shop.orderRow("ORD-1"))
            let old = try #require(Shop.creditNote(in: row, id: "cn-a"))
            try JSONEncoder().encode(Self.noteBook(number: "CN-\(Self.printYear)-0042")).write(to: url)
            await shop.showCreditNote("ORD-1", note: old, reprint: true)
            #expect(shop.creditPaper?.number == "CN-\(Self.printYear)-0042")
            #expect(shop.moveProblem == nil)
        }
    }

    @Test("a split's share says it has no number yet; a note from before numbering keeps its own")
    func whichNotesWait() throws {
        func note(_ book: [String: JSONValue]) throws -> JSONValue {
            let row = try #require(Shop.rows(book, "printLog").first)
            return try #require(Shop.creditNote(in: row, id: "cn-a"))
        }
        #expect(Shop.awaitsNumber(try note(Self.noteBook())))
        #expect(!Shop.awaitsNumber(try note(Self.noteBook(number: "CN-2026-0001"))))
        #expect(!Shop.awaitsNumber(try note(Self.noteBook(carried: false))))
        #expect(try InvoiceBlockTests.source("InvoiceBlock.swift").contains(#"Shop.awaitsNumber(note) ? w.callIt("jp.cn_no_number")"#))
    }

    @Test("a write that failed opens nothing and says why; the second press numbers and opens it")
    func failedWriteThenSecondPress() async throws {
        try await withPerfBook(Self.noteBook()) { shop, url in
            let folder = url.deletingLastPathComponent().path
            let row = try #require(shop.orderRow("ORD-1"))
            let note = try #require(Shop.creditNote(in: row, id: "cn-a"))
            try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: folder)
            defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder) }
            await shop.showCreditNote("ORD-1", note: note, reprint: true)
            #expect(shop.creditPaper == nil)
            #expect(shop.moveProblem != nil)
            #expect(!Shop.hasOwnNumber(try Self.noteOnDisk(url)))

            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder)
            await shop.showCreditNote("ORD-1", note: note, reprint: true)
            #expect(shop.creditPaper?.number == "CN-\(Self.printYear)-0005")
            #expect(shop.moveProblem == nil)
        }
    }

    @Test("a counter nothing can count on from: nothing opens, and it says so")
    func unusableCounter() async throws {
        try await withPerfBook(Self.noteBook(next: 1e300)) { shop, _ in
            let row = try #require(shop.orderRow("ORD-1"))
            await shop.showCreditNote("ORD-1", note: try #require(Shop.creditNote(in: row, id: "cn-a")), reprint: true)
            #expect(shop.creditPaper == nil)
            #expect(shop.moveProblem == shop.words.callIt("mac.cn_counter_unreadable"))
        }
    }

    @Test("the note was taken off the job meanwhile: nothing opens, and it says so")
    func noteGone() async throws {
        try await withPerfBook(Self.noteBook()) { shop, url in
            let row = try #require(shop.orderRow("ORD-1"))
            let old = try #require(Shop.creditNote(in: row, id: "cn-a"))
            try JSONEncoder().encode(OrderToolsTests.book()).write(to: url)
            await shop.showCreditNote("ORD-1", note: old, reprint: true)
            #expect(shop.creditPaper == nil)
            #expect(shop.moveProblem == shop.words.callIt("mac.cn_gone"))
        }
    }

    @Test("a note from before numbering keeps CN-<job id>, and the counter doesn't move")
    func beforeNumbering() async throws {
        try await withPerfBook(Self.noteBook(carried: false)) { shop, url in
            let row = try #require(shop.orderRow("ORD-1"))
            await shop.showCreditNote("ORD-1", note: try #require(Shop.creditNote(in: row, id: "cn-a")), reprint: true)
            #expect(shop.creditPaper?.number == "CN-ORD-1")
            #expect(!Shop.hasOwnNumber(try Self.noteOnDisk(url)))
        }
    }

    /// The pane's own round trip, on a book on disk.
    @Test("a stored port that is no port survives a save of something else, and gives way to a typed one")
    func oddPortSurvives() async throws {
        var root = OrderToolsTests.book()
        root["settings"] = .object(["lanApi": .object(["enabled": .bool(false), "port": .number(8080.5),
                                                       "bindLan": .bool(false), "pin": .string("")])])
        try await withPerfBook(root) { shop, url in
            func lan() throws -> [String: JSONValue] {
                let book = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
                guard case .object(let l)? = Shop.settings(book)["lanApi"] else { return [:] }
                return l
            }
            func save(_ draft: OnlinePane.Draft, over original: OnlinePane.Draft) async {
                await shop.saveLanSettings(enabled: draft.enabled, port: draft.portToSave(opened: original), pin: "",
                                           bindLan: draft.bindLan,
                                           opened: Shop.lanForm(enabled: original.enabled, port: original.openedPort,
                                                                bindLan: original.bindLan, intakeQuote: nil))
            }
            let original = OnlinePane.Draft.read(shop.settingsDict, shop: shop)
            #expect(original.port == "8080.5")
            var draft = original
            draft.bindLan = true
            await save(draft, over: original)
            #expect(shop.settingsProblem == nil)
            let first = try lan()
            #expect(first["bindLan"] == .bool(true))
            #expect(first["port"] == .number(8080.5))
            draft.port = "3219"
            await save(draft, over: original)
            let second = try lan()
            #expect(second["port"] == .number(3219))
        }
    }
}
