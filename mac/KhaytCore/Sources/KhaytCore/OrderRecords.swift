import Foundation

// What the shared order rules hand back for the order editor, its history,
// voids, credit notes, RMAs and the job intake waiting list. Plain values:
// the rules are `lib/order-edit.js`, `lib/invoice-reversal.js`,
// `lib/reprint.js` and `lib/intake-queue.js`, run through `KhaytEngine`.

/// One edit in a job's `editHistory`, as `editLog` reads it.
public struct OrderEditEntry: Decodable, Sendable, Equatable, Identifiable {
    public struct Field: Decodable, Sendable, Equatable {
        public let field: String
        public let from: String
        public let to: String
    }
    public let id: String?
    public let at: String?
    public let fields: [Field]

    /// Stable enough for a list: the entry's own id, else its time and fields.
    public var listId: String { id ?? ((at ?? "") + fields.map(\.field).joined(separator: ",")) }
}

/// A job's way through the stages (`timeline`).
public struct OrderTimeline: Decodable, Sendable, Equatable {
    public struct Step: Decodable, Sendable, Equatable {
        public let status: String
        public let at: String
        /// How long the job sat in this stage, in milliseconds — up to the
        /// next step, or to now for the stage it is in.
        public let ms: Double
        public let current: Bool
        public let note: String?
    }
    public let steps: [Step]
    public let totalMs: Double
}

/// A void's answer: the job as it now stands, and the waste row to book.
public struct InvoiceVoided: Decodable, Sendable {
    public let ok: Bool
    public let error: String?
    public let order: JSONValue
    public let waste: JSONValue?
    /// The rule asked for the customer's page to be republished
    /// (`republish_portal`): what the job is billed or owes moved. Nil from an
    /// older bridge that did not say.
    public let republish: Bool?
}

/// What a void would book as waste.
public struct VoidMaterial: Decodable, Sendable, Equatable {
    public let weight: Double
    public let material: String
    public let loggable: Bool
}

/// What a credit note reverses (#3119, `creditNoteFigures`), as its paper prints it.
public struct CreditNoteFigures: Codable, Sendable, Equatable {
    public let net: Double
    public let vat: Double
    public let total: Double
    public let percent: Double
    public let mode: String
}

/// A credit note's ZATCA QR (`creditNoteQr`): not shown off ZATCA; refused
/// with what is missing; or the five tags' values for `zatcaPayload`.
public struct CreditNoteQr: Codable, Sendable, Equatable {
    public struct Fields: Codable, Sendable, Equatable {
        public let sellerName: String
        public let vatNumber: String
        public let timestamp: String
        public let total: String
        public let vatAmount: String
    }
    public let show: Bool
    public let ok: Bool?
    public let missing: [String]?
    public let fields: Fields?
    public init(show: Bool, ok: Bool?, missing: [String]?, fields: Fields?) {
        self.show = show; self.ok = ok; self.missing = missing; self.fields = fields
    }
}

/// What a credit note's paper is to work out for its host (#3119):
/// the seller and VAT number its QR states, the settings it is judged on
/// (the invoice's as issued), and `noQr` for a note issued without one.
public struct CreditNoteFactsAsk: Codable, Sendable, Equatable {
    public let sellerName: String
    public let vatNumber: String
    public let qrSettings: [String: JSONValue]
    public let noQr: Bool
    public init(sellerName: String, vatNumber: String, qrSettings: [String: JSONValue], noQr: Bool = false) {
        self.sellerName = sellerName; self.vatNumber = vatNumber; self.qrSettings = qrSettings; self.noQr = noQr
    }
}

/// What a credit note's paper said (#3119): whether it carries a stamp lib
/// reads, what it reverses, and its QR (the image is drawn by the host in
/// place of `CreditNotePrint.qrMarker`).
public struct CreditNotePrint: Decodable, Sendable, Equatable {
    public static let qrMarker = "<!--khayt-cn-qr-->"
    public let stamped: Bool
    public let figures: CreditNoteFigures
    public let qr: CreditNoteQr
}

/// A credit note's answer: the job, and the note pushed onto `creditNotes`.
public struct CreditIssued: Decodable, Sendable {
    public let ok: Bool
    public let error: String?
    public let order: JSONValue
    public let note: JSONValue?
    /// The rule asked for the customer's page to be republished
    /// (`republish_portal`): what the job is billed or owes moved. Nil from an
    /// older bridge that did not say.
    public let republish: Bool?
    /// The note's own number (`CN-{year}-{seq4}`, #3075), when one was allocated.
    public var number: String? = nil
    /// The shop's credit-note counter after the allocation, to write back.
    public var counter: JSONValue? = nil
    /// What is left to credit NOW, on a `changed` refusal (the sheet saw another figure, #3317) and on
    /// `no_amount`; nil otherwise.
    public var room: Double? = nil
}

/// The number a credit note prints (`lib/invoice-reversal.js creditNoteNumber`):
/// its own (`note.number`), or, for a note issued before notes were numbered,
/// `CN-` + the job's id, as its paper always said. Held to the lib by
/// `CreditNoteNumberVectorTests`.
public enum CreditNotes {
    public static func number(jobId: String, note: JSONValue?) -> String {
        if case .object(let n)? = note, case .string(let s)? = n["number"], !s.isEmpty { return s }
        return "CN-" + jobId
    }

    // MARK: - Numbering, native (lib/invoice-reversal.js, #3075)
    //
    // The same rules as `allocateCreditNoteNumber`, `renumberCreditNote` and
    // `ensureCreditNoteNumber`, in Swift so the Mac and the iPhone run them
    // without the engine. Held to test/fixtures/credit-note-number-vectors.json
    // by CreditNoteNumberVectorTests and NativeCreditNumberTests.

    /// The answer of a renumber or an ensure: the job as written, the number
    /// before (renumber), the number now, and the counter when it moved.
    public struct Numbered: Sendable {
        public let ok: Bool
        public let refused: String?
        public let order: JSONValue
        public let old: String?
        public let number: String?
        /// `{cnNumNext, cnNumYear}` to write back into settings; nil: untouched.
        public let counter: JSONValue?
    }

    /// JS `+v`, finite or 0 (the lib's `num`).
    static func jsNum(_ v: JSONValue?) -> Double {
        switch v {
        case .number(let n)?: return n.isFinite ? n : 0
        case .bool(let b)?: return b ? 1 : 0
        case .string(let s)?:
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            if t.isEmpty { return 0 }
            return Double(t).flatMap { $0.isFinite ? $0 : nil } ?? 0
        default: return 0
        }
    }

    /// JS truthiness of a stored field (`printedAt`, `sentAt`).
    static func truthy(_ v: JSONValue?) -> Bool {
        switch v {
        case .string(let s)?: return !s.isEmpty
        case .number(let n)?: return n != 0 && !n.isNaN
        case .bool(let b)?: return b
        case .object?, .array?: return true
        default: return false
        }
    }

    /// JS `String(x.id)` for the ids a note carries (strings, or numbers).
    static func idString(_ v: JSONValue?) -> String {
        switch v {
        case .string(let s)?: return s
        case .number(let n)?: return n == n.rounded() && abs(n) < 1e15 ? String(Int64(n)) : String(n)
        case .bool(let b)?: return b ? "true" : "false"
        case .null?: return "null"
        default: return "undefined"
        }
    }

    /// The highest `CN-{year}-{seq}` sequence in the book (0 when none).
    public static func highestSeq(_ book: [JSONValue], year: Int) -> Int {
        let prefix = "CN-\(year)-"
        var hi = 0
        for case .object(let o) in book {
            // An undone note's number stays used (`CreditNotesUndone`).
            for n in CreditNotesUndone.rows(o["creditNotes"]) + CreditNotesUndone.rows(o[CreditNotesUndone.key]) {
                guard case .string(let s)? = n["number"], s.hasPrefix(prefix) else { continue }
                let tail = s.dropFirst(prefix.count)
                guard !tail.isEmpty, tail.allSatisfy({ $0.isASCII && $0.isNumber }), let seq = Int(tail) else { continue }
                hi = max(hi, seq)
            }
        }
        return hi
    }

    /// `allocateCreditNoteNumber`: the next `CN-{year}-{seq4}`, moving the
    /// counter (it restarts in a new year) and past every number in the book.
    /// Nil, and nothing moved, when the counter or a number in the book is past
    /// what a `Double` counts exactly: a held figure there would be printed on
    /// a tax paper as its number.
    public static func allocate(_ counter: inout [String: JSONValue], year: Int, book: [JSONValue]) -> String? {
        let was = counter
        if counter["cnNumYear"] != .number(Double(year)) {
            counter["cnNumYear"] = .number(Double(year))
            counter["cnNumNext"] = .number(1)
        }
        let stored = jsNum(counter["cnNumNext"]).rounded(.down)
        let highest = highestSeq(book, year: year)
        guard stored < 9_007_199_254_740_991, highest < 9_007_199_254_740_991 else { counter = was; return nil }
        let next = max(Int(max(stored, 1)), highest + 1)
        counter["cnNumNext"] = .number(Double(next + 1))
        let digits = String(next)
        return "CN-\(year)-" + String(repeating: "0", count: max(0, 4 - digits.count)) + digits
    }

    static func counterValue(_ c: [String: JSONValue]) -> JSONValue {
        .object(["cnNumNext": c["cnNumNext"] ?? .null, "cnNumYear": c["cnNumYear"] ?? .null])
    }

    /// Where note `noteId` sits on the job, and the job's notes.
    static func find(_ order: JSONValue, _ noteId: String) -> (o: [String: JSONValue], notes: [JSONValue], at: Int)? {
        guard case .object(let o) = order, case .array(let notes)? = o["creditNotes"] else { return nil }
        guard let at = notes.firstIndex(where: { n in
            if case .object(let x) = n { return idString(x["id"]) == noteId }
            return false
        }) else { return nil }
        return (o, notes, at)
    }

    /// `renumberCreditNote`: "New number" for one note two computers both
    /// issued. Refused `out` once printed or sent, `gone` when not on the job.
    /// The new number is from the note's OWN year; another year's counter is a
    /// scratch copy, so this year's is not moved (and nil comes back).
    public static func renumber(order: JSONValue, noteId: String, counter: [String: JSONValue],
                                book: [JSONValue], thisYear: Int) -> Numbered {
        guard let (o, notes, at) = find(order, noteId), case .object(var n) = notes[at] else {
            return Numbered(ok: false, refused: "gone", order: order, old: nil, number: nil, counter: nil)
        }
        if truthy(n["printedAt"]) || truthy(n["sentAt"]) {
            return Numbered(ok: false, refused: "out", order: order, old: nil, number: nil, counter: nil)
        }
        let old = number(jobId: idString(o["id"]), note: notes[at])
        var year = thisYear
        // /^CN-(\d{4})-/ — "CN-2026-" is enough.
        if old.hasPrefix("CN-"), old.count >= 8 {
            let y = old.dropFirst(3).prefix(4)
            if y.count == 4, y.allSatisfy({ $0.isASCII && $0.isNumber }),
               old.dropFirst(7).first == "-", let parsed = Int(y) { year = parsed }
        }
        let live = counter["cnNumYear"] == .number(Double(year))
        var c = live ? counter : ["cnNumYear": .number(Double(year)), "cnNumNext": .number(1)]
        let before = counterValue(counter)
        guard let fresh = allocate(&c, year: year, book: book) else {
            return Numbered(ok: false, refused: "counter", order: order, old: nil, number: nil, counter: nil)
        }
        n["number"] = .string(fresh)
        var written = notes
        written[at] = .object(n)
        var job = o
        job["creditNotes"] = .array(written)
        let moved = live && counterValue(c) != before
        return Numbered(ok: true, refused: nil, order: .object(job), old: old, number: fresh,
                        counter: moved ? counterValue(c) : nil)
    }

    /// `ensureCreditNoteNumber`: a CARRIED note (a split's share) is numbered
    /// at its first print or send; any other note is left as it is. `number`
    /// is what it prints either way.
    public static func ensure(order: JSONValue, noteId: String, counter: [String: JSONValue],
                              year: Int, book: [JSONValue]) -> Numbered {
        guard let (o, notes, at) = find(order, noteId), case .object(var n) = notes[at] else {
            return Numbered(ok: false, refused: "gone", order: order, old: nil, number: nil, counter: nil)
        }
        let has: Bool = { if case .string(let s)? = n["number"] { return !s.isEmpty }; return false }()
        guard n["carried"] == .bool(true), !has else {
            return Numbered(ok: true, refused: nil, order: order, old: nil,
                            number: number(jobId: idString(o["id"]), note: notes[at]), counter: nil)
        }
        var c = counter
        guard let fresh = allocate(&c, year: year, book: book) else {
            return Numbered(ok: false, refused: "counter", order: order, old: nil, number: nil, counter: nil)
        }
        n["number"] = .string(fresh)
        var written = notes
        written[at] = .object(n)
        var job = o
        job["creditNotes"] = .array(written)
        return Numbered(ok: true, refused: nil, order: .object(job), old: nil, number: fresh, counter: counterValue(c))
    }
}

/// An RMA recorded on a job, and what a linked reprint should cost.
public struct RmaOpened: Decodable, Sendable {
    public let order: JSONValue
    /// `shop` or `billable` when the resolution is a reprint, else nil.
    public let reprintCost: String?
}

/// The intake funnel's figures.
public struct IntakeFunnel: Decodable, Sendable, Equatable {
    public let total: Int
    public let active: Int
    public let converted: Int
    public let declined: Int
    public let convertedPct: Double
    public let pipeline: Double
}

/// An enquiry saved, or why not (`project_required`, `gone`).
public struct IntakeSaved: Decodable, Sendable {
    public let ok: Bool
    public let error: String?
    public let list: [JSONValue]?
    public let item: JSONValue?
}

/// An enquiry turned into work: both lists afterwards, the customer it is
/// for (and the record to add when there was none), and the job's note.
public struct IntakePromoted: Decodable, Sendable {
    public let list: [JSONValue]
    public let history: [JSONValue]
    public let item: JSONValue
    public let clientId: String?
    public let createdClient: JSONValue?
    public let note: String
}
