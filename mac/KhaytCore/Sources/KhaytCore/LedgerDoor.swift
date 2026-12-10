import Foundation

/// THE DOORS (Mac audit M3, Dec 10): what a write from ANOTHER device may add to this book.
///
/// A phone's LAN write (`POST /api/store/deltas`) and the cloud pull carry stock rows, and records of
/// every kind, into this book. Two rules judge them here, natively, the twins of lib/:
///
/// - **The ledger door** (lib/stock-ledger.js `doorCheck`, `validateSuperseded`): each `stockMoves` row
///   by `StockLedger.validate`, each `stockSuperseded` stub by `validateSuperseded`, and each row's JSON
///   held to `rowBytes`. A LAN write (`.refuse`) over a cap is refused whole (413 `ledger-too-large`),
///   never trimmed; the cloud pull (`.quarantine`, the server's whole book every round, where a refusal
///   would refuse every round for ever) skips the row and names it `too_large`. Both name every row they
///   leave out.
/// - **The id door** (lib/store-validate.js `isSafeRecordId`): a record or tombstone whose id is not
///   1–200 UTF-16 units without control characters or `< > " ' \` & \` is left out, named `unsafe_id`.
///
/// A device's own book on load is NOT judged: it stays carried whole (ledger Phase 0.2).
/// Held to test/fixtures/stock-ledger-door-vectors.json and test/fixtures/safe-record-id-vectors.json.
public enum LedgerDoor {
    public static let ledger: Set<String> = ["stockMoves", "stockSuperseded"]
    /// Ledger rows per collection in one LAN write (lib DOOR_MAX_ROWS).
    public static let maxRows = 50_000
    /// UTF-8 bytes of one row's JSON (lib DOOR_ROW_BYTES = COVERS_CAP × 512).
    public static let rowBytes = StockLedger.coversCap * 512

    public enum Mode: Sendable { case refuse, quarantine }

    /// A row left out, as the reply names it: `{collection, id, reason}`, id nil when the row has none.
    public struct Refused: Equatable, Sendable {
        public let collection: String
        public let id: String?
        public let reason: String
        public init(collection: String, id: String?, reason: String) {
            self.collection = collection; self.id = id; self.reason = reason
        }
        public var json: JSONValue {
            .object(["collection": .string(collection), "id": id.map(JSONValue.string) ?? .null, "reason": .string(reason)])
        }
    }

    public enum Verdict: Equatable, Sendable {
        /// What may be applied (other collections untouched), and every ledger row left out.
        case ok(kept: [JSONValue], refused: [Refused])
        /// A cap passed in `.refuse`: nothing of the write is applied.
        case tooLarge(collection: String)
    }

    /// Judge the ledger rows of one incoming write. `deltas`: `[{collection, record}]`. `maxRows` is the
    /// per-collection count in `.refuse` (nil: `maxRows`); `.quarantine` has none.
    public static func check(_ deltas: [JSONValue], mode: Mode, maxRows: Int? = nil) -> Verdict {
        let cap: Int? = mode == .quarantine ? nil : (maxRows.flatMap { $0 > 0 ? $0 : nil } ?? Self.maxRows)
        if let cap {
            var counts: [String: Int] = [:]
            for d in deltas { if let c = collection(d), ledger.contains(c) { counts[c, default: 0] += 1 } }
            // lib's order: stockMoves, then stockSuperseded.
            for c in ["stockMoves", "stockSuperseded"] where (counts[c] ?? 0) > cap { return .tooLarge(collection: c) }
        }
        var kept: [JSONValue] = []
        var refused: [Refused] = []
        for d in deltas {
            guard let c = collection(d), ledger.contains(c) else { kept.append(d); continue }
            let record: JSONValue = { if case .object(let o) = d { return o["record"] ?? .null }; return .null }()
            let big = jsonBytes(record) > rowBytes
            if big, mode == .refuse { return .tooLarge(collection: c) }
            let why = big ? "too_large" : c == "stockMoves" ? StockLedger.validate(record) : validateSuperseded(record)
            if let why {
                refused.append(Refused(collection: c, id: idOf(record), reason: why))
                continue
            }
            kept.append(d)
        }
        return .ok(kept: kept, refused: refused)
    }

    /// The cloud's whole book with its ledger rows judged in `.quarantine`: what may be merged, and every
    /// row left out. Pure, and used ONLY for what this Mac takes in or compares against: never as the
    /// base of a push, so a row skipped here is never deleted from the cloud by this Mac.
    public static func quarantineBook(_ book: [String: JSONValue]) -> (book: [String: JSONValue], refused: [Refused]) {
        var out = book
        var refused: [Refused] = []
        for c in ["stockMoves", "stockSuperseded"] {
            guard case .array(let rows)? = book[c] else { continue }
            let deltas = rows.map { JSONValue.object(["collection": .string(c), "record": $0]) }
            guard case .ok(let kept, let left) = check(deltas, mode: .quarantine) else { continue }
            guard !left.isEmpty else { continue }
            out[c] = .array(kept.compactMap { d in if case .object(let o) = d { return o["record"] }; return nil })
            refused += left
        }
        return (out, refused)
    }

    /// A stub (lib `validateSuperseded`): an object with a non-empty string `id` (its sync key) and `of`.
    public static func validateSuperseded(_ v: JSONValue) -> String? {
        guard case .object(let s) = v else { return "not_object" }
        guard case .string(let id)? = s["id"], !id.isEmpty else { return "bad_id" }
        guard case .string(let of)? = s["of"], !of.isEmpty else { return "bad_of" }
        return nil
    }

    // MARK: - Ids (lib/store-validate.js isSafeRecordId)

    public static let safeIdMax = 200

    /// `quarantineBook`, off the caller's actor: a pull of 20,000 rows is judged on the cooperative
    /// pool, never on the main actor (#3237 review MED 3).
    public static func quarantined(_ book: [String: JSONValue]) async -> (book: [String: JSONValue], refused: [Refused]) {
        let out = quarantineBook(book)
        return (out.book, out.refused)
    }

    /// 1–200 UTF-16 units (JavaScript's `.length`), none of them a control character (U+0000–U+001F,
    /// U+007F) or `< > " ' \` & \`.
    public static func isSafeRecordId(_ v: JSONValue?) -> Bool {
        guard case .string(let id)? = v else { return false }
        let n = id.utf16.count
        guard n > 0, n <= safeIdMax else { return false }
        return !id.unicodeScalars.contains { u in
            u.value <= 0x1F || u.value == 0x7F || "<>\"'`&\\".unicodeScalars.contains(u)
        }
    }

    // MARK: - Helpers

    static func collection(_ d: JSONValue) -> String? {
        guard case .object(let o) = d, case .string(let c)? = o["collection"] else { return nil }
        return c
    }

    /// An id as a reply names it: a string, cut to 64 UTF-16 units as the cloud inbox cuts it, or nil.
    /// Never more than 64: a cut that would split a surrogate pair stops one unit short (63), where
    /// JavaScript's slice would leave half a character (#3237 review LOW).
    public static func idForReply(_ v: JSONValue?) -> String? {
        guard case .string(let id)? = v else { return nil }
        if id.utf16.count <= 64 { return id }
        return String(id.utf16.prefix(64)) ?? String(id.utf16.prefix(63)) ?? ""
    }

    static func idOf(_ r: JSONValue) -> String? {
        guard case .object(let o) = r, case .string(let id)? = o["id"] else { return nil }
        return id
    }

    /// The UTF-8 length of the row's JSON as JSON.stringify writes it: compact, strings escaped as
    /// JavaScript escapes them, numbers as JavaScript writes them (1e+21, not JSONEncoder's 1e+16 or
    /// 0.1 as 0.10000000000000001; #3237 review LOW). `StockLedger.canonical` is that writer; it sorts
    /// keys, which moves no byte. No encoder per row (#3237 review MED 3).
    static func jsonBytes(_ v: JSONValue) -> Int {
        StockLedger.canonical(v).utf8.count
    }
}
