import Testing
@testable import KhaytCore

/// The counters after a restore, and the mark of an erase: the rules on their own.
struct NumberCountersTests {
    typealias Book = [String: JSONValue]

    static func book(_ settings: Book, _ jobs: [Book] = []) -> Book {
        ["settings": .object(settings), "printLog": .array(jobs.map(JSONValue.object))]
    }
    static func after(_ restored: Book, _ replaced: Book, year: Int = 2026) -> Book {
        guard case .object(let s)? = NumberCounters.afterRestore(restored, over: replaced, year: year)["settings"] else { return [:] }
        return s
    }

    @Test("a restore never moves a counter back; a later year wins over a higher count")
    func later() {
        let old = Self.book(["invNumNext": .number(10), "invNumYear": .number(2026), "quoteNumNext": .number(90), "quoteNumYear": .number(2025),
                             "cnNumNext": .number(3), "cnNumYear": .number(2026)])
        let now = Self.book(["invNumNext": .number(25), "invNumYear": .number(2026), "quoteNumNext": .number(4), "quoteNumYear": .number(2026),
                             "cnNumNext": .number(2), "cnNumYear": .number(2026)])
        let s = Self.after(old, now)
        #expect(s["invNumNext"] == .number(25))
        #expect(s["quoteNumNext"] == .number(4) && s["quoteNumYear"] == .number(2026))
        #expect(s["cnNumNext"] == .number(3))
    }

    @Test("past every number of either book: given, voided, replaced, on a job's own id, and a credit note's")
    func caughtUp() {
        let old = Self.book(["invNumNext": .number(2), "invNumYear": .number(2026)], [["id": .string("INV-2026-0007-a1b2")]])
        let jobs: [Book] = [["id": .string("x"), "invoiceNumber": .string("INV-2026-0012")],
                            ["id": .string("y"), "voidedNumbers": .array([.object(["number": .string("INV-2026-0031")])])],
                            ["id": .string("QUO-2026-0009")],
                            ["id": .string("INV-2026-1766650000000")]]
        let s = Self.after(old, Self.book([:], jobs))
        #expect(s["invNumNext"] == .number(32), "a phone's own id is no number")
        #expect(s["quoteNumNext"] == .number(10))
        // A new year's numbers, and a counter still in the old one.
        let turned = Self.after(old, Self.book([:], [["id": .string("z"), "invoiceNumber": .string("INV-2027-0002")]]), year: 2027)
        #expect(turned["invNumNext"] == .number(3) && turned["invNumYear"] == .number(2027))
    }

    @Test("a format without the year is one series, and the shop's own prefix is read")
    func oneSeries() {
        let old = Self.book(["invNumFormat": .string("{prefix}/{seq4}"), "invNumPrefix": .string("KH"), "invNumNext": .number(5), "invNumYear": .number(2026)])
        #expect(Self.after(old, Self.book(["invNumNext": .number(60), "invNumYear": .number(2025)]))["invNumNext"] == .number(60))
        #expect(Self.after(old, Self.book([:], [["id": .string("a"), "invoiceNumber": .string("KH/0088")]]))["invNumNext"] == .number(89))
        #expect(NumberCounters.seq("KH/0088x", format: "{prefix}/{seq4}", prefix: "KH", year: 2026) == nil)
    }

    @Test("nothing to say about counters: the settings stay as they are; ZATCA's count only goes up")
    func untouched() {
        let plain: Book = ["currency": .string("SAR")]
        #expect(Self.after(Self.book(plain), Self.book([:])) == plain)
        let old = Self.book(["zatcaPhase2": .object(["invoiceCounter": .number(4), "device": .string("a")])])
        let now = Self.book(["zatcaPhase2": .object(["invoiceCounter": .number(9)])])
        #expect(Self.after(old, now)["zatcaPhase2"] == .object(["invoiceCounter": .number(9), "device": .string("a")]))
    }

    @Test("ZATCA's last hash comes from the book whose count is higher, never from the other")
    func hashWithItsCount() {
        func book(_ count: Double, _ hash: String?) -> Book {
            var z: Book = ["invoiceCounter": .number(count)]
            if let hash { z["lastInvoiceHash"] = .string(hash) }
            return Self.book(["zatcaPhase2": .object(z)])
        }
        #expect(Self.after(book(40, "h40"), book(45, "h45"))["zatcaPhase2"] == .object(["invoiceCounter": .number(45), "lastInvoiceHash": .string("h45")]))
        #expect(Self.after(book(45, "h45"), book(40, "h40"))["zatcaPhase2"] == .object(["invoiceCounter": .number(45), "lastInvoiceHash": .string("h45")]))
        #expect(Self.after(book(40, "h40"), book(45, nil))["zatcaPhase2"] == .object(["invoiceCounter": .number(45)]), "h40 is not invoice 45's")
    }

    @Test("a merge that drops the mark gets it back; the one that took the name wins; other deletions have none")
    func marks() {
        func tomb(_ list: String, _ full: Bool?) -> JSONValue {
            var t: Book = ["id": .string("C"), "collection": .string(list), "rev": .number(1), "deletedAt": .string("2026-12-25")]
            if let full { t["erased"] = .object(["at": .string("2026-12-25"), "full": .bool(full), "name": .string("Nouf")]) }
            return .object(t)
        }
        var book: Book = ["tombstones": .array([tomb("clients", nil), tomb("printLog", nil)])]
        ErasedMark.carry(from: [["tombstones": .array([tomb("clients", false)])], ["tombstones": .array([tomb("clients", true)])]], into: &book)
        #expect(ErasedMark.marks(book) == ["C": .init(at: "2026-12-25", full: true)])
        ErasedMark.carry(from: [["tombstones": .array([tomb("clients", false)])]], into: &book)
        #expect(ErasedMark.marks(book)["C"]?.full == true)
        guard case .array(let rows)? = book["tombstones"], case .object(let kept)? = rows.first else { Issue.record("no rows"); return }
        #expect(kept["erased"] == .object(["at": .string("2026-12-25"), "full": .bool(true)]), "two fields, never a name")
        #expect(rows.last == tomb("printLog", nil))
    }
}
