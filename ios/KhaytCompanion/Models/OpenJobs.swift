import Foundation
import KhaytCore

/// The shop's open jobs in the one order every app works them in (KhaytCore's `JobOrder`), and
/// where each stands in it.
struct OpenJobs: Sendable {
    /// In that order, when `places` is there; else in the order they came.
    let jobs: [QueueOrder]
    /// Each job's place, by id. Nil when the list came from a computer over Wi-Fi: it does not yet
    /// say how urgent a job is or when it was made, so nothing is put in an order it can't know.
    let places: [String: Place]?
    /// The next job for each machine, by the machine's id (`JobOrder.next`): the first that waits and
    /// is given to it. A machine not in here has none. Only as true as `places`: nil with it.
    let next: [String: String]?

    struct Place: Equatable, Sendable {
        let group: JobOrder.Group
        /// An urgent job without a date: the row says "Urgent" where the day would be.
        let saysUrgent: Bool
        /// The day it was made, as the book writes it.
        let made: String?
    }

    /// From the book's own records: held jobs too, which `/api/queue` leaves out. `machines` are all
    /// the shop's, retired ones too, so a name that two of them share is known.
    init(printLog: [JSONValue], machines: [MachineInfo], now: Date, zone: TimeZone) {
        var records: [String: [String: JSONValue]] = [:]
        let jobs = printLog.compactMap { row -> JobOrder.Job? in
            guard let job = JobOrder.Job(record: row), records[job.id] == nil, case .object(let o) = row else { return nil }
            records[job.id] = o
            return job
        }
        func text(_ o: [String: JSONValue], _ key: String) -> String? {
            if case .string(let s)? = o[key] { return s }
            return nil
        }
        let rows = JobOrder.arranged(jobs, now: now, zone: zone)
        self.jobs = rows.map { row in
            let o = records[row.job.id] ?? [:]
            return QueueOrder(id: row.job.id, project: text(o, "project"), client: text(o, "client"),
                              status: row.job.status ?? OrderStatus.pending.rawValue,
                              machine: row.job.machineName, machineId: row.job.machineId, dueDate: row.job.due,
                              priority: row.job.level.word, jobNumber: text(o, "jobNumber"))
                .namingMachine(from: machines)
        }
        places = Dictionary(uniqueKeysWithValues: rows.map {
            ($0.job.id, Place(group: $0.group, saysUrgent: $0.saysUrgent, made: $0.job.made))
        })
        let all = machines.map { JobOrder.Machine(id: $0.id, name: $0.name) }
        next = Dictionary(all.compactMap { m in JobOrder.next(on: m, among: all, in: rows).map { (m.id, $0.id) } },
                          uniquingKeysWith: { a, _ in a })
    }

    /// As a computer sent them, untouched.
    init(asSent jobs: [QueueOrder]) {
        self.jobs = jobs
        places = nil
        next = nil
    }
}

extension JobOrder.Level {
    var word: String {
        switch self {
        case .urgent: return "urgent"
        case .high: return "high"
        case .normal: return "normal"
        }
    }
}

extension QueueOrder {
    /// How urgent the job is: the word, or the older yes/no, which means high.
    var level: JobOrder.Level { JobOrder.Level(word: priority, flag: isRush) }
}

/// How the Jobs list is put together (the sort menu, Figma 630:158).
enum JobSort: String, CaseIterable, Sendable {
    case due, machine, customer, newest

    var title: String { L10n.tr("orders.sort.\(rawValue)") }
}

/// One card of the Jobs list: its heading, and the jobs in it.
struct JobSection: Identifiable, Equatable {
    let id: String
    /// Nil draws no heading.
    let title: String?
    let isLate: Bool
    let ids: [String]

    /// `jobs`, already in the one order, as the list draws them. Inside a machine's or a customer's
    /// card the one order holds; machines and customers go by name, the jobs without one last.
    static func make(_ jobs: [QueueOrder], places: [String: OpenJobs.Place]?, sort: JobSort) -> [JobSection] {
        guard !jobs.isEmpty else { return [] }
        guard let places else { return [JobSection(id: "all", title: nil, isLate: false, ids: jobs.map(\.id))] }
        switch sort {
        case .due:
            return JobOrder.Group.allCases.compactMap { group in
                let ids = jobs.filter { places[$0.id]?.group == group }.map(\.id)
                guard !ids.isEmpty else { return nil }
                return JobSection(id: group.rawValue, title: L10n.tr("orders.group.\(group.key)"),
                                  isLate: group == .late, ids: ids)
            }
        case .newest:
            let newest = jobs.sorted { a, b in
                let da = places[a.id]?.made ?? "", db = places[b.id]?.made ?? ""
                return da != db ? da > db : a.id > b.id
            }
            return [JobSection(id: "newest", title: nil, isLate: false, ids: newest.map(\.id))]
        case .machine:
            return named(jobs, none: "orders.no_machine") { $0.machine }
        case .customer:
            return named(jobs, none: "orders.no_customer") { $0.client }
        }
    }

    private static func named(_ jobs: [QueueOrder], none: String, by name: (QueueOrder) -> String?) -> [JobSection] {
        let groups = Dictionary(grouping: jobs) { (name($0) ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
        let names = groups.keys.filter { !$0.isEmpty }
            .sorted { a, b in
                let order = a.compare(b, options: [.caseInsensitive, .numeric], locale: L10n.locale)
                return order == .orderedSame ? a < b : order == .orderedAscending
            }
        return (names + (groups[""] == nil ? [] : [""])).map { n in
            JobSection(id: "name:" + n, title: n.isEmpty ? L10n.tr(none) : n, isLate: false,
                       ids: (groups[n] ?? []).map(\.id))
        }
    }
}

extension JobOrder.Group {
    /// The heading's key.
    var key: String {
        switch self {
        case .late: return "late"
        case .today: return "today"
        case .next: return "next"
        case .noDate: return "no_date"
        }
    }
}

/// What a row says about its day: "2 days late", "Today", "Sun, Dec 27", or nothing.
enum JobDay {
    static func say(due: String?, place: OpenJobs.Place?, today: Date = Date()) -> String? {
        // "Urgent" stands there instead, or there is no date at all.
        if let place, place.saysUrgent || place.group == .noDate { return nil }
        guard let due, let day = DueDateParser.parse(due) else { return nil }
        if place?.group ?? .late == .late, let late = JobDue.daysLate(due: due, today: today) {
            return late == 1 ? L10n.tr("job.day_late") : L10n.count("job.days_late", late)
        }
        let calendar = Calendar.gregorianHere
        if calendar.isDate(day, inSameDayAs: today) { return L10n.tr("orders.due.today") }
        let style = Date.FormatStyle(date: .omitted, time: .omitted, locale: L10n.locale, calendar: calendar)
            .weekday(.abbreviated).day().month(.abbreviated)
        return calendar.isDate(day, equalTo: today, toGranularity: .year)
            ? day.formatted(style) : day.formatted(style.year())
    }
}
