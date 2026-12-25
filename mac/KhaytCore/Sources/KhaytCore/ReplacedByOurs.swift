import Foundation

/// Another device's edit that this book's newer copy replaced: `lib/sync.js replacedByOurs`,
/// `refusedByDelete` and `replacedOverWifi`, held to `test/fixtures/replaced-by-ours-vectors.json`.
///
/// Which copy wins does not change here. This only answers whether the win cost another device an edit,
/// and which payments and refunds that edit held that ours lacks. The money is a QUESTION for the shop
/// and is never added to the job: a payment somebody took off here looks exactly the same.
public enum ReplacedByOurs {
    public typealias Record = [String: JSONValue]

    /// A payment or refund, in the job's own currency.
    public struct Money: Hashable, Sendable, Codable {
        public let type: String
        public let amount: Double
        public let at: String?
        public let method: String?
        public init(type: String, amount: Double, at: String?, method: String?) {
            self.type = type; self.amount = amount; self.at = at; self.method = method
        }
    }

    /// `key` names the edit, so it is said once however often it comes back.
    public struct Lost: Equatable, Sendable {
        public let key: String
        public let money: [Money]
        public init(key: String, money: [Money]) { self.key = key; self.money = money }
    }

    public struct OverWifi: Equatable, Sendable {
        public let id: String
        public let lost: Lost
        public let theirs: Record
        public let ours: Record
    }

    // MARK: - The three questions

    /// `base`: the version both sides last agreed on, nil when nobody knows. `held`: true when this book
    /// once held exactly `theirs`, false when it held ANOTHER copy under that version, nil when unknown.
    public static func lost(ours: Record, theirs: Record, collection: String, base: Double?, held: Bool?) -> Lost? {
        guard held != true else { return nil }
        let print = fingerprint(theirs, collection)
        guard !StockLedger.eq(print, fingerprint(ours, collection)) else { return nil }
        if let base, rev(theirs) <= base, held != false { return nil }
        let money = collection == "printLog" ? missing(from: rows(ours), in: theirs) : []
        if base == nil, money.isEmpty { return nil }
        return Lost(key: key(theirs, collection, print), money: money)
    }

    /// The same question for a record deleted here. `had`: the job's money when it was deleted; nil, not
    /// known, names all of theirs.
    public static func refused(byDeleteAt tombRev: Double, theirs: Record, collection: String, base: Double?,
                               held: Bool?, had: [Row]? = nil) -> Lost? {
        let theirRev = rev(theirs)
        if theirRev <= tombRev {
            if held == true { return nil }
            if held != false {
                guard let base, theirRev > base else { return nil }
            }
        }
        let money = collection == "printLog" ? missing(from: had ?? [], in: theirs) : []
        return Lost(key: key(theirs, collection, fingerprint(theirs, collection)), money: money)
    }

    /// A phone's push over Wi-Fi, against the book AFTER the fold. Money only: nobody knows here which
    /// versions the book held, so a push sent twice looks like an old copy.
    public static func overWifi(book: Record, payload: Record) -> [OverWifi] {
        var jobs: [String: Record] = [:]
        for case .object(let job) in array(book["printLog"]) {
            if case .string(let id)? = job["id"], jobs[id] == nil { jobs[id] = job }
        }
        return array(payload["deltas"]).compactMap { delta in
            guard case .object(let d) = delta, d["collection"] == .string("printLog"),
                  case .object(let theirs)? = d["record"], case .string(let id)? = theirs["id"], let ours = jobs[id],
                  let lost = lost(ours: ours, theirs: theirs, collection: "printLog", base: nil, held: nil) else { return nil }
            return OverWifi(id: id, lost: lost, theirs: theirs, ours: ours)
        }
    }

    /// The other way round (`moneyTaken`): THIS book's copy is replaced by `theirs`, and held payments or
    /// refunds it lacks. Whatever the versions say, that money is on no other copy. A total with no rows of
    /// its own grows without a trace, so against such a total in `theirs` only the shortfall counts.
    /// Asked again of the job as it is now, it is `stillTaken`: nil once the money is in it again.
    public static func taken(ours: Record, theirs: Record) -> Lost? {
        var have = rows(theirs)
        var money = missing(&have, in: ours)
        let loose = rows(ours).filter { $0.loose && $0.type == "payment" }
        if !money.isEmpty, !loose.isEmpty {
            var more = have.filter { $0.loose && $0.type == "payment" }.reduce(0) { $0 + $1.milli }
            money = money.compactMap { m in
                let milli = JSSemantics.round(m.amount * 1000)
                guard m.type == "payment", more > 0, loose.contains(where: { $0.milli == milli && $0.at == m.at }) else { return m }
                let cover = min(more, milli)
                more -= cover
                guard milli > cover else { return nil }
                return Money(type: m.type, amount: (milli - cover) / 1000, at: m.at, method: m.method)
            }
        }
        guard !money.isEmpty else { return nil }
        return Lost(key: "own:\(JSSemantics.text(ours["id"])):\(JSSemantics.string(rev(ours))):"
                    + shortHash(fingerprint(ours, "printLog")), money: money)
    }

    // MARK: - Money

    /// One row of money a job says came in or went back, in thousandths. `loose`: it stands for money
    /// with no row of its own, so it matches whatever its method. `extra`: kept above the bill.
    public struct Row: Equatable, Sendable {
        var type: String
        var milli: Double
        var at: String?
        var method: String?
        var loose: Bool
        var extra: Bool
    }

    public static func rows(_ job: Record) -> [Row] {
        var out: [Row] = []
        func add(_ type: String, _ milli: Double, _ at: JSONValue?, _ method: JSONValue?, loose: Bool, extra: Bool = false) {
            guard milli > 0 else { return }
            out.append(Row(type: type, milli: milli, at: day(at), method: text(method), loose: loose, extra: extra))
        }
        let afterVoid = object(job["paidAfterVoid"]), over = object(job["overpaid"])
        var logged = 0.0
        var lowered: [(milli: Double, at: String?)] = []
        for e in objects(job["paymentLog"]) {
            let a = milli(e["amount"])
            logged += a
            if a < 0 { lowered.append((-a, day(e["at"]))) } else {
                add("payment", a, e["noDate"] == .bool(true) ? nil : e["at"], e["method"], loose: e["combined"] == .bool(true))
            }
        }
        // Paid and not in the log (an older app, or a job from before the log): one row for the rest.
        add("payment", milli(job["paidAmount"]) - milli(afterVoid["amount"]) - logged, job["paidAt"], job["paymentMethod"], loose: true)
        let after = objects(afterVoid["receipts"])
        if after.isEmpty { add("payment", milli(afterVoid["amount"]), afterVoid["at"], nil, loose: true) }
        for r in after { add("payment", milli(r["amount"]), r["at"], r["method"], loose: text(r["method"]) == nil) }
        // Kept above the bill. Not when the log shows the same sum taken off the job that day: that is
        // money already counted, moved here by a price cut or a credit note.
        for r in objects(over["receipts"]) {
            let gross = r["gross"] ?? .null
            let a = milli(gross == .null ? r["amount"] : gross), at = day(r["at"])
            if let i = lowered.firstIndex(where: { $0.milli == a && $0.at == at }) { lowered.remove(at: i); continue }
            add("payment", a, r["at"], r["method"], loose: text(r["method"]) == nil, extra: true)
        }
        // A carry onto another job is no refund.
        for r in objects(over["refunds"]) + objects(afterVoid["refunds"]) where r["kind"] != .string("carried") {
            add("refund", milli(r["amount"]), r["at"], r["method"], loose: text(r["method"]) == nil)
        }
        return out
    }

    /// What `theirs` holds and `have` lacks: matched on type, amount, day and method, each row used once,
    /// so two equal payments against one is one missing.
    static func missing(from have: [Row], in theirs: Record) -> [Money] {
        var have = have
        return missing(&have, in: theirs)
    }

    /// The same, using up `have`: what is left of it had no match in `theirs`.
    private static func missing(_ have: inout [Row], in theirs: Record) -> [Money] {
        func take(_ w: Row, loosely: Bool) -> Bool {
            guard let i = have.firstIndex(where: { h in
                h.type == w.type && h.milli == w.milli
                    && (h.at == w.at || (loosely && (h.at == nil || w.at == nil)))
                    && (h.method == w.method || (loosely && (h.loose || w.loose)))
            }) else { return false }
            have.remove(at: i)
            return true
        }
        let unmatched = rows(theirs).filter { !take($0, loosely: false) }
        let left = unmatched.filter { !take($0, loosely: true) }
        // One payment the bill split in two (what the job took, and what was kept above it) is one payment.
        var out = left.filter { !$0.extra }.map { (row: $0, joined: false) }
        for x in left where x.extra {
            if let i = out.firstIndex(where: { $0.row.type == "payment" && !$0.row.extra && !$0.joined
                                               && $0.row.at == x.at && $0.row.method == x.method }) {
                out[i].row.milli += x.milli
                out[i].joined = true
            } else { out.append((x, false)) }
        }
        return out.map { Money(type: $0.row.type, amount: $0.row.milli / 1000, at: $0.row.at, method: $0.row.method) }
    }

    // MARK: - A record's content, and the name of an edit

    /// Fields a reader works out from a model's file: not an edit (`DERIVED` in lib/sync.js).
    static let derived: Set<String> = ["colors", "swapCount", "swapsKnown", "coloursReader", "geometryReader",
                                       "coloursUnreadBudget", "coloursUnreadFile"]

    static func fingerprint(_ r: Record, _ collection: String) -> String {
        StockLedger.canonical(.object(r.filter { k, _ in
            k != "rev" && k != "updatedAt" && !(collection == "printFiles" && derived.contains(k))
                && !(collection == "printLog" && k == PagePublisher.key)   // no edit (NO_EDIT in lib/sync.js)
        }))
    }

    /// A copy's content, `leaving` some fields aside, to tell later whether anything else on it changed.
    public static func contentMark(_ r: Record, _ collection: String, leaving: Set<String>) -> String {
        shortHash(fingerprint(r.filter { !leaving.contains($0.key) }, collection))
    }

    /// The equal-rev rule of `applyDeltas`: the later `updatedAt`, then the greater content. The same answer
    /// on every device.
    public static func winsTie(ours: Record, theirs: Record, collection: String) -> Bool {
        let a = fingerprint(ours, collection), b = fingerprint(theirs, collection)
        guard !StockLedger.eq(a, b) else { return false }
        let mine = JSSemantics.truthy(ours["updatedAt"]) ? JSSemantics.text(ours["updatedAt"]) : ""
        let them = JSSemantics.truthy(theirs["updatedAt"]) ? JSSemantics.text(theirs["updatedAt"]) : ""
        if !StockLedger.eq(mine, them) { return them.utf16.lexicographicallyPrecedes(mine.utf16) }
        return !a.utf16.lexicographicallyPrecedes(b.utf16)
    }

    /// Is the cloud's copy this book's own, but for what it masks and what a reader derives?
    public static func same(_ ours: Record, _ theirs: Record, collection: String) -> Bool {
        let theirs = unmasked(theirs, with: ours)
        return theirs == ours || ModelReadings.only(ours, theirs, in: collection) || StockLedger.eq(fingerprint(ours, collection), fingerprint(theirs, collection))
    }

    /// `rev:content` of a copy, to know it again.
    public static func mark(_ r: Record, _ collection: String) -> String {
        JSSemantics.string(rev(r)) + ":" + shortHash(fingerprint(r, collection))
    }

    /// The cloud holds a mask where this book holds a secret: not a difference (`keepSecrets`, lib/sync.js).
    public static func unmasked(_ theirs: Record, with ours: Record) -> Record {
        var out = theirs
        for (k, v) in theirs { out[k] = unmasked(v, with: ours[k]) }
        return out
    }

    private static func unmasked(_ v: JSONValue, with mine: JSONValue?) -> JSONValue {
        switch (v, mine) {
        case (.string("__KHAYT_MASKED__"), let mine?): return mine
        case (.object(let a), .object(let b)?): return .object(unmasked(a, with: b))
        case (.array(let a), .array(let b)?):
            return .array(a.enumerated().map { unmasked($1, with: $0 < b.count ? b[$0] : nil) })
        default: return v
        }
    }

    static func key(_ r: Record, _ collection: String, _ print: String) -> String {
        "\(collection):\(JSSemantics.text(r["id"])):\(JSSemantics.string(rev(r))):\(shortHash(print))"
    }

    /// FNV-1a, 32 bits, over the UTF-16 units: a name for an edit, not a secret.
    static func shortHash(_ s: String) -> String {
        var h: UInt32 = 0x811c_9dc5
        for u in s.utf16 { h = (h ^ UInt32(u)) &* 0x0100_0193 }
        let hex = String(h, radix: 16)
        return String(repeating: "0", count: 8 - hex.count) + hex
    }

    public static func rev(_ r: Record) -> Double {
        if case .number(let n)? = r["rev"], n > 0 { return n }
        return 0
    }

    // MARK: - JavaScript's readings

    private static func milli(_ v: JSONValue?) -> Double {
        guard let v else { return 0 }
        let n = JSSemantics.number(v)
        return JSSemantics.round((n.isFinite ? n : 0) * 1000)
    }

    /// A stored day, or a moment as the day it is where the shop is; nil when there is none.
    private static func day(_ v: JSONValue?) -> String? {
        guard let v, v != .null, v != .string("") else { return nil }
        return OnTime.localDay(v) ?? String(JSSemantics.text(v).prefix(10))
    }

    private static func text(_ v: JSONValue?) -> String? { JSSemantics.truthy(v) ? JSSemantics.text(v) : nil }
    private static func array(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    private static func object(_ v: JSONValue?) -> Record { if case .object(let o)? = v { return o }; return [:] }
    private static func objects(_ v: JSONValue?) -> [Record] {
        array(v).compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
}
