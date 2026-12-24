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

    @State private var model = SendSheetModel()
    @State private var asking = false
    /// Asks how the send is doing, only while the sheet is on screen.
    @State private var watch = SendWatch()

    private var machineId: String { model.machineId }
    private var answer: PrinterSend.FilesAnswer? { model.answer }
    private var fileId: String? { model.fileId }
    private var start: Bool { model.start }
    private var loading: Bool { model.loading }
    private var pending: PrinterSend.Body? { model.pending }
    private var sending: Bool { model.sending }
    private var result: PrinterSend.Answer? { model.result }
    private var clearing: Bool { model.clearing }

    private func name(of id: String) -> String { printers.first { $0.id == id }?.name ?? id }
    private var printerName: String { name(of: machineId) }
    private var rows: [PrinterSend.FileRow] { answer?.files ?? [] }
    private var chosen: PrinterSend.FileRow? { rows.first { $0.id == fileId } }
    private var mayStart: Bool { model.mayStart }
    /// The bed is what stops a start.
    private var bedWhy: String? { model.bedWhy }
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
            .alert(L10n.format("send.bed.ask.title", name(of: model.bedAsked ?? machineId)), isPresented: $model.askingBed) {
                Button(L10n.tr("common.cancel"), role: .cancel) {}
                Button(L10n.tr("waiting.do.bed_clear")) { Task { await sayBedClear() } }
            } message: {
                Text(L10n.tr("send.bed.ask.body"))
            }
        }
        .task {
            guard machineId.isEmpty else { return }
            model.machineId = PrinterSend.opening(machineId: jobMachineId, among: printers) ?? ""
            await load()
        }
        .onChange(of: machineId) { _, _ in Task { await load() } }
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
            Picker(L10n.tr("send.printer"), selection: $model.machineId) {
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
                Picker(L10n.tr("send.file"), selection: $model.fileId) {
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
                Toggle(L10n.tr("send.start"), isOn: $model.start)
                    .disabled(!mayStart || sending || clearing)
                if let bedWhy {
                    bed(bedWhy)
                } else if let problem = model.bedProblem {
                    bedNote(problem)
                }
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
        bedNote(model.bedProblem ?? PrinterSend.bedNote(why, canClear: clearBed != nil))
        if clearBed != nil {
            Button { model.askBed() } label: {
                HStack(spacing: 8) {
                    Text(L10n.tr("waiting.do.bed_clear"))
                    if clearing { ProgressView() }
                }
            }
            .disabled(sending || clearing)
        }
    }

    private func bedNote(_ words: String) -> some View {
        Label(words, systemImage: "exclamationmark.triangle")
            .foregroundStyle(KhaytDesign.attention)
            .fixedSize(horizontal: false, vertical: true)
    }

    // MARK: - The answer

    @ViewBuilder
    private func outcome(_ a: PrinterSend.Answer) -> some View {
        Section {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if a.isSending { ProgressView() }
                Text(PrinterSend.sentence(a, printer: printerName, start: model.askedToStart))
                    .foregroundStyle(a.ok && a.state != "failed" ? KhaytDesign.ink : KhaytDesign.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
            // Nothing came back: the same send again (same id), never a new one.
            if SendSheetModel.mayGoAgain(a), pending != nil {
                Button(L10n.tr("send.try_again")) { Task { await send(start: pending?.start ?? false, again: true) } }
            }
        }
    }

    // MARK: - Calls

    private func load() async {
        await model.load(jobId: jobId, road: road)
        #if DEBUG
        switch UserDefaults.standard.string(forKey: "KhaytSendStep") {
        case "start"?: if mayStart { model.start = true }
        case "ask"?: if mayStart { model.start = true; asking = true }
        case "sent"?: model.result = PrinterSend.Answer(ok: true, sendId: "shot", state: "sent")
        case "printing"?: model.start = mayStart; model.result = PrinterSend.Answer(ok: true, sendId: "shot", state: "printing")
        case "refused"?: model.take(PrinterSend.Answer(ok: false, reason: "start-refused", why: "bed-not-clear"))
        case "askbed"?: model.askBed()
        default: break
        }
        #endif
    }

    /// "Bed is clear", said in the alert.
    private func sayBedClear() async {
        await model.sayBedClear(jobId: jobId, road: road, clearBed: clearBed, name: name(of:))
        if model.bedProblem == nil { CompanionHaptics.success() } else { CompanionHaptics.warning() }
    }

    private func send(start wanted: Bool, again: Bool = false) async {
        await model.send(jobId: jobId, start: wanted, again: again, road: road, watch: watch)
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
                // One computer busy says nothing about the send another has begun.
                if next.staysOpen || !next.ok && (next.reason == "no-answer" || next.reason == "unreachable") {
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
