import Foundation

/// Each job's money figures (`KhaytEngine.OrderFigures`), worked out natively (#3134). It used to be
/// an inline JavaScript block run in the engine on every load. It is the same composition of the
/// shared rules, in Swift:
///   `lib/tax.js` computeTax, netOfTax, profileFromSettings and profileForOrder (the stamp is read by
///   `InvoiceTaxStamp`, #3133);
///   `lib/order-money.js` orderGrossRaw, orderDueRaw, orderOwedRaw, orderCreditedRaw,
///   orderCreditedDueRaw, settledBeforeTaxOnTop and jobCost;
///   `lib/order-payment.js` effectiveCarry (money carried from a voided invoice, #2981);
///   `lib/business-scope.js` (`BusinessScope`) and `lib/currencies.js` minorDigits (`CurrencyDigits`).
/// It is held to test/fixtures/order-figures-vectors.json, which scripts/write-order-figures-vectors.js
/// writes from lib (`OrderFiguresVectorTests`).
///
/// IT IS JAVASCRIPT'S ARITHMETIC, ON PURPOSE. `+x || 0` coercion, `Math.round` with a half going UP,
/// `Number.EPSILON` in `round2`, strict equality on ids and currency codes, and the sums in the same
/// order, so every figure is the same double the engine returned (a yen job's owed 0.6000000000000227
/// included). A port that "tidied" any of it would move a shop's balances.
public enum OrderFiguresRule {

    /// `credited` read a `creditNotes` that is not a list: the JavaScript threw a TypeError, and the
    /// whole call failed. It still does, so a caller's `try?` behaves exactly as before.
    public struct NotAList: Error, Equatable { public let id: String }

    /// A figure that is not a finite number (a price of "Infinity"): the engine's bridge could not carry
    /// it back, so the old call failed, and this one fails the same way (#3182 review 4).
    public struct NonFinite: Error, Equatable { public let id: String }

    // MARK: - JavaScript's numbers

    /// `+v || 0`.
    static func num(_ v: JSONValue?) -> Double {
        let n = JSSemantics.number(v)
        return n.isNaN || n == 0 ? 0 : n
    }
    /// `Math.round`, exactly: a half goes up, and x + 0.5 is never formed (0.49999999999999994 is 0).
    static func jsRound(_ x: Double) -> Double {
        guard x.isFinite else { return x }
        let r = x.rounded(.down)
        return x - r >= 0.5 ? r + 1 : r
    }
    /// lib/tax.js `round2`.
    static func round2(_ n: Double) -> Double { jsRound((n + Double.ulpOfOne) * 100) / 100 }
    /// lib/order-payment.js `milli`.
    static func milli(_ n: Double) -> Double { jsRound(n * 1000) / 1000 }
    static func truthy(_ v: JSONValue?) -> Bool { JSSemantics.truthy(v) }
    static func isObject(_ v: JSONValue?) -> Bool {
        switch v { case .object?, .array?: return true; default: return false }
    }
    static func field(_ v: JSONValue?, _ k: String) -> JSONValue? {
        if case .object(let o)? = v { return o[k] }
        return nil
    }
    static func isString(_ v: JSONValue?, _ s: String) -> Bool {
        if case .string(let x)? = v { return x.utf16.elementsEqual(s.utf16) }
        return false
    }
    /// JavaScript's `===` on JSON values: text by UTF-16 code unit (never canonical equivalence: é and
    /// e + U+0301 are two different ids, #3182 review 1), numbers and booleans by value, null to null, and
    /// a list or an object never equal to anything read from elsewhere (=== compares identity).
    static func same(_ a: JSONValue?, _ b: JSONValue?) -> Bool {
        switch (a, b) {
        case (.string(let x)?, .string(let y)?): return x.utf16.elementsEqual(y.utf16)
        case (.number(let x)?, .number(let y)?): return x == y
        case (.bool(let x)?, .bool(let y)?): return x == y
        case (.null?, .null?), (nil, nil): return true
        default: return false
        }
    }

    // MARK: - lib/tax.js

    struct Rate { let percent: Double; let compound: Bool }
    struct Profile { let mode: String; let rates: [Rate] }

    static func normalizeRates(_ v: JSONValue?) -> [Rate] {
        guard case .array(let rates)? = v else { return [] }
        return rates.compactMap { r -> Rate? in
            guard isObject(r) else { return nil }
            let percent = JSSemantics.number(field(r, "percent") ?? nil)
            guard percent.isFinite, percent >= 0 else { return nil }
            return Rate(percent: percent, compound: truthy(field(r, "compound")))
        }.filter { $0.percent > 0 }
    }

    static func mode(_ v: JSONValue?) -> String {
        if isString(v, "exclusive") { return "exclusive" }
        return "inclusive"
    }

    static func profileFromSettings(_ s: [String: JSONValue]) -> Profile {
        if case .object(let tax)? = s["tax"], case .array? = tax["rates"] {
            return Profile(mode: mode(tax["mode"]), rates: normalizeRates(tax["rates"]))
        }
        let percent = JSSemantics.number(s["vatRate"] ?? nil)
        let on = truthy(s["enableVat"])
        return Profile(mode: "inclusive",
                       rates: on && percent.isFinite && percent > 0 ? [Rate(percent: percent, compound: false)] : [])
    }

    /// The stamp's profile when usable (`InvoiceTaxStamp`, held to the stamp vectors), else nil.
    static func issued(_ o: JSONValue?) -> Profile? {
        guard case .object(let p)? = InvoiceTaxStamp.issuedProfile(field(o, "invoiceTax")) else { return nil }
        return Profile(mode: mode(p["mode"]), rates: normalizeRates(p["rates"]))
    }

    static func profileForOrder(_ o: JSONValue?, _ settings: [String: JSONValue]) -> Profile {
        issued(o) ?? profileFromSettings(settings)
    }

    struct Split { let subtotal: Double; let taxTotal: Double; let total: Double }

    /// What a net amount is multiplied by to carry these taxes.
    static func grossFactor(_ rates: [Rate]) -> Double {
        rates.reduce(1.0) { $0 + ($1.compound ? $0 : 1) * ($1.percent / 100) }
    }

    static func computeTax(_ amount: Double, _ profile: Profile) -> Split {
        let base0 = amount.isFinite ? amount : 0
        let rates = profile.rates
        let exclusive = profile.mode == "exclusive"
        if rates.isEmpty {
            let v = round2(base0)
            return Split(subtotal: v, taxTotal: 0, total: v)
        }
        let factor = grossFactor(rates)
        let subtotalRaw = exclusive ? base0 : base0 / factor
        var running = subtotalRaw
        var raw: [Double] = []
        for r in rates {
            let on = r.compound ? running : subtotalRaw
            let t = on * (r.percent / 100)
            running += t
            raw.append(t)
        }
        let subtotal = round2(subtotalRaw)
        var taxes = raw.map(round2)
        let totalRaw = exclusive ? subtotalRaw + raw.reduce(0, +) : base0
        let total = round2(totalRaw)
        var taxTotal = round2(taxes.reduce(0, +))
        let drift = round2(total - subtotal - taxTotal)
        if drift != 0, !taxes.isEmpty {
            var big = 0
            for i in 1..<max(1, taxes.count) where taxes[i] > taxes[big] { big = i }
            taxes[big] = round2(taxes[big] + drift)
            taxTotal = round2(taxes.reduce(0, +))
        }
        return Split(subtotal: subtotal, taxTotal: taxTotal, total: total)
    }

    static func netOfTax(_ amount: Double, _ profile: Profile) -> Double {
        let n = amount.isNaN || amount == 0 ? 0 : amount
        if profile.rates.isEmpty { return n }
        return computeTax(n, profile).subtotal
    }

    // MARK: - lib/order-money.js

    struct Ctx {
        let settings: [String: JSONValue]
        let clients: [JSONValue]
        let orders: [JSONValue]?
    }

    static func earns(_ o: JSONValue?) -> Bool {
        if case .object(let x)? = o, truthy(x["voidedAt"]) { return false }
        return BusinessScope.countsForBusiness(o) && !BusinessScope.isSuperseded(o)
    }

    static func owesAtAll(_ o: JSONValue?) -> Bool {
        guard case .object(let x)? = o else { return false }
        if isString(x["status"], "quote") || isString(x["status"], "cancelled") { return false }
        if truthy(x["voidedAt"]) || truthy(x["creditedAt"]) { return false }
        return earns(o)
    }

    /// `settings.currency || 'SAR'`.
    static func shopCurrency(_ c: Ctx) -> JSONValue {
        let v = c.settings["currency"]
        return truthy(v) ? v! : .string("SAR")
    }

    static func orderCurrency(_ o: JSONValue?, _ c: Ctx) -> JSONValue {
        let code = field(o, "currency")
        if truthy(code) { return code! }
        let clientId = field(o, "clientId")
        guard truthy(clientId) else { return shopCurrency(c) }
        let client = c.clients.first { truthy($0) && same(field($0, "id"), clientId) }
        let cur = field(client, "currency")
        return truthy(cur) ? cur! : shopCurrency(c)
    }

    static func minorDigits(_ code: JSONValue) -> Int {
        CurrencyDigits.minor(truthy(code) ? JSSemantics.text(code) : "")
    }

    static func underHalfUnit(_ amount: Double, _ digits: Int) -> Bool {
        let grid = pow(10, Double(max(3, digits + 1)))
        return jsRound(amount * grid) < 0.5 * grid / pow(10, Double(digits))
    }

    static func creditedRaw(_ o: JSONValue?, id: String) throws -> Double {
        let notes = field(o, "creditNotes")
        guard truthy(notes) else { return 0 }
        guard case .array(let list)? = notes else { throw NotAList(id: id) }
        return list.reduce(0) { $0 + num(field($1, "amount")) }
    }

    static func taxProfileOf(_ o: JSONValue?, _ c: Ctx) -> Profile {
        issued(o) ?? profileFromSettings(c.settings)
    }

    static func grossRaw(_ o: JSONValue?, _ c: Ctx) -> Double {
        let price = num(field(o, "price"))
        let profile = taxProfileOf(o, c)
        guard profile.mode == "exclusive", !profile.rates.isEmpty else { return price }
        return computeTax(price, profile).total
    }

    static func settledBeforeTaxOnTop(_ o: JSONValue?, id: String) throws -> Bool {
        guard case .object(let x)? = o else { return false }
        if x["paidGross"] == .bool(true) { return false }
        if !isString(x["paymentStatus"], "paid") { return false }
        let price = num(x["price"])
        if price <= 0 { return false }
        // carriedRaw(o) with no ctx: no book, so a carry counts 0 (lib/order-payment.js no_book).
        let tendered = num(x["paidAmount"]) + num(x["giftCardDiscount"]) + 0 + (try creditedRaw(o, id: id))
        return tendered + 0.005 >= price
    }

    static func dueRaw(_ o: JSONValue?, _ c: Ctx, id: String) throws -> Double {
        let gross = grossRaw(o, c)
        let price = num(field(o, "price"))
        if gross <= price { return gross }
        return try settledBeforeTaxOnTop(o, id: id) ? price : gross
    }

    /// lib/order-money.js `stampedCreditTotal`.
    static func stampedCreditTotal(_ v: JSONValue?, _ amount: Double) -> Double? {
        guard isObject(v) else { return nil }
        let net = JSSemantics.number(field(v, "net") ?? nil), vat = JSSemantics.number(field(v, "vat") ?? nil)
        let total = JSSemantics.number(field(v, "total") ?? nil), percent = JSSemantics.number(field(v, "percent") ?? nil)
        guard [net, vat, total, percent].allSatisfy({ $0.isFinite }) else { return nil }
        if net < 0 || vat < 0 || vat > total || percent < 0 { return nil }
        if abs(net + vat - total) > 0.0005 { return nil }
        let own = isString(field(v, "mode"), "exclusive") ? net : total
        if amount.isFinite, abs(own - amount) > 0.05 { return nil }
        return total
    }

    static func creditedDueRaw(_ o: JSONValue?, _ c: Ctx, id: String) throws -> Double {
        let credited = try creditedRaw(o, id: id)
        if credited <= 0 { return credited }
        let price = num(field(o, "price"))
        if price <= 0 { return credited }
        let due = try dueRaw(o, c, id: id)
        if !(due > price) { return credited }
        var stamped = 0.0, older = 0.0
        if case .array(let notes)? = field(o, "creditNotes") {
            for n in notes {
                let amt = num(field(n, "amount"))
                if let kept = stampedCreditTotal(field(n, "vat"), amt) { stamped += kept } else { older += amt }
            }
        }
        if stamped > 0 && credited >= price - 0.000001 { return due }
        let off = (older != 0 && !older.isNaN ? jsRound(older * (due / price) * 100) / 100 : 0) + stamped
        return jsRound(off * 100) / 100
    }

    // MARK: - lib/order-payment.js: a carry from a voided invoice

    static func carryStands(_ job: JSONValue?) -> Bool {
        guard case .object(let x)? = job, isObject(x["carriedFrom"]),
              num(field(x["carriedFrom"], "amount")) > 0 else { return false }
        if truthy(x["voidedAt"]) || truthy(x["creditedAt"]) { return false }
        if isString(x["status"], "quote") || isString(x["status"], "cancelled") { return false }
        return true
    }

    static func roomForCarry(_ job: JSONValue?, _ c: Ctx, id: String) throws -> Double {
        let dueOf = num(.number(try dueRaw(job, c, id: id)))
        let creditedOf = num(.number(try creditedDueRaw(job, c, id: id)))
        let due = max(0, dueOf - creditedOf)
        return max(0, milli(due - num(field(job, "paidAmount")) - num(field(job, "giftCardDiscount"))))
    }

    /// `effectiveCarry(job, ctx.orders, ctx)`: 0 without the book.
    static func carriedRaw(_ job: JSONValue?, _ c: Ctx, id: String) throws -> Double {
        guard carryStands(job) else { return 0 }
        let carry = field(job, "carriedFrom")
        let amount = milli(num(field(carry, "amount")))
        guard let orders = c.orders else { return 0 }
        let jobId = field(carry, "jobId")
        guard let old = orders.first(where: { truthy($0) && same(field($0, "id"), jobId) }) else { return 0 }
        if !(truthy(field(old, "voidedAt")) || truthy(field(old, "creditedAt"))) && !isString(field(carry, "sourceKind"), "overpaid") {
            return 0
        }
        let cur = field(carry, "currency")
        let oc = orderCurrency(old, c), nc = orderCurrency(job, c)
        if !truthy(cur) || !truthy(oc) || !truthy(nc) || !same(oc, cur) || !same(nc, cur) { return 0 }
        let counts = min(amount, try roomForCarry(job, c, id: id))
        return counts + 0.0005 < amount ? milli(counts) : amount
    }

    static func owedRaw(_ o: JSONValue?, _ c: Ctx, id: String) throws -> Double {
        if !earns(o) || !owesAtAll(o) { return 0 }
        let owed = max(0, try dueRaw(o, c, id: id) - num(field(o, "paidAmount")) - num(field(o, "giftCardDiscount"))
                            - (try carriedRaw(o, c, id: id)) - (try creditedDueRaw(o, c, id: id)))
        return underHalfUnit(owed, minorDigits(orderCurrency(o, c))) ? 0 : owed
    }

    /// lib/order-money.js `jobCost`, shop currency.
    static func jobCost(_ o: JSONValue?, overhead: Bool) -> Double {
        let pos: (JSONValue?) -> Double = { max(0, num($0)) }
        var parts = 0.0
        if case .array(let list)? = field(o, "parts") {
            parts = list.reduce(0) { $0 + max(0, num(field($1, "baseCost"))) }
        }
        let fixed = pos(field(o, "componentsCost")) + (overhead ? pos(field(o, "overheadCost")) : 0)
            + pos(field(o, "labourCost")) + pos(field(o, "packagingCost"))
        return parts + fixed
    }

    // MARK: - The figures

    /// The figures for every row with an id, keyed by `String(o.id)` (a later row with the same id wins).
    /// `book` is `ctx.orders`: what a carry is checked against.
    public static func figures(_ rows: [JSONValue], settings: [String: JSONValue], clients: [JSONValue],
                               book: [JSONValue]) throws -> [String: KhaytEngine.OrderFigures] {
        let c = Ctx(settings: settings, clients: clients, orders: book)
        var out: [String: KhaytEngine.OrderFigures] = [:]
        for o in rows {
            guard truthy(o), truthy(field(o, "id")) else { continue }
            let id = JSSemantics.text(field(o, "id"))
            // `out['__proto__'] = …` sets the object's prototype in JavaScript, not a key: that job had no
            // figures. (Two ids that differ only by Unicode normalisation are two keys in JavaScript and one
            // in a Swift dictionary; the result type cannot hold both, so the later wins, as for an equal id.)
            if id == "__proto__" { continue }
            let own = profileForOrder(o, settings)
            let price = num(field(o, "price"))
            let split = computeTax(price, own)
            let kept = max(0, price - (try creditedRaw(o, id: id)))
            let billed = grossRaw(o, c)
            let owed = try owedRaw(o, c, id: id)
            let due = try dueRaw(o, c, id: id)
            let fx = num(field(o, "fxRate"))
            let figures = KhaytEngine.OrderFigures(
                billed: billed, net: split.subtotal, tax: split.taxTotal, owed: owed, due: due,
                earned: netOfTax(kept, own), cost: jobCost(o, overhead: true), fx: fx > 0 ? fx : 1,
                costWithoutOverhead: jobCost(o, overhead: false))
            let all = [figures.billed, figures.net, figures.tax, figures.owed, figures.due,
                       figures.earned ?? 0, figures.cost ?? 0, figures.costWithoutOverhead ?? 0, figures.fx]
            guard all.allSatisfy({ $0.isFinite }) else { throw NonFinite(id: id) }
            out[id] = figures
        }
        return out
    }
}
