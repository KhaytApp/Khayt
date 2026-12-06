import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// `test/fixtures/credit-note-number-vectors.json` (#3075, written from
/// lib/invoice-reversal.js) through the MAC'S issue path: `Shop.applyCredit`,
/// the write the Mac's credit-note sheet runs, then `CreditNotes.number`, what
/// the Mac prints. Each note gets its own CN-{year}-{seq4}, the shop's counter
/// is kept in settings, and an older note keeps printing CN-<job id>.
@MainActor
struct CreditNoteNumberVectorTests {

    static func file() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/credit-note-number-vectors.json")
        guard case .object(let o) = try JSONValue.decode(JSONValue.self, from: Data(contentsOf: url)) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return o
    }

    static func printedAll(_ root: [String: JSONValue]) -> [String] {
        Shop.rows(root, "printLog").flatMap { row -> [String] in
            guard case .object(let o) = row, let id = Shop.recordId(row),
                  case .array(let notes)? = o["creditNotes"] else { return [] }
            return notes.map { CreditNotes.number(jobId: id, note: $0) }
        }
    }

    @Test("every story: the number each note gets, what it prints, and the shop's counter after")
    func stories() async throws {
        let engine = try KhaytEngine()
        guard case .array(let vectors)? = try Self.file()["vectors"] else { Issue.record("no vectors"); return }
        #expect(vectors.count >= 5)
        for case .object(let v) in vectors {
            let name: String = { if case .string(let s)? = v["name"] { return s }; return "?" }()
            guard case .array(let book)? = v["book"], case .array(let steps)? = v["steps"] else { continue }
            var root: [String: JSONValue] = ["printLog": .array(book), "settings": v["settings"] ?? .object([:])]
            for (i, step) in steps.enumerated() {
                guard case .object(let st) = step, case .string(let job)? = st["job"],
                      case .number(let amount)? = st["amount"], case .number(let year)? = st["year"] else { continue }
                var c = DateComponents(); c.year = Int(year); c.month = 6; c.day = 15; c.hour = 12
                let now = Calendar.book.date(from: c) ?? Date()
                let out = try await Shop.applyCredit(&root, id: job, amount: amount, reason: "x", engine: engine,
                                                     now: now, noteId: "cn-\(i)", nothing: "none", gone: "gone",
                                                     year: Int(year))
                let note = try #require(out.note)
                if case .object(let n) = note { #expect(n["number"] == st["number"], "\(name), step \(i + 1): number") }
                #expect(.string(CreditNotes.number(jobId: job, note: note)) == st["printed"], "\(name), step \(i + 1): printed")
                if case .object(let want)? = st["settingsAfter"] {
                    let s = Shop.settings(root)
                    for (k, val) in want { #expect(s[k] == val, "\(name), step \(i + 1): settings.\(k)") }
                }
            }
            if case .array(let after)? = v["printedAfter"] {
                #expect(Self.printedAll(root).map(JSONValue.string) == after, "\(name): every note's number")
            }
        }
    }

    @Test("two devices: the shared number is found; the printed note is never renumbered; the unprinted one is")
    func twoDevices() async throws {
        let engine = try KhaytEngine()
        func note(_ id: String, printed: Bool) -> JSONValue {
            var n: [String: JSONValue] = ["id": .string(id), "amount": .number(50), "number": .string("CN-2026-0001"),
                                          "issuedAt": .string("2026-06-01T10:00:00.000Z")]
            if printed { n["printedAt"] = .string("2026-06-01T11:00:00.000Z") }
            return .object(n)
        }
        let book: [JSONValue] = [
            .object(["id": .string("J1"), "price": .number(1000), "status": .string("delivered"),
                     "creditNotes": .array([note("cn-a", printed: true)])]),
            .object(["id": .string("J2"), "price": .number(1000), "status": .string("delivered"),
                     "creditNotes": .array([note("cn-b", printed: false)])]),
        ]
        let groups = try await engine.duplicateNumbers(orders: book, settings: [:]).filter { $0.kind == "credit_note" }
        let g = try #require(groups.first)
        #expect(g.number == "CN-2026-0001")
        #expect(g.jobs.map(\.noteId) == ["cn-a", "cn-b"])
        #expect(g.jobs.map(\.sent) == [true, false])
        // Native, as the app calls it (CreditNotes, no engine hop).
        let printed = CreditNotes.renumber(order: book[0], noteId: "cn-a", counter: [:], book: book, thisYear: 2026)
        #expect(!printed.ok && printed.refused == "out", "a printed note is never renumbered")
        let unprinted = CreditNotes.renumber(order: book[1], noteId: "cn-b", counter: [:], book: book, thisYear: 2026)
        #expect(unprinted.ok && unprinted.old == "CN-2026-0001" && unprinted.number == "CN-2026-0002")
    }

    @Test("undoing a credit note never frees its number: the next note takes the one after")
    func undoKeepsTheNumberSpent() async throws {
        let engine = try KhaytEngine()
        var root: [String: JSONValue] = ["printLog": .array([.object(["id": .string("J1"), "price": .number(1000),
                                                                      "status": .string("delivered")])]),
                                         "settings": .object([:])]
        var c = DateComponents(); c.year = 2026; c.month = 6; c.day = 15
        let now = Calendar.book.date(from: c) ?? Date()
        let first = try await Shop.applyCredit(&root, id: "J1", amount: 100, reason: "x", engine: engine, now: now,
                                               noteId: "a", nothing: "none", gone: "gone", year: 2026)
        // Edit ▸ Undo puts the job back as it was: the note goes, the counter stays.
        _ = Shop.undoing(first.undo, in: &root)
        #expect(Self.printedAll(root).isEmpty)
        #expect(Shop.settings(root)["cnNumNext"] == .number(2))
        let second = try await Shop.applyCredit(&root, id: "J1", amount: 100, reason: "x", engine: engine, now: now,
                                                noteId: "b", nothing: "none", gone: "gone", year: 2026)
        #expect(CreditNotes.number(jobId: "J1", note: second.note) == "CN-2026-0002", "the undone note's number was reused")
    }

    @Test("a credit with no room left allocates no number")
    func refusedSpendsNothing() async throws {
        let engine = try KhaytEngine()
        var root: [String: JSONValue] = ["printLog": .array([.object(["id": .string("J1"), "price": .number(100),
                                                                      "status": .string("delivered")])]),
                                         "settings": .object([:])]
        var c = DateComponents(); c.year = 2026; c.month = 6; c.day = 15
        let now = Calendar.book.date(from: c) ?? Date()
        _ = try await Shop.applyCredit(&root, id: "J1", amount: 100, reason: "x", engine: engine, now: now,
                                       noteId: "a", nothing: "none", gone: "gone", year: 2026)
        await #expect(throws: Shop.MoveRefused.self) {
            _ = try await Shop.applyCredit(&root, id: "J1", amount: 1, reason: "x", engine: engine, now: now,
                                           noteId: "b", nothing: "none", gone: "gone", year: 2026)
        }
        #expect(Shop.settings(root)["cnNumNext"] == .number(2), "a refused note took a number")
    }
}
