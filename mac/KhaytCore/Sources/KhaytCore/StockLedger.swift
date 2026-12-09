import CryptoKit
import Foundation

/// The stock ledger's rules (item 14, Phase 0.1), natively: the twin of
/// `lib/stock-ledger.js`, held to test/fixtures/stock-ledger-vectors.json
/// (`StockLedgerVectorTests`). In KhaytCore, so the iPhone runs the same code.
///
/// Every gram that goes on or off a spool is one append-only, synced record in
/// `stockMoves`; a spool's remaining figure is worked out from them, never
/// written. The design is ~/Khayt-proposals/stock-ledger-phased-plan.md,
/// revision 5; section numbers (§x) are its. NOTHING CALLS THIS YET: Phase 0
/// ships the rules, Phase 1 the writers, Phase 2 the readers and the switch.
///
/// Records are the book's own JSON (`JSONValue`), as the JavaScript rule reads
/// them, so the two can be compared byte for byte: the fingerprint is SHA-256
/// of the same canonical JSON (keys in UTF-16 order, strings escaped exactly as
/// `JSON.stringify` escapes them). Amounts are integer DECI-grams.
public enum StockLedger {

    public static let kinds = ["job", "waste", "waste-undo", "receipt", "checkpoint", "open", "legacy"]
    public static let checkpointKinds: Set<String> = ["checkpoint", "open", "legacy"]
    public static let maxDg = 10_000_000.0
    public static let coversCap = 2_000
    static let maxSafe = 9_007_199_254_740_991.0

    public typealias Record = [String: JSONValue]

    // MARK: - Small JavaScript facts

    /// `a < b` on strings: UTF-16 code units, as JavaScript compares.
    static func less(_ a: String, _ b: String) -> Bool { a.utf16.lexicographicallyPrecedes(b.utf16) }
    static func cmp(_ a: String, _ b: String) -> Int { a == b ? 0 : (less(a, b) ? -1 : 1) }

    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func obj(_ v: JSONValue?) -> Record? { if case .object(let o)? = v { return o }; return nil }
    static func arr(_ v: JSONValue?) -> [JSONValue]? { if case .array(let a)? = v { return a }; return nil }
    /// `x !== undefined && x !== null`.
    static func given(_ v: JSONValue?) -> Bool { if let v, v != .null { return true }; return false }
    /// `Number.isInteger(x)`.
    static func integer(_ v: JSONValue?) -> Double? {
        guard case .number(let d)? = v, d.isFinite, d == d.rounded(.towardZero) else { return nil }
        return d
    }
    /// A non-empty string holding no `|` (an id part).
    static func part(_ v: JSONValue?) -> String? {
        guard let s = str(v), !s.isEmpty, !s.contains("|") else { return nil }
        return s
    }
    static func part(_ s: String) -> Bool { !s.isEmpty && !s.contains("|") }
    static func dgOK(_ v: JSONValue?) -> Bool { integer(v).map { abs($0) <= maxDg } ?? false }

    /// ASCII-only patterns, matched against the whole string (JavaScript's `^…$` without flags).
    static func whole(_ pattern: String, _ s: String) -> Bool {
        guard let re = try? NSRegularExpression(pattern: pattern) else { return false }
        let ns = s as NSString
        guard let m = re.firstMatch(in: s, options: [.anchored], range: NSRange(location: 0, length: ns.length)) else { return false }
        return m.range.location == 0 && m.range.length == ns.length
    }
    static func isUUID(_ s: String) -> Bool { whole("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}", s) }
    static func isISO(_ s: String) -> Bool { whole("[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,9})?Z", s) }
    static func isDay(_ s: String) -> Bool { whole("[0-9]{4}-[0-9]{2}-[0-9]{2}", s) }
    static func isHex64(_ s: String) -> Bool { whole("[0-9a-f]{64}", s) }
    static func isSeq(_ s: String) -> Bool { whole("[1-9][0-9]{0,8}", s) }
    static func isRev(_ s: String) -> Bool { whole("(0|[1-9][0-9]{0,14})", s) }

    // MARK: - Canonical JSON and the fingerprint (§2.1)

    /// A string exactly as `JSON.stringify` writes it.
    static func quote(_ s: String) -> String {
        var out: [UInt16] = [0x22]
        let units = Array(s.utf16)
        var i = 0
        func hex4(_ u: UInt16) -> [UInt16] {
            let h = String(u, radix: 16)
            return Array(("\\u" + String(repeating: "0", count: 4 - h.count) + h).utf16)
        }
        while i < units.count {
            let u = units[i]
            switch u {
            case 0x22: out += [0x5c, 0x22]
            case 0x5c: out += [0x5c, 0x5c]
            case 0x08: out += [0x5c, 0x62]
            case 0x0c: out += [0x5c, 0x66]
            case 0x0a: out += [0x5c, 0x6e]
            case 0x0d: out += [0x5c, 0x72]
            case 0x09: out += [0x5c, 0x74]
            case 0..<0x20: out += hex4(u)
            case 0xd800...0xdbff:
                if i + 1 < units.count, (0xdc00...0xdfff).contains(units[i + 1]) { out += [u, units[i + 1]]; i += 1 }
                else { out += hex4(u) }
            case 0xdc00...0xdfff: out += hex4(u)
            default: out.append(u)
            }
            i += 1
        }
        out.append(0x22)
        return String(decoding: out, as: UTF16.self)
    }

    /// Sorted keys, no space; integers as integers. Defined for valid records.
    public static func canonical(_ v: JSONValue) -> String {
        switch v {
        case .null: return "null"
        case .bool(let b): return b ? "true" : "false"
        case .string(let s): return quote(s)
        case .number(let d):
            if d.isFinite, d == d.rounded(.towardZero), abs(d) <= maxSafe { return String(Int64(d)) }
            return JSSemantics.text(.number(d))
        case .array(let a): return "[" + a.map(canonical).joined(separator: ",") + "]"
        case .object(let o):
            let keys = o.keys.sorted(by: less)
            return "{" + keys.map { quote($0) + ":" + canonical(o[$0]!) }.joined(separator: ",") + "}"
        }
    }

    /// The event's content: never who wrote it, or when.
    public static func content(_ r: Record) -> JSONValue {
        var c: Record = [:]
        c["kind"] = r["kind"] ?? nil
        func pick(_ v: JSONValue, _ keys: [String]) -> JSONValue {
            guard case .object(let o) = v else { return .object([:]) }
            var out: Record = [:]
            for k in keys { if let x = o[k] { out[k] = x } }
            return .object(out)
        }
        if let d = arr(r["draws"]) { c["draws"] = .array(d.map { pick($0, ["spoolId", "dg"]) }) }
        if given(r["setTo"]) { c["setTo"] = pick(r["setTo"]!, ["spoolId", "dg"]) }
        if let cv = arr(r["covers"]) { c["covers"] = .array(cv.map { pick($0, ["id", "fp"]) }) }
        for k in ["jobId", "transition", "seq", "wasteId", "poId", "lineId"] where given(r[k]) { c[k] = r[k]! }
        return .object(c)
    }

    public static func sha256Hex(_ s: String) -> String {
        SHA256.hash(data: Data(s.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    public static func fingerprint(_ r: Record) -> String { sha256Hex(canonical(content(r))) }

    /// The winner order for one id: smaller fingerprint, then smaller `by`, then smaller `n`. < 0: a wins.
    static func order(_ a: Record, _ b: Record, _ fp: (Record) -> String) -> Int {
        let c = cmp(fp(a), fp(b))
        if c != 0 { return c }
        let d = cmp(str(a["by"]) ?? "undefined", str(b["by"]) ?? "undefined")
        if d != 0 { return d }
        let na = JSSemantics.number(a["n"]), nb = JSSemantics.number(b["n"])
        return na < nb ? -1 : (na > nb ? 1 : 0)
    }

    // MARK: - Ids (§1.2)

    public struct ParsedId: Equatable, Sendable {
        public var kind: String
        public var jobId: String?, transition: String?, seq: Int?
        public var wasteId: String?, poId: String?, lineId: String?, uuid: String?
        public var spoolId: String?, epochN: Int?, epochId: String?, updatedAt: String?, rev: Int?
    }

    public static func parseId(_ id: String) -> ParsedId? {
        let p = id.split(separator: "|", omittingEmptySubsequences: false).map(String.init)
        if p.contains(where: { $0.isEmpty }) { return nil }
        var x = ParsedId(kind: "")
        switch p[0] {
        case "job":
            guard p.count == 4, p[2] == "finish" || p[2] == "return", isSeq(p[3]) else { return nil }
            x.kind = "job"; x.jobId = p[1]; x.transition = p[2]; x.seq = Int(p[3])
        case "waste":
            if p.count == 2 { x.kind = "waste"; x.wasteId = p[1] }
            else if p.count == 3, p[2] == "undo" { x.kind = "waste-undo"; x.wasteId = p[1] }
            else { return nil }
        case "receipt":
            guard p.count == 4 else { return nil }
            x.kind = "receipt"; x.uuid = p[3]
            if p[1] == "spool" { x.spoolId = p[2] } else { x.poId = p[1]; x.lineId = p[2] }
        case "checkpoint":
            guard p.count == 3 else { return nil }
            x.kind = "checkpoint"; x.spoolId = p[1]; x.uuid = p[2]
        case "open":
            guard p.count == 4, isSeq(p[1]) else { return nil }
            x.kind = "open"; x.epochN = Int(p[1]); x.epochId = p[2]; x.spoolId = p[3]
        case "legacy":
            guard p.count == 4, isRev(p[3]) else { return nil }
            x.kind = "legacy"; x.spoolId = p[1]; x.updatedAt = p[2]; x.rev = Int(p[3])
        default: return nil
        }
        return x
    }

    public enum Ids {
        public static func finish(_ jobId: String, _ seq: Int) -> String { "job|\(jobId)|finish|\(seq)" }
        public static func ret(_ jobId: String, _ seq: Int) -> String { "job|\(jobId)|return|\(seq)" }
        public static func waste(_ w: String) -> String { "waste|\(w)" }
        public static func wasteUndo(_ w: String) -> String { "waste|\(w)|undo" }
        public static func receipt(_ po: String, _ line: String, _ uuid: String) -> String { "receipt|\(po)|\(line)|\(uuid)" }
        public static func spoolReceipt(_ s: String, _ uuid: String) -> String { "receipt|spool|\(s)|\(uuid)" }
        public static func checkpoint(_ s: String, _ uuid: String) -> String { "checkpoint|\(s)|\(uuid)" }
        public static func open(_ n: Int, _ e: String, _ s: String) -> String { "open|\(n)|\(e)|\(s)" }
        public static func legacy(_ s: String, _ at: String, _ rev: Int) -> String { "legacy|\(s)|\(at)|\(rev)" }
    }

    // MARK: - Validation, from the record alone (§2.3)

    static func drawOK(_ v: JSONValue) -> Bool {
        guard case .object(let d) = v else { return false }
        return part(d["spoolId"]) != nil && dgOK(d["dg"])
    }

    /// nil when the record is well-formed, else why it isn't.
    public static func validate(_ v: JSONValue) -> String? {
        guard case .object(let r) = v else { return "not_object" }
        guard let id = str(r["id"]), let p = parseId(id) else { return "bad_id" }
        if str(r["kind"]) != p.kind { return "kind_mismatch" }
        if p.kind == "job" {
            if str(r["jobId"]) != p.jobId || str(r["transition"]) != p.transition { return "id_fields" }
            guard case .number(let s)? = r["seq"], s == Double(p.seq ?? -1) else { return "id_fields" }
        }
        if p.kind == "waste" || p.kind == "waste-undo", str(r["wasteId"]) != p.wasteId { return "id_fields" }
        if p.kind == "receipt", p.poId != nil, str(r["poId"]) != p.poId || str(r["lineId"]) != p.lineId { return "id_fields" }
        if p.kind == "receipt", p.poId == nil, given(r["poId"]) || given(r["lineId"]) { return "id_fields" }
        let drawKind = p.kind == "waste" || p.kind == "receipt" || (p.kind == "job" && p.transition == "finish")
        if drawKind {
            guard let d = arr(r["draws"]), d.allSatisfy(drawOK) else { return "bad_draws" }
            if p.kind == "receipt", let s = p.spoolId,
               !d.allSatisfy({ str(obj($0)?["spoolId"]) == s }) { return "bad_draws" }
        } else if given(r["draws"]) {
            if !(arr(r["draws"])?.isEmpty ?? false) { return "bad_draws" }
        }
        if checkpointKinds.contains(p.kind) {
            guard let s = obj(r["setTo"]), let sid = part(s["spoolId"]), dgOK(s["dg"]), sid == p.spoolId else { return "bad_setTo" }
            guard let cv = arr(r["covers"]), cv.count <= coversCap, cv.allSatisfy({ e in
                guard case .object(let o) = e, let i = str(o["id"]), !i.isEmpty, let f = str(o["fp"]), isHex64(f) else { return false }
                return true
            }) else { return "bad_covers" }
        } else {
            if given(r["setTo"]) { return "bad_setTo" }
            if given(r["covers"]) { return "bad_covers" }
        }
        guard let after = obj(r["after"]),
              after.allSatisfy({ part($0.key) && !(str($0.value) ?? "").isEmpty }) else { return "bad_after" }
        guard let by = str(r["by"]), isUUID(by) else { return "bad_by" }
        guard let n = integer(r["n"]), n >= 1, n <= maxSafe else { return "bad_n" }
        guard let at = str(r["at"]), isISO(at) else { return "bad_at" }
        guard let day = str(r["localDate"]), isDay(day) else { return "bad_date" }
        return nil
    }

    // MARK: - The folded ledger: one winner per id (§2.1, §3)

    public final class Index {
        public private(set) var winners: [String: Record] = [:]
        var order: [String] = []
        var stubs: [String: [Record]] = [:]
        public private(set) var dropped: [JSONValue] = []
        private var fps: [String: String] = [:]

        /// The fingerprint of a WINNER, held once.
        func fp(_ r: Record) -> String {
            let key = canonical(content(r))
            if let f = fps[key] { return f }
            let f = sha256Hex(key)
            fps[key] = f
            return f
        }

        public init(_ book: Record) {
            for s in arr(book["stockSuperseded"]) ?? [] {
                guard case .object(let o) = s, let of = str(o["of"]) else { continue }
                stubs[of, default: []].append(o)
            }
            for v in arr(book["stockMoves"]) ?? [] {
                if let why = validate(v) {
                    dropped.append(.object(["id": str(obj(v)?["id"]).map(JSONValue.string) ?? .null, "reason": .string(why)]))
                    continue
                }
                guard case .object(let r) = v, let id = str(r["id"]) else { continue }
                if let have = winners[id] {
                    if StockLedger.order(r, have, fp) < 0 { winners[id] = r }
                } else {
                    winners[id] = r; order.append(id)
                }
            }
        }

        var all: [Record] { order.compactMap { winners[$0] } }
    }

    static func stub(_ r: Record) -> Record {
        let n = JSSemantics.text(r["n"])
        return ["id": .string("\(str(r["id"]) ?? "")|\(str(r["by"]) ?? "")|\(n)"), "of": r["id"] ?? .null,
                "by": r["by"] ?? .null, "n": r["n"] ?? .null, "fp": .string(fingerprint(r))]
    }

    public struct Folded: Sendable {
        public var stockMoves: [JSONValue]
        public var stockSuperseded: [JSONValue]
        public var dropped: [JSONValue]
        public var changed: Bool
    }

    /// Fold `incoming` into the book's ledger: every id keeps its winner, every loser leaves a permanent stub.
    public static func fold(_ book: Record, _ incoming: [JSONValue]) -> Folded {
        var moves = arr(book["stockMoves"]) ?? []
        var superseded = arr(book["stockSuperseded"]) ?? []
        var stubIds = Set(superseded.compactMap { str(obj($0)?["id"]) })
        var at: [String: Int] = [:]
        var dropped: [JSONValue] = []
        var changed = false
        for (i, v) in moves.enumerated() where validate(v) == nil {
            guard case .object(let r) = v, let id = str(r["id"]) else { continue }
            if let j = at[id], case .object(let have) = moves[j], order(r, have, fingerprint) >= 0 { continue }
            at[id] = i
        }
        func lose(_ r: Record) {
            let s = stub(r)
            guard let sid = str(s["id"]), !stubIds.contains(sid) else { return }
            stubIds.insert(sid); superseded.append(.object(s)); changed = true
        }
        for v in incoming {
            if let why = validate(v) {
                dropped.append(.object(["id": str(obj(v)?["id"]).map(JSONValue.string) ?? .null, "reason": .string(why)]))
                continue
            }
            guard case .object(let r) = v, let id = str(r["id"]) else { continue }
            guard let i = at[id], case .object(let have) = moves[i] else {
                at[id] = moves.count; moves.append(v); changed = true; continue
            }
            let same = str(r["by"]) == str(have["by"]) && JSSemantics.number(r["n"]) == JSSemantics.number(have["n"])
                && fingerprint(r) == fingerprint(have)
            if same { continue }
            if order(r, have, fingerprint) < 0 { lose(have); moves[i] = v; changed = true } else { lose(r) }
        }
        return Folded(stockMoves: moves, stockSuperseded: superseded, dropped: dropped, changed: changed)
    }

    // MARK: - What a record does to one spool

    static func isCheckpoint(_ r: Record) -> Bool { checkpointKinds.contains(str(r["kind"]) ?? "") }
    static func draws(_ r: Record) -> [Record] { (arr(r["draws"]) ?? []).compactMap(obj) }
    static func sumOn(_ r: Record, _ s: String) -> Double {
        draws(r).reduce(0) { $0 + (str($1["spoolId"]) == s ? JSSemantics.number($1["dg"]) : 0) }
    }
    static func setToSpool(_ r: Record) -> String? { str(obj(r["setTo"])?["spoolId"]) }

    /// The id whose winner a return or an undo negates.
    static func targetId(_ r: Record) -> String? {
        if str(r["kind"]) == "job", str(r["transition"]) == "return", let j = str(r["jobId"]),
           let s = integer(r["seq"]) { return Ids.finish(j, Int(s)) }
        if str(r["kind"]) == "waste-undo", let w = str(r["wasteId"]) { return Ids.waste(w) }
        return nil
    }

    static func touches(_ r: Record, _ s: String, _ idx: Index) -> Bool {
        if isCheckpoint(r) { return setToSpool(r) == s }
        if let t = targetId(r) { return idx.winners[t].map { w in draws(w).contains { str($0["spoolId"]) == s } } ?? false }
        return draws(r).contains { str($0["spoolId"]) == s }
    }

    static func effect(_ r: Record, _ s: String, _ idx: Index) -> Double {
        if isCheckpoint(r) { return 0 }
        if let t = targetId(r) { return idx.winners[t].map { -sumOn($0, s) } ?? 0 }
        return sumOn(r, s)
    }

    public struct Epoch: Equatable, Sendable {
        public var epochN: Int
        public var epochId: String
        public init(epochN: Int, epochId: String) { self.epochN = epochN; self.epochId = epochId }
    }

    static func winningEpoch(_ idx: Index, _ given: Epoch?) -> Epoch? {
        if let given { return given }
        var best: Epoch?
        for r in idx.all where str(r["kind"]) == "open" {
            guard let p = parseId(str(r["id"]) ?? ""), let n = p.epochN, let e = p.epochId else { continue }
            if best == nil || n > best!.epochN || (n == best!.epochN && less(e, best!.epochId)) { best = Epoch(epochN: n, epochId: e) }
        }
        return best
    }

    static func isCheckpointFor(_ r: Record, _ s: String, _ epoch: Epoch?) -> Bool {
        guard isCheckpoint(r), setToSpool(r) == s else { return false }
        guard str(r["kind"]) == "open" else { return true }
        guard let epoch, let p = parseId(str(r["id"]) ?? "") else { return false }
        return p.epochN == epoch.epochN && p.epochId == epoch.epochId
    }

    static func coverHolds(_ e: Record, _ idx: Index) -> Bool {
        guard let id = str(e["id"]), let f = str(e["fp"]) else { return false }
        if let w = idx.winners[id], idx.fp(w) == f { return true }
        return (idx.stubs[id] ?? []).contains { str($0["fp"]) == f }
    }
    static func covers(_ cp: Record, _ id: String, _ idx: Index) -> Bool {
        (arr(cp["covers"]) ?? []).contains { e in
            guard case .object(let o) = e else { return false }
            return str(o["id"]) == id && coverHolds(o, idx)
        }
    }
    static func before(_ c: Record, _ w: Record, _ s: String, _ idx: Index) -> Bool {
        let id = str(c["id"]) ?? ""
        return str(obj(w["after"])?[s]) == id || covers(w, id, idx)
    }

    public struct SpoolState {
        public var spoolId: String
        public var dg: Double
        public var latest: Record?
        public var frontier: [Record]
        public var counted: [Record]
    }

    /// The latest checkpoint, the frontier, the records that count after it, and what is left (deci-grams).
    public static func spoolState(_ book: Record, _ s: String, epoch: Epoch? = nil, index: Index? = nil) -> SpoolState {
        let idx = index ?? Index(book)
        let ep = winningEpoch(idx, epoch)
        let all = idx.all
        let cps = all.filter { isCheckpointFor($0, s, ep) }
        var frontier = cps.filter { c in !cps.contains { w in str(w["id"]) != str(c["id"]) && before(c, w, s, idx) } }
        if frontier.isEmpty, !cps.isEmpty { frontier = cps }
        frontier.sort { order($0, $1, idx.fp) < 0 }
        let latest = frontier.first
        var later = Set<String>()
        if let L = latest {
            later.insert(str(L["id"]) ?? "")
            for x in cps where str(x["id"]) != str(L["id"]) && before(L, x, s, idx) { later.insert(str(x["id"]) ?? "") }
        }
        let counted = all.filter { r in
            guard !isCheckpoint(r), touches(r, s, idx) else { return false }
            guard let L = latest else { return true }
            if let a = str(obj(r["after"])?[s]), later.contains(a) { return true }
            return !covers(L, str(r["id"]) ?? "", idx)
        }
        let base = latest.map { JSSemantics.number(obj($0["setTo"])?["dg"]) } ?? 0
        let dg = base + counted.reduce(0) { $0 + effect($1, s, idx) }
        return SpoolState(spoolId: s, dg: dg, latest: latest, frontier: frontier, counted: counted)
    }

    /// What is left on spool `s`, in deci-grams. Below zero is allowed: only the screen clamps.
    public static func remaining(_ book: Record, _ s: String, epoch: Epoch? = nil) -> Double {
        spoolState(book, s, epoch: epoch).dg
    }

    // MARK: - Writers: each returns (record, reason)

    /// Grams to deci-grams, half away from zero (`Number(grams)` coercion, as the rule reads it).
    public static func toDg(_ grams: JSONValue?) -> Double? {
        let g = JSSemantics.number(grams)
        guard g.isFinite else { return nil }
        let r = (abs(g) * 10 + 0.5 + 1e-9).rounded(.down)
        return r == 0 ? 0 : (g < 0 ? -r : r)
    }

    public struct Ctx: Sendable {
        public var by: String, n: Int, localDate: String, at: String
        public init(by: String, n: Int, localDate: String, at: String) { self.by = by; self.n = n; self.localDate = localDate; self.at = at }
        var fields: Record { ["by": .string(by), "n": .number(Double(n)), "localDate": .string(localDate), "at": .string(at)] }
    }

    public struct Written {
        public var record: JSONValue?
        public var reason: String?
    }

    static func refuse(_ why: String) -> Written { Written(record: nil, reason: why) }

    /// A writer's draws merged per spool, zeros dropped, sorted. nil: a bad entry.
    static func normDraws(_ input: JSONValue?, sign: Double) -> [JSONValue]? {
        var keys: [String] = [], sums: [String: Double] = [:]
        for v in arr(input) ?? [] {
            guard case .object(let d) = v, let sid = part(d["spoolId"]), let dg = toDg(d["grams"]), dg >= 0 else { return nil }
            if sums[sid] == nil { keys.append(sid) }
            sums[sid, default: 0] += sign * dg
        }
        return keys.filter { sums[$0] != 0 }.sorted(by: less)
            .map { .object(["spoolId": .string($0), "dg": .number(sums[$0]!)]) }
    }

    static func afterFor(_ book: Record, _ spools: [String], _ epoch: Epoch?, _ idx: Index) -> JSONValue {
        var out: Record = [:]
        for s in spools.sorted(by: less) {
            if let L = spoolState(book, s, epoch: epoch, index: idx).latest, let id = str(L["id"]) { out[s] = .string(id) }
        }
        return .object(out)
    }
    static func spoolsOf(_ d: [JSONValue]) -> [String] { d.compactMap { str(obj($0)?["spoolId"]) } }

    static func finishes(_ idx: Index, _ jobId: String) -> (finished: Set<Int>, returned: Set<Int>) {
        var f = Set<Int>(), r = Set<Int>()
        for x in idx.all where str(x["kind"]) == "job" && str(x["jobId"]) == jobId {
            guard let s = integer(x["seq"]) else { continue }
            if str(x["transition"]) == "finish" { f.insert(Int(s)) } else { r.insert(Int(s)) }
        }
        return (f, r)
    }

    static func make(_ base: Record, _ ctx: Ctx) -> JSONValue { .object(base.merging(ctx.fields) { $1 }) }

    /// A job's finish: one record over every spool it drew from; a no-op while an unreturned finish is held.
    public static func jobFinish(_ book: Record, _ input: JSONValue, _ ctx: Ctx, epoch: Epoch? = nil) -> Written {
        let idx = Index(book)
        guard case .object(let i) = input, let jobId = part(i["jobId"]) else { return refuse("bad_input") }
        let (finished, returned) = finishes(idx, jobId)
        if finished.contains(where: { !returned.contains($0) }) { return refuse("already_finished") }
        guard let d = normDraws(i["draws"], sign: -1) else { return refuse("bad_draws") }
        let seq = returned.count + 1
        return Written(record: make(["id": .string(Ids.finish(jobId, seq)), "kind": .string("job"), "jobId": .string(jobId),
                                     "transition": .string("finish"), "seq": .number(Double(seq)), "draws": .array(d),
                                     "after": afterFor(book, spoolsOf(d), epoch, idx)], ctx), reason: nil)
    }

    /// A job moved back from finished: returns the latest unreturned finish.
    public static func jobReturn(_ book: Record, _ jobId: JSONValue, _ ctx: Ctx, epoch: Epoch? = nil) -> Written {
        let idx = Index(book)
        guard let jobId = part(jobId) else { return refuse("bad_input") }
        let (finished, returned) = finishes(idx, jobId)
        guard let seq = finished.filter({ !returned.contains($0) }).max(),
              let target = idx.winners[Ids.finish(jobId, seq)] else { return refuse("not_finished") }
        return Written(record: make(["id": .string(Ids.ret(jobId, seq)), "kind": .string("job"), "jobId": .string(jobId),
                                     "transition": .string("return"), "seq": .number(Double(seq)),
                                     "after": afterFor(book, spoolsOf(arr(target["draws"]) ?? []), epoch, idx)], ctx), reason: nil)
    }

    public static func waste(_ book: Record, _ input: JSONValue, _ ctx: Ctx, epoch: Epoch? = nil) -> Written {
        let idx = Index(book)
        guard case .object(let i) = input, let w = part(i["wasteId"]) else { return refuse("bad_input") }
        if idx.winners[Ids.waste(w)] != nil { return refuse("already_logged") }
        guard let d = normDraws(i["draws"], sign: -1) else { return refuse("bad_draws") }
        return Written(record: make(["id": .string(Ids.waste(w)), "kind": .string("waste"), "wasteId": .string(w), "draws": .array(d),
                                     "after": afterFor(book, spoolsOf(d), epoch, idx)], ctx), reason: nil)
    }

    public static func wasteUndo(_ book: Record, _ wasteId: JSONValue, _ ctx: Ctx, epoch: Epoch? = nil) -> Written {
        let idx = Index(book)
        guard let w = part(wasteId) else { return refuse("bad_input") }
        guard let target = idx.winners[Ids.waste(w)] else { return refuse("no_waste") }
        if idx.winners[Ids.wasteUndo(w)] != nil { return refuse("already_undone") }
        return Written(record: make(["id": .string(Ids.wasteUndo(w)), "kind": .string("waste-undo"), "wasteId": .string(w),
                                     "after": afterFor(book, spoolsOf(arr(target["draws"]) ?? []), epoch, idx)], ctx), reason: nil)
    }

    public static func receipt(_ book: Record, _ input: JSONValue, _ ctx: Ctx, epoch: Epoch? = nil) -> Written {
        let idx = Index(book)
        guard case .object(let i) = input, let po = part(i["poId"]), po != "spool", let line = part(i["lineId"]),
              let uuid = part(i["uuid"]) else { return refuse("bad_input") }
        guard let d = normDraws(i["draws"], sign: 1) else { return refuse("bad_draws") }
        var r: Record = ["id": .string(Ids.receipt(po, line, uuid)), "kind": .string("receipt"), "poId": .string(po), "lineId": .string(line),
                         "draws": .array(d), "after": afterFor(book, spoolsOf(d), epoch, idx)]
        if given(i["lot"]) { r["lot"] = .string(JSSemantics.text(i["lot"])) }
        return Written(record: make(r, ctx), reason: nil)
    }

    public static func spoolReceipt(_ book: Record, _ input: JSONValue, _ ctx: Ctx, epoch: Epoch? = nil) -> Written {
        let idx = Index(book)
        guard case .object(let i) = input, let sid = part(i["spoolId"]), let uuid = part(i["uuid"]) else { return refuse("bad_input") }
        guard let d = normDraws(.array([.object(["spoolId": .string(sid), "grams": i["grams"] ?? .null])]), sign: 1) else {
            return refuse("bad_draws")
        }
        return Written(record: make(["id": .string(Ids.spoolReceipt(sid, uuid)), "kind": .string("receipt"), "draws": .array(d),
                                     "after": afterFor(book, [sid], epoch, idx)], ctx), reason: nil)
    }

    static func coverEntry(_ r: Record, _ idx: Index) -> JSONValue {
        .object(["id": r["id"] ?? .null, "fp": .string(idx.fp(r))])
    }
    static func sortedById(_ list: [JSONValue]) -> [JSONValue] {
        list.sorted { less(str(obj($0)?["id"]) ?? "", str(obj($1)?["id"]) ?? "") }
    }

    /// A weigh-in or correction: covers what counts after the latest checkpoint, and every frontier checkpoint.
    public static func checkpoint(_ book: Record, _ input: JSONValue, _ ctx: Ctx, epoch: Epoch? = nil) -> Written {
        let idx = Index(book)
        guard case .object(let i) = input, let sid = part(i["spoolId"]), let uuid = part(i["uuid"]) else { return refuse("bad_input") }
        guard let dg = toDg(i["grams"]), abs(dg) <= maxDg else { return refuse("bad_amount") }
        let st = spoolState(book, sid, epoch: epoch, index: idx)
        var seen: [String: JSONValue] = [:]
        for r in st.counted + st.frontier { if let id = str(r["id"]) { seen[id] = coverEntry(r, idx) } }
        let cov = sortedById(Array(seen.values))
        if cov.count > coversCap { return refuse("covers_cap") }
        var after: Record = [:]
        if let L = st.latest { after[sid] = L["id"] ?? .null }
        return Written(record: make(["id": .string(Ids.checkpoint(sid, uuid)), "kind": .string("checkpoint"),
                                     "setTo": .object(["spoolId": .string(sid), "dg": .number(dg)]),
                                     "covers": .array(cov), "after": .object(after)], ctx), reason: nil)
    }

    /// Every record whose effect on spool `s` is known: the opening and the LAN legacy conversion cover all of them.
    static func heldFor(_ idx: Index, _ s: String) -> [Record] {
        idx.all.filter { r in
            if isCheckpoint(r) { return setToSpool(r) == s }
            if let t = targetId(r) { return idx.winners[t].map { w in draws(w).contains { str($0["spoolId"]) == s } } ?? false }
            return draws(r).contains { str($0["spoolId"]) == s }
        }
    }

    public struct Openings {
        public var records: [JSONValue]
        public var skipped: [JSONValue]
        public var reason: String?
    }

    /// THE SWITCH-ON IS THE MIGRATION: an `open` per spool with an amount, covering every record of it held.
    public static func openings(_ book: Record, _ epoch: Epoch?, _ ctx: Ctx) -> Openings {
        let idx = Index(book)
        guard let epoch, epoch.epochN >= 1, part(epoch.epochId) else { return Openings(records: [], skipped: [], reason: "bad_epoch") }
        var records: [JSONValue] = [], skipped: [JSONValue] = []
        var n = ctx.n
        let spools = (arr(book["inventory"]) ?? []).compactMap(obj).filter { str($0["id"]) != nil }
            .sorted { less(str($0["id"])!, str($1["id"])!) }
        for sp in spools {
            let sid = str(sp["id"])!
            guard part(sid) else { skipped.append(.object(["spoolId": .string(sid), "reason": .string("bad_spool_id")])); continue }
            let w = sp["weight"]
            let g = JSSemantics.number(w)
            if w == nil || w == .null || w == .string("") || !g.isFinite {
                skipped.append(.object(["spoolId": .string(sid), "reason": .string("never_weighed")])); continue
            }
            let cov = sortedById(heldFor(idx, sid).map { coverEntry($0, idx) })
            if cov.count > coversCap { skipped.append(.object(["spoolId": .string(sid), "reason": .string("covers_cap")])); continue }
            var c = ctx; c.n = n; n += 1
            records.append(make(["id": .string(Ids.open(epoch.epochN, epoch.epochId, sid)), "kind": .string("open"),
                                 "setTo": .object(["spoolId": .string(sid), "dg": .number(toDg(.number(g)) ?? 0)]),
                                 "covers": .array(cov), "after": .object([:])], c))
        }
        return Openings(records: records, skipped: skipped, reason: nil)
    }

    public struct Legacy {
        public var record: JSONValue?
        public var checker: JSONValue?
        public var reason: String?
    }

    /// An OLD device's absolute write after the switch, converted by the host (§4.2).
    public static func legacyFromWrite(_ book: Record, _ write: JSONValue, _ ctx: Ctx) -> Legacy {
        let idx = Index(book)
        guard case .object(let w) = write, let sid = part(w["spoolId"]), let updatedAt = part(w["updatedAt"]),
              let rev = integer(w["rev"]), rev >= 0, rev <= maxSafe else { return Legacy(record: nil, checker: nil, reason: "bad_input") }
        guard let dg = toDg(w["grams"]) else { return Legacy(record: nil, checker: nil, reason: "bad_amount") }
        if w["baseGrams"] == nil || w["baseGrams"] == .null {
            return Legacy(record: nil, checker: .object(["spoolId": .string(sid), "reason": .string("no_base"), "dg": .number(dg)]), reason: "no_base")
        }
        if toDg(w["baseGrams"]) == dg { return Legacy(record: nil, checker: nil, reason: "unchanged") }
        let raw: [JSONValue]
        if let before = arr(w["coversBefore"]) {
            raw = before.compactMap { e in
                guard case .object(let o) = e, let id = str(o["id"]), isHex64(JSSemantics.text(o["fp"])) else { return nil }
                return .object(["id": .string(id), "fp": o["fp"] ?? .null])
            }
        } else {
            raw = heldFor(idx, sid).map { coverEntry($0, idx) }
        }
        let cov = sortedById(raw)
        if cov.count > coversCap {
            return Legacy(record: nil, checker: .object(["spoolId": .string(sid), "reason": .string("covers_cap"), "dg": .number(dg)]), reason: "covers_cap")
        }
        return Legacy(record: make(["id": .string(Ids.legacy(sid, updatedAt, Int(rev))), "kind": .string("legacy"),
                                    "setTo": .object(["spoolId": .string(sid), "dg": .number(dg)]),
                                    "covers": .array(cov), "after": .object([:])], ctx), checker: nil, reason: nil)
    }

    // MARK: - The checker (§5)

    public struct Check {
        public var differs: [JSONValue]
        public var concurrent: [JSONValue]
        public var dropped: [JSONValue]
    }

    public static func check(_ book: Record, epoch: Epoch? = nil) -> Check {
        let idx = Index(book)
        var differs: [JSONValue] = [], concurrent: [JSONValue] = []
        let spools = (arr(book["inventory"]) ?? []).compactMap(obj).filter { part($0["id"]) != nil }
            .sorted { less(str($0["id"])!, str($1["id"])!) }
        for sp in spools {
            let sid = str(sp["id"])!
            let st = spoolState(book, sid, epoch: epoch, index: idx)
            if st.frontier.count > 1 {
                let ids = st.frontier.compactMap { str($0["id"]) }.sorted(by: less).map(JSONValue.string)
                concurrent.append(.object(["spoolId": .string(sid), "checkpoints": .array(ids)]))
            }
            guard st.latest != nil else { continue }
            let wire = toDg(sp["weight"])
            if wire == nil || wire! != st.dg {
                differs.append(.object(["spoolId": .string(sid), "derivedDg": .number(st.dg), "wireDg": wire.map(JSONValue.number) ?? .null]))
            }
        }
        return Check(differs: differs, concurrent: concurrent, dropped: idx.dropped)
    }
}
