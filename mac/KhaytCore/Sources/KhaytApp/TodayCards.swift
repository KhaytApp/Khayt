import SwiftUI
import KhaytCore

// The two weighted cards at the top of Today (UI review C3, Figma 410:223,
// approved Dec 14): Money, then Machines. They replace the four equal figures
// (Owed, the month's net, On the machines, Filament on the shelf). The month's
// net came off Today by Turki's decision, and low filament is already a row
// in Needs you.

/// What the shop is owed, how much of it is past its payment date, and the
/// two ways to act on that: Chase (the jobs) and Who owes (the customers).
struct TodayMoneyCard: View {
    let shop: Shop

    /// Jobs past their PAYMENT date in this site (`PastPaymentDate`), the
    /// same set Chase opens. Not the reminder queue, which counted differently
    /// from the toolbar's late pill (Dec 14 capture).
    static func pastPayment(_ shop: Shop) -> Int {
        shop.orders.count { shop.pastPaymentDateIds.contains($0.id) && shop.inSite($0) }
    }

    var body: some View {
        let words = shop.words
        let overdue = Self.pastPayment(shop)
        VStack(alignment: .leading, spacing: 10) {
            CapsLabel(words.callIt("mac.owed_to_you"))
            Text(verbatim: shop.owedTotal.map { Money.text($0, shop.currency) } ?? "—")
                .font(TypeScale.hero(weight: .semibold)).monospacedDigit()
                .lineLimit(1).minimumScaleFactor(0.6)
            HStack(spacing: 10) {
                if overdue > 0 {
                    Text(words.callIt("mac.today_past_payment", ["n": .number(Double(overdue))]))
                        .font(TypeScale.body(weight: .medium)).foregroundStyle(Khayt.late)
                        .lineLimit(1)
                    Button(words.callIt("mac.chase")) { shop.chasePastPayment() }
                        .controlSize(.small)
                        .help(words.callIt("mac.chase_help"))
                }
                Spacer(minLength: 0)
                Button { shop.shelf = .customers } label: {
                    Text(words.callIt("mac.who_owes") + " \u{203A}")
                }
                .buttonStyle(.link)
                .font(TypeScale.body())
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .todayCard(padding: 18)
    }
}

/// Every machine that is printing, one line each, then a line for the rest.
struct TodayMachinesCard: View {
    let shop: Shop
    /// Whether a row has room for "· Ends 2:04 PM" after the time left.
    var showsEnds = true

    /// The printing job of each machine, built once for the draw.
    private static func printingJobs(_ shop: Shop) -> [String: Order] {
        var jobs: [String: Order] = [:]
        for order in shop.orders where order.status == "printing" {
            if let id = order.machineId, jobs[id] == nil { jobs[id] = order }
        }
        return jobs
    }

    /// "3 idle · 1 not answering · 1 under service": the machines not printing,
    /// in the one rule's words (`Shop.quiet`). Nil when every machine prints.
    static func restLine(_ shop: Shop, printing: Set<String>) -> String? {
        let words = shop.words
        var idle = 0, silent = 0, service = 0
        for machine in shop.siteMachinesInUse where !printing.contains(machine.id) {
            switch shop.quiet(machine) {
            case .idle: idle += 1
            case .notAnswering: silent += 1
            case .underService: service += 1
            default: break
            }
        }
        var parts: [String] = []
        if idle > 0 { parts.append(words.callIt("mac.fleet_idle", ["n": .number(Double(idle))])) }
        if silent > 0 { parts.append(words.callIt("mac.fleet_offline", ["n": .number(Double(silent))])) }
        if service > 0 { parts.append(words.callIt("mac.fleet_service", ["n": .number(Double(service))])) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    var body: some View {
        let words = shop.words
        let machines = shop.siteMachinesInUse
        let jobs = Self.printingJobs(shop)
        let printing = machines.compactMap { machine -> (Machine, KhaytEngine.PrinterStatus)? in
            guard let status = shop.printers.readings[machine.id]?.status,
                  PrinterWatch.isPrinting(status.state) else { return nil }
            return (machine, status)
        }
        VStack(alignment: .leading, spacing: 10) {
            CapsLabel(words.callIt("mac.machines"))
            if printing.isEmpty {
                Text(words.callIt("mac.today_nothing_printing"))
                    .font(TypeScale.body()).foregroundStyle(.secondary)
            }
            // A grid, so the bars, the shares and the times line up down the
            // card whatever each job is called.
            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 10) {
                ForEach(printing, id: \.0.id) { machine, status in
                    GridRow {
                        Circle().fill(Khayt.thread).frame(width: 8, height: 8)
                        Text(machine.name).font(TypeScale.body(weight: .medium)).lineLimit(1)
                            .frame(maxWidth: 130, alignment: .leading)
                        Text(verbatim: Self.what(status, job: jobs[machine.id], words: words))
                            .font(TypeScale.body()).foregroundStyle(.secondary)
                            .lineLimit(1).truncationMode(.tail)
                            .frame(minWidth: 40, maxWidth: .infinity, alignment: .leading)
                        ThreadBar(progress: Double(status.progress) / 100).frame(width: 100)
                        Text(verbatim: words.numeral(status.progress) + "%")
                            .font(TypeScale.body(weight: .semibold)).monospacedDigit()
                            .fixedSize()
                            .gridColumnAlignment(.trailing)
                        Text(verbatim: Self.when(status, words: words, ends: showsEnds))
                            .font(TypeScale.caption()).monospacedDigit()
                            .foregroundStyle(.secondary).lineLimit(1).fixedSize()
                    }
                }
            }
            if let rest = Self.restLine(shop, printing: Set(printing.map(\.0.id))) {
                HStack(spacing: 8) {
                    Circle().fill(Khayt.hairline).frame(width: 8, height: 8)
                    Text(verbatim: rest).font(TypeScale.caption()).foregroundStyle(.secondary)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .todayCard(padding: 18)
        .contentShape(Rectangle())
        .onTapGesture { shop.shelf = .machines }
    }

    /// The job, or the file name when the book has no job for it.
    private static func what(_ status: KhaytEngine.PrinterStatus, job: Order?, words: Words) -> String {
        if let job { return job.project.isEmpty ? job.reference : job.project }
        return status.filename.isEmpty ? words.callIt("mac.live") : status.filename
    }

    /// "1h 20m · Ends 2:04 PM", whichever of the two the reading allows; the end
    /// time only when there is room, or when it is all the reading has.
    private static func when(_ status: KhaytEngine.PrinterStatus, words: Words, ends: Bool) -> String {
        var parts: [String] = []
        if let left = status.timeRemaining, left > 0 { parts.append(PrinterWatch.spell(left, words)) }
        if ends || parts.isEmpty, let at = EndsAtText.reading(status, words: words) { parts.append(at) }
        return parts.joined(separator: " · ")
    }
}

extension Shop {
    /// Today's Chase: Jobs, as a list, narrowed to the jobs past their payment
    /// date. Display only: nothing is sent and nothing is written.
    ///
    /// Every other narrowing is cleared — a search left in the box, a kit, Paid
    /// after void — so the list is never shorter than the number on the button.
    /// Archived jobs that still owe are in both: the count and the list read
    /// the same `orders`, as the desktop's do.
    func chasePastPayment() {
        search = ""
        kitFilter = nil
        paidAfterVoidOnly = false
        pastPaymentOnly = true
        if jobsLayout == .board { jobsLayout = .page }
        shelf = .jobs(nil)
    }
}
