import Foundation
import KhaytCore

/// The import sheet's choices, apart from the view, so what Apply is handed
/// can be tested: the plan's rows (`ImportOnce.plan`) and the owner's ticks on
/// them, turned into `ImportOnce.apply`'s `ticks`.
///
/// The sheet's rules (design §3, Dev Hub's Dec 5 amendment):
///   - nothing is ticked by default except a NEW plain record the plan says
///     may be ticked (`defaultTick`: no money, nothing that may already exist);
///   - a row the plan calls untakeable offers no tick at all;
///   - "stale" (changed on this Mac since) is a badge, not a block: every field
///     is shown against the Mac's record as it is now, and `planRev` is sent,
///     so Apply refuses a record that moved after the sheet was drawn;
///   - the per-group shortcut ticks the phone's PLAIN fields: never a money
///     field, never the status, never a payment, never a removal;
///   - a payment is recorded only with an amount the owner typed (above zero)
///     and a day the owner confirmed.
struct ImportSheetModel: Equatable {

    struct Field: Equatable, Identifiable {
        let path: String
        let mac: JSONValue
        let phone: JSONValue
        let money: Bool
        let takeable: Bool
        let block: String?
        var id: String { path }
    }

    struct Payment: Equatable {
        let phonePaid: Double
        let macPaid: Double
        let suggested: Double
        let day: String?
        let method: String?
        /// The phone's payment log entries this Mac lacks: `at`, `added`, `method`.
        let entries: [JSONValue]
    }

    struct Row: Equatable, Identifiable {
        let key: String
        let collection: String
        let recordId: String
        /// "edit", "new" or "delete".
        let kind: String
        let title: String
        let macRev: Double?
        let stale: Bool
        let fields: [Field]
        /// The status the phone holds, against the Mac's (nil when they agree).
        let status: (mac: String?, phone: String)?
        let payment: Payment?
        let stock: [JSONValue]
        let maybeDuplicateOf: String?
        let untakeable: String?
        let defaultTick: Bool
        var id: String { key }

        static func == (a: Row, b: Row) -> Bool {
            a.key == b.key && a.kind == b.kind && a.title == b.title && a.macRev == b.macRev && a.stale == b.stale
                && a.fields == b.fields && a.status?.mac == b.status?.mac && a.status?.phone == b.status?.phone
                && a.payment == b.payment && a.stock == b.stock && a.maybeDuplicateOf == b.maybeDuplicateOf
                && a.untakeable == b.untakeable && a.defaultTick == b.defaultTick
        }
    }

    /// What the owner ticked on one row.
    struct Ticks: Equatable {
        var fields: Set<String> = []
        var status = false
        var create = false
        var remove = false
        var pay = false
        var amount = ""
        var day = ""
    }

    var rows: [Row] = []
    var ticks: [String: Ticks] = [:]

    init(plan: JSONValue?) {
        guard case .object(let p)? = plan, case .array(let list)? = p["rows"] else { return }
        rows = list.compactMap(Self.row)
        for r in rows where r.untakeable == nil {
            var t = Ticks()
            if r.kind == "new" { t.create = r.defaultTick }
            if let pay = r.payment { t.day = pay.day ?? "" }
            ticks[r.key] = t
        }
    }

    // MARK: - Reading the plan

    static func row(_ v: JSONValue) -> Row? {
        guard case .object(let o) = v, case .string(let key)? = o["key"], case .string(let c)? = o["collection"],
              case .string(let id)? = o["id"] else { return nil }
        var fields: [Field] = []
        if case .array(let fs)? = o["fields"] {
            for case .object(let f) in fs {
                guard case .string(let path)? = f["path"] else { continue }
                fields.append(Field(path: path, mac: f["mac"] ?? .null, phone: f["phone"] ?? .null,
                                    money: f["money"] == .bool(true), takeable: f["takeable"] == .bool(true),
                                    block: str(f["block"])))
            }
        }
        var status: (mac: String?, phone: String)?
        if case .object(let s)? = o["status"], let phone = str(s["phone"]) { status = (str(s["mac"]), phone) }
        var payment: Payment?
        if case .object(let pay)? = o["payment"] {
            var entries: [JSONValue] = []
            if case .array(let e)? = pay["entries"] { entries = e }
            payment = Payment(phonePaid: num(pay["phonePaid"]) ?? 0, macPaid: num(pay["macPaid"]) ?? 0,
                              suggested: num(pay["suggested"]) ?? 0, day: str(pay["day"]), method: str(pay["method"]),
                              entries: entries)
        }
        var stock: [JSONValue] = []
        if case .array(let s)? = o["stock"] { stock = s }
        return Row(key: key, collection: c, recordId: id, kind: str(o["kind"]) ?? "edit",
                   title: ImportOnce.stripBidi(str(o["title"]) ?? id), macRev: num(o["macRev"]),
                   stale: o["stale"] == .bool(true), fields: fields, status: status, payment: payment, stock: stock,
                   maybeDuplicateOf: str(o["maybeDuplicateOf"]), untakeable: str(o["untakeable"]),
                   defaultTick: o["defaultTick"] == .bool(true))
    }

    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v, !s.isEmpty { return s }; return nil }
    static func num(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }

    // MARK: - The owner's choices

    /// "Tick the phone's plain fields": every takeable field that is not money.
    mutating func tickPlainFields(_ key: String) {
        guard let r = rows.first(where: { $0.key == key }), r.untakeable == nil else { return }
        var t = ticks[key] ?? Ticks()
        for f in r.fields where f.takeable && !f.money { t.fields.insert(f.path) }
        ticks[key] = t
    }

    /// The amount typed, as a number above zero, or nil.
    static func amount(_ typed: String) -> Double? {
        let plain = typed.trimmingCharacters(in: .whitespaces)
            .replacingOccurrences(of: "٫", with: ".").replacingOccurrences(of: ",", with: ".")
        let western = String(plain.unicodeScalars.map { s -> Character in
            if (0x0660...0x0669).contains(s.value) { return Character(String(s.value - 0x0660)) }
            if (0x06F0...0x06F9).contains(s.value) { return Character(String(s.value - 0x06F0)) }
            return Character(s)
        })
        guard let n = Double(western), n.isFinite, n > 0 else { return nil }
        return n
    }

    static func isDay(_ s: String) -> Bool {
        s.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil
    }

    /// Is a payment tick complete — an amount above zero and a real day?
    func paymentReady(_ key: String) -> Bool {
        guard let t = ticks[key], t.pay else { return true }
        return Self.amount(t.amount) != nil && Self.isDay(t.day)
    }

    /// Every ticked payment is complete: Apply waits for that.
    var paymentsReady: Bool { rows.allSatisfy { paymentReady($0.key) } }

    /// How many records something is ticked on.
    var tickedCount: Int { ticksJSON.count }

    /// `ImportOnce.apply`'s `ticks`: only rows with something ticked, each with
    /// its `planRev` (the Mac's rev as drawn; null for a record it does not have).
    var ticksJSON: [String: JSONValue] {
        var out: [String: JSONValue] = [:]
        for r in rows where r.untakeable == nil {
            guard let t = ticks[r.key] else { continue }
            var o: [String: JSONValue] = [:]
            let fields = r.fields.filter { $0.takeable && t.fields.contains($0.path) }.map { JSONValue.string($0.path) }
            if !fields.isEmpty { o["fields"] = .array(fields) }
            if t.status, r.status != nil { o["status"] = .bool(true) }
            if r.kind == "new", t.create { o["create"] = .bool(true) }
            if r.kind == "delete", t.remove { o["remove"] = .bool(true) }
            if t.pay, r.payment != nil, let amount = Self.amount(t.amount), Self.isDay(t.day) {
                var p: [String: JSONValue] = ["amount": .number(amount), "day": .string(t.day)]
                if let m = r.payment?.method { p["method"] = .string(m) }
                o["payment"] = .object(p)
            }
            guard !o.isEmpty else { continue }
            o["planRev"] = r.macRev.map(JSONValue.number) ?? .null
            out[r.key] = .object(o)
        }
        return out
    }

    /// A field's value as the sheet shows it.
    static func shown(_ v: JSONValue) -> String {
        switch v {
        case .null: return "—"
        case .string(let s): return s.isEmpty ? "—" : ImportOnce.stripBidi(s)
        case .number(let n): return n == n.rounded() && abs(n) < 1e15 ? String(Int64(n)) : String(n)
        case .bool(let b): return b ? "✓" : "✗"
        default:
            let enc = JSONEncoder()
            enc.outputFormatting = [.sortedKeys]
            let s = (try? enc.encode(v)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
            return s.count > 80 ? String(s.prefix(79)) + "…" : s
        }
    }
}
