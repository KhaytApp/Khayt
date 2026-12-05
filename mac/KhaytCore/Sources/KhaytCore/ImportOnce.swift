import Foundation

/// "Import once" (item 12): a phone's refused edits, decided by the owner,
/// once. The rule is `lib/import-once.js`; this is its Swift twin, held to
/// `test/fixtures/import-once-vectors.json` (`ImportOnceVectorTests`).
///
/// Everything here is pure Swift EXCEPT the five steps that are the routes'
/// own rules — the customer change (#2375), the tracked job fields, a job's
/// stage, its machine, and a payment. Those are `Steps`, passed in by the
/// caller, which runs them through the engine's existing wrappers
/// (`changeCustomer`, `editJob`, `lanRest("orderPatch")`,
/// `lanRest("orderPayment")`). `orderPayment` is built on the money engine,
/// which ports to Swift last (Turki, Dec 4), so it stays a known engine
/// dependency until its turn.
///
/// No row is trusted as fresh: the phone's `baseRev` moved up with every
/// pull. Each field is shown against the Mac's record as it is now, nothing
/// is ticked by default, and a payment is ADDED to the live total, never
/// written over it.
public enum ImportOnce {

    // MARK: - The lists (lib/import-once.js)

    public static let phoneWritable: [String] = ["printLog", "inventory", "waitingList", "expenses", "wasteLog", "clients",
        "suppliers", "machMaintTasks", "machMaintLog", "waitingListHistory", "consumables"]
    public static let neverOffered: [String] = ["id", "rev", "updatedAt", "createdAt", "paidAmount", "paymentStatus", "paidAt",
        "paymentAudit", "invoiceNum", "invoiceNumber", "invoiceParty", "invoiceKind", "voidedAt", "creditedAt",
        "creditNotes", "editHistory", "statusHistory", "zatca", "status"]
    public static let phoneMoneyFields: [String: [String]] = [
        "printLog": ["price", "discountPct", "shippingCost", "extraCharges", "depositAmount", "computedPrice",
                     "priceOverride", "priceSource", "vatRate", "taxRate", "paymentPlan"],
        "expenses": ["amount", "vatAmount", "total", "vatRate", "currency"],
        "inventory": ["cost", "price", "costPerKg"],
        "consumables": ["cost", "unitCost"],
        "suppliers": [],
    ]
    public static let editRuleFields: [String] = ["price", "dueDate", "priorityLevel", "priority", "project"]
    public static let repriceFields: [String] = ["discountPct", "shippingCost", "extraCharges", "depositAmount",
        "computedPrice", "priceOverride", "priceSource", "vatRate", "taxRate", "paymentPlan"]
    public static let stockFields: [String: [String]] = [
        "inventory": ["remaining", "remainingWeight", "weightRemaining", "used", "usedWeight"],
        "consumables": ["stock", "qty", "quantity"],
    ]
    public static let customerMessages: [String] = ["email", "telegram", "whatsapp", "sms", "ensure_survey_token"]
    public static let webhooks: [String] = ["webhook", "order_webhook"]
    public static let keepRequestDays: Double = 90
    public static let keepStubDays: Double = 365
    static let duplicateDays: Double = 7
    static let msDay: Double = 86_400_000

    // MARK: - The steps

    /// What a step was given beyond its arguments: the clock, the day, the
    /// device, and the id an edit is written down under.
    public struct Ctx: Sendable {
        public var now: Double
        public var today: String?
        public var device: String?
        public var editId: String
        public var day: String? = nil
        public var method: String? = nil
        public var rand: String? = nil
    }

    /// A LAN REST rule's answer: `status`, `body`, and the book when it wrote one.
    public struct RestAnswer: Sendable {
        public var status: Int
        public var body: JSONValue
        public var store: [String: JSONValue]?
        public init(status: Int, body: JSONValue, store: [String: JSONValue]?) {
            self.status = status; self.body = body; self.store = store
        }
    }

    /// The routes' own rules, run by the caller (through the engine on the Mac).
    public struct Steps: Sendable {
        /// `lib/order-edit.js changeCustomer`: ok, the job after, and why not.
        public var customer: @Sendable (_ order: JSONValue, _ clientId: String?, _ clients: [JSONValue],
                                        _ settings: [String: JSONValue], _ ctx: Ctx) async throws -> (ok: Bool, order: JSONValue, reason: String?)
        /// `lib/order-edit.js applyEdit` for the tracked fields: the job after.
        public var tracked: @Sendable (_ order: JSONValue, _ fields: [String: JSONValue],
                                       _ settings: [String: JSONValue], _ ctx: Ctx) async throws -> JSONValue
        /// `lib/lan-rest.js` by name (`orderPatch`, `orderPayment`) on the book.
        public var rest: @Sendable (_ op: String, _ root: [String: JSONValue], _ args: [JSONValue]) async throws -> RestAnswer
        public init(customer: @escaping @Sendable (JSONValue, String?, [JSONValue], [String: JSONValue], Ctx) async throws -> (ok: Bool, order: JSONValue, reason: String?),
                    tracked: @escaping @Sendable (JSONValue, [String: JSONValue], [String: JSONValue], Ctx) async throws -> JSONValue,
                    rest: @escaping @Sendable (String, [String: JSONValue], [JSONValue]) async throws -> RestAnswer) {
            self.customer = customer; self.tracked = tracked; self.rest = rest
        }
    }

    // MARK: - Small rules, as JavaScript reads them

    static func object(_ v: JSONValue?) -> [String: JSONValue]? {
        if case .object(let o)? = v { return o }
        return nil
    }
    static func string(_ v: JSONValue?) -> String? {
        if case .string(let s)? = v { return s }
        return nil
    }
    static func rows(_ root: [String: JSONValue], _ key: String) -> [JSONValue] {
        if case .array(let a)? = root[key] { return a }
        return []
    }
    /// JavaScript's `Number(v)`; nil where it is NaN.
    static func jsNumber(_ v: JSONValue?) -> Double? {
        switch v {
        case .number(let n)?: return n.isFinite ? n : nil
        case .string(let s)?:
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            if t.isEmpty { return 0 }
            return Double(t).flatMap { $0.isFinite ? $0 : nil }
        case .bool(let b)?: return b ? 1 : 0
        case .null?: return 0
        default: return nil
        }
    }
    static func revOf(_ r: JSONValue?) -> Double { jsNumber(object(r)?["rev"]) ?? 0 }
    /// JavaScript's `Math.round(n * 100) / 100`: half rounds UP, also below zero.
    static func jsCents(_ n: Double) -> Double { (n * 100 + 0.5).rounded(.down) / 100 }
    static func utf16Less(_ a: String, _ b: String) -> Bool { a.utf16.lexicographicallyPrecedes(b.utf16) }
    static func truthy(_ v: JSONValue?) -> Bool {
        switch v {
        case .string(let s)?: return !s.isEmpty
        case .number(let n)?: return n != 0 && !n.isNaN
        case .bool(let b)?: return b
        case .object?, .array?: return true
        default: return false
        }
    }
    static func idOf(_ v: JSONValue) -> String? { string(object(v)?["id"]) }

    public static func keyOf(_ collection: String, _ id: String) -> String { "\(collection):\(id)" }

    /// Bidi controls (U+202A–202E, U+2066–2069) out of anything a phone named.
    public static func stripBidi(_ s: String) -> String {
        String(String.UnicodeScalarView(s.unicodeScalars.filter {
            !((0x202A...0x202E).contains($0.value) || (0x2066...0x2069).contains($0.value))
        }))
    }

    static func displayString(_ v: JSONValue?) -> String {
        switch v {
        case .string(let s)?: return s
        case .number(let n)?: return n == n.rounded() && abs(n) < 1e15 ? String(Int64(n)) : String(n)
        case .bool(let b)?: return b ? "true" : "false"
        default: return ""
        }
    }

    static func titleOf(_ record: JSONValue?, phoneName: String?) -> String {
        let r = object(record) ?? [:]
        let t = ["project", "name", "title", "description", "vendor", "label", "jobNumber"].lazy
            .compactMap { truthy(r[$0]) ? r[$0] : nil }.first
        let s = t.map { displayString($0) } ?? (phoneName.flatMap { $0.isEmpty ? nil : $0 } ?? "")
        let clean = stripBidi(s)
        return String(clean.utf16.prefix(200)) ?? clean
    }

    /// Equal as values: `JSONValue` compares objects without regard to key order, as the lib's canonical form does.
    static func same(_ a: JSONValue?, _ b: JSONValue?) -> Bool { (a ?? .null) == (b ?? .null) }

    // MARK: - The request

    struct Entry {
        let key: String
        let collection: String
        let id: String
        let phone: [String: JSONValue]?
        let baseRev: JSONValue?
        let deleted: Bool
        let name: String?
    }

    static func entries(_ request: [String: JSONValue]) -> [Entry] {
        var out: [String: Entry] = [:]
        let names = object(request["names"]) ?? [:]
        if case .array(let ds)? = request["deltas"] {
            for d in ds {
                guard let o = object(d), let c = string(o["collection"]), let rec = object(o["record"]),
                      let id = string(rec["id"]) else { continue }
                let key = keyOf(c, id)
                out[key] = Entry(key: key, collection: c, id: id, phone: rec, baseRev: o["baseRev"], deleted: false, name: string(names[key]))
            }
        }
        if case .array(let ts)? = request["tombstones"] {
            for t in ts {
                guard let o = object(t), let c = string(o["collection"]), let id = string(o["id"]) else { continue }
                let key = keyOf(c, id)
                out[key] = Entry(key: key, collection: c, id: id, phone: nil, baseRev: o["baseRev"], deleted: true, name: string(names[key]))
            }
        }
        return out.values.sorted { utf16Less($0.key, $1.key) }
    }

    static func find(_ root: [String: JSONValue], _ collection: String, _ id: String) -> (i: Int, record: [String: JSONValue])? {
        for (i, r) in rows(root, collection).enumerated() {
            if let o = object(r), string(o["id"]) == id { return (i, o) }
        }
        return nil
    }

    static func numberOrNull(_ v: JSONValue?) -> Double? {
        switch v {
        case .number(let n)?: return n.isFinite ? n : nil
        case .string(let s)?:
            guard !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            return jsNumber(v)
        default: return nil
        }
    }

    static func staleOf(_ e: Entry, _ mac: [String: JSONValue]?) -> Bool {
        guard let mac else { return false }
        guard let base = numberOrNull(e.baseRev) else { return false }
        return base != revOf(.object(mac))
    }

    static func isMoney(_ c: String, _ p: String) -> Bool { (phoneMoneyFields[c] ?? []).contains(p) }
    static func isStock(_ c: String, _ p: String) -> Bool { (stockFields[c] ?? []).contains(p) }

    static func fieldBlock(_ c: String, _ p: String) -> String? {
        if isStock(c, p) { return "stock_information" }
        if c == "printLog" && repriceFields.contains(p) { return "reprices_on_mac" }
        return nil
    }

    static func fields(_ e: Entry, _ mac: [String: JSONValue]) -> [[String: JSONValue]] {
        guard let phone = e.phone else { return [] }
        let keys = Set(phone.keys).union(mac.keys).sorted(by: utf16Less)
        var out: [[String: JSONValue]] = []
        for path in keys {
            if neverOffered.contains(path) || path.hasPrefix("_") { continue }
            if e.collection == "printLog" && (path == "machine" || path == "priority") { continue }
            guard let pv = phone[path] else { continue }
            if same(pv, mac[path]) { continue }
            let block = fieldBlock(e.collection, path)
            out.append([
                "path": .string(path),
                "mac": mac[path] ?? .null,
                "phone": pv,
                "money": .bool(isMoney(e.collection, path)),
                "stock": .bool(isStock(e.collection, path)),
                "takeable": .bool(block == nil),
                "block": block.map(JSONValue.string) ?? .null,
            ])
        }
        return out
    }

    static func paymentOffer(_ e: Entry, _ mac: [String: JSONValue]?) -> JSONValue {
        guard e.collection == "printLog", let phone = e.phone else { return .null }
        let phonePaid = jsCents(max(0, jsNumber(phone["paidAmount"]).flatMap { $0 == 0 ? nil : $0 } ?? 0))
        let macPaid = mac.map { jsCents(max(0, jsNumber($0["paidAmount"]).flatMap { $0 == 0 ? nil : $0 } ?? 0)) } ?? 0
        guard phonePaid > macPaid else { return .null }
        var macIds = Set<String>()
        if let mac, case .array(let a)? = mac["paymentAudit"] {
            for p in a { if let id = string(object(p)?["id"]), !id.isEmpty { macIds.insert(id) } }
        }
        var entries: [JSONValue] = []
        if case .array(let a)? = phone["paymentAudit"] {
            for p in a {
                guard let o = object(p) else { continue }
                if let id = string(o["id"]), !id.isEmpty, macIds.contains(id) { continue }
                let added = jsNumber(o["added"]).flatMap { $0 == 0 ? nil : $0 }
                entries.append(.object([
                    "id": truthy(o["id"]) ? o["id"]! : .null,
                    "at": truthy(o["at"]) ? o["at"]! : .null,
                    "added": added.map(JSONValue.number) ?? .null,
                    "method": truthy(o["method"]) ? o["method"]! : .null,
                ]))
            }
        }
        var day: JSONValue = .null
        if let s = string(phone["paidAt"]), s.range(of: #"^\d{4}-\d{2}-\d{2}"#, options: .regularExpression) != nil {
            day = .string(String(s.prefix(10)))
        }
        return .object([
            "phonePaid": .number(phonePaid), "macPaid": .number(macPaid),
            "suggested": .number(jsCents(phonePaid - macPaid)), "day": day, "entries": .array(entries),
            "method": truthy(phone["paymentMethod"]) ? phone["paymentMethod"]! : .null,
        ])
    }

    static func deleteBlock(_ root: [String: JSONValue], _ e: Entry, _ mac: [String: JSONValue]?) -> String? {
        guard let mac else { return nil }
        if e.collection == "printLog" {
            if (jsNumber(mac["paidAmount"]) ?? 0) > 0 || (jsNumber(mac["depositAmount"]) ?? 0) > 0 { return "has_payments" }
            if truthy(mac["invoiceNum"]) || truthy(mac["invoiceNumber"]) { return "has_invoice" }
        }
        if e.collection == "clients", rows(root, "printLog").contains(where: { string(object($0)?["clientId"]) == e.id }) {
            return "has_jobs"
        }
        if e.collection == "expenses" && truthy(mac["vatClaimed"]) { return "in_vat_return" }
        return nil
    }

    static func norm(_ v: JSONValue?) -> String {
        let s = stripBidi(displayString(v)).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return s.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
    }
    static func digits(_ v: JSONValue?) -> String { displayString(v).filter { $0.isASCII && $0.isNumber } }

    /// `Date.parse` for the forms a book holds: an instant with or without
    /// fractional seconds, and a bare day (UTC midnight).
    static func msOf(_ v: JSONValue?) -> Double? {
        guard let s = string(v), !s.isEmpty else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return (d.timeIntervalSince1970 * 1000).rounded() }
        f.formatOptions = [.withInternetDateTime]
        if let d = f.date(from: s) { return d.timeIntervalSince1970 * 1000 }
        if s.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil {
            f.formatOptions = [.withFullDate]
            if let d = f.date(from: s) { return d.timeIntervalSince1970 * 1000 }
        }
        return nil
    }
    static func near(_ a: JSONValue?, _ b: JSONValue?) -> Bool {
        guard let x = msOf(a), let y = msOf(b) else { return false }
        return abs(x - y) <= duplicateDays * msDay
    }
    static func either(_ o: [String: JSONValue], _ a: String, _ b: String) -> JSONValue? { truthy(o[a]) ? o[a] : o[b] }

    static func maybeDuplicateOf(_ root: [String: JSONValue], _ e: Entry) -> String? {
        let p = e.phone ?? [:]
        let others = rows(root, e.collection).compactMap(object).filter { string($0["id"]) != e.id }
        var hit: [String: JSONValue]?
        switch e.collection {
        case "clients":
            let name = norm(p["name"]), phone = digits(p["phone"]), email = norm(p["email"])
            hit = others.first { r in
                (!name.isEmpty && norm(r["name"]) == name)
                    || (phone.count >= 6 && digits(r["phone"]) == phone)
                    || (!email.isEmpty && norm(r["email"]) == email)
            }
        case "printLog":
            let name = norm(p["project"])
            let client = string(p["clientId"]).flatMap { $0.isEmpty ? nil : $0 }
            hit = others.first { r in
                !name.isEmpty && norm(r["project"]) == name
                    && string(r["clientId"]).flatMap({ $0.isEmpty ? nil : $0 }) == client
                    && near(either(r, "createdAt", "date"), either(p, "createdAt", "date"))
            }
        case "expenses":
            hit = others.first { r in
                guard r["amount"] != nil, p["amount"] != nil,
                      let x = jsNumber(r["amount"]), let y = jsNumber(p["amount"]), x == y else { return false }
                return norm(either(r, "description", "vendor")) == norm(either(p, "description", "vendor"))
                    && near(either(r, "date", "createdAt"), either(p, "date", "createdAt"))
            }
        default: break
        }
        return hit.flatMap { string($0["id"]) }
    }

    static func newHasMoney(_ e: Entry) -> Bool {
        let p = e.phone ?? [:]
        if e.collection == "printLog" { return (jsNumber(p["price"]) ?? 0) > 0 || (jsNumber(p["paidAmount"]) ?? 0) > 0 }
        return e.collection == "expenses"
    }

    /// One row of the plan, as `lib/import-once.js planRow` builds it.
    static func planRow(_ root: [String: JSONValue], _ e: Entry) -> [String: JSONValue] {
        let mac = find(root, e.collection, e.id)?.record
        var row: [String: JSONValue] = [
            "key": .string(e.key), "collection": .string(e.collection), "id": .string(e.id),
            "kind": .string(e.deleted ? "delete" : (mac != nil ? "edit" : "new")),
            "title": .string(titleOf(mac.map(JSONValue.object) ?? e.phone.map(JSONValue.object), phoneName: e.name)),
            "macRev": mac.map { .number(revOf(.object($0))) } ?? .null,
            "macUpdatedAt": mac.flatMap { truthy($0["updatedAt"]) ? $0["updatedAt"] : nil } ?? .null,
            "phoneUpdatedAt": e.phone.flatMap { truthy($0["updatedAt"]) ? $0["updatedAt"] : nil } ?? .null,
            "stale": .bool(staleOf(e, mac)),
            "fields": .array([]), "status": .null, "payment": .null, "stock": .array([]),
            "maybeDuplicateOf": .null, "untakeable": .null, "defaultTick": .bool(false),
        ]
        guard phoneWritable.contains(e.collection) else { row["untakeable"] = .string("not_phone_writable"); return row }
        if e.deleted {
            guard mac != nil else { row["untakeable"] = .string("already_gone"); return row }
            row["untakeable"] = deleteBlock(root, e, mac).map(JSONValue.string) ?? .null
            return row
        }
        guard let mac else {
            let dup = maybeDuplicateOf(root, e)
            row["maybeDuplicateOf"] = dup.map(JSONValue.string) ?? .null
            row["defaultTick"] = .bool(dup == nil && !newHasMoney(e))
            row["payment"] = paymentOffer(e, nil)
            return row
        }
        let all = fields(e, mac)
        row["stock"] = .array(all.filter { $0["stock"] == .bool(true) }.map {
            .object(["path": $0["path"]!, "mac": $0["mac"]!, "phone": $0["phone"]!])
        })
        row["fields"] = .array(all.filter { $0["stock"] != .bool(true) }.map(JSONValue.object))
        if e.collection == "printLog", let s = string(e.phone?["status"]), .string(s) != (mac["status"] ?? .null) {
            row["status"] = .object(["mac": string(mac["status"]).flatMap { $0.isEmpty ? nil : $0 }.map(JSONValue.string) ?? .null,
                                     "phone": .string(s)])
        }
        row["payment"] = paymentOffer(e, mac)
        return row
    }

    // MARK: - The plan, the effects

    /// What the sheet shows: one row per key, in UTF-16 key order.
    public static func plan(root: [String: JSONValue], request: [String: JSONValue]) -> JSONValue {
        .object(["requestId": request["requestId"].flatMap { truthy($0) ? $0 : nil } ?? .null,
                 "rows": .array(entries(request).map { .object(planRow(root, $0)) })])
    }

    /// The effects a host may perform after commit: never a customer message,
    /// webhooks only when the owner asked, nothing that is the desk's screen.
    public static func hostEffects(_ effects: [JSONValue], notifyApps: Bool) -> [JSONValue] {
        effects.filter { e in
            guard let t = string(object(e)?["type"]) else { return false }
            if t == "save" || t == "render" || t.hasPrefix("toast") { return false }
            if customerMessages.contains(t) { return false }
            if webhooks.contains(t) && !notifyApps { return false }
            return true
        }
    }

    // MARK: - Apply

    public struct Applied: Sendable {
        public var root: [String: JSONValue]
        public var outcome: [String: [String]]
        public var losses: [JSONValue]
        /// What the host may do after commit. Empty from the engine's rules,
        /// which do not hand their effects back over the bridge: the Mac builds
        /// its sends from the book, as its LAN routes do.
        public var effects: [JSONValue]
        public var outcomeJSON: JSONValue {
            .object(["taken", "declined", "stale", "couldNotApply"].reduce(into: [:]) { $0[$1] = .array((outcome[$1] ?? []).map(JSONValue.string)) })
        }
    }

    /// Apply the owner's ticks in ONE pass over the book: for each key, its
    /// fields, then its status, then its payment. A step that fails marks the
    /// key `couldNotApply`, and what the key already changed is put back.
    /// Every key ends in exactly one list of the outcome.
    public static func apply(root input: [String: JSONValue], request: [String: JSONValue],
                             ticks: [String: JSONValue], now: Double, today: String?, device: String?,
                             notifyApps: Bool = false, steps: Steps) async throws -> Applied {
        var book = input
        var outcome: [String: [String]] = ["taken": [], "declined": [], "stale": [], "couldNotApply": []]
        var losses: [JSONValue] = []
        let effects: [JSONValue] = []
        let requestId = string(request["requestId"]) ?? ""
        var n = 0
        func lose(_ e: Entry, _ row: [String: JSONValue], _ reason: String) {
            losses.append(.object(["key": .string(e.key), "collection": .string(e.collection), "id": .string(e.id),
                                   "reason": .string(reason), "phone": e.phone.map(JSONValue.object) ?? .null,
                                   "deleted": .bool(e.deleted), "title": row["title"] ?? .string("")]))
        }
        for e in entries(request) {
            let row = planRow(book, e)
            let t = object(ticks[e.key])
            let tickedFields: [String] = {
                if case .array(let a)? = t?["fields"] { return a.compactMap(string) }
                return []
            }()
            let wantsStatus = t?["status"] == .bool(true)
            let payment = object(t?["payment"])
            let asked = t != nil && (!tickedFields.isEmpty || wantsStatus || payment != nil
                || t?["create"] == .bool(true) || t?["remove"] == .bool(true))
            let stale = row["stale"] == .bool(true)
            guard asked, let t else {
                outcome[stale ? "stale" : "declined", default: []].append(e.key)
                lose(e, row, stale ? "stale" : "declined")
                continue
            }
            if let why = string(row["untakeable"]) {
                outcome["couldNotApply", default: []].append(e.key); lose(e, row, why); continue
            }
            if let planRev = t["planRev"], planRev != .null, case .number(let macRev)? = row["macRev"],
               jsNumber(planRev) != macRev {
                outcome["couldNotApply", default: []].append(e.key); lose(e, row, "changed_since_shown"); continue
            }
            var work = book
            var failed: String?
            n += 1
            let ctx = Ctx(now: now, today: today, device: device, editId: "imp-\(requestId)-\(n)")
            let kind = string(row["kind"])
            if kind == "delete" {
                if t["remove"] != .bool(true) { failed = "not_ticked" }
                else { work[e.collection] = .array(rows(work, e.collection).filter { idOf($0) != e.id }) }
            } else if kind == "new" {
                if t["create"] != .bool(true) { failed = "not_ticked" }
                else {
                    var rec = e.phone ?? [:]
                    for k in ["paidAmount", "paymentStatus", "paidAt", "paymentAudit", "invoiceNum", "invoiceNumber", "invoiceParty", "rev"] {
                        rec.removeValue(forKey: k)
                    }
                    work[e.collection] = .array(rows(work, e.collection) + [.object(rec)])
                }
            } else if !tickedFields.isEmpty {
                let shown: [[String: JSONValue]] = {
                    if case .array(let a)? = row["fields"] { return a.compactMap(object) }
                    return []
                }()
                var next: [String: JSONValue] = [:]
                for path in tickedFields {
                    guard let f = shown.first(where: { string($0["path"]) == path }) else { continue }
                    if f["takeable"] != .bool(true) { failed = string(f["block"]) ?? "untakeable"; break }
                    next[path] = e.phone?[path] ?? .null
                    if path == "priorityLevel", let p = e.phone?["priority"] { next["priority"] = p }
                }
                if failed == nil && !next.isEmpty {
                    let machine = next.removeValue(forKey: "machineId")
                    if !next.isEmpty {
                        let r = try await edit(work, e.collection, e.id, next, ctx, steps)
                        if let code = r.code { failed = code } else if let root = r.root { work = root }
                    }
                    if failed == nil, let machine {
                        let r = try await steps.rest("orderPatch", work, [.string(e.id), .object(["machineId": machine]),
                                                                           .object(["nowMs": .number(now)])])
                        if r.status != 200 { failed = string(object(r.body)?["code"]) ?? "machine_refused" }
                        else if let s = r.store { work = s }
                    }
                }
            }
            if failed == nil, wantsStatus, let st = object(row["status"]), let to = string(st["phone"]) {
                var c: [String: JSONValue] = ["nowMs": .number(now)]
                c["today"] = today.map(JSONValue.string) ?? .null
                let r = try await steps.rest("orderPatch", work, [.string(e.id), .object(["status": .string(to)]), .object(c)])
                if r.status != 200 { failed = string(object(r.body)?["code"]) ?? "move_refused" }
                else if let s = r.store { work = s }
            }
            if failed == nil, let payment {
                let amount = jsNumber(payment["amount"])
                let day = string(payment["day"]).flatMap {
                    $0.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil ? $0 : nil
                }
                if e.collection != "printLog" || amount == nil || !(jsCents(amount!) > 0) || day == nil || payment["amount"] == nil {
                    failed = "payment_not_confirmed"
                } else {
                    let method = string(payment["method"]).flatMap { $0.isEmpty ? nil : $0 }
                    let actor: JSONValue = .object(["device": device.map(JSONValue.string) ?? .null, "role": .string("owner")])
                    let r = try await steps.rest("orderPayment", work, [
                        .string(e.id),
                        .object(["amount": .number(jsCents(amount!)), "method": method.map(JSONValue.string) ?? .null]),
                        .object(["nowMs": .number(now), "today": .string(day!), "rand": .string(String(n)), "actor": actor]),
                    ])
                    if r.status != 200 { failed = string(object(r.body)?["code"]) ?? "payment_refused" }
                    else if let s = r.store { work = s }
                }
            }
            if let failed {
                outcome["couldNotApply", default: []].append(e.key); lose(e, row, failed); continue
            }
            book = work
            outcome["taken", default: []].append(e.key)
            let shownPaths: [String] = {
                if case .array(let a)? = row["fields"] { return a.compactMap { string(object($0)?["path"]) } }
                return []
            }()
            let left = shownPaths.filter { !tickedFields.contains($0) }
            if !left.isEmpty || (row["status"] != .null && !wantsStatus) || (row["payment"] != .null && payment == nil) {
                losses.append(.object(["key": .string(e.key), "collection": .string(e.collection), "id": .string(e.id),
                                       "reason": .string("partly_taken"), "fields": .array(left.map(JSONValue.string)),
                                       "phone": e.phone.map(JSONValue.object) ?? .null, "deleted": .bool(false),
                                       "title": row["title"] ?? .string("")]))
            }
        }
        return Applied(root: book, outcome: outcome, losses: losses, effects: hostEffects(effects, notifyApps: notifyApps))
    }

    /// Plain and tracked fields on one record: the customer first (its own
    /// rule), then plain fields, then the tracked ones through the job edit rule.
    static func edit(_ root: [String: JSONValue], _ collection: String, _ id: String,
                     _ next: [String: JSONValue], _ ctx: Ctx, _ steps: Steps) async throws -> (root: [String: JSONValue]?, code: String?) {
        var list = rows(root, collection)
        guard let at = list.firstIndex(where: { idOf($0) == id }), var rec = object(list[at]) else { return (nil, "gone") }
        let settings = object(root["settings"]) ?? [:]
        if collection == "printLog", let to = next["clientId"] {
            let r = try await steps.customer(.object(rec), string(to), rows(root, "clients"), settings, ctx)
            guard r.ok, let after = object(r.order) else { return (nil, r.reason ?? "customer_locked") }
            rec = after
        }
        var tracked: [String: JSONValue] = [:]
        for (k, v) in next {
            if collection == "printLog" && k == "clientId" { continue }
            if collection == "printLog" && editRuleFields.contains(k) { tracked[k] = v }
            else if v == .null { rec.removeValue(forKey: k) }
            else { rec[k] = v }
        }
        if !tracked.isEmpty {
            guard let after = object(try await steps.tracked(.object(rec), tracked, settings, ctx)) else { return (nil, "rules_not_loaded") }
            rec = after
        }
        list[at] = .object(rec)
        var out = root
        out[collection] = .array(list)
        return (out, nil)
    }

    // MARK: - The decided stub, restores, pruning

    /// Each taken key's rev in the book AS WRITTEN (null for a removal).
    public static func bookStamp(root: [String: JSONValue], taken: [String]) -> JSONValue {
        var revs: [String: JSONValue] = [:]
        for key in taken {
            guard let colon = key.firstIndex(of: ":") else { continue }
            let found = find(root, String(key[..<colon]), String(key[key.index(after: colon)...]))
            revs[key] = found.map { .number(revOf(.object($0.record))) } ?? .null
        }
        let bookId = object(root["settings"]).flatMap { truthy($0["bookId"]) ? $0["bookId"] : nil } ?? .null
        return .object(["bookId": bookId, "revs": .object(revs)])
    }

    /// The book still holds what was taken. A restored book that lost it fails, and the request reopens.
    public static func stampSurvives(root: [String: JSONValue], stamp: JSONValue?) -> Bool {
        guard let revs = object(object(stamp)?["revs"]) else { return true }
        for (key, rev) in revs {
            guard let colon = key.firstIndex(of: ":") else { continue }
            let found = find(root, String(key[..<colon]), String(key[key.index(after: colon)...]))
            if rev == .null { if found != nil { return false }; continue }
            guard let found, revOf(.object(found.record)) >= (jsNumber(rev) ?? 0) else { return false }
        }
        return true
    }

    static func iso(_ ms: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

    public static func stub(request: [String: JSONValue], outcome: [String: [String]], stamp: JSONValue?, now: Double) -> JSONValue {
        let list: (String) -> JSONValue = { .array((outcome[$0] ?? []).map(JSONValue.string)) }
        return .object(["requestId": request["requestId"].flatMap { truthy($0) ? $0 : nil } ?? .null,
                        "status": .string("decided"), "decidedAt": .string(iso(now)),
                        "taken": list("taken"), "declined": list("declined"), "stale": list("stale"),
                        "couldNotApply": list("couldNotApply"), "stamp": stamp ?? .null])
    }

    /// One pass over the sidecar's entries (`{ request, stub, stampOkSince }`): reopen what a
    /// restore lost, drop a full request 90 days after its stamp first held, drop a stub after a year.
    public static func prune(entries: [JSONValue], root: [String: JSONValue], now: Double) -> (entries: [JSONValue], reopened: [JSONValue]) {
        var out: [JSONValue] = []
        var reopened: [JSONValue] = []
        for e0 in entries {
            guard var e = object(e0) else { continue }
            guard let stub = object(e["stub"]), string(stub["status"]) == "decided" else { out.append(.object(e)); continue }
            if let decided = msOf(stub["decidedAt"]), now - decided >= keepStubDays * msDay { continue }
            if !stampSurvives(root: root, stamp: stub["stamp"]) {
                let request = e["request"] ?? .null
                let keysOnly = request == .null
                reopened.append(.object(["requestId": stub["requestId"] ?? .null, "keysOnly": .bool(keysOnly)]))
                var s = stub
                s["status"] = .string("waiting"); s["reopened"] = .bool(true); s["keysOnly"] = .bool(keysOnly)
                out.append(.object(["request": request, "stub": .object(s), "stampOkSince": .null]))
                continue
            }
            if e["stampOkSince"] == nil || e["stampOkSince"] == .null { e["stampOkSince"] = .number(now) }
            if let since = jsNumber(e["stampOkSince"]), e["request"] != nil, e["request"] != .null,
               now - since >= keepRequestDays * msDay {
                e["request"] = .null
            }
            out.append(.object(e))
        }
        return (out, reopened)
    }

    /// `GET …/import-request/<id>` for a stub whose request is gone: 410 with the key lists.
    public static func prunedAnswer(stub: JSONValue) -> (status: Int, body: JSONValue) {
        let s = object(stub) ?? [:]
        return (410, .object(["status": .string("decided"), "pruned": .bool(true),
                              "taken": s["taken"] ?? .array([]), "declined": s["declined"] ?? .array([]),
                              "stale": s["stale"] ?? .array([]), "couldNotApply": s["couldNotApply"] ?? .array([]),
                              "decidedAt": s["decidedAt"] ?? .null]))
    }
}
