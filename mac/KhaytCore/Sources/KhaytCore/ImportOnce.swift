import Foundation

/// "Import once" (item 12): a phone's refused edits, decided by the owner,
/// once. The rule is `lib/import-once.js`; this is its Swift twin, held to
/// `test/fixtures/import-once-vectors.json` (`ImportOnceVectorTests`).
///
/// The orchestration and every pure rule are Swift. The changes themselves
/// are the routes' own rules, passed in as `Steps` and run by the caller —
/// on the Mac, its own write path (`Shop.importSteps`): a job's fields by
/// `applyJobEdit`, its machine and stage by the Mac's real move (`applyMove`
/// inside the write, then `orderPatch`), a payment by the additive
/// `orderPayment`, a new job by `orderImport`, a removal by record-delete.
/// `orderPayment` is built on the money engine, which ports to Swift last
/// (Turki, Dec 4): it stays a known engine dependency until its turn.
///
/// ALLOWLISTS, never denylists; stock for information only; a masked secret
/// never written; expenses shown and not taken until the filed-period rules
/// are Swift (Dev Hub, Dec 5). Effects are generic (`E`): each step returns
/// what the host owes after commit, kept per key and dropped with a key that
/// is put back.
public enum ImportOnce {

    // MARK: - The lists (lib/import-once.js)

    public static let phoneWritable: [String] = ["printLog", "inventory", "waitingList", "expenses", "wasteLog", "clients",
        "suppliers", "machMaintTasks", "machMaintLog", "waitingListHistory", "consumables", "purchaseOrders"]
    public static let importable: [String: [String]] = [
        "printLog": ["clientId", "project", "price", "discountPct", "shippingCost", "extraLines", "dueDate",
                     "priorityLevel", "notes", "tags", "internalNotes", "invoiceNotes", "courierName", "trackingNumber",
                     "deliveryAddress", "operatorId", "nonBusiness", "customData", "machineId"],
        "clients": ["name", "phone", "email", "address", "city", "company", "notes", "tags", "whatsapp"],
        "inventory": ["material", "brand", "color", "colour", "cost", "vendor", "notes", "materialType", "lot",
                      "filament", "reorderPoint", "colourVariant", "sku", "printTemp", "bedTemp", "barcode"],
        "waitingList": ["status", "reminderDate"],
        "suppliers": ["name", "phone", "email", "website", "notes", "category", "leadDays"],
        "consumables": ["name", "unit", "notes", "reorderLevel", "supplier", "cost"],
    ]
    public static let creatable: [String] = ["printLog", "clients", "inventory", "waitingList", "suppliers", "consumables"]
    /// What a NEW record carries, per collection (wider than an edit's); the rest is named in a loss.
    public static let create: [String: [String]] = [
        "printLog": ["project", "clientId", "machineId", "notes", "price", "discountPct", "shippingCost", "parts",
                     "internalNotes", "invoiceNotes", "deliveryAddress", "material", "tags", "customData", "priorityLevel", "dueDate",
                     "currency", "fxRate"],
        "clients": ["name", "nameEn", "nameAr", "phone", "email", "whatsapp", "address", "city", "country",
                    "company", "vatNumber", "crNumber", "currency", "notes", "tags", "source"],
        "inventory": ["material", "brand", "color", "colour", "cost", "vendor", "notes", "materialType", "lot",
                      "filament", "reorderPoint", "colourVariant", "sku", "printTemp", "bedTemp", "barcode",
                      "weight", "weightRemaining", "weightTotal", "spoolWeight", "remaining"],
        "waitingList": ["project", "name", "clientName", "clientId", "phone", "email", "description", "notes",
                        "priority", "estimatedValue", "reminderDate", "status", "addedAt", "source", "material"],
        "suppliers": ["name", "vat", "vatNumber", "phone", "email", "website", "address", "contactName", "notes",
                      "category", "leadDays"],
        "consumables": ["name", "unit", "notes", "category", "supplier", "cost", "stock", "minStock",
                        "reorderLevel", "usagePerHour", "isPackaging"],
    ]
    public static let createElsewhere: [String] = ["id", "rev", "updatedAt", "createdAt", "status", "machine", "client", "priority",
        "paidAmount", "paymentStatus", "paidAt", "paymentAudit"]
    /// The type each plain field must have; text is anything not named.
    public static let types: [String: [String: String]] = [
        "inventory": ["cost": "number", "reorderPoint": "number", "printTemp": "number", "bedTemp": "number",
                      "weight": "number", "weightRemaining": "number", "weightTotal": "number", "spoolWeight": "number",
                      "remaining": "number", "barcode": "barcode"],
        "consumables": ["cost": "number", "stock": "number", "minStock": "number", "reorderLevel": "number",
                        "usagePerHour": "number", "isPackaging": "bool"],
        "suppliers": ["leadDays": "number"],
        "clients": ["tags": "tags"],
        "waitingList": ["estimatedValue": "number"],
    ]
    /// The stages a move may take a job to (`lib/lan-rest.js ORDER_STATUSES`).
    public static let movable: [String] = ["pending", "printing", "post", "qc", "completed", "on_hold"]
    /// The collections whose fields this file writes itself.
    static let plainCollections: [String] = ["clients", "inventory", "suppliers", "consumables"]
    public static let removable: [String] = ["printLog", "clients", "waitingList", "suppliers", "consumables"]
    public static let phoneMoneyFields: [String: [String]] = [
        "printLog": ["price", "discountPct", "shippingCost", "extraLines", "nonBusiness"],
        "inventory": ["cost"],
        "consumables": ["cost"],
    ]
    public static let stockFields: [String: [String]] = [
        "inventory": ["weight", "weightRemaining", "weightTotal", "remaining", "spoolWeight", "usageHistory", "used", "usedWeight"],
        "consumables": ["stock", "qty", "quantity", "usageHistory"],
    ]
    public static let neverShown: [String] = ["id", "rev", "updatedAt", "createdAt", "paidAmount", "paymentStatus", "paidAt",
        "paymentAudit", "paymentLog", "editHistory", "statusHistory", "invoiceNum", "invoiceNumber", "invoiceTaxHeld", "invoiceQr"]
    public static let jobShownElsewhere: [String] = ["status", "machine", "priority", "client"]
    public static let mask = "__KHAYT_MASKED__"
    public static let customerMessages: [String] = ["email", "telegram", "whatsapp", "sms", "ensure_survey_token"]
    public static let webhooks: [String] = ["webhook", "order_webhook"]
    public static let keepRequestDays: Double = 90
    public static let keepStubDays: Double = 365
    static let duplicateDays: Double = 7
    static let msDay: Double = 86_400_000

    // MARK: - The steps

    /// What a step was given beyond its arguments.
    public struct Ctx: Sendable {
        public var now: Double
        public var today: String?
        public var editId: String
    }

    /// What one step did: the book after, why not, and what it owes after commit.
    public struct StepResult<E: Sendable>: Sendable {
        public var ok: Bool
        public var root: [String: JSONValue]?
        public var code: String?
        public var changed: Bool
        public var effects: [E]
        public init(ok: Bool, root: [String: JSONValue]? = nil, code: String? = nil, changed: Bool = true, effects: [E] = []) {
            self.ok = ok; self.root = root; self.code = code; self.changed = changed; self.effects = effects
        }
    }

    /// The record-delete verdicts for the book as it is: a refusal per job and customer id.
    public struct Verdicts: Sendable {
        public var orders: [String: String]
        public var clients: [String: String]
        public init(orders: [String: String] = [:], clients: [String: String] = [:]) { self.orders = orders; self.clients = clients }
    }

    /// The routes' own rules, run by the caller.
    public struct Steps<E: Sendable>: Sendable {
        /// `lib/order-edit.js applyJobEdit` on one job, in the book.
        public var jobEdit: @Sendable (_ root: [String: JSONValue], _ id: String, _ fields: [String: JSONValue], _ ctx: Ctx) async throws -> StepResult<E>
        /// `lib/lan-rest.js` by name: `orderPatch` (the Mac's real move for a status), `orderPayment`,
        /// `orderImport`, `inventoryCreate`, `waitingListPatch`.
        public var rest: @Sendable (_ op: String, _ root: [String: JSONValue], _ args: [JSONValue]) async throws -> StepResult<E>
        /// `lib/record-delete.js` for `printLog` and `clients`.
        public var remove: @Sendable (_ root: [String: JSONValue], _ collection: String, _ id: String) async throws -> StepResult<E>
        /// Why record-delete would refuse to remove this job or customer from the book as it is now, or nil.
        public var refusal: @Sendable (_ root: [String: JSONValue], _ collection: String, _ id: String) async throws -> String?
        public init(jobEdit: @escaping @Sendable ([String: JSONValue], String, [String: JSONValue], Ctx) async throws -> StepResult<E>,
                    rest: @escaping @Sendable (String, [String: JSONValue], [JSONValue]) async throws -> StepResult<E>,
                    remove: @escaping @Sendable ([String: JSONValue], String, String) async throws -> StepResult<E>,
                    refusal: @escaping @Sendable ([String: JSONValue], String, String) async throws -> String?) {
            self.jobEdit = jobEdit; self.rest = rest; self.remove = remove; self.refusal = refusal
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
    static func nonEmpty(_ v: JSONValue?) -> String? { string(v).flatMap { $0.isEmpty ? nil : $0 } }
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
    static func revOf(_ r: [String: JSONValue]) -> Double { jsNumber(r["rev"]) ?? 0 }
    /// JavaScript's `Math.round(n * 100) / 100`: half rounds UP, also below zero.
    static func cents(_ n: Double) -> Double { (n * 100 + 0.5).rounded(.down) / 100 }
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
    static func isDay(_ s: String) -> Bool { s.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil }
    static func inList(_ table: [String: [String]], _ collection: String, _ path: String) -> Bool {
        (table[collection] ?? []).contains(path)
    }

    public static func keyOf(_ collection: String, _ id: String) -> String { "\(collection):\(id)" }

    /// Bidi controls (U+202A–202E, U+2066–2069) out of anything a phone named.
    public static func stripBidi(_ s: String) -> String {
        String(String.UnicodeScalarView(s.unicodeScalars.filter {
            !((0x202A...0x202E).contains($0.value) || (0x2066...0x2069).contains($0.value))
        }))
    }

    /// At most `max` UTF-16 units, never cutting a surrogate pair in half.
    static func cut(_ s: String, _ max: Int) -> String {
        let units = Array(s.utf16)
        guard units.count > max else { return s }
        let end = UTF16.isLeadSurrogate(units[max - 1]) ? max - 1 : max
        return String(decoding: units[..<end], as: UTF16.self)
    }

    /// A plain field's value as it may be written: `.null` clears it; nil is the wrong type.
    public static func typed(_ collection: String, _ path: String, _ v: JSONValue) -> JSONValue? {
        if v == .null { return .null }
        switch types[collection]?[path] ?? "text" {
        case "number":
            if case .number(let n) = v, n.isFinite, n >= 0 { return v }
            return nil
        case "bool":
            if case .bool = v { return v }
            return nil
        case "barcode":
            guard case .string(let s) = v else { return nil }
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return t.range(of: #"^\d{8,14}$"#, options: .regularExpression) != nil ? .string(t) : nil
        case "tags":
            guard case .array(let a) = v else { return nil }
            var tags: [String] = []
            for x in a { guard case .string(let s) = x else { return nil }; tags.append(s.trimmingCharacters(in: .whitespacesAndNewlines)) }
            return .array(Set(tags.filter { !$0.isEmpty }).sorted(by: utf16Less).map(JSONValue.string))
        default:
            guard case .string(let s) = v else { return nil }
            return .string(cut(s.trimmingCharacters(in: .whitespacesAndNewlines), 2000))
        }
    }

    /// Whether a value holds a masked secret anywhere inside it.
    public static func masked(_ v: JSONValue?) -> Bool {
        switch v {
        case .string(let s)?: return s.contains(mask)
        case .array(let a)?: return a.contains { masked($0) }
        case .object(let o)?: return o.values.contains { masked($0) }
        default: return false
        }
    }

    static func displayString(_ v: JSONValue?) -> String {
        switch v {
        case .string(let s)?: return s
        case .number(let n)?: return n == n.rounded() && abs(n) < 1e15 ? String(Int64(n)) : String(n)
        case .bool(let b)?: return b ? "true" : "false"
        default: return ""
        }
    }

    static func titleOf(_ record: [String: JSONValue]?, phoneName: String?) -> String {
        let r = record ?? [:]
        let t = ["project", "name", "title", "description", "vendor", "label", "jobNumber"].lazy
            .compactMap { truthy(r[$0]) ? r[$0] : nil }.first
        let s = t.map { displayString($0) } ?? (phoneName.flatMap { $0.isEmpty ? nil : $0 } ?? "")
        return cut(stripBidi(s), 200)
    }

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
        guard let mac, let base = numberOrNull(e.baseRev) else { return false }
        return base != revOf(mac)
    }

    static func fieldsOf(_ e: Entry, _ mac: [String: JSONValue]) -> (fields: [JSONValue], stock: [JSONValue]) {
        guard let phone = e.phone else { return ([], []) }
        var fields: [JSONValue] = [], stock: [JSONValue] = []
        for path in Set(phone.keys).union(mac.keys).sorted(by: utf16Less) {
            if neverShown.contains(path) || path.hasPrefix("_") { continue }
            if e.collection == "printLog" && jobShownElsewhere.contains(path) { continue }
            guard let pv = phone[path] else { continue }
            if pv == (mac[path] ?? .null) { continue }
            if inList(stockFields, e.collection, path) {
                stock.append(.object(["path": .string(path), "mac": mac[path] ?? .null, "phone": pv]))
                continue
            }
            let hidden = masked(pv)
            var block: String? = hidden ? "masked" : (inList(importable, e.collection, path) ? nil : "not_importable")
            if block == nil, plainCollections.contains(e.collection), typed(e.collection, path, pv) == nil { block = "bad_type" }
            fields.append(.object([
                "path": .string(path), "mac": mac[path] ?? .null, "phone": hidden ? .null : pv,
                "money": .bool(inList(phoneMoneyFields, e.collection, path)),
                "takeable": .bool(block == nil), "block": block.map(JSONValue.string) ?? .null,
            ]))
        }
        return (fields, stock)
    }

    static func paymentOffer(_ e: Entry, _ mac: [String: JSONValue]?) -> JSONValue {
        guard e.collection == "printLog", let phone = e.phone else { return .null }
        let phonePaid = cents(max(0, jsNumber(phone["paidAmount"]) ?? 0))
        let macPaid = mac.map { cents(max(0, jsNumber($0["paidAmount"]) ?? 0)) } ?? 0
        guard phonePaid > macPaid else { return .null }
        var macIds = Set<String>()
        if let mac, case .array(let a)? = mac["paymentAudit"] {
            for p in a { if let id = nonEmpty(object(p)?["id"]) { macIds.insert(id) } }
        }
        var entries: [JSONValue] = []
        if case .array(let a)? = phone["paymentAudit"] {
            for p in a {
                guard let o = object(p) else { continue }
                if let id = nonEmpty(o["id"]), macIds.contains(id) { continue }
                var added: JSONValue = .null
                if case .number(let n)? = o["added"], n.isFinite, n != 0 { added = .number(n) }
                entries.append(.object([
                    "id": nonEmpty(o["id"]).map(JSONValue.string) ?? .null,
                    "at": nonEmpty(o["at"]).map(JSONValue.string) ?? .null,
                    "added": added,
                    "method": nonEmpty(o["method"]).map(JSONValue.string) ?? .null,
                ]))
            }
        }
        var day: JSONValue = .null
        if let s = string(phone["paidAt"]), s.range(of: #"^\d{4}-\d{2}-\d{2}"#, options: .regularExpression) != nil {
            day = .string(String(s.prefix(10)))
        }
        return .object([
            "phonePaid": .number(phonePaid), "macPaid": .number(macPaid),
            "suggested": .number(cents(phonePaid - macPaid)), "day": day, "entries": .array(entries),
            "method": nonEmpty(phone["paymentMethod"]).map(JSONValue.string) ?? .null,
        ])
    }

    static func deleteBlock(_ e: Entry, _ verdicts: Verdicts) -> String? {
        guard removable.contains(e.collection) else { return "make_on_mac" }
        if e.collection == "printLog" { return verdicts.orders[e.id] }
        if e.collection == "clients" { return verdicts.clients[e.id] }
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
        if isDay(s) {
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
            let client = nonEmpty(p["clientId"])
            hit = others.first { r in
                !name.isEmpty && norm(r["project"]) == name && nonEmpty(r["clientId"]) == client
                    && near(either(r, "createdAt", "date"), either(p, "createdAt", "date"))
            }
        case "suppliers":
            let name = norm(p["name"])
            hit = others.first { !name.isEmpty && norm($0["name"]) == name }
        default: break
        }
        return hit.flatMap { string($0["id"]) }
    }

    static func newHasMoney(_ e: Entry) -> Bool {
        guard e.collection == "printLog" else { return false }
        let p = e.phone ?? [:]
        return (jsNumber(p["price"]) ?? 0) > 0 || (jsNumber(p["paidAmount"]) ?? 0) > 0
    }

    static func createdStage(_ phone: [String: JSONValue]?) -> String { string(phone?["status"]) == "quote" ? "quote" : "pending" }

    /// One row of the plan, as `lib/import-once.js planRow` builds it.
    static func planRow(_ root: [String: JSONValue], _ e: Entry, verdicts: Verdicts, noPayments: Bool) -> [String: JSONValue] {
        let mac = find(root, e.collection, e.id)?.record
        var row: [String: JSONValue] = [
            "key": .string(e.key), "collection": .string(e.collection), "id": .string(e.id),
            "kind": .string(e.deleted ? "delete" : (mac != nil ? "edit" : "new")),
            "title": .string(titleOf(mac ?? e.phone, phoneName: e.name)),
            "macRev": mac.map { .number(revOf($0)) } ?? .null,
            "macUpdatedAt": nonEmpty(mac?["updatedAt"]).map(JSONValue.string) ?? .null,
            "phoneUpdatedAt": nonEmpty(e.phone?["updatedAt"]).map(JSONValue.string) ?? .null,
            "stale": .bool(staleOf(e, mac)),
            "fields": .array([]), "status": .null, "payment": .null, "stock": .array([]),
            "maybeDuplicateOf": .null, "untakeable": .null, "defaultTick": .bool(false),
        ]
        guard phoneWritable.contains(e.collection) else { row["untakeable"] = .string("not_phone_writable"); return row }
        if e.collection == "expenses" { row["untakeable"] = .string("expense_on_mac"); return row }
        if e.deleted {
            guard mac != nil else { row["untakeable"] = .string("already_gone"); return row }
            row["untakeable"] = deleteBlock(e, verdicts).map(JSONValue.string) ?? .null
            return row
        }
        guard let mac else {
            guard creatable.contains(e.collection) else { row["untakeable"] = .string("make_on_mac"); return row }
            if masked(e.phone.map(JSONValue.object)) { row["untakeable"] = .string("masked"); return row }
            let dup = maybeDuplicateOf(root, e)
            row["maybeDuplicateOf"] = dup.map(JSONValue.string) ?? .null
            row["defaultTick"] = .bool(dup == nil && !newHasMoney(e))
            if e.collection == "printLog" {
                let at = createdStage(e.phone)
                if let s = string(e.phone?["status"]), s != at {
                    row["status"] = .object(["mac": .string(at), "phone": .string(s)])
                }
                row["payment"] = noPayments ? .null : paymentOffer(e, nil)
            }
            return row
        }
        if importable[e.collection] == nil { row["untakeable"] = .string("make_on_mac") }
        let f = fieldsOf(e, mac)
        row["fields"] = .array(f.fields)
        row["stock"] = .array(f.stock)
        if e.collection == "printLog", let s = string(e.phone?["status"]), .string(s) != (mac["status"] ?? .null) {
            row["status"] = .object(["mac": nonEmpty(mac["status"]).map(JSONValue.string) ?? .null, "phone": .string(s)])
        }
        if !noPayments { row["payment"] = paymentOffer(e, mac) }
        return row
    }

    // MARK: - The plan, the effects

    /// What the sheet shows: one row per key, in UTF-16 key order. `verdicts`
    /// are record-delete's for the book as it is.
    public static func plan(root: [String: JSONValue], request: [String: JSONValue], verdicts: Verdicts) -> JSONValue {
        let noPayments = request["reopened"] == .bool(true)
        return .object(["requestId": nonEmpty(request["requestId"]).map(JSONValue.string) ?? .null,
                        "rows": .array(entries(request).map { .object(planRow(root, $0, verdicts: verdicts, noPayments: noPayments)) })])
    }

    /// The lib's effects a host may perform after commit: never a customer
    /// message, webhooks only when the owner asked, nothing that is the desk's screen.
    public static func hostEffects(_ effects: [JSONValue], notifyApps: Bool) -> [JSONValue] {
        effects.filter { e in
            guard let t = string(object(e)?["type"]) else { return false }
            if t == "save" || t == "render" || t.hasPrefix("toast") { return false }
            if customerMessages.contains(t) { return false }
            if webhooks.contains(t) && !notifyApps { return false }
            return true
        }
    }

    /// A new plain record's fields: its create allowlist, typed, never a mask.
    static func createdFields(_ collection: String, _ phone: [String: JSONValue]) -> [String: JSONValue] {
        var out: [String: JSONValue] = [:]
        for p in create[collection] ?? [] {
            guard let v = phone[p], v != .null, !masked(v), let t = typed(collection, p, v), t != .null else { continue }
            out[p] = t
        }
        return out
    }

    /// What the phone's copy of a NEW record held that the created record did not take.
    static func notCarried(_ collection: String, _ phone: [String: JSONValue], _ created: [String: JSONValue]) -> [String] {
        phone.keys.sorted(by: utf16Less).filter { k in
            if k.hasPrefix("_") || createElsewhere.contains(k) { return false }
            return collection == "printLog" ? !(create["printLog"] ?? []).contains(k) : created[k] == nil
        }
    }

    // MARK: - Apply

    public struct Applied<E: Sendable>: Sendable {
        public var root: [String: JSONValue]
        public var outcome: [String: [String]]
        public var losses: [JSONValue]
        /// What the host owes after commit, per taken key, in order. A key put
        /// back took its effects with it.
        public var effects: [(key: String, effects: [E])]
        public var outcomeJSON: JSONValue {
            .object(["taken", "declined", "stale", "couldNotApply"].reduce(into: [:]) { $0[$1] = .array((outcome[$1] ?? []).map(JSONValue.string)) })
        }
    }

    /// Apply the owner's ticks in ONE pass over the book — see `lib/import-once.js importApply`.
    /// `planRev` is required for a record the book holds; within a key: create or
    /// fields, then status, then payment; a failed step puts the whole key back; a
    /// key whose ticks change nothing is `nothing_to_take`, never taken.
    public static func apply<E: Sendable>(root input: [String: JSONValue], request: [String: JSONValue],
                                          ticks: [String: JSONValue], now: Double, today: String?,
                                          device: String?, hostDevice: String?, approvedBy: String?,
                                          steps: Steps<E>) async throws -> Applied<E> {
        var book = input
        var outcome: [String: [String]] = ["taken": [], "declined": [], "stale": [], "couldNotApply": []]
        var losses: [JSONValue] = []
        var effects: [(key: String, effects: [E])] = []
        let requestId = string(request["requestId"]) ?? ""
        let noPayments = request["reopened"] == .bool(true)
        var n = 0
        func lose(_ e: Entry, _ row: [String: JSONValue], _ reason: String) {
            losses.append(.object(["key": .string(e.key), "collection": .string(e.collection), "id": .string(e.id),
                                   "reason": .string(reason), "phone": e.phone.map(JSONValue.object) ?? .null,
                                   "deleted": .bool(e.deleted), "title": row["title"] ?? .string("")]))
        }
        for e in entries(request) {
            var verdicts = Verdicts()
            if e.deleted, e.collection == "printLog" || e.collection == "clients", find(book, e.collection, e.id) != nil,
               let why = (try? await steps.refusal(book, e.collection, e.id)) ?? nil {
                if e.collection == "printLog" { verdicts.orders[e.id] = why } else { verdicts.clients[e.id] = why }
            }
            let row = planRow(book, e, verdicts: verdicts, noPayments: noPayments)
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
            func fail(_ code: String) { outcome["couldNotApply", default: []].append(e.key); lose(e, row, code) }
            if let why = string(row["untakeable"]) { fail(why); continue }
            if case .number(let macRev)? = row["macRev"] {
                guard let planRev = t["planRev"], planRev != .null else { fail("plan_required"); continue }
                if jsNumber(planRev) != macRev { fail("changed_since_shown"); continue }
            }
            n += 1
            let ctx = Ctx(now: now, today: today, editId: "imp-\(requestId)-\(n)")
            var work = book
            var got: [E] = []
            var failed: String?
            var did = 0
            var created: [String: JSONValue] = [:]
            /// A step that throws fails ITS key, never the whole Apply.
            func safe(_ body: () async throws -> StepResult<E>) async -> StepResult<E> {
                do { return try await body() } catch { return StepResult<E>(ok: false, code: "step_failed") }
            }
            func take(_ r: StepResult<E>) -> Bool {
                guard r.ok else { failed = r.code ?? "refused"; return false }
                if let next = r.root { work = next }
                got += r.effects
                return true
            }
            let kind = string(row["kind"])
            let shown: [[String: JSONValue]] = {
                if case .array(let a)? = row["fields"] { return a.compactMap(object) }
                return []
            }()
            if kind == "delete" {
                if t["remove"] != .bool(true) { failed = "nothing_to_take" }
                else if e.collection == "printLog" || e.collection == "clients" {
                    if take(await safe({ try await steps.remove(work, e.collection, e.id) })) { did += 1 }
                } else {
                    work[e.collection] = .array(rows(work, e.collection).filter { idOf($0) != e.id })
                    did += 1
                }
            } else if kind == "new" {
                if t["create"] != .bool(true) { failed = "nothing_to_take" }
                else if e.collection == "printLog" {
                    let phone = e.phone ?? [:]
                    if take(await safe({ try await steps.rest("orderImport", work, [.object(phone), .object(["nowMs": .number(now)])]) })) { did += 1 }
                } else if e.collection == "inventory" {
                    // What the spool HOLDS and what it held when full: a part-used spool is created part-used.
                    let phone = e.phone ?? [:]
                    var body = createdFields("inventory", phone)
                    for k in ["weight", "weightRemaining", "weightTotal", "spoolWeight", "remaining"] { body.removeValue(forKey: k) }
                    func num(_ k: String) -> JSONValue? {
                        guard let v = phone[k], let t = typed("inventory", k, v), case .number = t else { return nil }
                        return t
                    }
                    let left = num("weightRemaining") ?? num("remaining") ?? num("weight")
                    let full = num("weightTotal") ?? num("spoolWeight") ?? num("weight")
                    if let full { body["weightTotal"] = full }
                    if let left { body["weightRemaining"] = left }
                    let c: JSONValue = .object(["nowMs": .number(now), "today": today.map(JSONValue.string) ?? .null, "id": .string(e.id)])
                    let sent = body
                    if take(await safe({ try await steps.rest("inventoryCreate", work, [.object(sent), c]) })) {
                        did += 1
                        created = body
                        for k in ["weight", "remaining", "spoolWeight"] { created[k] = .null }
                    }
                } else {
                    var rec: [String: JSONValue] = ["id": .string(e.id)]
                    rec.merge(createdFields(e.collection, e.phone ?? [:])) { a, _ in a }
                    work[e.collection] = .array(rows(work, e.collection) + [.object(rec)])
                    did += 1
                    created = rec
                }
            } else {
                var next: [String: JSONValue] = [:]
                for path in tickedFields {
                    guard let f = shown.first(where: { string($0["path"]) == path }) else { continue }
                    if f["takeable"] != .bool(true) { failed = string(f["block"]) ?? "not_importable"; break }
                    next[path] = e.phone?[path] ?? .null
                }
                if failed == nil && !next.isEmpty {
                    if e.collection == "printLog" {
                        let machine = next.removeValue(forKey: "machineId")
                        if !next.isEmpty {
                            let edit = next
                            let r = await safe({ try await steps.jobEdit(work, e.id, edit, ctx) })
                            if take(r) && r.changed { did += 1 }
                        }
                        if failed == nil, let machine {
                            if take(await safe({ try await steps.rest("orderPatch", work, [.string(e.id), .object(["machineId": machine]),
                                                                                            .object(["nowMs": .number(now)])]) })) { did += 1 }
                        }
                    } else if e.collection == "waitingList" {
                        var body: [String: JSONValue] = ["status": next["status"] ?? (find(work, "waitingList", e.id)?.record["status"] ?? .null)]
                        if let r = next["reminderDate"] { body["reminderDate"] = r }
                        let sent = body
                        if take(await safe({ try await steps.rest("waitingListPatch", work, [.string(e.id), .object(sent),
                                                                                             .object(["nowMs": .number(now)])]) })) { did += 1 }
                    } else if let at = find(work, e.collection, e.id) {
                        var rec = at.record
                        for (k, v) in next {
                            let value = typed(e.collection, k, v) ?? .null
                            if value == .null { rec.removeValue(forKey: k) } else { rec[k] = value }
                        }
                        var list = rows(work, e.collection)
                        list[at.i] = .object(rec)
                        work[e.collection] = .array(list)
                        did += 1
                    }
                }
            }
            if failed == nil, wantsStatus, let st = object(row["status"]), let to = string(st["phone"]) {
                let c: JSONValue = .object(["nowMs": .number(now), "today": today.map(JSONValue.string) ?? .null])
                if !movable.contains(to) { failed = "status_not_movable" }
                else if take(await safe({ try await steps.rest("orderPatch", work, [.string(e.id), .object(["status": .string(to)]), c]) })) { did += 1 }
            }
            if failed == nil, let payment {
                let amount = jsNumber(payment["amount"])
                let day = string(payment["day"]).flatMap { isDay($0) ? $0 : nil }
                let liveRow = planRow(work, e, verdicts: Verdicts(), noPayments: noPayments)
                var live = object(liveRow["payment"])
                if live == nil, kind == "new" { live = object(row["payment"]) }
                if e.collection != "printLog" || amount == nil || payment["amount"] == nil || !(cents(amount!) > 0) || day == nil {
                    failed = "payment_not_confirmed"
                } else if live == nil || cents(amount!) > cents(jsNumber(live?["suggested"]) ?? 0) + 0.005 {
                    failed = "payment_changed"
                } else {
                    let kept = find(work, "printLog", e.id).flatMap { string($0.record["paidAt"]) }
                    let actor: JSONValue = .object(["device": hostDevice.map(JSONValue.string) ?? .null, "role": .string("owner")])
                    let r = await safe({ try await steps.rest("orderPayment", work, [
                        .string(e.id),
                        .object(["amount": .number(cents(amount!)), "method": nonEmpty(payment["method"]).map(JSONValue.string) ?? .null]),
                        .object(["nowMs": .number(now), "today": .string(day!), "rand": .string(String(n)), "actor": actor]),
                    ]) })
                    if take(r) {
                        did += 1
                        work = stampPayment(work, e.id, kept: kept, day: day!, phoneDevice: device, approvedBy: approvedBy)
                    }
                }
            }
            if failed == nil && did == 0 { failed = "nothing_to_take" }
            if let failed { fail(failed); continue }
            book = work
            outcome["taken", default: []].append(e.key)
            var left = kind == "new" ? notCarried(e.collection, e.phone ?? [:], created)
                                     : shown.compactMap { string($0["path"]) }.filter { !tickedFields.contains($0) }
            if row["status"] != .null && !wantsStatus { left.append("status") }
            if row["payment"] != .null && payment == nil { left.append("payment") }
            if !left.isEmpty {
                losses.append(.object(["key": .string(e.key), "collection": .string(e.collection), "id": .string(e.id),
                                       "reason": .string("partly_taken"), "fields": .array(left.map(JSONValue.string)),
                                       "phone": e.phone.map(JSONValue.object) ?? .null, "deleted": .bool(false),
                                       "title": row["title"] ?? .string("")]))
            }
            if !got.isEmpty { effects.append((e.key, got)) }
        }
        return Applied(root: book, outcome: outcome, losses: losses, effects: effects)
    }

    /// After an imported payment: `paidAt` never moves BACKWARDS, and the audit
    /// line says it was an import, the confirmed day, the phone and who approved it.
    static func stampPayment(_ root: [String: JSONValue], _ id: String, kept: String?, day: String,
                             phoneDevice: String?, approvedBy: String?) -> [String: JSONValue] {
        guard let at = find(root, "printLog", id) else { return root }
        var rec = at.record
        if let kept, let now = string(rec["paidAt"]), String(kept.prefix(10)) > String(now.prefix(10)) {
            rec["paidAt"] = .string(kept)
        }
        if case .array(var audit)? = rec["paymentAudit"], let last = audit.last, case .object(var line) = last {
            line["via"] = .string("import")
            line["day"] = .string(day)
            line["phoneDevice"] = phoneDevice.map(JSONValue.string) ?? .null
            line["approvedBy"] = approvedBy.map(JSONValue.string) ?? .null
            audit[audit.count - 1] = .object(line)
            rec["paymentAudit"] = .array(audit)
        }
        var out = root
        var list = rows(root, "printLog")
        list[at.i] = .object(rec)
        out["printLog"] = .array(list)
        return out
    }

    // MARK: - The decided stub, restores, pruning

    /// JSON with object keys sorted, as `canonical` in the lib.
    static func canonical(_ v: JSONValue) -> String {
        switch v {
        case .null: return "null"
        case .bool(let b): return b ? "true" : "false"
        case .number(let n): return jsNumberText(n)
        case .string(let s): return jsonString(s)
        case .array(let a): return "[" + a.map(canonical).joined(separator: ",") + "]"
        case .object(let o):
            return "{" + o.keys.sorted(by: utf16Less).map { jsonString($0) + ":" + canonical(o[$0]!) }.joined(separator: ",") + "}"
        }
    }
    /// A number as `JSON.stringify` writes it, for the values a book holds.
    static func jsNumberText(_ n: Double) -> String {
        if !n.isFinite { return "null" }
        if n == n.rounded(), abs(n) < 1e21 { return String(format: "%.0f", n) }
        var s = String(n)
        if s.hasSuffix(".0") { s.removeLast(2) }
        return s
    }
    /// A string as `JSON.stringify` writes it.
    static func jsonString(_ s: String) -> String {
        var out = "\""
        for u in s.unicodeScalars {
            switch u {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            case "\u{08}": out += "\\b"
            case "\u{0C}": out += "\\f"
            default:
                if u.value < 0x20 { out += String(format: "\\u%04x", u.value) } else { out.unicodeScalars.append(u) }
            }
        }
        return out + "\""
    }

    /// A short content fingerprint: FNV-1a over the UTF-16 units of canonical JSON, without `rev` and `updatedAt`.
    public static func fingerprint(_ record: [String: JSONValue]) -> String {
        var r = record
        r.removeValue(forKey: "rev"); r.removeValue(forKey: "updatedAt")
        var h: UInt32 = 0x811c9dc5
        for u in canonical(.object(r)).utf16 { h ^= UInt32(u); h = h &* 0x01000193 }
        let hex = String(h, radix: 16)
        return String(repeating: "0", count: max(0, 8 - hex.count)) + hex
    }

    static func bookIdOf(_ root: [String: JSONValue]) -> String? { nonEmpty(object(root["settings"])?["bookId"]) }

    /// Each taken key's rev and fingerprint in the book AS WRITTEN (null for a removal), and the book's id.
    public static func bookStamp(root: [String: JSONValue], taken: [String]) -> JSONValue {
        var revs: [String: JSONValue] = [:]
        for key in taken {
            guard let colon = key.firstIndex(of: ":") else { continue }
            let found = find(root, String(key[..<colon]), String(key[key.index(after: colon)...]))
            revs[key] = found.map { .object(["rev": .number(revOf($0.record)), "fp": .string(fingerprint($0.record))]) } ?? .null
        }
        return .object(["bookId": bookIdOf(root).map(JSONValue.string) ?? .null, "revs": .object(revs)])
    }

    /// A restore lost the decision: on the same book only, and only on evidence.
    public static func stampLost(root: [String: JSONValue], stamp: JSONValue?) -> Bool {
        guard let s = object(stamp), let revs = object(s["revs"]) else { return false }
        if let mine = nonEmpty(s["bookId"]), let now = bookIdOf(root), mine != now { return false }
        for (key, at) in revs {
            guard let colon = key.firstIndex(of: ":") else { continue }
            let found = find(root, String(key[..<colon]), String(key[key.index(after: colon)...]))
            guard let a = object(at) else { if found != nil { return true }; continue }
            guard let found else { continue }
            let rev = revOf(found.record), was = jsNumber(a["rev"]) ?? 0
            if rev < was { return true }
            if rev == was && fingerprint(found.record) != string(a["fp"]) { return true }
        }
        return false
    }

    static func iso(_ ms: Double) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

    public static func stub(request: [String: JSONValue], outcome: [String: [String]], stamp: JSONValue?, now: Double) -> JSONValue {
        let list: (String) -> JSONValue = { .array((outcome[$0] ?? []).map(JSONValue.string)) }
        return .object(["requestId": nonEmpty(request["requestId"]).map(JSONValue.string) ?? .null,
                        "status": .string("decided"), "decidedAt": .string(iso(now)),
                        "taken": list("taken"), "declined": list("declined"), "stale": list("stale"),
                        "couldNotApply": list("couldNotApply"), "stamp": stamp ?? .null])
    }

    /// One pass over the sidecar's entries — see `lib/import-once.js importPrune`.
    public static func prune(entries: [JSONValue], root: [String: JSONValue], now: Double) -> (entries: [JSONValue], reopened: [JSONValue]) {
        var out: [JSONValue] = []
        var reopened: [JSONValue] = []
        for e0 in entries {
            guard var e = object(e0) else { continue }
            guard let stub = object(e["stub"]), string(stub["status"]) == "decided" else { out.append(.object(e)); continue }
            guard let decided = msOf(stub["decidedAt"]), now - decided < keepStubDays * msDay else { continue }
            if stampLost(root: root, stamp: stub["stamp"]) {
                let keysOnly = (e["request"] ?? .null) == .null
                reopened.append(.object(["requestId": stub["requestId"] ?? .null, "keysOnly": .bool(keysOnly)]))
                var request: JSONValue = .null
                if var r = object(e["request"]) { r["reopened"] = .bool(true); request = .object(r) }
                var s = stub
                s["status"] = .string("waiting"); s["reopened"] = .bool(true); s["keysOnly"] = .bool(keysOnly)
                out.append(.object(["request": request, "stub": .object(s), "stampOkSince": .null]))
                continue
            }
            if (e["stampOkSince"] ?? .null) == .null { e["stampOkSince"] = .number(now) }
            if let since = jsNumber(e["stampOkSince"]), (e["request"] ?? .null) != .null, now - since >= keepRequestDays * msDay {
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

    /// The requests' split: keys in UTF-16 order, at most `maxRecords` and
    /// `maxBytes` (UTF-8 of each entry's JSON; key order does not change the length) a request.
    public static func splitKeys(_ entries: [JSONValue], maxRecords: Int = 2000, maxBytes: Int = 4 * 1024 * 1024) -> [[JSONValue]] {
        let sorted = entries.sorted { utf16Less(string(object($0)?["key"]) ?? "", string(object($1)?["key"]) ?? "") }
        var out: [[JSONValue]] = [], cur: [JSONValue] = [], size = 0
        for e in sorted {
            let s = canonical(e).utf8.count
            if !cur.isEmpty && (cur.count >= maxRecords || size + s > maxBytes) { out.append(cur); cur = []; size = 0 }
            cur.append(e); size += s
        }
        if !cur.isEmpty { out.append(cur) }
        return out
    }
}
