import Foundation

/// When an expense may NOT be added, deleted, or have its money changed:
/// because a filed VAT return covers its date, because the shop's settings
/// were lost, because there are none to read, or because its date is not a
/// real day. The rule is `lib/expense-book.js` (`addRefusal`, `deleteRefusal`,
/// the refusal half of `editExpense`) and `lib/vat-periods.js` (`filedMarks`,
/// `coveringMark`); this is its native twin (Dev Hub, Dec 4–5: no new engine
/// wrapper), held to `test/fixtures/expense-refusal-vectors.json`
/// (`ExpenseRefusalVectorTests`).
///
/// An answer is nil (allowed) or a refusal:
///   `bad_date`       not a real `YYYY-MM-DD` day (an instant is not one; nothing is converted between zones)
///   `filed_period`   a filed return covers the day; `period` is its key
///   `settings_lost`  the settings are defaults that replaced lost ones, so which returns were filed is unknown
///   `no_settings`    no settings to read: FAILS CLOSED
/// and, for an edit, `gone`, `amount_required`, `receipt_duplicate` as the lib says them.
public enum ExpenseRefusals {

    public struct Refusal: Equatable, Sendable {
        public let refused: String
        public let period: String?
        public init(_ refused: String, period: String? = nil) { self.refused = refused; self.period = period }
    }

    /// `lib/expense-book.js CATEGORIES`, and the aliases a picker may still write.
    public static let categories = ["filament", "electricity", "maintenance", "tools", "equipment", "shipping", "other"]
    static let aliases = ["power": "electricity", "parts": "maintenance", "rent": "other", "resin": "other"]

    // MARK: - Days and marks

    /// A REAL calendar day in the `YYYY-MM-DD` form: not "2026-13-10", not
    /// "2026-02-31", not an instant, not empty.
    public static func isExpenseDay(_ v: JSONValue?) -> Bool {
        guard case .string(let d)? = v, d.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil else { return false }
        let parts = d.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return false }
        let (y, m, day) = (parts[0], parts[1], parts[2])
        // JavaScript's `Date.UTC` reads a year below 100 as 1900 + year, so the
        // lib's round trip fails and such a date is not a day (#3059 vectors).
        guard y >= 100, (1...12).contains(m), day >= 1 else { return false }
        return day <= daysIn(month: m, year: y)
    }

    static func daysIn(month m: Int, year y: Int) -> Int {
        switch m {
        case 2: return (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 ? 29 : 28
        case 4, 6, 9, 11: return 30
        default: return 31
        }
    }

    /// `lib/vat-periods.js periodBounds`: a `YYYY-Qn` or `YYYY-MM` key's first and last day.
    static func periodBounds(_ key: String) -> (from: String, to: String)? {
        guard key.range(of: #"^\d{4}-(Q[1-4]|0[1-9]|1[0-2])$"#, options: .regularExpression) != nil,
              let y = Int(key.prefix(4)) else { return nil }
        let tail = key.dropFirst(5)
        let first: Int, count: Int
        if tail.hasPrefix("Q") { first = (Int(tail.dropFirst())! - 1) * 3; count = 3 } else { first = Int(tail)! - 1; count = 1 }
        let lastMonth = first + count
        let two = { (n: Int) in n < 10 ? "0\(n)" : "\(n)" }
        return ("\(y)-\(two(first + 1))-01", "\(y)-\(two(lastMonth))-\(two(daysIn(month: lastMonth, year: y)))")
    }

    public struct Mark: Equatable, Sendable {
        public let period: String
        public let from: String
        public let to: String
    }

    /// `lib/vat-periods.js filedMarks`: the readable filed marks, each read by its OWN dates.
    public static func filedMarks(_ settings: [String: JSONValue]) -> [Mark] {
        guard case .array(let list)? = settings["vatFiledPeriods"] else { return [] }
        var out: [Mark] = []
        for raw in list {
            let period: String
            switch raw {
            case .string(let s): period = s
            case .object(let o):
                switch o["period"] {
                case .string(let s)?: period = s
                case .number(let n)? where n != 0: period = n == n.rounded() ? String(Int64(n)) : String(n)
                default: period = ""
                }
            default: continue
            }
            guard let b = periodBounds(period) else { continue }
            out.append(Mark(period: period, from: b.from, to: b.to))
        }
        return out
    }

    /// `lib/vat-periods.js coveringMark`: the filed mark whose period holds the
    /// first ten characters of `day`, when those are a `YYYY-MM-DD`.
    public static func coveringMark(_ settings: [String: JSONValue], _ day: JSONValue?) -> Mark? {
        let raw: String
        switch day {
        case .string(let s)?: raw = s
        case .number(let n)? where n != 0: raw = n == n.rounded() && abs(n) < 1e15 ? String(Int64(n)) : String(n)
        case .bool(true)?: raw = "true"
        default: raw = ""
        }
        let d = String(raw.utf16.prefix(10)) ?? ""
        guard d.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil else { return nil }
        return filedMarks(settings).first { $0.from <= d && d <= $0.to }
    }

    /// `lib/expense-book.js rawFiledMarkOn`: the filed mark a stored date that is NOT a real day
    /// still falls in, read EXACTLY as the VAT return reads it (the raw string, `from <= date <= to`,
    /// compared by UTF-16 units as JavaScript compares strings). "2026-08" and "2026-08-1" sort
    /// inside a filed Q3, so they ARE in that return, while `coveringMark` does not see them.
    public static func rawFiledMark(_ settings: [String: JSONValue], _ raw: JSONValue?) -> Mark? {
        guard case .string(let d)? = raw else { return nil }
        let le = { (a: String, b: String) in !b.utf16.lexicographicallyPrecedes(a.utf16) }
        return filedMarks(settings).first { le($0.from, d) && le(d, $0.to) }
    }

    /// In a filed return either way a stored date can be read: its first ten characters, or raw.
    static func heldByFiled(_ settings: [String: JSONValue], _ raw: JSONValue?) -> Mark? {
        coveringMark(settings, raw) ?? rawFiledMark(settings, raw)
    }

    static func lost(_ settings: [String: JSONValue], settingsLoaded: Bool?) -> Bool {
        if settingsLoaded == false { return true }
        switch settings["settingsLostAt"] {
        case nil, .null?, .bool(false)?: return false
        case .string(let s)?: return !s.isEmpty
        case .number(let n)?: return n != 0
        default: return true
        }
    }

    // MARK: - The three questions

    /// May an expense dated `day` be ADDED? Checked FIRST: a real day, filed returns or not.
    public static func add(day: JSONValue?, settings: JSONValue?, settingsLoaded: Bool? = nil) -> Refusal? {
        guard isExpenseDay(day) else { return Refusal("bad_date") }
        guard case .object(let s)? = settings else { return Refusal("no_settings") }
        if lost(s, settingsLoaded: settingsLoaded) { return Refusal("settings_lost") }
        return coveringMark(s, day).map { Refusal("filed_period", period: $0.period) }
    }

    /// May this expense be DELETED? A date that is not a day blocks it only
    /// when the shop has a readable filed return (nothing filed, nothing to protect).
    public static func delete(expense: JSONValue?, settings: JSONValue?, settingsLoaded: Bool? = nil) -> Refusal? {
        guard case .object(let e)? = expense else { return nil }
        guard case .object(let s)? = settings else { return Refusal("no_settings") }
        if lost(s, settingsLoaded: settingsLoaded) { return Refusal("settings_lost") }
        // Not a day, in a shop with filed returns: inside one as the return reads it (raw), or by
        // its first ten characters, is that return; otherwise where it belongs cannot be told.
        if !isExpenseDay(e["date"]), !filedMarks(s).isEmpty {
            if let held = heldByFiled(s, e["date"]) { return Refusal("filed_period", period: held.period) }
            return Refusal("bad_date")
        }
        return coveringMark(s, e["date"]).map { Refusal("filed_period", period: $0.period) }
    }

    /// The refusal half of `lib/expense-book.js editExpense`: nil when the edit may be saved.
    /// Money moves (date, amount or VAT to the halala, category) are refused when a filed return
    /// covers the OLD or the NEW date; a note-only edit never is.
    public static func edit(expense: JSONValue?, input: JSONValue?, settings: JSONValue?,
                            settingsLoaded: Bool? = nil, expenses: [JSONValue] = []) -> Refusal? {
        guard case .object(let old)? = expense else { return Refusal("gone") }
        let i: [String: JSONValue] = { if case .object(let o)? = input { return o }; return [:] }()
        let amount = max(0, parseFloat(i["amount"]))
        guard amount > 0 else { return Refusal("amount_required") }
        let vat = min(amount, max(0, parseFloat(i["vatAmount"])))
        let date: JSONValue = truthy(i["date"]) ? i["date"]! : (old["date"] ?? .null)
        guard isExpenseDay(date) else { return Refusal("bad_date") }
        let asked = normaliseCategory(i["category"])
        var category: JSONValue = categories.contains(stringOf(asked) ?? "\u{0}") ? asked : .string("other")
        if case .string(let was)? = old["category"], !was.isEmpty, trim(i["category"]) == was,
           !categories.contains(stringOf(normaliseCategory(.string(was))) ?? "\u{0}") {
            category = .string(was)
        }
        // An expense with NO category (absent, null or blank) STAYS uncategorised when the edit
        // leaves it blank or 'other' (#3050): blank books to no account and 'other' to the
        // other-expenses one, so writing 'other' would re-account it on a note-only edit. Kept
        // as it was, such an edit moves no money; a NAMED category still does.
        let uncategorised: Bool = {
            switch old["category"] {
            case .none, .null?: return true
            case .string(let s)?: return s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            default: return false
            }
        }()
        let askedCategory = trim(i["category"]).lowercased()
        if uncategorised, askedCategory.isEmpty || askedCategory == "other" {
            category = normaliseCategory(old["category"])
        }
        let ref = trim(i["receiptRef"])
        if !ref.isEmpty, expenses.contains(where: { x in
            guard case .object(let o) = x else { return false }
            return o["id"] != old["id"] && o["receiptRef"] == .string(ref)
        }) { return Refusal("receipt_duplicate") }
        let moneyMoved = date != (old["date"] ?? .null)
            || jsRound(parseFloat(.number(amount)) * 100) != jsRound(parseFloat(old["amount"]) * 100)
            || jsRound(parseFloat(.number(vat)) * 100) != jsRound(parseFloat(old["vatAmount"]) * 100)
            || category != (normaliseCategory(old["category"]))
        guard moneyMoved else { return nil }
        guard case .object(let s)? = settings else { return Refusal("no_settings") }
        if lost(s, settingsLoaded: settingsLoaded) { return Refusal("settings_lost") }
        // The OLD date as the filed return reads it too: a truncated "2026-08" is in a filed Q3.
        if let mark = heldByFiled(s, old["date"]) ?? coveringMark(s, date) {
            return Refusal("filed_period", period: mark.period)
        }
        return nil
    }

    // MARK: - JavaScript's readings

    /// `normaliseCategory`: a known category or alias as the lib writes it, anything else as it was.
    static func normaliseCategory(_ v: JSONValue?) -> JSONValue {
        guard case .string(let raw)? = v else { return v ?? .null }
        let key = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if categories.contains(key) { return .string(key) }
        if let a = aliases[key] { return .string(a) }
        return .string(raw)
    }
    static func stringOf(_ v: JSONValue) -> String? { if case .string(let s) = v { return s }; return nil }
    static func truthy(_ v: JSONValue?) -> Bool {
        switch v {
        case .string(let s)?: return !s.isEmpty
        case .number(let n)?: return n != 0 && !n.isNaN
        case .bool(let b)?: return b
        case .object?, .array?: return true
        default: return false
        }
    }
    static func trim(_ v: JSONValue?) -> String {
        switch v {
        case .string(let s)?: return s.trimmingCharacters(in: .whitespacesAndNewlines)
        case .number(let n)?: return n == n.rounded() && abs(n) < 1e15 ? String(Int64(n)) : String(n)
        case .bool(let b)?: return b ? "true" : "false"
        default: return ""
        }
    }
    /// `parseFloat`, NaN read as 0 (`num` in the lib).
    static func parseFloat(_ v: JSONValue?) -> Double {
        switch v {
        case .number(let n)?: return n.isFinite ? n : 0
        case .string(let s)?:
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let r = t.range(of: #"^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?"#, options: .regularExpression) else { return 0 }
            return Double(t[r]).flatMap { $0.isFinite ? $0 : nil } ?? 0
        default: return 0
        }
    }
    /// `Math.round`: half rounds up, also below zero.
    static func jsRound(_ x: Double) -> Double { (x + 0.5).rounded(.down) }
}
