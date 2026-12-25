import Foundation
import Testing
@testable import KhaytCore

/// `CreditNotes.allocate / renumber / ensure` are the lib's credit-note
/// numbering rules in Swift (#3075; native so the Mac and the iPhone run them
/// without the engine). Each case runs BOTH: the Swift, and
/// `lib/invoice-reversal.js` loaded on its own, on the same book and counter,
/// and the two must agree on the number, the job and the counter.
@Suite struct NativeCreditNumberTests {

    static func runtime() throws -> JSRuntime {
        try JSRuntime(modules: ["tax", "currencies", "invoice-reversal"])
    }

    static func note(_ id: String, number: String? = nil, carried: Bool = false,
                     printedAt: String? = nil, sentAt: String? = nil) -> JSONValue {
        var n: [String: JSONValue] = ["id": .string(id), "amount": .number(10)]
        if let number { n["number"] = .string(number) }
        if carried { n["carried"] = .bool(true) }
        if let printedAt { n["printedAt"] = .string(printedAt) }
        if let sentAt { n["sentAt"] = .string(sentAt) }
        return .object(n)
    }
    static func job(_ id: String, _ notes: [JSONValue]) -> JSONValue {
        .object(["id": .string(id), "price": .number(100), "creditNotes": .array(notes)])
    }

    /// A book with numbers in two years, a gap, a non-standard one and a legacy note.
    static let book: [JSONValue] = [
        job("J1", [note("a", number: "CN-2026-0003"), note("b", number: "CN-2026-0007"), note("old")]),
        job("J2", [note("c", number: "CN-2025-0041"), note("d", number: "CN-2026-x9"),
                   note("e", carried: true), note("f", number: "CN-2026-0002", printedAt: "2026-11-01"),
                   note("g", number: "CN-2025-0041", sentAt: "2026-02-02")]),
    ]

    static let counters: [[String: JSONValue]] = [
        [:],
        ["cnNumYear": .number(2026), "cnNumNext": .number(3)],
        ["cnNumYear": .number(2026), "cnNumNext": .number(20)],
        ["cnNumYear": .number(2025), "cnNumNext": .number(99)],
        ["cnNumYear": .string("2026"), "cnNumNext": .number(5)],
        ["cnNumYear": .number(2026), "cnNumNext": .string("12")],
        ["cnNumYear": .number(2026), "cnNumNext": .number(0.5)],
    ]

    @Test("allocate: the same number and counter as the lib, for every counter and year")
    func allocateMatches() throws {
        let js = try Self.runtime()
        for counter in Self.counters {
            for year in [2025, 2026, 2027] {
                var mine = counter
                let n = try #require(CreditNotes.allocate(&mine, year: year, book: Self.book))
                struct Out: Decodable { let n: String; let c: JSONValue }
                let theirs = try js.call2("""
                    (function (c, y, b) { var n = KhaytInvoiceReversal.allocateCreditNoteNumber(c, y, b);
                      return { n: n, c: { cnNumNext: c.cnNumNext, cnNumYear: c.cnNumYear } }; })(ARG0, ARG1, ARG2)
                    """, [.object(counter), .number(Double(year)), .array(Self.book)], as: Out.self)
                #expect(n == theirs.n, "\(counter) \(year): \(n) vs \(theirs.n)")
                #expect(CreditNotes.counterValue(mine) == theirs.c, "\(counter) \(year): counter")
            }
        }
    }

    @Test("a counter that is no figure to count from: refused, and nothing is written")
    func absurdCounter() {
        let absurd: [String: JSONValue] = ["cnNumYear": .number(2026), "cnNumNext": .number(1e300)]
        var c = absurd
        #expect(CreditNotes.allocate(&c, year: 2026, book: Self.book) == nil)
        #expect(c == absurd)
        let one = CreditNotes.renumber(order: Self.book[0], noteId: "a", counter: absurd, book: Self.book, thisYear: 2026)
        #expect(!one.ok && one.refused == "counter" && one.order == Self.book[0])
        let carried = CreditNotes.ensure(order: Self.book[1], noteId: "e", counter: absurd, year: 2026, book: Self.book)
        #expect(!carried.ok && carried.refused == "counter" && carried.order == Self.book[1])
        // Below zero counts from the book, as the lib does.
        var low: [String: JSONValue] = ["cnNumYear": .number(2026), "cnNumNext": .number(-1e300)]
        #expect(CreditNotes.allocate(&low, year: 2026, book: Self.book) == "CN-2026-0008")
        // A number in the book that nothing can follow.
        var fresh: [String: JSONValue] = [:]
        let full = Self.job("J9", [Self.note("z", number: "CN-2026-9223372036854775807")])
        #expect(CreditNotes.allocate(&fresh, year: 2026, book: [full]) == nil)
    }

    @Test("renumber: the same answer as the lib (out, gone, own year, counter moved or not)")
    func renumberMatches() throws {
        let js = try Self.runtime()
        for (j, noteId) in [(0, "a"), (0, "b"), (0, "old"), (1, "c"), (1, "d"), (1, "e"), (1, "f"), (1, "g"), (1, "nope")] {
            for counter in Self.counters {
                let mine = CreditNotes.renumber(order: Self.book[j], noteId: noteId, counter: counter,
                                                book: Self.book, thisYear: 2026)
                struct Out: Decodable { let ok: Bool; let refused: String?; let order: JSONValue
                                        let old: String?; let number: String?; let counter: JSONValue? }
                // The year a note with no CN-yyyy number falls back to is the
                // host's; pinned to 2026 on both sides.
                let theirs = try js.call2("""
                    (function (o, id, c, b) { var R = KhaytInvoiceReversal, RealDate = Date;
                      Date = function () { return new RealDate('2026-06-01T12:00:00Z'); };
                      var before = JSON.stringify([c.cnNumNext, c.cnNumYear]);
                      try { var r = R.renumberCreditNote(o, id, c, b); } finally { Date = RealDate; }
                      var moved = JSON.stringify([c.cnNumNext, c.cnNumYear]) !== before;
                      return { ok: !!r.ok, refused: r.refused || null, order: o, old: r.old || null,
                        number: r.number || null,
                        counter: r.ok && moved ? { cnNumNext: c.cnNumNext, cnNumYear: c.cnNumYear } : null };
                    })(ARG0, ARG1, ARG2, ARG3)
                    """, [Self.book[j], .string(noteId), .object(counter), .array(Self.book)], as: Out.self)
                let w = "\(noteId) with \(counter)"
                #expect(mine.ok == theirs.ok && mine.refused == theirs.refused, "\(w): \(mine.refused ?? "ok")")
                #expect(mine.number == theirs.number && mine.old == theirs.old, "\(w): \(mine.number ?? "-")")
                #expect(mine.counter == theirs.counter, "\(w): counter")
                if theirs.ok { #expect(mine.order == theirs.order, "\(w): the job as written") }
            }
        }
    }

    @Test("ensure: only a carried note without a number is numbered, as the lib does")
    func ensureMatches() throws {
        let js = try Self.runtime()
        for (j, noteId) in [(0, "a"), (0, "old"), (1, "e"), (1, "f"), (1, "nope")] {
            for counter in Self.counters {
                let mine = CreditNotes.ensure(order: Self.book[j], noteId: noteId, counter: counter,
                                              year: 2026, book: Self.book)
                struct Out: Decodable { let ok: Bool; let refused: String?; let order: JSONValue
                                        let number: String?; let counter: JSONValue? }
                let theirs = try js.call2("""
                    (function (o, id, c, y, b) { var R = KhaytInvoiceReversal;
                      var n = (o.creditNotes || []).filter(function (x) { return x && String(x.id) === String(id); })[0];
                      if (!n) return { ok: false, refused: 'gone', order: o, number: null, counter: null };
                      var had = n.number, number = R.ensureCreditNoteNumber(o, n, c, b, y);
                      return { ok: true, refused: null, order: o, number: number,
                        counter: n.number !== had ? { cnNumNext: c.cnNumNext, cnNumYear: c.cnNumYear } : null };
                    })(ARG0, ARG1, ARG2, ARG3, ARG4)
                    """, [Self.book[j], .string(noteId), .object(counter), .number(2026), .array(Self.book)],
                    as: Out.self)
                let w = "\(noteId) with \(counter)"
                #expect(mine.ok == theirs.ok && mine.refused == theirs.refused, "\(w)")
                #expect(mine.number == theirs.number, "\(w): \(mine.number ?? "-") vs \(theirs.number ?? "-")")
                #expect(mine.counter == theirs.counter, "\(w): counter")
                #expect(mine.order == theirs.order, "\(w): the job as written")
            }
        }
    }

    @Test("the app numbers credit notes natively: no engine call, no JavaScript crossing")
    func noCrossing() throws {
        let sources = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources")
        let engine = try String(contentsOf: sources.appending(path: "KhaytCore/KhaytEngine.swift"), encoding: .utf8)
        #expect(!engine.contains("R.renumberCreditNote("), "renumbering crosses into JavaScript again")
        #expect(!engine.contains("R.ensureCreditNoteNumber("), "numbering a carried note crosses into JavaScript again")
        let app = try String(contentsOf: sources.appending(path: "KhaytApp/Shop+OrderTools.swift"), encoding: .utf8)
        #expect(app.contains("CreditNotes.renumber(") && app.contains("CreditNotes.ensure("))
    }
}
