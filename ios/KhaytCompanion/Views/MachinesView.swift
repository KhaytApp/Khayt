import SwiftUI

struct MachinesView: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var printers: LivePrinters
    @EnvironmentObject private var settings: ConnectionSettings
    @EnvironmentObject private var health: ConnectionHealth

    @State private var machines: [MachineInfo] = []
    @State private var errorMessage: String?
    @State private var didLoad = false

    /// Each machine as the book has it, with the live reading laid over it
    /// when there is one. The book decides WHICH machines there are — a
    /// machine the live endpoint forgot to mention is still the shop's.
    private var rows: [MachineLiveStatus] {
        machines.map { Self.live($0, printers.reading(for: $0.id)) }
    }

    /// A machine's live reading, or its place kept without one.
    static func live(_ m: MachineInfo, _ reading: MachineLiveStatus?) -> MachineLiveStatus {
        reading ?? MachineLiveStatus(
            id: m.id, name: m.name, hasPrinterApi: m.hasPrinterApi ?? false,
            state: nil, progress: nil, filename: nil, timeRemaining: nil,
            tempNozzle: nil, tempBed: nil, error: nil, lastUpdated: nil, apiType: nil)
    }

    /// Why nothing is moving. A relayed snapshot that has gone quiet says how
    /// long ago the Mac last spoke — "asleep for an hour" and "just dropped
    /// off" are different things to a shop deciding whether to drive in.
    /// Paired by number as a viewer: no `machines:control`.
    private var viewerPhone: Bool { settings.isFloorPhone && !settings.can("machines:control") }

    private var staleNote: String {
        if let reported = printers.reportedAt {
            return L10n.format("machines.reported", reported.formatted(.relative(presentation: .named).locale(L10n.locale)))
        }
        return L10n.tr("machines.stale")
    }

    private var offline: Set<String> {
        Set(machines.filter(\.isUnderService).map(\.id))
    }

    /// "Taken off" / "Bed is clear" for one machine: only for a role that may
    /// control machines, with the Mac in reach, never on the sample shop.
    private func bedClearer(_ m: MachineLiveStatus) -> (() async -> PrinterReply)? {
        guard PrinterNeedsPanel.mayClear(canControl: settings.can("machines:control"), macInReach: health.macInReach,
                                         sampleShop: settings.isSampleShop) else { return nil }
        return {
            let reply = await api.clearBed(machineId: m.id)
            if reply.ok { await printers.refresh() }
            return reply
        }
    }

    private var statusById: [String: String] {
        Dictionary(machines.compactMap { m in m.status.map { (m.id, $0) } }, uniquingKeysWith: { a, _ in a })
    }

    /// Each machine's camera, as `KhaytAPIClient.camera` decided it.
    @State private var cameras: [String: KhaytAPIClient.CameraAnswer] = [:]
    /// The job printing on each machine — only where there is exactly one, as
    /// the print alerts decide it: two would be a guess.
    @State private var jobs: [String: QueueOrder] = [:]
    /// Each machine's care tasks and the parts list, from the book — nil when
    /// this phone keeps no book (care is never asked of the desktop).
    @State private var care: CareBook?
    /// Debug screenshots (`-KhaytOpen care:<machine id>` / `parts`): a
    /// machine id, or "" for Parts to buy.
    @State private var openCare: String?
    /// The machine whose page is open.
    @State private var openMachine: String?
    #if DEBUG
    /// `-KhaytOpen camera:16x9|rot90`: the camera page on a drawn frame (Figma 413:3).
    @State private var sampleCameraTurn: Int?
    #endif

    @ViewBuilder
    private func jobLink(_ m: MachineLiveStatus) -> some View {
        if let job = jobs[m.id] {
            NavigationLink {
                OrderDetailPage(order: job, facts: nil) { await load() }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "shippingbox").foregroundStyle(KhaytDesign.note)
                    Text(L10n.format("machines.job", job.displayTitle))
                        .lineLimit(1)
                        .foregroundStyle(KhaytDesign.ink)
                    if job.isRush { RushBadge() }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.forward")
                        .font(.caption).foregroundStyle(KhaytDesign.note)
                }
                .font(.khayt(14, .medium, relativeTo: .subheadline))
                .padding(.horizontal, 14)
                .frame(minHeight: 44)
                .khaytCardChrome()
            }
            .buttonStyle(.plain)
        }
    }

    @ViewBuilder
    private func cameraLink(_ m: MachineLiveStatus) -> some View {
        switch cameras[m.id] {
        case .available(let source)?:
            NavigationLink {
                MachineCameraPage(name: m.displayName, source: source, machineId: m.id)
            } label: {
                Label(L10n.tr("camera.open"), systemImage: "video")
                    .font(.khayt(14, .semibold, relativeTo: .subheadline))
                    .foregroundStyle(KhaytDesign.brand)
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.plain)
        case .refused(let why)?:
            Text(why).font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.note).padding(.horizontal, 4)
        default:
            EmptyView()
        }
    }

    /// Regular width — iPhone Duo's inner display — sets the machines two
    /// across rather than stretching each card over the full 7.6 inches, split
    /// at the fold when the device is partly folded (see `FoldGap`).
    @Environment(\.horizontalSizeClass) private var widthClass
    @State private var fold: FoldGap?
    private var columns: [GridItem] {
        FoldGap.columns(fold, regularWidth: widthClass == .regular, spacing: 10)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if machines.isEmpty && !didLoad && errorMessage == nil {
                        ProgressView().frame(maxWidth: .infinity).padding(.vertical, 44)
                    } else if machines.isEmpty, let errorMessage {
                        LoadFailedView(message: errorMessage) { await load() }
                    } else if machines.isEmpty {
                        VStack(spacing: 5) {
                            Text(L10n.tr("machines.none"))
                                .font(.khayt(15, .semibold, relativeTo: .headline))
                                .foregroundStyle(KhaytDesign.ink)
                            Text(L10n.tr("machines.none.sub"))
                                .font(.khayt(13, relativeTo: .footnote))
                                .foregroundStyle(KhaytDesign.note)
                        }
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 44)
                    } else {
                        // A viewer phone sees the floor and changes nothing
                        // (frame 255:55): no pause, stop or camera.
                        if viewerPhone {
                            FloorBanner(text: L10n.tr("floor.printers.banner.viewer"))
                        }
                        LiveStamp()
                        LazyVGrid(columns: columns, alignment: .leading, spacing: 10) {
                            ForEach(rows) { m in
                                VStack(spacing: 10) {
                                    // The card opens the machine's own page (Figma 631:359).
                                    Button { openMachine = m.id } label: {
                                        MachineCard(live: m, fallbackStatus: statusById[m.id], offline: offline.contains(m.id),
                                                    estimate: !printers.isLive)
                                    }
                                    .buttonStyle(.plain)
                                    if !m.problems.isEmpty || !m.waiting.isEmpty {
                                        PrinterNeedsPanel(live: m, clearBed: bedClearer(m))
                                    }
                                    jobLink(m)
                                    if let care {
                                        MachineCareLink(name: m.displayName, machineId: m.id, care: care) { await load() }
                                    }
                                    // A print on the bed, on a printer the Mac drives.
                                    if m.hasPrinterApi, m.isPrinting || m.isPaused, !settings.isSampleShop,
                                       settings.can("machines:control") {
                                        PrinterControls(machine: m)
                                    }
                                    if settings.can("machines:control") { cameraLink(m) }
                                }
                                .frame(maxHeight: .infinity, alignment: .top)
                            }
                        }
                        .readsFold($fold)
                        if viewerPhone {
                            V2Note(text: L10n.tr("floor.printers.no_controls"))
                                .padding(.top, 6)
                        }
                        if !printers.isLive {
                            Text(staleNote)
                                .font(.khayt(12, relativeTo: .caption))
                                .foregroundStyle(KhaytDesign.note)
                                .padding(.horizontal, 2)
                                .padding(.top, 6)
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 14)
                .padding(.bottom, 18)
                .animation(.easeOut(duration: 0.45), value: printers.updatedAt)
            }
            .scrollIndicators(.hidden)
            .refreshable {
                await load()
                await printers.refresh()
            }
            .khaytScreen(title: L10n.tr("tab.machines"))
            .toolbar {
                if care != nil {
                    ToolbarItem(placement: .topBarTrailing) {
                        NavigationLink {
                            PartsToBuyPage()
                        } label: {
                            Label(L10n.tr("care.parts.title"), systemImage: "cart")
                        }
                    }
                }
            }
            #if DEBUG
            .navigationDestination(item: $sampleCameraTurn) { turn in
                MachineCameraPage(name: turn == 0 ? "Bambu U1" : "Prusa MK4",
                                  source: .init(url: URL(string: "sample://camera")!, rotate: turn, flipH: false, flipV: false))
            }
            #endif
            .navigationDestination(item: $openMachine) { id in
                if let machine = machines.first(where: { $0.id == id }) { PrinterPage(machine: machine) { await load() } }
            }
            .navigationDestination(item: $openCare) { id in
                if id.isEmpty {
                    PartsToBuyPage()
                } else {
                    MachineCarePage(name: machines.first { $0.id == id }?.name ?? id, machineId: id)
                }
            }
            .background(KhaytDesign.ground.ignoresSafeArea())
            .task {
                await load()
                didLoad = true
            }
            .onAppear { printers.watch() }
            .onDisappear { printers.unwatch() }
        }
    }

    private func load() async {
        errorMessage = nil
        do {
            // A retired machine stays in the book only so past orders can
            // name it; it is not one of the shop's machines any more.
            machines = try await api.fetchMachines().filter { !$0.isRetired }
            care = await api.printerCare()
            #if DEBUG
            if let id = KhaytCompanionApp.ScreenshotOpen.take("care:") { openCare = id }
            if let id = KhaytCompanionApp.ScreenshotOpen.take("machine:") { openMachine = id }
            if KhaytCompanionApp.ScreenshotOpen.take("parts") != nil { openCare = "" }
            if let shape = KhaytCompanionApp.ScreenshotOpen.take("camera:") { sampleCameraTurn = shape == "rot90" ? 90 : 0 }
            #endif
            var found: [String: KhaytAPIClient.CameraAnswer] = [:]
            for m in machines { found[m.id] = await api.camera(machineId: m.id) }
            cameras = found
            let printing = ((try? await api.fetchQueue()) ?? []).filter { $0.status == "printing" && $0.machineId != nil }
            jobs = Dictionary(grouping: printing, by: { $0.machineId! }).compactMapValues { $0.count == 1 ? $0[0] : nil }
        } catch {
            machines = []
            errorMessage = ErrorWords.say(error)
        }
    }
}

/// "● Live · 3 s ago" while readings are arriving; nothing when they are not
/// (the stale note under the list says that instead).
struct LiveStamp: View {
    @EnvironmentObject private var printers: LivePrinters

    var body: some View {
        if printers.isLive, let at = printers.updatedAt {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                HStack(spacing: 7) {
                    Circle().fill(KhaytDesign.live).frame(width: 7, height: 7)
                    Text(L10n.tr("machines.live"))
                        .font(.khayt(11, .bold, relativeTo: .caption2))
                        .khaytTracking(0.9)
                        .foregroundStyle(KhaytDesign.live)
                    Text(L10n.format("machines.live.ago", max(0, Int(context.date.timeIntervalSince(printers.reportedAt ?? at)))))
                        .font(.khayt(11.5, relativeTo: .caption2).monospacedDigit())
                        .foregroundStyle(KhaytDesign.note)
                    if printers.source == .cloud {
                        Text(L10n.tr("machines.via_cloud"))
                            .font(.khayt(11.5, relativeTo: .caption2))
                            .foregroundStyle(KhaytDesign.note)
                    }
                }
            }
            .padding(.horizontal, 2)
            .accessibilityElement(children: .combine)
        }
    }
}

/// One machine, as `design/ios-v2/` draws it: its name and state, what it is
/// doing, and — while it prints — how far along, with the two temperatures.
/// A running machine earns the orange rail, a faulted one the red; an idle
/// one has none.
struct MachineCard: View {
    let live: MachineLiveStatus
    let fallbackStatus: String?
    var offline = false
    /// The reading is not live (the Mac's relayed word is older than two
    /// minutes): its finish clock is an estimate, drawn with "~" (EndsAt).
    var estimate = false
    /// The accessibility text sizes: no icon tile, the state pill under the
    /// name, the time left under the figure and the two temperatures one
    /// under the other ("Bam… Printi/ng", "Noz/zle"; a11y audit, Dec 1).
    @Environment(\.dynamicTypeSize) private var typeSize
    private var ax: Bool { typeSize.isAccessibilitySize }

    /// The card's looks, from the shared state set (C2) as the signed-off
    /// frames draw them (iPhone Figma "Printer states · iPhone (Nov 21)",
    /// signed off by Turki Nov 22): Paused, Needs you, Reconnecting and
    /// Access refused beside the four the card had.
    enum Mode: Equatable { case printing, paused, idle, needsYou, error, reconnecting, refused, offline }

    static func mode(_ live: MachineLiveStatus, offline: Bool, fallbackStatus: String?) -> Mode {
        let status = live.status
        if offline && !live.isBusy { return .offline }
        if live.hasPrinterApi, status?.link == "unauthorized" { return .refused }
        // A failing poll the Mac reported, or a word that says the printer is
        // not linked. A machine with no reading at all is not "reconnecting":
        // the phone simply has no live view of it.
        if live.hasPrinterApi, live.hasError || live.saysUnlinked,
           ["reconnecting", "connecting", "offline"].contains(status?.link ?? "") { return .reconnecting }
        if status?.needsPerson == true { return .needsYou }
        if live.hasError { return .error }
        if live.isPaused { return .paused }
        if live.isPrinting { return .printing }
        if let s = fallbackStatus?.lowercased(), s.contains("print") { return .printing }
        return .idle
    }

    var mode: Mode { Self.mode(live, offline: offline, fallbackStatus: fallbackStatus) }

    var tone: Color {
        switch mode {
        case .printing: return KhaytDesign.attention  // printing is amber (Nov 11)
        case .paused: return KhaytDesign.pending
        case .idle, .offline, .reconnecting: return KhaytDesign.note
        case .error, .needsYou, .refused: return KhaytDesign.late
        }
    }

    var statusLabel: String {
        switch mode {
        case .printing: return L10n.tr("status.printing")
        case .paused: return L10n.tr("machines.state.paused")
        case .idle: return L10n.tr("machines.idle")
        case .needsYou: return L10n.tr("machines.state.needs_you")
        case .error: return L10n.tr("machines.error")
        case .reconnecting: return L10n.tr("machines.state.reconnecting")
        case .refused: return L10n.tr("machines.state.refused")
        case .offline: return L10n.tr("machines.offline")
        }
    }

    var sub: String? {
        switch mode {
        case .printing, .paused, .needsYou: return live.filename.flatMap { $0.isEmpty ? nil : $0 }
        case .idle: return live.hasPrinterApi ? L10n.tr("machines.ready") : L10n.tr("machines.no_live")
        case .error: return live.error.flatMap { $0.isEmpty ? nil : $0 } ?? live.state
        // Not "last heard": the Mac stamps `lastUpdated` on a failed poll too,
        // so it would read "just now" for a printer gone for hours (review of
        // #2657). Shown again once the Mac sends when it last answered.
        case .reconnecting: return nil
        case .refused: return L10n.tr("machines.refused.sub")
        case .offline: return L10n.tr("machines.offline.sub")
        }
    }

    /// The message the card shows in place of the progress (frames: Needs
    /// you, Reconnecting, Access refused).
    var message: (title: String, body: String)? {
        switch mode {
        case .needsYou:
            return (L10n.tr("machines.needs_you.title"),
                    L10n.format("machines.needs_you.body", live.state ?? ""))
        case .reconnecting:
            return (L10n.tr("machines.reconnecting.title"), L10n.tr("machines.reconnecting.body"))
        case .refused:
            return (L10n.tr("machines.refused.title"), L10n.tr("machines.refused.body"))
        default: return nil
        }
    }

    /// The redesign's printer card (Figma "Printer card"): a printer tile, the
    /// name and what it is on, a pill; while printing, the percentage large
    /// with the time left and the clock time it ends, over the thread bar.
    /// The card is outlined in its state's colour — green printing, red in
    /// trouble — and a printer in trouble sits on that red's wash.
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            (ax ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(alignment: .top, spacing: 12))) {
                if !ax {
                Image(systemName: mode == .error || mode == .needsYou || mode == .refused ? "exclamationmark.triangle" : "printer")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(mode == .idle || mode == .offline ? KhaytDesign.ink : tone)
                    .frame(width: 42, height: 42)
                    .background(KhaytDesign.sunk, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl, style: .continuous))
                    .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(live.displayName)
                        .font(.khayt(17, .semibold, relativeTo: .body))
                        .foregroundStyle(KhaytDesign.ink)
                        .lineLimit(ax ? nil : 1)
                    if let sub {
                        Text(sub)
                            .font(.khayt(13, relativeTo: .footnote))
                            .foregroundStyle(mode == .error ? KhaytDesign.late : KhaytDesign.note)
                            .lineLimit(ax ? nil : (mode == .error ? 2 : 1))
                            .truncationMode(.middle)
                    }
                }
                if !ax { Spacer(minLength: 0) }
                HStack(spacing: 5) {
                    Circle().fill(tone).frame(width: 6, height: 6)
                    Text(statusLabel)
                        .font(.khayt(12, .semibold, relativeTo: .caption))
                        .foregroundStyle(KhaytDesign.ink)
                }
                .padding(.horizontal, 9).padding(.vertical, 4)
                .background(mode == .printing ? KhaytDesign.threadWash : tone.opacity(0.16), in: Capsule())
            }
            if let message {
                VStack(alignment: .leading, spacing: 4) {
                    Text(message.title)
                        .font(.khayt(15, .semibold, relativeTo: .subheadline))
                        .foregroundStyle(mode == .reconnecting ? KhaytDesign.ink : KhaytDesign.late)
                    Text(message.body)
                        .font(.khayt(13, relativeTo: .footnote))
                        .foregroundStyle(KhaytDesign.note)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, 12)
            }
            if mode == .printing || mode == .paused, let progress = live.progress {
                (ax ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(alignment: .lastTextBaseline, spacing: 8))) {
                    Text(progress.formatted(.number.locale(L10n.locale)) + "%")
                        .font(.khaytDisplay(42, .bold, relativeTo: .largeTitle).monospacedDigit())
                        .tracking(-1.2)
                        .foregroundStyle(mode == .paused ? KhaytDesign.note : KhaytDesign.ink)
                        .environment(\.layoutDirection, .leftToRight)
                    if !ax { Spacer(minLength: 0) }
                    if mode == .paused {
                        Text(L10n.tr("machines.state.paused"))
                            .font(.khayt(15, .semibold, relativeTo: .subheadline))
                            .foregroundStyle(KhaytDesign.ink)
                    }
                    // What a shop plans by: how long, and what time on the clock
                    // (the Mac's finish clock, #3260): "Ends" on a line of its
                    // own, as the Mac's card draws it (Figma 416:3).
                    else if let eta = live.etaLocalized {
                        VStack(alignment: ax ? .leading : .trailing, spacing: 2) {
                            Text(L10n.format("machines.time_left", eta))
                            if let ends = EndsAtWords.line(live, estimate: estimate) { Text(ends) }
                        }
                        .font(.khaytMono(12, .medium))
                        .foregroundStyle(KhaytDesign.note)
                        .multilineTextAlignment(ax ? .leading : .trailing)
                    }
                }
                .padding(.top, 12)
                LevelBar(fraction: Double(min(100, max(0, progress))) / 100,
                         color: mode == .paused ? KhaytDesign.pending : KhaytDesign.thread, height: 8)
                    .padding(.top, 8)
                    .animation(.easeOut(duration: 0.45), value: progress)
            }
            if mode == .printing || mode == .paused || mode == .needsYou || mode == .reconnecting || mode == .refused,
               live.tempNozzle != nil || live.tempBed != nil {
                (ax ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 16))) {
                    temp(L10n.tr("machines.nozzle"), live.tempNozzle)
                    temp(L10n.tr("machines.bed"), live.tempBed)
                    if !ax { Spacer(minLength: 0) }
                }
                .padding(.top, 12)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mode == .error || mode == .needsYou ? KhaytDesign.late.opacity(0.12) : .clear)
        .background(KhaytDesign.surface)
        .clipShape(RoundedRectangle(cornerRadius: KhaytDesign.radiusCard, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusCard, style: .continuous)
            .strokeBorder([.printing, .paused, .error, .needsYou, .refused].contains(mode) ? tone.opacity(0.6) : KhaytDesign.hairline,
                          lineWidth: 1))
        .accessibilityElement(children: .combine)
    }

    private func temp(_ label: String, _ value: Int?) -> some View {
        HStack(spacing: 4) {
            Text(label)
                .font(.khayt(12.5, relativeTo: .caption))
                .foregroundStyle(KhaytDesign.note)
            Text(value.map { "\($0) °C" } ?? "—")
                .font(.khaytMono(12.5, .medium, relativeTo: .caption))
                .foregroundStyle(KhaytDesign.ink)
                .environment(\.layoutDirection, .leftToRight)
        }
    }
}
