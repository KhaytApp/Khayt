import Foundation

/// Today as one list, in the order the day needs it (Figma 631:161, approved Dec 24): jobs late or
/// on hold, jobs due today, then what waits at the printers. Pure, from what Today has loaded.
struct TodayWork {
    struct Job: Identifiable, Equatable {
        enum Why: Equatable { case late, onHold, dueToday }
        let order: QueueOrder
        let why: Why
        /// "2 days late · S-1045 · Tabletop Guild"
        let detail: String
        var id: String { order.id }
        static func == (a: Job, b: Job) -> Bool { a.order.id == b.order.id && a.why == b.why && a.detail == b.detail }
    }

    /// A machine that waits for someone: its most urgent reason, or its worst problem.
    struct AtPrinter: Identifiable, Equatable {
        let id: String
        let title: String
        let detail: String
        /// The button that ends the wait ("Taken off", "Bed is clear"), where a tap can end it.
        let clear: String?
    }

    let lateOrHeld: [Job]
    let dueToday: [Job]
    let atPrinters: [AtPrinter]
    /// Late jobs alone, as the greeting counts them.
    var late: Int { lateOrHeld.filter { $0.why == .late }.count }

    var isEmpty: Bool { lateOrHeld.isEmpty && dueToday.isEmpty && atPrinters.isEmpty }

    init(jobs: OpenJobs = OpenJobs(asSent: []), machines: [MachineInfo] = [],
         reading: (String) -> MachineLiveStatus? = { _ in nil }, estimate: Bool = false, now: Date = Date()) {
        var late: [Job] = [], held: [Job] = [], today: [Job] = []
        for order in jobs.jobs {
            let place = jobs.places?[order.id]
            let isLate = place.map { $0.group == .late } ?? order.isOverdue
            let isHeld = order.status == OrderStatus.on_hold.rawValue
            func who(_ first: [String?]) -> String {
                (first.compactMap { $0 } + [JobRow.subtitle(order, quantity: nil, hidesClients: false)]).joinedLine()
            }
            let hold = isHeld ? JobStagePill.word(order.status) : nil
            if isLate {
                late.append(Job(order: order, why: .late, detail: who([JobDay.say(due: order.dueDate, place: place, today: now), hold])))
            } else if isHeld {
                held.append(Job(order: order, why: .onHold, detail: who([hold])))
            } else if place.map({ $0.group == .today }) ?? Self.isToday(order.dueDate, now) {
                let live = order.machineId.flatMap(reading)
                let detail: String
                if order.status == OrderStatus.printing.rawValue, let live, live.isPrinting,
                   let ends = EndsAtWords.line(live, estimate: estimate) {
                    detail = [order.machine ?? live.displayName, ends].joinedLine()
                } else {
                    detail = who([JobStagePill.word(order.status)])
                }
                today.append(Job(order: order, why: .dueToday, detail: detail))
            }
        }
        lateOrHeld = late + held
        dueToday = today
        atPrinters = machines.filter { !$0.isRetired }.compactMap { m in
            reading(m.id).flatMap { Self.waiting($0, name: m.name ?? m.id, job: PrinterPage.current(jobs.jobs, on: m.id)) }
        }
    }

    private static func isToday(_ due: String?, _ now: Date) -> Bool {
        guard let due, let day = DueDateParser.parse(due) else { return false }
        return Calendar.gregorianHere.isDate(day, inSameDayAs: now)
    }

    static func waiting(_ live: MachineLiveStatus, name: String, job: QueueOrder?) -> AtPrinter? {
        let name = NeedsYou.ownOrder(name)
        if let w = live.waiting.first {
            let title: String, detail: String
            switch w.reason {
            case "print-to-take-off":
                title = L10n.format("today.printer.finished", name)
                detail = job.map { [$0.reference, $0.displayTitle].joinedLine() }
                    ?? live.filename ?? PrinterNeedsPanel.since(w) ?? ""
            case "bed-to-clear":
                title = L10n.format("today.printer.bed", name)
                detail = L10n.tr("today.printer.bed.sub")
            default:
                title = L10n.format("today.printer.other", name, PrinterNeedsPanel.reasonWords(w))
                detail = PrinterNeedsPanel.since(w) ?? ""
            }
            return AtPrinter(id: live.id, title: title, detail: detail, clear: PrinterNeedsPanel.clearWords(w.reason))
        }
        // Worst first; a common or lesser one stays on the printer's page.
        if let p = live.problems.first, ["fatal", "serious"].contains(p.severity) {
            return AtPrinter(id: live.id, title: L10n.format("today.printer.other", name, PrinterNeedsPanel.title(p)),
                             detail: p.action.flatMap(PrinterNeedsPanel.actionWords) ?? "", clear: nil)
        }
        return nil
    }

    /// "1 job is late, 2 jobs are due today and 2 printers wait for you."; nil when there are none.
    var sentence: String? {
        var parts: [String] = []
        if late > 0 { parts.append(L10n.count("needs.late", late)) }
        if !dueToday.isEmpty { parts.append(L10n.count("today.due", dueToday.count)) }
        if !atPrinters.isEmpty { parts.append(L10n.count("today.printers", atPrinters.count)) }
        guard !parts.isEmpty else { return nil }
        return L10n.format("today.sentence", parts.formatted(.list(type: .and).locale(L10n.locale)))
    }

    /// "5 unpaid, all past the payment date", "5 unpaid · 2 payments overdue", "5 unpaid".
    static func owedLine(unpaid: Int, past: Int) -> String {
        let all = L10n.format("pulse.unpaid", unpaid)
        if past <= 0 { return all }
        return past >= unpaid && unpaid > 1 ? L10n.format("today.owed.all_past", all) : [all, L10n.count("today.past_payment", past)].joinedLine()
    }

    /// "eSun ABS 120 g left · and 2 more": the emptiest first.
    static func lowLine(_ low: [InventorySpool]) -> String {
        guard let first = low.min(by: { ($0.remainingGrams ?? 0, $0.id) < ($1.remainingGrams ?? 0, $1.id) }) else { return "" }
        let grams = L10n.grams(Int((first.remainingGrams ?? 0).rounded()))
        return [L10n.format("needs.low.left", NeedsYou.ownOrder(first.displayLabel), grams),
                low.count > 1 ? L10n.count("today.low.more", low.count - 1) : nil].compactMap { $0 }.joinedLine()
    }
}
