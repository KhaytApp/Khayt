import Foundation

/// THE NEXT NUMBERS AFTER A RESTORE (Dec 25 2026). The counters live in `settings`, which a restore takes from the
/// backup: older, so lower. The jobs taken since then may not be in the book for a while (they come back with the
/// next sync), and until then a new job was given a number a customer's invoice already has.
///
/// So a restore never moves a counter back: it keeps the later of the two (`restoreNumberCounters`, lib/store-io.js),
/// and moves it past every number either book holds (`catchUpInvoiceCounter`, lib/order-new.js).
public enum NumberCounters {

    public typealias Book = [String: JSONValue]

    /// `restored`, its counters no lower than those of the book it replaces and than any number used in either.
    public static func afterRestore(_ restored: Book, over replaced: Book, year: Int) -> Book {
        guard case .object(var s)? = restored["settings"] else { return restored }
        let was: Book
        if case .object(let o)? = replaced["settings"] { was = o } else { was = [:] }
        let jobs = rows(replaced) + rows(restored)

        // Without the year in it, a format is one series for ever: the higher count wins, whatever the years.
        let format = text(s["invNumFormat"]) ?? "{prefix}-{year}-{seq4}"
        let yearly = format.contains("{year}")
        later(&s, was, "invNumNext", "invNumYear", yearly: yearly)
        later(&s, was, "quoteNumNext", "quoteNumYear", yearly: true)
        later(&s, was, "cnNumNext", "cnNumYear", yearly: true)

        let prefix = text(s["invNumPrefix"]) ?? "INV", series = text(s["invPrefix"]) ?? "INV"
        catchUp(&s, "invNumNext", "invNumYear", year: year, yearly: yearly) { y in
            max(highest(jobs, ["invoiceNumber", "invoiceNum", "renumberedFrom"], spent: true) { seq($0, format: format, prefix: prefix, year: y) },
                highest(jobs, ["jobNumber", "id"]) { seq($0, series: series, year: y) })
        }
        let quotes = text(s["quotePrefix"]) ?? "QUO"
        catchUp(&s, "quoteNumNext", "quoteNumYear", year: year, yearly: true) { y in
            highest(jobs, ["jobNumber", "id"]) { seq($0, series: quotes, year: y) }
        }
        let all = jobs.map(JSONValue.object)
        catchUp(&s, "cnNumNext", "cnNumYear", year: year, yearly: true) { OrderRecords.highestSeq(all, year: $0) }

        // The count ZATCA is sent with each invoice only ever goes up, and the last invoice's hash belongs to it:
        // both from one book, or the next invoice names the wrong one as the one before it.
        if case .object(var z)? = s["zatcaPhase2"], case .object(let old)? = was["zatcaPhase2"],
           let n = number(old["invoiceCounter"]), n > number(z["invoiceCounter"]) ?? 0 {
            z["invoiceCounter"] = .number(n)
            z["lastInvoiceHash"] = old["lastInvoiceHash"]
            s["zatcaPhase2"] = .object(z)
        }
        var out = restored
        out["settings"] = .object(s)
        return out
    }

    private static func later(_ s: inout Book, _ was: Book, _ next: String, _ year: String, yearly: Bool) {
        guard let held = number(was[next]) else { return }
        if let mine = number(s[next]) {
            let y = number(s[year]) ?? 0, theirs = number(was[year]) ?? 0
            if yearly, y != theirs { guard theirs > y else { return } } else { guard held > mine else { return } }
        }
        s[next] = .number(held)
        s[year] = was[year]
    }

    /// `highest` in the counter's own year, and in this one where the counter hasn't got to it yet.
    private static func catchUp(_ s: inout Book, _ next: String, _ year: String, year now: Int, yearly: Bool,
                                highest: (Int) -> Int) {
        let counting = number(s[year]).flatMap { Int(exactly: $0) } ?? now
        if yearly, now > counting {
            let seen = highest(now)
            guard seen > 0 else { return }
            s[next] = .number(Double(seen + 1))
            s[year] = .number(Double(now))
            return
        }
        let seen = max(highest(counting), yearly ? 0 : highest(now))
        guard seen > 0, Double(seen) >= number(s[next]) ?? 1 else { return }
        s[next] = .number(Double(seen + 1))
        if s[year] == nil || s[year] == .null { s[year] = .number(Double(counting)) }
    }

    /// `spent`: the numbers voided on a job, or replaced on it, were given once too.
    private static func highest(_ jobs: [Book], _ fields: [String], spent: Bool = false, _ seq: (String) -> Int?) -> Int {
        var top = 0
        func look(_ value: JSONValue?) { if case .string(let t)? = value, let n = seq(t) { top = max(top, n) } }
        for job in jobs {
            for field in fields { look(job[field]) }
            guard spent, case .array(let voided)? = job["voidedNumbers"] else { continue }
            for case .object(let v) in voided { look(v["number"]); look(v["replaced"]) }
        }
        return top
    }

    /// `INV-2026-0042`, tagged (`-a1b2`) or not.
    static func seq(_ text: String, series prefix: String, year: Int) -> Int? {
        let head = "\(prefix)-\(year)-"
        guard text.hasPrefix(head) else { return nil }
        let parts = text.dropFirst(head.count).split(separator: "-", omittingEmptySubsequences: false)
        if parts.count == 2 {
            guard parts[1].utf8.count == 4, parts[1].utf8.allSatisfy({ (48...57).contains($0) || (97...122).contains($0) }) else { return nil }
        } else if parts.count != 1 { return nil }
        return digits(parts[0])
    }

    /// The figure a number of this shop's format holds; nil when it isn't one.
    static func seq(_ text: String, format: String, prefix: String, year: Int) -> Int? {
        guard let at = format.range(of: "{seq4}") else { return nil }
        func filled(_ part: Substring) -> String {
            part.replacingOccurrences(of: "{prefix}", with: prefix).replacingOccurrences(of: "{year}", with: String(year))
        }
        let head = filled(format[..<at.lowerBound]), tail = filled(format[at.upperBound...])
        guard text.utf8.count > head.utf8.count + tail.utf8.count, text.hasPrefix(head), text.hasSuffix(tail) else { return nil }
        return digits(text.dropFirst(head.count).dropLast(tail.count))
    }

    /// One to six digits: a phone's own ids hold thirteen there, and are no number of the shop's.
    private static func digits(_ text: Substring) -> Int? {
        guard (1...6).contains(text.utf8.count), text.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
        return Int(text)
    }

    private static func rows(_ book: Book) -> [Book] {
        guard case .array(let list)? = book["printLog"] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    private static func text(_ v: JSONValue?) -> String? {
        if case .string(let s)? = v, !s.isEmpty { return s }
        return nil
    }
    private static func number(_ v: JSONValue?) -> Double? {
        switch v {
        case .number(let n)?: return n.isFinite ? n : nil
        case .string(let s)?: return Double(s.trimmingCharacters(in: .whitespaces)).flatMap { $0.isFinite ? $0 : nil }
        default: return nil
        }
    }
}
