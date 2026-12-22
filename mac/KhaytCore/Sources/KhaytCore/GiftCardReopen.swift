import Foundation

/// A RESTORE ONTO AN EXPIRED GIFT CARD REOPENS IT (Turki, item 96 (a), Dec 10), natively:
/// `lib/gift-card.js reopenOnRestore` and the `status` it reads, line for line, held to
/// `test/fixtures/gift-card-reopen-vectors.json` (#3226). Money a void or a full credit
/// note gives back to a card that has already expired would otherwise be unspendable,
/// so the card reopens for `reopenDays` from the restore day and its history says when,
/// from which date to which, and why.
///
/// Native because the Mac runs no JavaScript (Turki, Dec 4); in KhaytCore, so the phone
/// reads the same rule. Pure: the caller writes the card it returns, in its own write.
public enum GiftCardReopen {

    public static let reopenDays = 90

    public typealias Record = [String: JSONValue]

    /// What a restore on `today` leaves of the card's expiry.
    public struct Result: Equatable, Sendable {
        /// The card as the restore leaves it: the same card when nothing changes.
        public let card: JSONValue
        public let reopened: Bool
        /// `bad_today` when `today` is not a real calendar day written YYYY-MM-DD.
        public let refused: String?
        public let from: String?
        public let to: String?
    }

    /// `str(v)`: a string as is, nothing as "", anything else as JavaScript writes it.
    public static func str(_ v: JSONValue?) -> String {
        switch v {
        case .string(let s)?: return s
        case nil, .null?: return ""
        case .number(let n)?: return JSSemantics.string(n)
        case .bool(let b)?: return b ? "true" : "false"
        default: return ""   // an object or an array is never a day or an id here
        }
    }

    /// `str(v).trim()`, as JavaScript trims (whitespace and line terminators).
    static func trimmed(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// `status(card, today) === 'expired'`: an expiry before `today` (both trimmed strings).
    public static func isExpired(_ expiresAt: String, today: String) -> Bool {
        let expires = trimmed(expiresAt)
        return !expires.isEmpty && !today.isEmpty && expires < today
    }

    /// `addDays(day, n)`: `Date.UTC(y, m - 1, d + n)`, written back YYYY-MM-DD. Years 0–99
    /// are JavaScript's 1900–1999 (`Date.UTC` maps them), so `isDay` refuses them, as lib does.
    static func addDays(_ day: String, _ n: Int) -> String? {
        let parts = day.split(separator: "-", omittingEmptySubsequences: false).map { Int($0) }
        guard parts.count == 3, let y0 = parts[0], let m = parts[1], let d = parts[2] else { return nil }
        let y = (0...99).contains(y0) ? y0 + 1900 : y0
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC")!
        // Date.UTC rolls an out-of-range month or day over, as DateComponents does here.
        guard let first = utc.date(from: DateComponents(year: y, month: 1, day: 1)),
              let withMonth = utc.date(byAdding: .month, value: m - 1, to: first),
              let date = utc.date(byAdding: .day, value: d - 1 + n, to: withMonth) else { return nil }
        let c = utc.dateComponents([.year, .month, .day], from: date)
        guard let yy = c.year, let mm = c.month, let dd = c.day else { return nil }
        return String(format: "%04d-%02d-%02d", yy, mm, dd)
    }

    /// `isDay(s)`: YYYY-MM-DD that is a real calendar day (`addDays(s, 0) === s`).
    public static func isDay(_ s: String) -> Bool {
        guard s.utf8.count == 10, s.wholeMatch(of: /\d{4}-\d{2}-\d{2}/) != nil else { return false }
        return addDays(s, 0) == s
    }

    /// `reopenOnRestore(card, today, why, orderId)`.
    public static func reopen(_ card: JSONValue, today: JSONValue?, why: JSONValue?, orderId: JSONValue?) -> Result {
        var record: Record? = nil
        if case .object(let o) = card { record = o }
        let from = trimmed(str(record?["expiresAt"]))
        let fromOrNil: String? = from.isEmpty ? nil : from
        var day = ""
        if case .string(let s)? = today { day = s }
        if !isDay(day) {
            return Result(card: card, reopened: false, refused: "bad_today", from: fromOrNil, to: fromOrNil)
        }
        guard var o = record, !from.isEmpty, isExpired(from, today: day),
              let to = addDays(day, reopenDays) else {
            return Result(card: card, reopened: false, refused: nil, from: fromOrNil, to: fromOrNil)
        }
        let whyText = str(why)
        var note: Record = ["at": .string(day), "from": .string(from), "to": .string(to),
                            "why": .string(whyText.isEmpty ? "restore" : whyText)]
        if let orderId, orderId != .null, !str(orderId).isEmpty { note["orderId"] = .string(str(orderId)) }
        var reopens: [JSONValue] = []
        if case .array(let a)? = o["reopens"] { reopens = a }
        o["expiresAt"] = .string(to)
        o["reopens"] = .array(reopens + [.object(note)])
        return Result(card: .object(o), reopened: true, refused: nil, from: from, to: to)
    }
}
