import Foundation

/// PHONE JOBS THIS COMPUTER MAY NUMBER INSTEAD (adopt; Dev Hub for Turki, Dec 20;
/// Figma 396:151 desktop, 399:151 Mac).
///
/// A job a phone made offline waits for the computer it names (`numberOwed`,
/// `InvoiceNumberOwed.owedTo`). When that computer is no longer used, the shop may
/// number its jobs here, from this computer's counter. Only a day after THIS
/// computer first saw each one waiting (Fable on #3497): a phone offline for two
/// days would otherwise make its jobs adoptable on arrival, while the computer they
/// name, alive but behind, may number them too. First sight is this computer's own
/// record (`seen`, `{ job id: ms since 1970 }`), kept outside the synced book.
///
/// `lib/order-new.js` `isoMs`, `dateMs`, `markSeen`, `adoptable` and `adopt`,
/// natively, held to test/fixtures/order-adopt-vectors.json. The number itself is
/// still the one rule (`KhaytEngine.ensureInvoiceNumber` with `adopt: true`),
/// injected as for `InvoiceNumberOwed.numberOnArrival`. Pure.
public enum OwedAdopt {

    /// A day, from this computer's first sight of the job.
    public static let adoptAfterMs: Double = 24 * 60 * 60 * 1000

    // MARK: - Times, read by hand (every engine reads the same instant)

    static func realDay(_ y: Int, _ m: Int, _ d: Int) -> Bool {
        guard (1...12).contains(m), d >= 1 else { return false }
        let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
        let days = [31, m == 2 && leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
        return d <= days[m - 1]
    }

    /// JavaScript's `Date.UTC`, for the years these readers accept (0000–9999):
    /// a year 0–99 is 1900 + year, as `Date.UTC` reads it.
    static func utcMs(_ y: Int, _ mo: Int, _ d: Int, _ h: Int = 0, _ mi: Int = 0, _ s: Int = 0, _ ms: Int = 0) -> Double {
        let year = (0...99).contains(y) ? 1900 + y : y
        // days from 1970-01-01 (Howard Hinnant's days_from_civil)
        let yy = mo <= 2 ? year - 1 : year
        let era = (yy >= 0 ? yy : yy - 399) / 400
        let yoe = yy - era * 400
        let mp: Int = (mo + 9) % 12
        let doy: Int = (153 * mp + 2) / 5 + d - 1
        var doe: Int = yoe * 365
        doe += yoe / 4
        doe -= yoe / 100
        doe += doy
        let days: Int = era * 146097 + doe - 719468
        var inDay: Int = h * 3_600_000
        inDay += mi * 60_000
        inDay += s * 1000
        inDay += ms
        let dayMs: Double = Double(days) * 86_400_000
        return dayMs + Double(inDay)
    }

    static func digits(_ s: Substring) -> Int? {
        guard !s.isEmpty, s.unicodeScalars.allSatisfy({ ("0"..."9").contains($0) }) else { return nil }
        return Int(s)
    }

    /// A time written as toISOString writes it, or with an offset, in ms; nil for
    /// anything else (`isoMs`). Seconds may be left out; a fraction of 1 to 9 digits
    /// is cut to whole milliseconds; an impossible day or time is nil.
    public static func isoMs(_ value: JSONValue?) -> Double? {
        guard case .string(let str)? = value else { return nil }
        return isoMs(str)
    }

    public static func isoMs(_ str: String) -> Double? {
        let c = Array(str.utf8)
        // YYYY-MM-DDTHH:MM
        guard c.count >= 17, c[4] == 0x2D, c[7] == 0x2D, c[10] == 0x54, c[13] == 0x3A else { return nil }
        func num(_ a: Int, _ b: Int) -> Int? { digits(Substring(decoding: c[a..<b], as: UTF8.self)) }
        guard let y = num(0, 4), let mo = num(5, 7), let d = num(8, 10), let h = num(11, 13), let mi = num(14, 16) else { return nil }
        var i = 16
        var sec = 0, ms = 0
        if i < c.count, c[i] == 0x3A {
            guard i + 3 <= c.count, let v = num(i + 1, i + 3) else { return nil }
            sec = v
            i += 3
            if i < c.count, c[i] == 0x2E {
                var j = i + 1
                while j < c.count, (0x30...0x39).contains(c[j]) { j += 1 }
                let n = j - i - 1
                guard (1...9).contains(n) else { return nil }
                let frac = String(decoding: c[(i + 1)..<j], as: UTF8.self) + "00"
                ms = Int(frac.prefix(3)) ?? 0
                i = j
            }
        }
        guard i < c.count else { return nil }
        var off = 0
        if c[i] == 0x5A {
            guard i + 1 == c.count else { return nil }
        } else if c[i] == 0x2B || c[i] == 0x2D {
            guard i + 6 == c.count, c[i + 3] == 0x3A, let oh = num(i + 1, i + 3), let om = num(i + 4, i + 6) else { return nil }
            guard oh <= 23, om <= 59 else { return nil }
            off = (c[i] == 0x2D ? -1 : 1) * (oh * 60 + om) * 60_000
        } else {
            return nil
        }
        guard realDay(y, mo, d), h <= 23, mi <= 59, sec <= 59 else { return nil }
        return utcMs(y, mo, d, h, mi, sec, ms) - Double(off)
    }

    /// YYYY-MM-DD at 00:00 UTC, in ms; nil for anything else, an impossible day included (`dateMs`).
    public static func dateMs(_ value: JSONValue?) -> Double? {
        guard case .string(let str)? = value else { return nil }
        let c = Array(str.utf8)
        guard c.count == 10, c[4] == 0x2D, c[7] == 0x2D else { return nil }
        func num(_ a: Int, _ b: Int) -> Int? { digits(Substring(decoding: c[a..<b], as: UTF8.self)) }
        guard let y = num(0, 4), let m = num(5, 7), let d = num(8, 10), realDay(y, m, d) else { return nil }
        return utcMs(y, m, d)
    }

    /// When a job was made: its `timestamp`, else its `date`; nil when it carries neither (`madeAt`).
    public static func madeAt(_ order: [String: JSONValue]) -> Double? {
        isoMs(order["timestamp"]) ?? dateMs(order["date"])
    }

    /// `new Date(ms).toISOString()`, for a year 0000–9999.
    public static func isoString(_ ms: Double) -> String {
        let total = Int(saturating: ms.rounded(.down))
        var days = total >= 0 ? total / 86_400_000 : (total - 86_399_999) / 86_400_000
        let rem = total - days * 86_400_000
        // civil_from_days
        days += 719468
        let era = (days >= 0 ? days : days - 146096) / 146097
        let doe = days - era * 146097
        var yoeN: Int = doe - doe / 1460
        yoeN += doe / 36524
        yoeN -= doe / 146096
        let yoe: Int = yoeN / 365
        var used: Int = 365 * yoe
        used += yoe / 4
        used -= yoe / 100
        let doy: Int = doe - used
        let mp = (5 * doy + 2) / 153
        let d = doy - (153 * mp + 2) / 5 + 1
        let m = mp < 10 ? mp + 3 : mp - 9
        let y = yoe + era * 400 + (m <= 2 ? 1 : 0)
        func p(_ v: Int, _ w: Int) -> String { String(repeating: "0", count: max(0, w - String(v).count)) + String(v) }
        return "\(p(y, 4))-\(p(m, 2))-\(p(d, 2))T\(p(rem / 3_600_000, 2)):\(p(rem / 60_000 % 60, 2)):\(p(rem / 1000 % 60, 2)).\(p(rem % 1000, 3))Z"
    }

    // MARK: - Which jobs

    /// The computer a job waits on, when it is ANOTHER computer and the job is still owed.
    static func waitingOnAnother(_ o: [String: JSONValue], me: String?, settings: [String: JSONValue]) -> String? {
        guard InvoiceNumberOwed.idKey(o) != nil, let c = InvoiceNumberOwed.owedTo(o), c != me,
              InvoiceNumberOwed.owed(.object(o), settings: settings) else { return nil }
        return c
    }

    static func parts(_ book: [String: JSONValue]?) -> (log: [JSONValue], settings: [String: JSONValue]) {
        var log: [JSONValue] = []
        var settings: [String: JSONValue] = [:]
        if case .array(let l)? = book?["printLog"] { log = l }
        if case .object(let s)? = book?["settings"] { settings = s }
        return (log, settings)
    }

    /// When this computer first saw each job waiting on another (`markSeen`): every
    /// such job not yet recorded is stamped `now` (never its creation time); one no
    /// longer waiting is dropped. `now` nil (no usable time): nothing new is recorded.
    public static func markSeen(_ seen: [String: Double], book: [String: JSONValue]?, me: String?,
                                now: Double?) -> (seen: [String: Double], changed: Bool) {
        let (log, settings) = parts(book)
        var out: [String: Double] = [:]
        var changed = false
        for case .object(let o) in log {
            guard waitingOnAnother(o, me: me, settings: settings) != nil, let k = InvoiceNumberOwed.idKey(o),
                  out[k] == nil else { continue }
            if let t = seen[k], t.isFinite { out[k] = t } else if let now, now.isFinite { out[k] = now; changed = true }
        }
        if seen.keys.contains(where: { out[$0] == nil }) { changed = true }
        return (out, changed)
    }

    /// A record read from JSON: finite numbers only (`markSeen`'s `typeof t === 'number'`).
    public static func seenRecord(_ value: JSONValue?) -> [String: Double] {
        guard case .object(let o)? = value else { return [:] }
        var out: [String: Double] = [:]
        for (k, v) in o { if case .number(let n) = v, n.isFinite { out[k] = n } }
        return out
    }

    /// One computer whose jobs wait here (`adoptable`'s row).
    public struct Row: Equatable, Sendable {
        public let computer: String
        /// What that computer called itself on the shop's linked folders; nil when none.
        public var label: String?
        /// Jobs still owed by it.
        public var waiting: Int
        /// The ids among them first seen here a day or more ago, oldest first.
        public var ready: [JSONValue]
        /// The oldest time one was made, ISO; nil when none says.
        public var since: String?

        public init(computer: String, label: String?, waiting: Int, ready: [JSONValue], since: String?) {
            self.computer = computer
            self.label = label
            self.waiting = waiting
            self.ready = ready
            self.since = since
        }

        public var readyIds: [String] {
            ready.compactMap { v in
                switch v {
                case .string(let s): return s
                case .number(let n): return JSSemantics.string(n)
                default: return nil
                }
            }
        }

        public var json: JSONValue {
            .object(["computer": .string(computer), "label": label.map(JSONValue.string) ?? .null,
                     "waiting": .number(Double(waiting)), "ready": .array(ready),
                     "since": since.map(JSONValue.string) ?? .null])
        }
    }

    /// Phone jobs this computer may number instead (`adoptable`): one row per computer
    /// named that is not `me`, in the order the log first reaches it (oldest first).
    /// `linked`: the shop's linked-folder entries `{ path, computer, label }`, handed in
    /// (the Mac reads `printLibrary.linked` itself: the rules never see that key).
    public static func adoptable(_ book: [String: JSONValue]?, me: String?, now: Double?,
                                 seen: [String: Double], linked: [JSONValue]) -> [Row] {
        let (log, settings) = parts(book)
        var rows: [Row] = []
        var at: [String: Int] = [:]
        var first: [String: Double] = [:]
        for case .object(let o) in log.reversed() {
            guard let c = waitingOnAnother(o, me: me, settings: settings) else { continue }
            let i: Int
            if let found = at[c] { i = found } else {
                rows.append(Row(computer: c, label: nil, waiting: 0, ready: [], since: nil))
                i = rows.count - 1
                at[c] = i
            }
            rows[i].waiting += 1
            if let t = madeAt(o), first[c].map({ t < $0 }) ?? true { first[c] = t }
            if let k = InvoiceNumberOwed.idKey(o), let s = seen[k], s.isFinite, let now, now.isFinite,
               now - s >= adoptAfterMs, let id = o["id"] {
                rows[i].ready.append(id)
            }
        }
        for i in rows.indices {
            rows[i].since = first[rows[i].computer].map(isoString)
            for case .object(let e) in linked {
                if e["computer"] == .string(rows[i].computer), case .string(let l)? = e["label"] {
                    let t = l.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !t.isEmpty { rows[i].label = t }
                }
            }
        }
        return rows
    }

    // MARK: - Numbering them here

    /// One job numbered here.
    public struct Given: Equatable, Sendable {
        public let id: String
        public let number: String
        public init(id: String, number: String) {
            self.id = id
            self.number = number
        }
    }

    /// Number `ids`, jobs owed by `computer`, here (`adopt`). Run INSIDE the write, on
    /// the newest book: `book["settings"]` is advanced and each numbered job replaced,
    /// oldest first. Only jobs still `ready` for that computer on THIS book are
    /// numbered, and only those `ids` name: nothing the shop was not shown.
    public static func adopt(_ book: inout [String: JSONValue], me: String?, computer: String, ids: [String],
                             year: Int, now: Double?, seen: [String: Double],
                             number: InvoiceNumberOwed.Numberer) async throws -> [Given] {
        guard InvoiceNumberOwed.isComputerId(computer), computer != me,
              case .array(var log)? = book["printLog"], case .object(var settings)? = book["settings"] else { return [] }
        guard let row = adoptable(book, me: me, now: now, seen: seen, linked: []).first(where: { $0.computer == computer })
        else { return [] }
        let asked = Set(ids)
        var pick = Set(row.readyIds.filter { asked.contains($0) })
        let clients: [JSONValue] = { if case .array(let c)? = book["clients"] { return c }; return [] }()
        var given: [Given] = []
        var i = log.count - 1
        while i >= 0, !pick.isEmpty {
            defer { i -= 1 }
            guard case .object(let o) = log[i], let k = InvoiceNumberOwed.idKey(o), pick.contains(k) else { continue }
            let out = try await number(log[i], settings, year, log, clients)
            guard let n = out.number, case .object(let next) = out.order, case .object(let s) = out.settings else { continue }
            log[i] = .object(next)
            settings = s
            pick.remove(k)
            given.append(Given(id: k, number: n))
        }
        if !given.isEmpty {
            book["printLog"] = .array(log)
            book["settings"] = .object(settings)
        }
        return given
    }
}
