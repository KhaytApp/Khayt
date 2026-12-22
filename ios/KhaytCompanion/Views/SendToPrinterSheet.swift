import SwiftUI

/// Send to printer (iPhone frame 563:3, approved Dec 20): the Mac's sheet,
/// asked from a job's page. It opens on the job's own printer and its newest
/// sliced file, as the Mac's does.
///
/// UNLIKE THE MAC, "Start printing when it arrives" is OFF every time the
/// sheet opens, and turning it on asks once more before anything goes (the
/// standing rule: the phone may upload, and never starts a print without an
/// explicit tap). The Mac refuses a start anyway unless the printer is idle
/// and its bed was said clear after its last print; the files list says so
/// before anyone taps, and the switch is disabled then.
struct SendToPrinterSheet: View {
    let jobId: String
    let jobTitle: String
    let jobMachineId: String?
    let printers: [MachineInfo]
    let road: any PrinterSendRoad
    /// Tells the shop's computer a printer's bed is clear (Figma 581:2). Nil
    /// away from the shop's Wi-Fi: the reason is then shown with no button.
    var clearBed: (@MainActor (String) async -> PrinterReply)? = nil

    @Environment(\.dismiss) private var dismiss

    @State private var machineId = ""
    @State private var answer: PrinterSend.FilesAnswer?
    @State private var fileId: String?
    /// Off on every open; never carried from the last send.
    @State private var start = false
    @State private var loading = false
    @State private var asking = false
    /// The send in flight: one id per tap, reused for a retry.
    @State private var pending: PrinterSend.Body?
    /// When it was tapped; a retry keeps it (`PrinterSend.isSameSend`).
    @State private var askedAt = ContinuousClock.now
    @State private var sending = false
    @State private var result: PrinterSend.Answer?
    /// "Is the bed of … empty?" is on screen.
    @State private var askingBed = false
    @State private var clearing = false
    /// Why "Bed is clear" was not recorded; the button stays.
    @State private var bedProblem: String?
    /// Asks how the send is doing, only while the sheet is on screen.
    @State private var watch = SendWatch()

    private var printerName: String {
        printers.first { $0.id == machineId }?.name ?? machineId
    }
    private var rows: [PrinterSend.FileRow] { answer?.files ?? [] }
    private var chosen: PrinterSend.FileRow? { rows.first { $0.id == fileId } }
    private var mayStart: Bool { answer?.printer?.mayStart == true && bedWhy == nil }
    /// The bed is what stops a start.
    private var bedWhy: String? { PrinterSend.bedWhy(result, answer?.printer) }
    private var canSend: Bool {
        guard let chosen, chosen.sendable, !chosen.blocked, !sending, !loading, !clearing else { return false }
        return result.map { !$0.isDone } ?? true
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(jobTitle)
                        .font(.khayt(14, .medium, relativeTo: .subheadline))
                        .foregroundStyle(KhaytDesign.textMuted)
                        .lineLimit(1)
                }
                .listRowBackground(Color.clear)
                if printers.isEmpty {
                    Section { Text(L10n.tr("send.no_printers")).foregroundStyle(KhaytDesign.attention) }
                } else {
                    choices
                    // A start refused for the bed is said beside its switch, with the button.
                    if let result, PrinterSend.bedWhy(result, nil) == nil { outcome(result) }
                }
            }
            .navigationTitle(L10n.tr("send.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.tr(result?.isDone == true ? "common.done" : "common.cancel")) { dismiss() }
                }
                if !printers.isEmpty, result?.isDone != true {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(L10n.tr(start ? "send.and_print" : "send.only")) {
                            if start { asking = true } else { Task { await send(start: false) } }
                        }
                        .disabled(!canSend)
                    }
                }
            }
            // The second explicit tap: nothing starts without it.
            .alert(L10n.format("send.ask.title", printerName), isPresented: $asking) {
                Button(L10n.tr("common.cancel"), role: .cancel) {}
                Button(L10n.tr("send.ask.start")) { Task { await send(start: true) } }
            } message: {
                Text(L10n.tr("send.ask.body"))
            }
            // Said for a printer by name, by someone looking at it. It starts nothing.
            .alert(L10n.format("send.bed.ask.title", printerName), isPresented: $askingBed) {
                Button(L10n.tr("common.cancel"), role: .cancel) {}
                Button(L10n.tr("waiting.do.bed_clear")) { Task { await sayBedClear() } }
            } message: {
                Text(L10n.tr("send.bed.ask.body"))
            }
        }
        .task {
            guard machineId.isEmpty else { return }
            machineId = PrinterSend.opening(machineId: jobMachineId, among: printers) ?? ""
            await load()
        }
        .onChange(of: machineId) { _, _ in
            // Another printer: what it can run and whether it may start are its own.
            start = false
            result = nil
            pending = nil
            bedProblem = nil
            Task { await load() }
        }
        .onChange(of: fileId) { _, _ in
            result = nil
            pending = nil
        }
        .onChange(of: start) { _, _ in pending = nil }
        // On the whole sheet, not a page in it: choosing a file pushes a page
        // and must not stop anything.
        .onAppear { watch.open() }
        .onDisappear { watch.close() }
    }

    // MARK: - The choices

    /// Quiet, like a file's note: the list is shorter, nothing is wrong.
    private func leftOutLine(_ text: String) -> some View {
        Text(text)
            .font(.khayt(12.5, relativeTo: .caption))
            .foregroundStyle(KhaytDesign.textMuted)
    }

    @ViewBuilder
    private var choices: some View {
        Section {
            Picker(L10n.tr("send.printer"), selection: $machineId) {
                ForEach(printers) { m in
                    Text(m.name ?? m.id).tag(m.id)
                }
            }
            .pickerStyle(.navigationLink)
            .disabled(sending || clearing)

            if loading {
                HStack(spacing: 8) {
                    ProgressView()
                    Text(L10n.tr("send.loading")).foregroundStyle(KhaytDesign.textMuted)
                }
            } else if let answer, !answer.ok {
                Text(PrinterSend.sentence(PrinterSend.Answer(ok: false, reason: answer.reason), printer: printerName))
                    .foregroundStyle(KhaytDesign.attention)
                Button(L10n.tr("send.try_again")) { Task { await load() } }
            } else if rows.isEmpty {
                if let left = PrinterSend.leftOutNote(answer) {
                    leftOutLine(left)
                } else {
                    Text(L10n.tr("send.no_files")).foregroundStyle(KhaytDesign.attention)
                }
            } else {
                Picker(L10n.tr("send.file"), selection: $fileId) {
                    ForEach(rows) { r in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(r.name).lineLimit(2)
                            let note = PrinterSend.fileNote(r)
                            if !note.isEmpty {
                                Text(note)
                                    .font(.khayt(12.5, relativeTo: .caption))
                                    .foregroundStyle(KhaytDesign.textMuted)
                            }
                        }
                        .tag(Optional(r.id))
                        // A model, or a file this printer can't run: shown, never picked.
                        .selectionDisabled(!r.sendable)
                    }
                }
                .pickerStyle(.navigationLink)
                .disabled(sending)
                if let left = PrinterSend.leftOutNote(answer) { leftOutLine(left) }
                if let chosen {
                    if chosen.blocked {
                        Label(L10n.tr("send.why.blocked"), systemImage: "exclamationmark.triangle")
                            .foregroundStyle(KhaytDesign.attention)
                    } else if !chosen.warnings.isEmpty {
                        Label(L10n.tr("send.checks.warn"), systemImage: "exclamationmark.triangle")
                            .foregroundStyle(KhaytDesign.attention)
                    } else if chosen.checkedClean {
                        Text(L10n.tr("send.checks.ok"))
                            .font(.khayt(14, .medium, relativeTo: .subheadline))
                            .foregroundStyle(KhaytDesign.done)
                    }
                }
            }
        }
        if !loading, answer?.ok == true, !rows.isEmpty {
            Section {
                Toggle(L10n.tr("send.start"), isOn: $start)
                    .disabled(!mayStart || sending || clearing)
                if let bedWhy { bed(bedWhy) }
            } footer: {
                // Off: where the file waits. On: what starting means (the ask says it again).
                if bedWhy == nil {
                    Text(PrinterSend.startNote(answer?.printer) ?? L10n.tr(start ? "send.ask.body" : "send.start.off_note"))
                }
            }
        }
    }

    /// The bed stops a start: why, and "Bed is clear" where this phone may say it.
    @ViewBuilder
    private func bed(_ why: String) -> some View {
        Label((clearBed == nil ? nil : bedProblem) ?? PrinterSend.bedNote(why, canClear: clearBed != nil), systemImage: "exclamationmark.triangle")
            .foregroundStyle(KhaytDesign.attention)
            .fixedSize(horizontal: false, vertical: true)
        if clearBed != nil {
            Button { askingBed = true } label: {
                HStack(spacing: 8) {
                    Text(L10n.tr("waiting.do.bed_clear"))
                    if clearing { ProgressView() }
                }
            }
            .disabled(sending || clearing)
        }
    }

    // MARK: - The answer

    @ViewBuilder
    private func outcome(_ a: PrinterSend.Answer) -> some View {
        Section {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if a.isSending { ProgressView() }
                Text(PrinterSend.sentence(a, printer: printerName))
                    .foregroundStyle(a.ok && a.state != "failed" ? KhaytDesign.ink : KhaytDesign.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
            // Nothing came back: the same send again (same id), never a new one.
            if !a.ok, ["no-answer", "unreachable", "unreadable", "busy"].contains(a.reason ?? ""), pending != nil {
                Button(L10n.tr("send.try_again")) { Task { await send(start: pending?.start ?? false, again: true) } }
            }
        }
    }

    // MARK: - Calls

    /// `keepingFile`: asked again for the same printer, so the file stays as chosen.
    private func load(keepingFile: Bool = false) async {
        guard !machineId.isEmpty else { return }
        loading = true
        let asked = machineId
        let got = await road.files(machineId: asked, jobId: jobId)
        // Another printer was chosen meanwhile: its own answer is on the way,
        // and whether this one may start says nothing about it.
        guard asked == machineId else { return }
        loading = false
        answer = got
        fileId = keepingFile ? PrinterSend.fileAfterReload(fileId, got.files ?? []) : PrinterSend.openingFile(got.files ?? [])
        if got.printer?.mayStart != true { start = false }
        #if DEBUG
        switch UserDefaults.standard.string(forKey: "KhaytSendStep") {
        case "start"?: if mayStart { start = true }
        case "ask"?: if mayStart { start = true; asking = true }
        case "sent"?: result = PrinterSend.Answer(ok: true, sendId: "shot", state: "sent")
        case "printing"?: start = mayStart; result = PrinterSend.Answer(ok: true, sendId: "shot", state: "printing")
        case "refused"?: take(PrinterSend.Answer(ok: false, reason: "start-refused", why: "bed-not-clear"))
        case "askbed"?: askingBed = true
        default: break
        }
        #endif
    }

    /// "Bed is clear", said in the alert. It starts nothing and turns nothing
    /// on: the computer is asked again whether a start may go, and its answer
    /// is what the sheet shows.
    private func sayBedClear() async {
        guard let clearBed, !clearing, !sending else { return }
        clearing = true
        defer { clearing = false }
        let said = await clearBed(machineId)
        guard said.ok else {
            bedProblem = said.sentence
            CompanionHaptics.warning()
            return
        }
        CompanionHaptics.success()
        bedProblem = nil
        start = false
        result = nil
        pending = nil
        await load(keepingFile: true)
    }

    /// What came back. Refused for the bed: the switch goes off, so the next
    /// Send is a file alone unless the person turns it on again.
    private func take(_ a: PrinterSend.Answer) {
        result = a
        guard let why = PrinterSend.bedWhy(a, nil) else { return }
        start = false
        bedProblem = nil
        // Newer than the files list, and it outlives this answer: a file sent
        // alone next must not give the switch back.
        answer?.printer = .init(state: answer?.printer?.state, mayStart: false, why: why)
    }

    /// One tap: a new send id. `again`: the same body, the same id.
    private func send(start wanted: Bool, again: Bool = false) async {
        guard let fileId else { return }
        let body: PrinterSend.Body
        if again {
            guard let held = pending else { return }
            body = held
        } else {
            body = PrinterSend.Body(sendId: PrinterSend.newSendId(), jobId: jobId, file: fileId, start: wanted)
            pending = body
            askedAt = .now
        }
        let asked = askedAt
        sending = true
        defer { sending = false }
        let printer = machineId
        // The send itself is never cut short by closing the sheet: it was asked for.
        let got = again ? await PrinterSend.again(body, askedAt: asked, on: printer, road: road)
            : await road.send(machineId: printer, body: body, askedAt: asked)
        take(got)
        // Too old to be the same send any more: Send (and its ask) is the way.
        if got.reason == PrinterSend.tooOld { pending = nil }
        guard got.isSending else { return }
        // The upload runs on the Mac: ask how it went for as long as the
        // sheet is open (an upload can take minutes).
        await watch.follow(ask: { await PrinterSend.state(of: body, askedAt: asked, on: printer, road: road) }) { take($0) }
    }
}

/// The sheet's questions about a send in progress, one every 2 s. Closing the
/// sheet ends them: they went on behind a closed sheet until the upload was
/// over, and an ask can send the same body again (`PrinterSend.state` after a
/// change of roads), a start included, with nobody looking (week-52 review).
@MainActor
final class SendWatch {
    private var task: Task<Void, Never>?
    private var isOpen = true
    private let every: Duration

    init(every: Duration = .seconds(2)) { self.every = every }

    func open() { isOpen = true }

    func close() {
        isOpen = false
        task?.cancel()
        task = nil
    }

    /// Ask until the send is over, five asks in a row have no answer, or the
    /// sheet closes (also while the send's own answer was awaited: then
    /// nothing is asked at all). Returns when it stops.
    func follow(ask: @escaping @MainActor () async -> PrinterSend.Answer,
                say: @escaping @MainActor (PrinterSend.Answer) -> Void) async {
        task?.cancel()
        guard isOpen else { return }
        let every = every
        let asking = Task { @MainActor in
            var misses = 0
            while true {
                do { try await Task.sleep(for: every) } catch { return }
                let next = await ask()
                // Closed while it was asked: a cut-off ask is not an answer.
                if Task.isCancelled { return }
                if !next.ok, next.reason == "no-answer" || next.reason == "unreachable" {
                    misses += 1
                    if misses >= 5 { say(next); return }
                    continue
                }
                misses = 0
                say(next)
                if !next.isSending { return }
            }
        }
        task = asking
        await asking.value
    }
}
