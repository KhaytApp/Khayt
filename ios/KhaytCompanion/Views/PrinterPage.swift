import SwiftUI
import KhaytCore

/// One machine's page (Figma 631:359, approved Dec 24): the current print with its controls and
/// camera, the next job given to it, what is loaded, and the care it needs now.
///
/// "Send to printer" opens the sheet and starts nothing by itself; Pause, Stop and "Bed is clear"
/// ask and check as they do on the Machines list, because they are the same controls.
struct PrinterPage: View {
    let machine: MachineInfo
    var changed: () async -> Void = {}

    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var printers: LivePrinters
    @EnvironmentObject private var settings: ConnectionSettings
    @EnvironmentObject private var health: ConnectionHealth
    @Environment(\.hidesClients) private var hidesClients

    @State private var jobs = OpenJobs(asSent: [])
    @State private var facts: [String: OrderFacts] = [:]
    @State private var care: CareBook?
    @State private var success: MachineSuccess?
    @State private var camera: KhaytAPIClient.CameraAnswer = .none
    @State private var loaded: [LoadedFilament] = []
    /// The printer's own heads are on the page: the shop's note of what is loaded steps aside.
    @State private var readsHeads = false
    @State private var sending: QueueOrder?

    private var live: MachineLiveStatus { MachinesView.live(machine, printers.reading(for: machine.id)) }
    private var gated: Bool { api.shopMode.isProfessionalOnly("machineUpkeep") }

    /// The job on the machine, only where there is exactly one: two would be a guess.
    static func current(_ jobs: [QueueOrder], on machineId: String) -> QueueOrder? {
        let printing = jobs.filter { $0.status == OrderStatus.printing.rawValue && $0.machineId == machineId }
        return printing.count == 1 ? printing[0] : nil
    }

    /// "Due Wed, Dec 30 · PETG", "2 days late · PETG", "Due today": what the next job's row says.
    static func nextLine(_ job: QueueOrder, place: OpenJobs.Place?, material: String?, today: Date = Date()) -> String {
        let day = JobDay.say(due: job.dueDate, place: place, today: today).map { day in
            switch place?.group {
            case .late?: return day
            case .today?: return L10n.tr("orders.group.today")
            default: return L10n.format("printer.next.due", day)
            }
        }
        return [day, material].compactMap { $0 }.joinedLine()
    }

    /// Under "All care tasks": how many need nothing now. A task whose hours this phone cannot count
    /// is not "fine", so that is said instead.
    static func careLine(_ tasks: [CareBook.Task]) -> String? {
        if tasks.contains(where: \.hoursUnknown) { return L10n.tr("care.hours_unknown") }
        let fine = tasks.filter { $0.status.status == "ok" }.count
        return fine == 0 ? nil : L10n.count("printer.care.fine", fine)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                LiveStamp()
                now
                if !live.problems.isEmpty || !live.waiting.isEmpty {
                    PrinterNeedsPanel(live: live, clearBed: bedClearer)
                }
                if let next = jobs.next { nextJob(jobs.jobs.first { $0.id == next[machine.id] }) }
                filament
                if let care { careCard(care) }
                if let success { rate(success) }
            }
            .padding(.horizontal, 16)
            .padding(.top, 14)
            .padding(.bottom, 18)
        }
        .scrollIndicators(.hidden)
        .refreshable {
            await load()
            await printers.refresh()
        }
        .khaytScreen(title: live.displayName)
        .task { await load() }
        .onAppear { printers.watch() }
        .onDisappear { printers.unwatch() }
        .sheet(item: $sending, onDismiss: { Task { await load() } }) { job in
            SendToPrinterSheet(jobId: job.id, jobTitle: [job.reference, job.project].compactMap { $0 }.joinedLine(),
                               jobMachineId: machine.id, printers: PrinterSend.printers([machine]),
                               road: api.printerSendRoad(macInReach: health.macInReach),
                               clearBed: api.sendBedClearer(macInReach: health.macInReach))
        }
    }

    private func load() async {
        if let open = try? await api.fetchOpenJobs() { jobs = open }
        facts = await api.fetchOrderFacts()
        care = await api.printerCare()
        success = await api.machineSuccess(machineId: machine.id)
        camera = await api.camera(machineId: machine.id)
        loaded = await api.loadedFilament(machineId: machine.id)
    }

    // MARK: The print

    private var now: some View {
        let card = MachineCard(live: live, fallbackStatus: machine.status, offline: machine.isUnderService,
                               estimate: !printers.isLive)
        let job = Self.current(jobs.jobs, on: machine.id)
        let running = card.mode == .printing || card.mode == .paused
        return VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 5) {
                    Circle().fill(card.tone).frame(width: 7, height: 7)
                    Text(running && live.progress != nil ? card.statusLabel + " " + percent(live.progress ?? 0) : card.statusLabel)
                        .font(.khayt(12, .semibold, relativeTo: .caption))
                        .foregroundStyle(KhaytDesign.ink)
                }
                .padding(.horizontal, 9).padding(.vertical, 4)
                .background(card.tone.opacity(0.16), in: Capsule())
                .accessibilityElement(children: .combine)

                if let job {
                    NavigationLink {
                        OrderDetailPage(order: job, facts: facts[job.id]) { await load() }
                    } label: {
                        CardLines(title: job.displayTitle, line: JobRow.subtitle(job, quantity: facts[job.id]?.quantity,
                                                                               hidesClients: hidesClients), large: true)
                    }
                    .buttonStyle(.plain)
                } else if let sub = card.sub {
                    Text(sub)
                        .font(.khayt(16, .semibold, relativeTo: .body))
                        .foregroundStyle(card.mode == .error ? KhaytDesign.late : KhaytDesign.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let message = card.message { CardLines(title: message.title, line: message.body) }
                if running, let progress = live.progress {
                    LevelBar(fraction: Double(min(100, max(0, progress))) / 100,
                             color: card.mode == .paused ? KhaytDesign.pending : KhaytDesign.thread, height: 6)
                        .animation(.easeOut(duration: 0.45), value: progress)
                        .accessibilityHidden(true)   // the pill says the same figure
                }
                readings(running: running, paused: card.mode == .paused)
                if live.hasPrinterApi, live.isPrinting || live.isPaused, !settings.isSampleShop,
                   settings.can("machines:control") {
                    PrinterControls(machine: live)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            if settings.can("machines:control") { cameraRow }
        }
        .card()
    }

    /// "1 h 34 min left · Ends 11:15", and the two temperatures across from it.
    @ViewBuilder private func readings(running: Bool, paused: Bool) -> some View {
        let time = running && !paused
            ? [live.etaLocalized.map { L10n.format("machines.time_left", $0) }, EndsAtWords.line(live, estimate: !printers.isLive)]
                .compactMap { $0 }.joinedLine() : ""
        let temps = [(L10n.tr("machines.nozzle"), live.tempNozzle), (L10n.tr("machines.bed"), live.tempBed)]
            .compactMap { name, t in t.map { name + " " + $0.formatted(.number.locale(L10n.locale)) + "°" } }.joinedLine()
        if !time.isEmpty || !temps.isEmpty {
            // One under the other when they do not fit side by side.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) {
                    Text(time).foregroundStyle(KhaytDesign.ink).fixedSize()
                    Spacer(minLength: 0)
                    Text(temps).foregroundStyle(KhaytDesign.note).fixedSize()
                }
                VStack(alignment: .leading, spacing: 4) {
                    if !time.isEmpty { Text(time).foregroundStyle(KhaytDesign.ink) }
                    if !temps.isEmpty { Text(temps).foregroundStyle(KhaytDesign.note) }
                }
            }
            .font(.khayt(13, .medium, relativeTo: .footnote).monospacedDigit())
        }
    }

    @ViewBuilder private var cameraRow: some View {
        switch camera {
        case .available(let source):
            hairline
            NavigationLink {
                MachineCameraPage(name: live.displayName, source: source, machineId: machine.id)
            } label: { CardRow(title: L10n.tr("camera.open")) }
            .buttonStyle(.plain)
        case .refused(let why):
            hairline
            CardLines(title: L10n.tr("camera.open"), line: why)
                .padding(.horizontal, 14).padding(.vertical, 11)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .none:
            EmptyView()
        }
    }

    /// As on the Machines list: only for a role that may control machines, with the Mac in reach.
    private var bedClearer: (() async -> PrinterReply)? {
        guard PrinterNeedsPanel.mayClear(canControl: settings.can("machines:control"), macInReach: health.macInReach,
                                         sampleShop: settings.isSampleShop) else { return nil }
        return {
            let reply = await api.clearBed(machineId: machine.id)
            if reply.ok { await printers.refresh() }
            return reply
        }
    }

    // MARK: The next job

    @ViewBuilder private func nextJob(_ job: QueueOrder?) -> some View {
        CardHeading(title: L10n.tr("printer.next.title")).padding(.top, 6)
        Group {
            if let job {
                SideOrStacked(alignment: .center) {
                    NavigationLink {
                        OrderDetailPage(order: job, facts: facts[job.id]) { await load() }
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            CardLines(title: job.displayTitle,
                                      line: Self.nextLine(job, place: jobs.places?[job.id], material: facts[job.id]?.material),
                                      isLate: jobs.places?[job.id]?.group == .late)
                            PriorityMark(level: job.level)
                        }
                    }
                    .buttonStyle(.plain)
                } value: {
                    if api.maySendToPrinter, !PrinterSend.printers([machine]).isEmpty {
                        CardAction(title: L10n.tr("send.title")) { sending = job }
                    }
                }
            } else {
                Text(L10n.tr("printer.next.none"))
                    .font(.khayt(14, relativeTo: .subheadline))
                    .foregroundStyle(KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }

    // MARK: Loaded filament

    /// The heads the printer reads, when it reads any; else what the shop set for this machine.
    @ViewBuilder private var filament: some View {
        SpoolTagCards(machineId: machine.id, machineName: live.displayName) { readsHeads = $0 }
        if !readsHeads, !loaded.isEmpty {
            CardHeading(title: L10n.tr("printer.loaded.title")).padding(.top, 6)
            VStack(alignment: .leading, spacing: 8) {
                ForEach(loaded) { f in
                    HStack(spacing: 10) {
                        if let hex = f.hex { SpoolSwatch(hex: hex, size: 18) }
                        Text(f.name)
                            .font(.khayt(15, .semibold, relativeTo: .body))
                            .foregroundStyle(KhaytDesign.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .accessibilityElement(children: .combine)
                }
                V2Note(text: L10n.tr("printer.loaded.note"))
            }
            .padding(.horizontal, 14).padding(.vertical, 11)
            .frame(maxWidth: .infinity, alignment: .leading)
            .card()
        }
    }

    // MARK: Care and success

    /// Only what needs doing now; every task is one tap away.
    @ViewBuilder private func careCard(_ care: CareBook) -> some View {
        let tasks = care.tasks(for: machine.id)
        let needing = gated ? [] : tasks.filter(\.needsCare)
        CardHeading(title: L10n.tr("care.title"), count: needing.isEmpty ? nil : needing.count).padding(.top, 6)
        VStack(alignment: .leading, spacing: 0) {
            CareToDo(tasks: needing) { await load(); await changed() }
            NavigationLink { MachineCarePage(name: live.displayName, machineId: machine.id, reload: load) } label: {
                CardRow(title: L10n.tr("printer.care.all"), line: gated ? nil : Self.careLine(tasks))
            }
            .buttonStyle(.plain)
        }
        .card()
    }

    private func rate(_ success: MachineSuccess) -> some View {
        NavigationLink { MachineCarePage(name: live.displayName, machineId: machine.id, reload: load) } label: {
            CardRow(title: [L10n.tr("success.title"), success.percent].compactMap { $0 }.joined(separator: " "),
                    line: [L10n.tr("printer.success.window"), success.detail].joinedLine())
        }
        .buttonStyle(.plain)
        .card()
        .padding(.top, 6)
    }

    private func percent(_ n: Int) -> String { n.formatted(.number.locale(L10n.locale)) + "%" }
    private var hairline: some View { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
}

/// The care tasks that are due, each with "Not needed" and "Done" in its row.
struct CareToDo: View {
    let tasks: [CareBook.Task]
    let changed: () async -> Void

    @EnvironmentObject private var api: KhaytAPIClient
    @State private var working: String?
    @State private var problem: String?

    var body: some View {
        ForEach(tasks) { task in
            SideOrStacked(alignment: .center) {
                CardLines(title: CareWords.taskName(task.name),
                          line: CareWords.left(task) ?? CareWords.status(CareRules.statusWord(task.status)),
                          tone: CareWords.colour(task.status.status))
            } value: {
                HStack(spacing: 6) {
                    Button(L10n.tr("care.not_needed")) { run(task) { try await api.deferCareTask(taskId: task.id) } }
                        .font(.khayt(13, .medium, relativeTo: .footnote))
                        .foregroundStyle(KhaytDesign.ink)
                        .buttonStyle(.plain)
                        .frame(minHeight: 44)
                        .accessibilityHint(L10n.tr("care.not_needed.help"))
                    CardAction(title: L10n.tr("care.done")) { run(task) { try await api.markCareTaskDone(taskId: task.id) } }
                }
                .disabled(working != nil || task.hoursUnknown)
                .opacity(working != nil || task.hoursUnknown ? 0.5 : 1)
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
            .overlay(alignment: .bottom) { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
        }
        if let problem { V2Note(text: problem, tone: KhaytDesign.late).padding(.horizontal, 12).padding(.vertical, 8) }
    }

    private func run(_ task: CareBook.Task, _ write: @escaping () async throws -> Void) {
        guard working == nil else { return }
        working = task.id
        problem = nil
        Task {
            do { try await write() } catch { problem = ErrorWords.say(error) }
            await changed()
            working = nil
        }
    }
}

/// A title and the line under it, as every row on these cards writes them.
struct CardLines: View {
    let title: String
    var line: String? = nil
    var isLate = false
    var tone: Color? = nil
    var large = false

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.khayt(large ? 18 : 15, .semibold, relativeTo: large ? .title3 : .body))
                .foregroundStyle(KhaytDesign.ink)
                .fixedSize(horizontal: false, vertical: true)
            if let line, !line.isEmpty {
                Text(line)
                    .font(.khayt(13, .medium, relativeTo: .footnote).monospacedDigit())
                    .foregroundStyle(tone ?? (isLate ? KhaytDesign.late : KhaytDesign.note))
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .multilineTextAlignment(.leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// A whole row that opens something.
struct CardRow: View {
    let title: String
    var line: String? = nil

    var body: some View {
        HStack(spacing: 8) {
            CardLines(title: title, line: line)
            Spacer(minLength: 0)
            Image(systemName: "chevron.forward").font(.caption).foregroundStyle(KhaytDesign.note).accessibilityHidden(true)
        }
        .padding(.horizontal, 14).padding(.vertical, 11)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
    }
}

/// The small filled button at the end of a row: "Done", "Send to printer".
struct CardAction: View {
    let title: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.khayt(13, .semibold, relativeTo: .footnote))
                .foregroundStyle(KhaytDesign.brand)
                .padding(.horizontal, 12)
                .frame(minHeight: 34)
                .background(KhaytDesign.brand.opacity(0.12), in: Capsule())
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
