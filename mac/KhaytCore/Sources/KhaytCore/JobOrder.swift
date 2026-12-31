import Foundation

/// The one order open jobs are worked in, for every app (decided Dec 24 2026).
///
/// THE RULE (`test/fixtures/job-order-vectors.json`, shared with the desktop):
/// - GROUPS: late (due before today), today, next (due later), no date. An urgent job with no
///   date counts as due today, and its row says "Urgent" where the day would be.
/// - INSIDE a group: urgent, high, normal; then the due day; then the older job by its day, one
///   without a day last; then the id, by code unit and never by locale, so that Swift and
///   JavaScript give the same answer.
/// - The jobs: every one but a quote, a split job (its pieces are jobs of their own), a finished,
///   cancelled or voided one. No status reads as pending. A job whose status nobody knows stays
///   in its group, so that it is seen, and is never next.
/// - NEXT on a printer: the first in that order that waits (pending or queued) and is given to
///   that printer. Never one on hold or in QC. A job with only a printer's name (an old book)
///   counts for the printer of that name, unless two share it: then for neither.
///
/// A day is the shop's own: "2026-12-28" as written, a full timestamp as the day it falls on in
/// the shop's zone. After the "T": HH:MM, seconds and their fraction or not, then "Z", an offset
/// like +03:00, or nothing, which is the shop's own clock. Anything else, and a day that does not
/// exist ("2026-02-31"), is no date. So are hour 24 and second 60.
public enum JobOrder {

    public enum Group: String, Sendable, Equatable, CaseIterable { case late, today, next, noDate }

    public enum Level: Int, Sendable, Equatable, Comparable {
        case urgent, high, normal
        public static func < (a: Level, b: Level) -> Bool { a.rawValue < b.rawValue }

        /// `lib/order-edit.js priorityOf`: the word when it is one of the three, else the older
        /// flag, which means high.
        public init(word: String?, flag: Bool) {
            switch word {
            case "urgent": self = .urgent
            case "high": self = .high
            case "normal": self = .normal
            default: self = flag ? .high : .normal
            }
        }
    }

    public struct Job: Sendable, Equatable {
        public let id: String
        /// nil reads as pending.
        public let status: String?
        public let level: Level
        public let due: String?
        /// The day the job was made.
        public let made: String?
        public let machineId: String?
        public let machineName: String?
        public let voided: Bool

        public init(id: String, status: String?, level: Level, due: String?, made: String?,
                    machineId: String?, machineName: String?, voided: Bool = false) {
            self.id = id; self.status = status; self.level = level; self.due = due; self.made = made
            self.machineId = machineId; self.machineName = machineName; self.voided = voided
        }

        /// Waiting to be printed: pending or queued (no status reads as pending). Not on hold, not in QC.
        public var waits: Bool { !voided && JobOrder.waiting.contains(status ?? "pending") }

        /// A record of the book's `printLog`. nil when it has no id.
        public init?(record: JSONValue) {
            guard case .object(let o) = record else { return nil }
            func text(_ key: String) -> String? { if case .string(let s)? = o[key] { return s }; return nil }
            // An id written as a number is the same id in words, as `String(o.id)` has it in lib.
            func key(_ name: String) -> String? {
                if case .number? = o[name] { return JSSemantics.text(o[name]) }
                return text(name)
            }
            guard let id = key("id"), !id.isEmpty else { return nil }
            // A status that is there but is no word (a number, say) is an unknown one, not "none".
            let status: String?
            switch o["status"] {
            case nil, .null?, .string("")?: status = nil
            case .string(let s)?: status = s
            default: status = ""
            }
            self.init(id: id, status: status,
                      level: Level(word: text("priorityLevel"), flag: JSSemantics.truthy(o["priority"])),
                      due: text("dueDate"), made: text("date"),
                      machineId: key("machineId"), machineName: text("machine"),
                      voided: JSSemantics.truthy(o["voidedAt"]))
        }
    }

    public struct Machine: Sendable, Equatable {
        public let id: String
        public let name: String?
        public init(id: String, name: String?) { self.id = id; self.name = name }
    }

    public struct Row: Sendable, Equatable {
        public let job: Job
        public let group: Group
        /// An urgent job without a date: its row says so in the place of the day.
        public let saysUrgent: Bool
    }

    static let closed: Set<String> = ["quote", "split", "completed", "shipped", "delivered", "cancelled", "canceled"]
    static let waiting: Set<String> = ["queued", "pending"]

    /// The open jobs among `jobs`, in the one order: late first, then today, next and no date.
    ///
    /// `openOnly: false` puts EVERY job given in the same order, for a board whose columns also hold
    /// quotes and finished jobs. The group then says only where the due day lies: a finished job
    /// whose day has gone by sorts with the late ones, and is not late.
    public static func arranged(_ jobs: [Job], now: Date, zone: TimeZone, openOnly: Bool = true) -> [Row] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let today = number(of: now, calendar)
        // Each job's days and id are read once, not once per comparison.
        struct Key { let row: Row; let due: Int; let made: Int; let id: [UInt16]; let at: Int }
        let keys = jobs.enumerated().compactMap { at, job -> Key? in
            if openOnly { guard !job.voided, !closed.contains(job.status ?? "pending") else { return nil } }
            let written = day(job.due, calendar)
            let saysUrgent = written == nil && job.level == .urgent
            let due = written ?? (saysUrgent ? today : nil)
            let group: Group = due.map { $0 < today ? .late : $0 == today ? .today : .next } ?? .noDate
            return Key(row: Row(job: job, group: group, saysUrgent: saysUrgent), due: due ?? .max,
                       made: day(job.made, calendar) ?? .max, id: Array(job.id.utf16), at: at)
        }
        let place = Dictionary(uniqueKeysWithValues: Group.allCases.enumerated().map { ($1, $0) })
        return keys.sorted { a, b in
            if a.row.group != b.row.group { return place[a.row.group]! < place[b.row.group]! }
            if a.row.job.level != b.row.job.level { return a.row.job.level < b.row.job.level }
            if a.due != b.due { return a.due < b.due }
            if a.made != b.made { return a.made < b.made }
            if a.id != b.id { return a.id.lexicographicallyPrecedes(b.id) }
            return a.at < b.at   // one id twice, in a damaged book: as they came
        }.map(\.row)
    }

    /// The job to print next on `machine`, from `arranged`'s rows; nil when none waits for it.
    /// `machines` are ALL the shop's, retired ones too, to know a name that two of them share: with
    /// fewer, a job that belongs to neither would be given to this one.
    public static func next(on machine: Machine, among machines: [Machine], in rows: [Row]) -> Job? {
        let nameIsItsOwn = machine.name.map { name in
            !name.isEmpty && !machines.contains { $0.id != machine.id && $0.name == name }
        } ?? false
        return rows.first { row in
            guard row.job.waits else { return false }
            if let id = row.job.machineId, !id.isEmpty { return id == machine.id }
            return nameIsItsOwn && row.job.machineName == machine.name
        }?.job
    }

    // MARK: - Days, as whole numbers (20261228)

    static func number(of date: Date, _ calendar: Calendar) -> Int {
        let p = calendar.dateComponents([.year, .month, .day], from: date)
        return (p.year ?? 0) * 10_000 + (p.month ?? 0) * 100 + (p.day ?? 0)
    }

    static func day(_ text: String?, _ calendar: Calendar) -> Int? {
        guard let text else { return nil }
        let bytes = Array(text.utf8)
        guard bytes.count >= 10, bytes[4] == 0x2D, bytes[7] == 0x2D else { return nil }
        func figure(_ range: Range<Int>) -> Int? {
            var n = 0
            for i in range {
                guard bytes[i] >= 0x30, bytes[i] <= 0x39 else { return nil }
                n = n * 10 + Int(bytes[i] - 0x30)
            }
            return n
        }
        guard let year = figure(0..<4), let month = figure(5..<7), let dayOfMonth = figure(8..<10),
              year > 0, (1...12).contains(month), dayOfMonth >= 1, dayOfMonth <= length(month, year) else { return nil }
        let written = year * 10_000 + month * 100 + dayOfMonth
        if bytes.count == 10 { return written }
        guard bytes[10] == 0x54, bytes.count >= 16, bytes[13] == 0x3A,
              let hour = figure(11..<13), hour < 24, let minute = figure(14..<16), minute < 60 else { return nil }
        var i = 16, second = 0
        if i < bytes.count, bytes[i] == 0x3A {
            guard bytes.count >= 19, let s = figure(17..<19), s < 60 else { return nil }
            second = s
            i = 19
            if i < bytes.count, bytes[i] == 0x2E {
                let from = i + 1
                i = from
                while i < bytes.count, bytes[i] >= 0x30, bytes[i] <= 0x39 { i += 1 }
                guard i > from else { return nil }
            }
        }
        if i == bytes.count { return written }   // the shop's own clock: the day as written
        var offset = 0
        if bytes[i] == 0x5A {
            guard bytes.count == i + 1 else { return nil }
        } else {
            guard bytes[i] == 0x2B || bytes[i] == 0x2D, bytes.count == i + 6, bytes[i + 3] == 0x3A,
                  let h = figure(i + 1..<i + 3), h < 24, let m = figure(i + 4..<i + 6), m < 60 else { return nil }
            offset = (h * 60 + m) * (bytes[i] == 0x2D ? -60 : 60)
        }
        var gmt = Calendar(identifier: .gregorian)
        gmt.timeZone = .gmt
        guard let at = gmt.date(from: DateComponents(year: year, month: month, day: dayOfMonth, hour: hour,
                                                     minute: minute, second: second)) else { return nil }
        return number(of: at.addingTimeInterval(-Double(offset)), calendar)
    }

    private static func length(_ month: Int, _ year: Int) -> Int {
        switch month {
        case 2: return (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 ? 29 : 28
        case 4, 6, 9, 11: return 30
        default: return 31
        }
    }
}
