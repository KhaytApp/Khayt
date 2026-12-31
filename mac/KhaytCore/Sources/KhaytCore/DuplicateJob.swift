import Foundation

/// Another of a job, built by the computer (or phone) that holds the book:
/// `lib/record-duplicate.js` `job` / `jobInput` and `lib/lan-rest.js`
/// `orderDuplicate`, in Swift (~/Khayt-proposals/duplicate-job-lan.md).
///
/// Every STRUCTURAL step is here: what a copy carries and what it leaves
/// behind, a deleted customer becoming a walk-in, the once-costs' marks, the
/// shop's margin, and the route's refusals. The MONEY steps (today's rate back
/// into the shop's currency, a part's cost, `newOrder`'s price and number) are
/// not ported yet: Turki's Dec 4 rule ports money last. They come in through
/// ONE value, `Money`, so the day they are ported they are swapped in one
/// place (`KhaytEngine.duplicateMoney` today).
///
/// Held to `test/fixtures/duplicate-job-vectors.json`, which the desktop's
/// rule writes: the same input, record and answer for every case.
/// Portable: the iPhone's offline owner path calls `jobInput` too.
public enum DuplicateJob {

    // MARK: - The money seam

    /// The money rules a copy needs and Swift does not compute yet.
    public struct Money: Sendable {
        /// `KhaytOrderNew.inShopCurrency(order, settings)`:
        /// `{ fx, shippingCost, extraLines, parts }` back in the shop's currency.
        public var inShopCurrency: @Sendable (_ order: JSONValue, _ settings: [String: JSONValue]) async throws -> [String: JSONValue]
        /// `KhaytCalculatorCost.partTotalCost(part, { inventory, settings, consumables })`:
        /// one part's cost as a LINE total (unit × qty).
        public var partTotalCost: @Sendable (_ part: JSONValue, _ inventory: [JSONValue],
                                             _ settings: [String: JSONValue], _ consumables: [JSONValue]) async throws -> Double
        /// `KhaytOrderNew.newOrder(input, ctx)`: the record, and the settings
        /// with the counters it advanced (write both).
        public var newOrder: @Sendable (_ input: [String: JSONValue], _ book: NewOrderBook) async throws -> NewOrder

        public init(inShopCurrency: @escaping @Sendable (JSONValue, [String: JSONValue]) async throws -> [String: JSONValue],
                    partTotalCost: @escaping @Sendable (JSONValue, [JSONValue], [String: JSONValue], [JSONValue]) async throws -> Double,
                    newOrder: @escaping @Sendable ([String: JSONValue], NewOrderBook) async throws -> NewOrder) {
            self.inShopCurrency = inShopCurrency
            self.partTotalCost = partTotalCost
            self.newOrder = newOrder
        }
    }

    /// What `newOrder` is handed besides the input.
    public struct NewOrderBook: Sendable {
        public var orders: [JSONValue]
        public var settings: [String: JSONValue]
        public var consumables: [JSONValue]
        public var clients: [JSONValue]
        public var now: Date
        /// 16 bytes each for the tracking link and the quote approval, 4 for the id tag.
        public var tracking: [UInt8]
        public var quoteApproval: [UInt8]
        public var idTag: [UInt8]
        /// A phone writing its own book, which never writes `settings` back: `newOrder`
        /// allocates no number and moves no counter (`ctx.offline`). Only the phone's
        /// offline paths set it; the Mac, which owns the counters, never does.
        public var offline: Bool

        public init(orders: [JSONValue], settings: [String: JSONValue], consumables: [JSONValue],
                    clients: [JSONValue], now: Date, tracking: [UInt8], quoteApproval: [UInt8], idTag: [UInt8],
                    offline: Bool = false) {
            self.orders = orders; self.settings = settings; self.consumables = consumables
            self.clients = clients; self.now = now
            self.tracking = tracking; self.quoteApproval = quoteApproval; self.idTag = idTag
            self.offline = offline
        }
    }

    // MARK: - What a copy carries (`job`)

    /// A part's own history, true of that run only. `id` too: two jobs must
    /// not share a part id. Delivered: a delivered part is locked for edits.
    public static let partRunKeys: Set<String> = [
        "id", "partStatus", "partMachineId", "startedAt", "completedAt", "printedAt",
        "actualWeight", "actualPrintTime", "actualGrams", "failedAt", "qcStatus",
        "delivered", "deliveredAt",
    ]
    static let carried = ["project", "clientId", "clientRef", "currency", "productId"]
    static let notes = ["notes", "internalNotes", "invoiceNotes"]

    /// A quote still waiting for its answer, on hold too (`lib/device-roles.js`
    /// awaitingQuote): its copy is a quote.
    public static func awaitingQuote(_ order: [String: JSONValue]) -> Bool {
        if order["status"] == .string("quote") { return true }
        return order["status"] == .string("on_hold") && JSSemantics.truthy(order["hasQuote"])
            && !JSSemantics.truthy(order["quoteAcceptedAt"]) && !JSSemantics.truthy(order["clientApprovedAt"])
    }

    /// `job(order)`: the new-job input for another of `order`, before any money.
    public static func job(_ order: JSONValue) -> [String: JSONValue] {
        let o = object(order) ?? [:]
        var input: [String: JSONValue] = [:]
        for key in carried {
            guard let v = o[key] else { continue }
            if v == .null || v == .string("") { continue }
            input[key] = v
        }
        for key in notes { input[key] = .string(plain(o[key])) }
        input["project"] = .string(plain(o["project"]))
        input["parts"] = .array(rows(o["parts"]).compactMap { part in
            guard case .object(let p) = part else { return nil }
            return .object(p.filter { !partRunKeys.contains($0.key) })
        })
        let components = rows(o["components"]).filter { c in
            guard case .object(let row) = c else { return false }
            return JSSemantics.truthy(row["consumableId"])
        }
        if !components.isEmpty { input["components"] = .array(components) }
        let qty = JSSemantics.number(o["assemblyQty"])
        if qty > 0 { input["assemblyQty"] = .number(qty) }
        input["discountPct"] = .number(min(100, max(0, orZero(JSSemantics.number(o["discountPct"])))))
        input["shippingCost"] = .number(max(0, orZero(JSSemantics.number(o["shippingCost"]))))
        // A percentage line keeps only its percentage: its amount was the
        // ORIGINAL's price, and the copy is priced again.
        let extras: [JSONValue] = rows(o["extraLines"]).compactMap { line in
            guard case .object(var l) = line else { return nil }
            if let pct = l["pct"], pct != .null { l.removeValue(forKey: "amount") }
            return .object(l)
        }
        if !extras.isEmpty { input["extraLines"] = .array(extras) }
        input["asQuote"] = .bool(awaitingQuote(o))
        return input
    }

    /// The order's customer when the book still has them; nil when it does not
    /// (a walk-in: a copy pointing at a deleted customer "looks linked and is not").
    public static func liveClientId(_ order: JSONValue, clients: [JSONValue]) -> JSONValue? {
        guard let id = object(order)?["clientId"], id != .null, id != .string("") else { return nil }
        let known = clients.contains { c in
            guard case .object(let row) = c else { return false }
            return row["id"] == id
        }
        return known ? id : nil
    }

    // MARK: - The complete input (`jobInput`)

    /// The book a copy is costed against.
    public struct Book: Sendable {
        public var settings: [String: JSONValue]
        public var inventory: [JSONValue]
        public var consumables: [JSONValue]
        public var clients: [JSONValue]
        /// The shop's overhead per print hour today; nil or 0 charges none.
        public var overheadPerHour: Double?
        /// The rates a new job in this app gets, when it has others than Khayt's.
        public var rates: [String: JSONValue]?

        public init(settings: [String: JSONValue], inventory: [JSONValue], consumables: [JSONValue],
                    clients: [JSONValue], overheadPerHour: Double?, rates: [String: JSONValue]? = nil) {
            self.settings = settings; self.inventory = inventory; self.consumables = consumables
            self.clients = clients; self.overheadPerHour = overheadPerHour; self.rates = rates
        }

        public init(_ book: [String: JSONValue], overheadPerHour: Double?) {
            self.init(settings: object(book["settings"]) ?? [:], inventory: rows(book["inventory"]),
                      consumables: rows(book["consumables"]), clients: rows(book["clients"]),
                      overheadPerHour: overheadPerHour)
        }
    }

    /// `jobInput(order, ctx)`: the COMPLETE `newOrder` input for another of
    /// `order`, as the desk's Duplicate, the Mac's ⌘D and a phone's "Duplicate
    /// job" all save it.
    public static func jobInput(_ order: JSONValue, book: Book, money: Money) async throws -> [String: JSONValue] {
        let o = object(order) ?? [:]
        // 1. Back into the shop's currency, at today's rate.
        // A damaged entry in `parts` is no part: it was copied as one, costed at labour alone.
        var clean = o
        clean["parts"] = .array(rows(o["parts"]).filter { object($0) != nil })
        let shop = try await money.inShopCurrency(.object(clean), book.settings)
        var source = o
        source["shippingCost"] = shop["shippingCost"] ?? .null
        source["extraLines"] = .array(rows(shop["extraLines"]))
        source["parts"] = .array(rows(shop["parts"]))
        // 2. What is carried and what is reset.
        var input = job(.object(source))
        // 3. Parts costed again, each by its own mark. A once-job carries its
        // labour and packaging from the ORIGINAL row, unconverted.
        let labour = max(0, finite(o["labourCost"]) ?? 0)
        let packaging = max(0, finite(o["packagingCost"]) ?? 0)
        let once = labour > 0 || packaging > 0
        let parts = rows(input["parts"])
        let unmarked = once && !parts.contains { p in
            if case .object(let row) = p { return row["orderLevelCosts"] == .bool(true) }
            return false
        }
        var costed: [JSONValue] = []
        for part in parts {
            guard case .object(let said) = part else { continue }
            // Rates the part does not say are filled first, and stay on the copy.
            var copy = PrintRates.forCopy(said, settings: book.settings, preset: book.rates, inventory: book.inventory)
            if unmarked { copy["orderLevelCosts"] = .bool(true) }
            copy["baseCost"] = .number(try await money.partTotalCost(.object(copy), book.inventory,
                                                                     book.settings, book.consumables))
            if once, copy["orderLevelCosts"] == .bool(true) { copy["onceGroup"] = .string("JOB") }
            costed.append(.object(copy))
        }
        input["parts"] = .array(costed)
        if once {
            input["labourCost"] = .number(labour)
            input["packagingCost"] = .number(packaging)
        }
        // 4. The shop's default margin, not the original's.
        if case .number(let m)? = book.settings["defaultMargin"], m.isFinite, m >= 0 {
            input["margin"] = .number(m)
        } else {
            input["margin"] = .number(30)
        }
        // 5. Never a rush or a deposit: a copy is priced by the shop's rules.
        input["rushEnabled"] = .bool(false)
        input["depositAmount"] = .number(0)
        // 7. The shop's overhead per print hour, as a new job is charged.
        if let oh = book.overheadPerHour, oh.isFinite, oh > 0 {
            input["overheadPerHour"] = .number(oh)
        } else {
            input.removeValue(forKey: "overheadPerHour")
        }
        // Amounts in a currency nobody has a rate for: never on the new job, the caller refuses.
        if let code = shop["noRate"], code != .null { input["noRate"] = code }
        // 6. A customer the book no longer has: a walk-in.
        if let id = liveClientId(.object(o), clients: book.clients) { input["clientId"] = id }
        else { input.removeValue(forKey: "clientId") }
        return input
    }

    /// The currency nobody has a rate for that `jobInput` found on the original, or nil
    /// (`lib/record-duplicate.js refusal`'s `no_rate`).
    public static func noRate(_ input: [String: JSONValue]) -> String? {
        if case .string(let code)? = input["noRate"], !code.isEmpty { return code }
        return nil
    }

    // MARK: - The route (`orderDuplicate`)

    /// What a phone may change on a copy. Anything else is refused.
    public static let fields: Set<String> = ["project", "dueDate", "machineId"]

    /// The answer: status and body, and for a copy the record and the
    /// settings `newOrder` advanced (write both, the record first in `printLog`).
    public struct Outcome: Sendable {
        public let status: Int
        public let body: JSONValue
        public let order: JSONValue?
        public let settings: [String: JSONValue]?
        /// The copy's input, for a test to hold against the vectors.
        public let input: [String: JSONValue]?
    }

    /// `POST /api/orders/:id/duplicate` on `book`. `body` is the request's
    /// bytes, empty for `{}`. `clientName` is the shop's own name for a
    /// customer id (`KhaytContentLanguages`' answer). Pure but for `money`.
    public static func answer(book: [String: JSONValue], id: String, body: Data, viaToken: Bool,
                              overheadPerHour: Double?, newOrder: NewOrderBook,
                              clientName: @Sendable (JSONValue) -> String?, money: Money) async throws -> Outcome {
        func refuse(_ status: Int, _ body: [String: JSONValue]) -> Outcome {
            Outcome(status: status, body: .object(body), order: nil, settings: nil, input: nil)
        }
        let printLog = rows(book["printLog"])
        guard let original = printLog.first(where: { object($0)?["id"] == .string(id) }),
              case .object(let o) = original else {
            return refuse(404, ["error": .string("Order not found"), "code": .string("gone")])
        }
        let blank = body.allSatisfy { $0 == 0x20 || $0 == 0x0A || $0 == 0x0D || $0 == 0x09 }
        let raw: [String: JSONValue]
        let keys: [String]
        if blank {
            raw = [:]; keys = []
        } else {
            guard let parsed = try? JSONDecoder().decode(JSONValue.self, from: body) else {
                return refuse(400, ["error": .string("Invalid JSON")])
            }
            guard case .object(let r) = parsed, let k = JSONRepeatedKeys.topLevelKeys(in: body) else {
                return refuse(400, ["error": .string("Invalid body"), "code": .string("bad_body")])
            }
            raw = r; keys = k
        }
        // The keys AS SENT: one the copy does not take is refused, never ignored.
        if let bad = keys.first(where: { !fields.contains($0) }) {
            return refuse(400, ["error": .string("Not a field a copy takes"), "code": .string("bad_field"),
                                "field": .string(utf16Prefix(bad, 64))])
        }
        // A quote copies as a quote, and a new quote is pricing: a token holds no quote scope.
        let asQuote = awaitingQuote(o)
        if viaToken && asQuote {
            return refuse(403, ["error": .string("insufficient_scope"), "required": .string("quotes:write")])
        }
        var project: String?
        if let p = raw["project"] {
            var name = ""
            if case .string(let s) = p { name = trimJS(stripControls(s)) }
            guard !name.isEmpty, name.utf16.count <= 200 else {
                return refuse(400, ["error": .string("The name must be 1 to 200 characters"), "code": .string("bad_project")])
            }
            project = name
        }
        var dueDate: String?
        if let d = raw["dueDate"] {
            if asQuote {
                return refuse(400, ["error": .string("A quote has no due date"), "code": .string("quote_has_no_due")])
            }
            guard case .string(let s) = d, realDay(s) else {
                return refuse(400, ["error": .string("The due date must be YYYY-MM-DD"), "code": .string("bad_due")])
            }
            dueDate = s
        }
        var machine: [String: JSONValue]?
        if let m = raw["machineId"] {
            let wanted = wireId(m)
            machine = wanted.flatMap { w in
                rows(book["machines"]).lazy.compactMap(object).first { JSSemantics.text($0["id"]) == w }
            }
            guard machine != nil else { return refuse(404, ["error": .string("Machine not found")]) }
        }
        let settings = object(book["settings"]) ?? [:]
        let clients = rows(book["clients"])
        let costBook = Book(settings: settings, inventory: rows(book["inventory"]),
                            consumables: rows(book["consumables"]), clients: clients,
                            overheadPerHour: overheadPerHour)
        var input = try await jobInput(original, book: costBook, money: money)
        // A job with no parts was priced by a typed figure, which a copy never carries.
        guard !rows(input["parts"]).isEmpty else {
            return Outcome(status: 409, body: .object(["error": .string("A job with no parts cannot be priced again"),
                                                       "code": .string("no_parts")]),
                           order: nil, settings: nil, input: input)
        }
        // Nor one with amounts in a currency nobody has a rate for: 10 pounds are not 10 riyals.
        if let code = noRate(input) {
            return Outcome(status: 409, body: .object([
                "error": .string("This job has amounts in \(code), and there is no rate for it in Settings"),
                "code": .string("no_rate"), "currency": .string(code)]),
                           order: nil, settings: nil, input: input)
        }
        // Nor one whose parts say nothing to price it from: the copy would open at 0, at
        // labour alone, or below what the original's cost made it.
        if let refused = PartFigures.copyRefusal(original, costed: rows(input["parts"])) {
            return Outcome(status: 409, body: .object(["error": .string("These parts have no cost to price a copy from"),
                                                       "code": .string("parts_uncosted"),
                                                       "parts": .array(refused.parts.map(JSONValue.string))]),
                           order: nil, settings: nil, input: input)
        }
        let full = input
        // `onceGroup` is the cart's bookkeeping, not the job's (the desk's Save strips it too).
        input["parts"] = .array(rows(input["parts"]).map { p in
            guard case .object(var row) = p else { return p }
            row.removeValue(forKey: "onceGroup")
            return .object(row)
        })
        if let project { input["project"] = .string(project) }
        if let dueDate { input["dueDate"] = .string(dueDate) }
        if let machine { input["machineId"] = .string(JSSemantics.text(machine["id"])) }
        var ctx = newOrder
        ctx.orders = printLog; ctx.settings = settings; ctx.clients = clients
        ctx.consumables = rows(book["consumables"])
        let made = try await money.newOrder(input, ctx)
        guard case .object(var order) = made.order else {
            return refuse(500, ["error": .string("The order rules could not be loaded")])
        }
        let client: JSONValue = {
            guard let cid = order["clientId"], JSSemantics.truthy(cid),
                  clients.contains(where: { object($0)?["id"] == cid }),
                  let name = clientName(cid), !name.isEmpty else { return .null }
            return .string(name)
        }()
        order["client"] = client
        order["machine"] = machine.map { m in
            JSSemantics.truthy(m["name"]) ? m["name"]! : .null
        } ?? .null
        var said: [String: JSONValue] = [
            "id": order["id"] ?? .null, "project": order["project"] ?? .null, "client": client,
            "status": order["status"] ?? .null, "price": order["price"] ?? .null,
            "material": JSSemantics.truthy(order["material"]) ? order["material"]! : .null,
        ]
        // Absent stays absent, as JSON.stringify leaves an undefined out.
        if let due = order["dueDate"] { said["dueDate"] = due }
        if let expires = order["quoteExpiresAt"] { said["quoteExpiresAt"] = expires }
        return Outcome(status: 201,
                       body: .object(["ok": .bool(true), "order": .object(said), "duplicateOf": .string(id)]),
                       order: .object(order), settings: made.settings, input: full)
    }

    // MARK: - Small rules, as JavaScript reads them

    /// C0/C1 controls, and the bidi embeddings, overrides, isolates and marks
    /// (`PROJECT_STRIP`): a name that reads one way on the invoice and is stored another.
    static func stripControls(_ s: String) -> String {
        var out = String.UnicodeScalarView()
        for u in s.unicodeScalars {
            let v = u.value
            let drop = v <= 0x1F || (0x7F...0x9F).contains(v) || v == 0x061C || v == 0x200E || v == 0x200F
                || (0x202A...0x202E).contains(v) || (0x2066...0x2069).contains(v)
            if !drop { out.append(u) }
        }
        return String(out)
    }

    /// `String.prototype.trim`.
    static func trimJS(_ s: String) -> String {
        let scalars = Array(s.unicodeScalars)
        var a = 0, b = scalars.count
        while a < b, JSSemantics.jsWhitespace.contains(scalars[a]) { a += 1 }
        while b > a, JSSemantics.jsWhitespace.contains(scalars[b - 1]) { b -= 1 }
        var out = String.UnicodeScalarView()
        out.append(contentsOf: scalars[a..<b])
        return String(out)
    }

    /// `wireId`: a non-empty string or finite number, as a string, capped at 128.
    static func wireId(_ v: JSONValue) -> String? {
        switch v {
        case .number(let n) where n.isFinite: return JSSemantics.string(n)
        case .string(let s):
            let t = utf16Prefix(trimJS(s), 128)
            return t.isEmpty ? nil : t
        default: return nil
        }
    }

    /// `YYYY-MM-DD` naming a real day, as `Date.UTC` reads it back (a year
    /// below 100 is read as 19xx there, so it is not the day written).
    static func realDay(_ s: String) -> Bool {
        let u = Array(s.utf8)
        guard u.count == 10, u[4] == 0x2D, u[7] == 0x2D else { return false }
        for i in [0, 1, 2, 3, 5, 6, 8, 9] where !(0x30...0x39).contains(u[i]) { return false }
        func n(_ r: Range<Int>) -> Int { r.reduce(0) { $0 * 10 + Int(u[$1] - 0x30) } }
        let y = n(0..<4), m = n(5..<7), d = n(8..<10)
        guard y >= 100, (1...12).contains(m), d >= 1 else { return false }
        let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
        let days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
        return d <= days
    }

    /// `String.prototype.slice(0, n)`, by UTF-16 units.
    static func utf16Prefix(_ s: String, _ n: Int) -> String {
        guard s.utf16.count > n else { return s }
        return String(decoding: Array(s.utf16.prefix(n)), as: UTF16.self)
    }

    static func object(_ v: JSONValue?) -> [String: JSONValue]? {
        if case .object(let o)? = v { return o }
        return nil
    }
    static func rows(_ v: JSONValue?) -> [JSONValue] {
        if case .array(let a)? = v { return a }
        return []
    }
    /// `typeof v === 'string' ? v : ''`.
    static func plain(_ v: JSONValue?) -> String {
        if case .string(let s)? = v { return s }
        return ""
    }
    /// `+v || 0`.
    static func orZero(_ n: Double) -> Double { n.isNaN || n == 0 ? 0 : n }
    /// `num(v, d)`: a finite `+v`, else nil.
    static func finite(_ v: JSONValue?) -> Double? {
        let n = JSSemantics.number(v)
        return n.isFinite ? n : nil
    }
}
