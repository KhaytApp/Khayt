import Foundation

/// WHO PUBLISHED A CUSTOMER'S PAGE LAST: `portalPageBy: { id, at }` on the job, native
/// (`lib/portal-refresh.js` publishedBy, pageBy, republishTurn, republishLeft; `lib/sync.js`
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
    /// computer doesn't know its own id: the job then names nobody.
    public static func published(_ order: [String: JSONValue], by me: String?, nowMs: Double) -> JSONValue? {
        guard let me, !me.isEmpty else { return nil }
        let at = max(nowMs, mark(order).map { $0.at + 1 } ?? 0)
        return .object(["id": .string(me), "at": .string(OwedAdopt.isoString(at))])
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

    /// May this computer send an owed page now? Asked once the page is due (`PortalRepublish.due`).
    /// `seenAt`: when it first saw the page owed. `named`: it has a shop name to put on it.
    /// `phone`: `owedByPhone`.
    public static func mayPublish(by: String?, me: String?, named: Bool, seenAt: Double?, nowMs: Double, phone: Bool = false) -> Bool {
        guard let by, !by.isEmpty, by != me else { return true }
        return named && waitOver(seenAt, nowMs, phone ? phoneWaitMs + phoneExtraMs(of: me) : othersWaitMs)
    }

    /// An owed page nobody here will send: another computer's, its wait over, and no shop name to
    /// send it with. The job page says so. For a phone's change only once every other computer's wait is over.
    public static func left(by: String?, me: String?, named: Bool, seenAt: Double?, nowMs: Double, phone: Bool = false) -> Bool {
        guard let by, !by.isEmpty, by != me else { return false }
        return !named && waitOver(seenAt, nowMs, phone ? phoneWaitMs + phoneExtraMs : othersWaitMs)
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
