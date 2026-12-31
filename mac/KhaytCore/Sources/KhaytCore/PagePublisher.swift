import Foundation

/// WHO PUBLISHED A CUSTOMER'S PAGE LAST: `portalPageBy: { id, at, shop, pay }` on the job, native
/// (`lib/portal-refresh.js` publishedBy, pageBy, shopPrint, samePrint, republishTurn, republishLeft; `lib/sync.js`
/// keepPublisher), held to `test/fixtures/portal-republish-vectors.json`.
///
/// A page is built from the publishing computer's settings (shop name, address, tax, language),
/// and settings don't sync, so another computer would put its own on it. The id is the random one
/// a computer made for itself; it is on neither the page nor the API. The mark is no edit: it has
/// no version of its own, no loss is told for it, and a phone never sets it.
public enum PagePublisher {
    public static let key = "portalPageBy"
    /// How long another computer leaves an owed page to the one that published it.
    public static let othersWaitMs: Double = 15 * 60 * 1000
    /// The same for a phone's change: a payment taken there while that computer is off left the page asking
    /// for money already paid.
    public static let phoneWaitMs: Double = 5 * 60 * 1000
    /// Beyond it, up to this much more, always the same for one computer (`phoneExtraMs(of:)`): two computers
    /// that see the change together don't both take the page over.
    public static let phoneExtraMs: Double = 3 * 60 * 1000
    /// The end of the year 9999: a date past it is nobody's.
    static let lastMs: Double = 253_402_300_799_999

    public struct Mark: Equatable, Sendable {
        public let id: String
        public let at: Double
        public init(id: String, at: Double) { self.id = id; self.at = at }
    }

    /// Nil: nobody known, or not a value a computer wrote.
    public static func mark(_ order: [String: JSONValue]) -> Mark? {
        guard case .object(let v)? = order[key], case .string(let id)? = v["id"], !id.isEmpty,
              case .string(let text)? = v["at"], let at = OwedAdopt.isoMs(text), at <= lastMs else { return nil }
        return Mark(id: id, at: at)
    }

    /// The mark a publish leaves, always past the one before whatever the clock says. Nil when this
    /// computer doesn't know its own id: the job then names nobody. `print`: the shop's details it was built from.
    public static func published(_ order: [String: JSONValue], by me: String?, nowMs: Double, print: Print?) -> JSONValue? {
        guard let me, !me.isEmpty else { return nil }
        let at = max(nowMs, mark(order).map { $0.at + 1 } ?? 0)
        var out: [String: JSONValue] = ["id": .string(me), "at": .string(OwedAdopt.isoString(at))]
        if let print, isPrint(print.shop), isPrint(print.pay) { out["shop"] = .string(print.shop); out["pay"] = .string(print.pay) }
        return .object(out)
    }

    /// THE SHOP'S DETAILS A PAGE IS BUILT FROM, as two short fingerprints: settings don't sync, so a computer
    /// takes another's page over only when its own are the same (Dev Hub, Dec 25). `shop`: names and addresses in
    /// every language, VAT number, pickup hours, map link, currency, the tax the bills go by, and the language the
    /// page is written in (missing is "en"). `pay`: the pay link this computer remembers.
    public struct Print: Equatable, Sendable {
        public let shop: String
        public let pay: String
        public init(shop: String, pay: String) { self.shop = shop; self.pay = pay }
    }

    /// `SUPPORTED` in lib/content-languages.js: every language a name or an address may be stored in.
    static let contentKeys = ["En", "Ar", "_de", "_es", "_fr", "_tr", "_ja", "_zh", "_pt-BR"]

    public static func print(of settings: [String: JSONValue]) -> Print {
        func clean(_ v: JSONValue?) -> String {
            let text: String
            switch v {
            case .string(let s)?: text = s
            case .number(let n)?: text = JSSemantics.string(n)
            default: return ""
            }
            return text.precomposedStringWithCanonicalMapping.replacingOccurrences(of: "\u{1f}", with: " ")
                .trimmingCharacters(in: JSSemantics.jsWhitespace)
        }
        var fields = ["currency": clean(settings["currency"]), "hours": clean(settings["pickupHours"]),
                      "map": clean(settings["pickupMapUrl"]), "vat": clean(settings["vat"]), "lang": clean(settings["lang"]).lowercased()]
        if fields["lang"] == "" { fields["lang"] = "en" }
        for base in ["addr", "biz"] {
            for key in [base] + contentKeys.map({ base + $0 }) { fields[key] = clean(settings[key]) }
        }
        let tax = OrderFiguresRule.profileFromSettings(settings)
        fields["tax"] = tax.rates.isEmpty ? "none"
            : tax.mode + ":" + tax.rates.map { JSSemantics.string($0.percent) + ($0.compound ? "c" : "") }.joined(separator: "+")
        let text = fields.filter { !$0.value.isEmpty }.sorted { jsLess($0.key, $1.key) }
            .map { $0.key + "=" + $0.value }.joined(separator: "\u{1f}")
        var cloud: [String: JSONValue] = [:]
        if case .object(let c)? = settings["cloud"] { cloud = c }
        return Print(shop: print16(text), pay: print16(clean(cloud["lastPayUrl"])))
    }

    /// FNV-1a (32 bits) over the UTF-16 units, from two starts, eight hex digits each.
    private static func print16(_ text: String) -> String {
        [0x811c_9dc5 as UInt32, 0x0123_4567].map { from in
            var h = from
            for unit in text.utf16 { h = (h ^ UInt32(unit)) &* 0x0100_0193 }
            let hex = String(h, radix: 16)
            return String(repeating: "0", count: 8 - hex.count) + hex
        }.joined()
    }

    private static func isPrint(_ v: String) -> Bool { v.wholeMatch(of: /[0-9a-f]{16}/) != nil }

    /// Was the job's page built from the details `mine` stands for? A page without fingerprints (an older
    /// version's): no. The remembered pay link counts only for a job without a link of its own.
    public static func same(_ order: [String: JSONValue], as mine: Print) -> Bool {
        guard case .object(let by)? = order[key], case .string(let shop)? = by["shop"], isPrint(shop), shop == mine.shop
        else { return false }
        if case .string(let own)? = order["cloudPayUrl"], own.lowercased().hasPrefix("http://") || own.lowercased().hasPrefix("https://") { return true }
        guard case .string(let pay)? = by["pay"], isPrint(pay) else { return false }
        return pay == mine.pay
    }

    /// This computer's own part of `phoneExtraMs`, 0 to 180000: FNV-1a (32 bits) over its id's UTF-16 units.
    public static func phoneExtraMs(of me: String?) -> Double {
        var h: UInt32 = 0x811c_9dc5
        for unit in (me ?? "").utf16 { h = (h ^ UInt32(unit)) &* 0x0100_0193 }
        return Double(h % UInt32(phoneExtraMs + 1))
    }

    /// Owed with no failed try behind it: marked for a phone's change (a phone publishes nothing; a publish
    /// that failed counts its tries).
    public static func owedByPhone(_ order: [String: JSONValue]) -> Bool {
        guard order["portalRepublishOwed"] == .bool(true) else { return false }
        if case .number(let tries)? = order["portalRepublishTries"] { return !(tries > 0) }
        return true
    }

    /// This computer's own page: at once. Nobody known, as on every page up to 4.17.2: at once with a shop name,
    /// never without one, which would put "Khayt" on the customer's page. Another computer's: after its wait.
    /// May this computer send an owed page now? Asked once the page is due (`PortalRepublish.due`).
    /// `seenAt`: when it first saw the page owed. `named`: it has a shop name to put on it.
    /// `same`: that page was built from the shop details this computer has (`same(_:as:)`).
    /// `phone`: `owedByPhone`.
    public static func mayPublish(by: String?, me: String?, named: Bool, same: Bool, seenAt: Double?, nowMs: Double, phone: Bool = false) -> Bool {
        guard let by, !by.isEmpty else { return named }
        if by == me { return true }
        return named && same && waitOver(seenAt, nowMs, phone ? phoneWaitMs + phoneExtraMs(of: me) : othersWaitMs)
    }

    /// An owed page nobody here will send: another computer's or nobody's, its wait over, and no shop name, or other
    /// shop details, to send it with. The job page says so. For a phone's change only once every other computer's wait is over.
    public static func left(by: String?, me: String?, named: Bool, same: Bool, seenAt: Double?, nowMs: Double, phone: Bool = false) -> Bool {
        let known = by.map { !$0.isEmpty } ?? false
        if known, by == me { return false }
        return !(named && (same || !known)) && waitOver(seenAt, nowMs, phone ? phoneWaitMs + phoneExtraMs : othersWaitMs)
    }

    private static func waitOver(_ seenAt: Double?, _ nowMs: Double, _ wait: Double) -> Bool {
        guard let seenAt, seenAt.isFinite else { return false }
        return nowMs - seenAt >= wait
    }

    /// The book for a whole-book send (`lib/cloud-backend.js` asServerHas): the mark has no version of its own,
    /// but an older Khayt reads it as an edit, and a copy at the version it holds that differs only there told
    /// it an edit was replaced. So a job at the server's version goes up with the server's mark, and ours
    /// with the job's next change.
    public static func asServerHas(_ book: [String: JSONValue], server: [String: JSONValue]) -> [String: JSONValue] {
        guard case .array(let log)? = book["printLog"], case .array(let there)? = server["printLog"] else { return book }
        var theirs: [String: [String: JSONValue]] = [:]
        for case .object(let o) in there { if let id = InvoiceNumberOwed.idKey(o) { theirs[id] = o } }
        var out = book
        out["printLog"] = .array(log.map { row in
            guard case .object(var o) = row, let id = InvoiceNumberOwed.idKey(o), let s = theirs[id],
                  rev(s) == rev(o), s[key] != o[key] else { return row }
            o[key] = s[key]
            return .object(o)
        })
        return out
    }

    private static func rev(_ o: [String: JSONValue]) -> Double {
        if case .number(let n)? = o["rev"] { return n }
        return 0
    }

    /// Two copies of a job met: the newer publish stays, whichever copy won, and a copy without one
    /// never removes it (a phone's, an older app's).
    public static func keep(_ won: [String: JSONValue], other: [String: JSONValue]) -> [String: JSONValue] {
        guard let b = mark(other) else { return won }
        if let a = mark(won), a.at > b.at || (a.at == b.at && !jsLess(a.id, b.id)) { return won }
        var out = won
        out[key] = other[key]
        return out
    }

    private static func jsLess(_ a: String, _ b: String) -> Bool { a.utf16.lexicographicallyPrecedes(b.utf16) }
}
