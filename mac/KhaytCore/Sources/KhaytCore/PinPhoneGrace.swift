import Foundation

/// Seven days' grace for phones that send the owner PIN on every request
/// (Turki, item 67; ~/Khayt-proposals/pin-phone-grace.md; vectors
/// test/fixtures/pin-phone-grace-vectors.json, shared with the desktop).
///
/// Pure, and in KhaytCore so the phone could read the same rule. The
/// User-Agent only ever REFUSES: copying it gets your own request refused,
/// and the PIN stays the only gate. Scripts using the documented
/// `x-khayt-pin` header, browser pages, signed phones and API tokens are
/// never touched.
public enum PinPhoneGrace {
    /// What shipped iPhone builds send: URLSession's default,
    /// `KhaytCompanion/<build> CFNetwork/<v> Darwin/<v>`. Case-sensitive.
    public static let userAgentPrefix = "KhaytCompanion/"
    public static let days = 7
    public static let header = "x-khayt-pair-by"
    public static let settingsKey = "pinPhonesUntil"

    /// `x-khayt-pin` present, no `x-khayt-device`, and the phone app's
    /// User-Agent. Header names are lower-cased, as the server holds them.
    public static func isPinOnlyPhone(_ headers: [String: String]) -> Bool {
        guard headers["x-khayt-pin"] != nil, headers["x-khayt-device"] == nil,
              let agent = headers["user-agent"] else { return false }
        return agent.hasPrefix(userAgentPrefix)
    }

    /// The app build the phone said, for the owner's list: `202612022324`.
    public static func build(fromUserAgent agent: String?) -> String? {
        guard let agent, agent.hasPrefix(userAgentPrefix) else { return nil }
        let rest = agent.dropFirst(userAgentPrefix.count)
        let b = rest.split(separator: " ", maxSplits: 1).first.map(String.init) ?? ""
        return b.isEmpty ? nil : String(b.prefix(40))
    }

    public enum Verdict: Equatable, Sendable {
        /// Answered exactly as without this rule; `pairBy` is the header to
        /// add, nil when the request is not a PIN-only phone or no date is set.
        case asToday(pairBy: String?)
        /// 401 `pair-by-number-required`, before the PIN is read or counted.
        case refuse(pairBy: String)
    }

    public static func verdict(headers: [String: String], now: Date, until: String?) -> Verdict {
        guard isPinOnlyPhone(headers), let until, let date = parse(until) else { return .asToday(pairBy: nil) }
        return now < date ? .asToday(pairBy: until) : .refuse(pairBy: until)
    }

    /// The 401's body, exactly as the fixture has it.
    public static func body(pairBy: String) -> String {
        let pairBy = pairBy.replacingOccurrences(of: "\\", with: "").replacingOccurrences(of: "\"", with: "")
        return #"{"reason":"pair-by-number-required","pairBy":""# + pairBy + #"","error":"Pair this phone again by number."}"#
    }

    /// The date to hold: the earlier of the book's and this computer's own
    /// copy, never moved later; a first start with pairing by code on stamps
    /// now + 7 days; with it off nothing is stamped.
    public static func stamp(book: String?, local: String?, now: Date, codeOn: Bool) -> String? {
        let known = [book, local].compactMap { $0 }.compactMap { s in parse(s).map { (s, $0) } }
        if let earliest = known.min(by: { $0.1 < $1.1 }) { return iso(earliest.1) }
        guard codeOn else { return nil }
        return iso(now.addingTimeInterval(TimeInterval(days) * 86_400))
    }

    public static func iso(_ date: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        f.timeZone = TimeZone(identifier: "UTC")
        return f.string(from: date)
    }

    public static func parse(_ text: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: text) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: text)
    }
}
