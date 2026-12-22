import SwiftUI
import AppKit
import KhaytCore

/// Send a sliced file to a printer, and start it.
///
/// Opens on the job's own machine and its newest sliced plate, because that is
/// the send a shop means nine times in ten: the job is assigned, the plate was
/// sliced into the model's folder a minute ago. Anything else on disk can be
/// chosen instead. Whether the printer can run the file is asked of the shared
/// rule before a byte goes — a model that was never sliced, or a 3MF offered
/// to a Klipper machine, is refused here with the reason, not on the printer.
///
/// A MODEL is offered too — the job's own, or one chosen — and is sliced with
/// the shop's default slicer before it is sent, as the desktop's "Slice &
/// print" does (`Shop.sliceAndSend`). Whether a file is a model is the upload
/// rule's `not_sliced`, not a list of extensions here.
struct SendToPrinterSheet: View {
    static let width: CGFloat = 440

    let shop: Shop
    let subject: Shop.PendingHold

    @State private var machineId = ""
    @State private var files: [URL] = []
    @State private var file: URL?
    @State private var start = true
    @State private var fit: KhaytEngine.UploadFit?
    @State private var started = false
    /// The chosen file is a model, and the shop has a slicer to slice it with.
    @State private var slicesFirst = false
    /// The shared rule's findings for this file on this printer (C8).
    @State private var findings: [KhaytEngine.SendFinding] = []
    /// The same answer whole: the size the bed rows were judged on.
    @State private var check = KhaytEngine.SendCheck()
    /// What the findings are about. Until it is this file on this printer, the
    /// button waits: a start pressed before the warning shows is a start unwarned.
    @State private var checkedFor = ""
    /// The whole answer on screen, which the send compares with what it finds. Nil: the check failed.
    @State private var shown: SendRule.Answer?
    /// What "Convert It…" opens, worked out with the check: it looks at the disk.
    @State private var converts: (file: LibraryFile, target: String)?
    /// The file and printer Start went off for, because of a warning; and what it was.
    @State private var startHeldFor = ""
    @State private var startWas = true
    private var startHeld: Bool { !startHeldFor.isEmpty }
    /// The model's own printer, against this one (`ForeignPrinter.before`).
    @State private var before: SendRule.Before = .go
    /// The file and printer the shop ticked "this file is for it" about, where Khayt
    /// cannot tell. Not a yes or no: it never carries over to another file or printer.
    @State private var sureOf = ""
    /// What was shown beside the tick: it answers for that text only.
    @State private var sureSays: [String] = []
    private var says: [String] { if case .notChecked(_, let says) = before { says } else { [] } }
    private var sure: Bool { !asking.isEmpty && sureOf == asking && sureSays == says }
    private var mayGo: Bool {
        switch before {
        case .go: true
        case .convertFirst: false
        case .notChecked(let ask, _): ask && sure
        }
    }

    private var job: Order? { shop.orders.first { $0.id == subject.id } }
    /// Only one the sheet offers: a retired or under-service printer the job
    /// still names is not a printer to send to.
    private var machine: Machine? { shop.sendablePrinters.first { $0.id == machineId } }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(shop.words.callIt("mac.send_title")).font(TypeScale.title())
            Text(subject.project).font(TypeScale.body()).foregroundStyle(.secondary).lineLimit(1)

            if shop.sendablePrinters.isEmpty {
                Text(shop.words.callIt("mac.send_no_printers"))
                    .font(TypeScale.body()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 10) {
                    GridRow {
                        Text(shop.words.callIt("mac.send_printer")).foregroundStyle(.secondary)
                        Picker("", selection: $machineId) {
                            ForEach(shop.sendablePrinters) { m in Text(m.name).tag(m.id) }
                        }
                        .labelsHidden()
                    }
                    GridRow {
                        Text(shop.words.callIt("mac.send_file")).foregroundStyle(.secondary)
                        HStack {
                            Picker("", selection: $file) {
                                if files.isEmpty { Text(shop.words.callIt("mac.send_no_files")).tag(URL?.none) }
                                ForEach(files, id: \.self) { u in Text(u.lastPathComponent).tag(URL?.some(u)) }
                            }
                            .labelsHidden()
                            Button(shop.words.callIt("mac.send_choose")) { choose() }
                        }
                    }
                }
                Toggle(shop.words.callIt("mac.send_start"), isOn: $start)
                if startHeld { StartHeldLine(printer: machine?.name ?? "", words: shop.words) }
                if slicesFirst, before != .go, let machine {
                    ForeignProjectRows(before: before, recorded: ForeignPrinter.recorded(machine, in: shop), printer: machine.name, words: shop.words,
                                       sure: Binding(get: { sure }, set: { sureOf = $0 ? asking : ""; sureSays = says }),
                                       convert: converting)
                } else if slicesFirst, let slicer = shop.defaultSlicer {
                    Label(shop.words.callIt("mac.send_will_slice", ["name": .string(slicer.name)]),
                          systemImage: "square.stack.3d.up")
                        .font(TypeScale.body()).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                } else if let fit, !fit.ok, let reason = reason(fit) {
                    Label(reason, systemImage: "exclamationmark.triangle")
                        .font(TypeScale.body()).foregroundStyle(Khayt.attention)
                        .fixedSize(horizontal: false, vertical: true)
                }
                // Checked against this printer (page 23, frames 1 and 1b). A
                // model that is sliced on the way is checked after slicing,
                // not here: there is no sliced file to read yet.
                if !slicesFirst, let machine {
                    SendChecksRows(findings: findings,
                                   fits: SendChecks.fitsLine(check, bed: Self.bed(machine), words: shop.words),
                                   printer: machine.name, bounds: check.bounds, bed: Self.bed(machine), words: shop.words)
                }
            }

            HStack {
                Spacer()
                Button(shop.words.callIt("common.cancel")) { shop.clearQuestion() }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt(Self.sendKey(slicesFirst: slicesFirst, start: start, findings: findings)),
                       action: commit)
                    .keyboardShortcut(.defaultAction)
                    .disabled(file == nil || machine == nil || !(fit?.ok == true || slicesFirst)
                              || shop.slicingFor != nil
                              // A stop, not a warning: the button stays off.
                              || (!slicesFirst && SendChecks.holds(findings))
                              || checkedFor != asking
                              || (slicesFirst && !mayGo)
                              || !shop.printerAllows("send"))
            }
        }
        .padding(18)
        .frame(width: Self.width)
        .task {
            guard !started else { return }
            started = true
            // The job's machine when it has a connection, else the first that does.
            if let own = job?.machineId, shop.sendablePrinters.contains(where: { $0.id == own }) { machineId = own }
            else { machineId = shop.sendablePrinters.first?.id ?? "" }
            // The sliced plates first — the send meant nine times in ten —
            // then the job's models, which are sliced on the way.
            if let job {
                files = shop.slicedFiles(for: job)
                for model in shop.modelFiles(for: job) where !files.contains(model) { files.append(model) }
            }
            file = files.first
            await refit()
        }
        .onChange(of: machineId) { _, _ in Task { await refit() } }
        .onChange(of: file) { _, _ in Task { await refit() } }
    }

    /// The file and printer on screen now.
    private var asking: String { file.map { Shop.unsureKey($0, machineId) } ?? "" }

    /// What "Convert It…" does: this job's model, for this printer. Nil: no button.
    private var converting: (() -> Void)? {
        guard checkedFor == asking, let own = converts else { return nil }
        return {
            shop.clearQuestion()
            Task { @MainActor in shop.openConverter(own.file, targetId: own.target) }
        }
    }

    private func reason(_ fit: KhaytEngine.UploadFit) -> String? {
        switch fit.code {
        case "not_sliced":
            // A model with no slicer to slice it: say where to set one.
            return shop.words.callIt(shop.defaultSlicer == nil ? "slicer.no_config" : "mac.send_not_sliced")
        case "wrong_kind": return shop.words.callIt("mac.send_wrong_kind", ["kind": .string(fit.kind ?? "")])
        case "unsupported": return shop.words.callIt("mac.send_unsupported")
        default: return nil
        }
    }

    /// The button's words: "Send anyway" when the checks found something to
    /// look at and nothing that holds the send.
    static func sendKey(slicesFirst: Bool, start: Bool, findings: [KhaytEngine.SendFinding]) -> String {
        if slicesFirst { return start ? "slicer.send_title" : "mac.slice_send_only" }
        if SendChecks.asksAnyway(findings) { return "mac.send_anyway" }
        return start ? "mac.send_and_start" : "mac.send_only"
    }

    /// What is loaded, for the checks: what the printer itself reported on
    /// its last poll (a Snapmaker U1's `print_task_config`) when it reported
    /// anything, else what the shop recorded on the machine.
    static func loaded(live: [KhaytEngine.LoadedSlot]?, record: JSONValue?) -> JSONValue? {
        guard let live, !live.isEmpty else { return record }
        // `runout` goes with it: a head its sensor reports empty BLOCKS a file
        // that asks for it (`head-empty`), whatever colour it remembers.
        return .array(live.map { slot in
            var o: [String: JSONValue] = ["slot": .number(Double(slot.slot)), "hex": .string(slot.hex),
                                          "material": .string(slot.material)]
            if slot.runout == true { o["runout"] = .bool(true) }
            return .object(o)
        })
    }

    static func bed(_ machine: Machine) -> KhaytEngine.SendFinding.Size? {
        guard let bed = machine.bed else { return nil }
        return .init(x: bed.x, y: bed.y, z: bed.z)
    }

    /// The shared rule's findings for this file on this printer. Nothing is
    /// assumed: a file whose text cannot be read, or a printer with nothing
    /// recorded as loaded, simply has fewer findings.
    private func recheck() async {
        guard let file, let machine, let engine = shop.engine,
              shop.machineRows.contains(where: { Shop.asObject($0)?["id"] == .string(machine.id) }) else {
            findings = []; check = .init(); shown = nil; return
        }
        let asked = asking
        let found = await shop.sendAnswer(file, on: machine, engine: engine, route: .sheet)
        let project = await ForeignPrinter.project(file)
        // `left`: sliced before, and nobody could tell whose the sliced file was.
        let left = await shop.unsureSays(file, for: machine)
        let first = ForeignPrinter.before(project: project, left: left, for: machine, in: shop)
        var own: (file: LibraryFile, target: String)?
        if case .convertFirst = first { own = await shop.convertible(file, for: job, to: machine) }
        // The answer to a question the sheet has stopped asking is dropped.
        guard asked == asking else { return }
        shown = found?.answer
        converts = own
        check = found?.check ?? .init()
        findings = found?.answer.findings ?? found?.answer.blocked ?? []
        // A file Khayt could not read: said, beside the Start it turned off.
        // And a check that could not be made: it starts nothing.
        let askStart = found?.answer.askStart ?? true
        if found?.answer.findings == nil, askStart {
            findings.append(.notChecked)
        }
        before = first
        // For another printer, or nobody can tell: it starts only if the shop turns that
        // on now, for THIS file and printer.
        if askStart {
            if startHeldFor != asked {
                if startHeldFor.isEmpty { startWas = start }
                startHeldFor = asked
                start = false
            }
        } else if startHeld { startHeldFor = ""; start = startWas }
        checkedFor = asked
    }

    /// Asked again whenever the printer or the file changes.
    private func refit() async {
        slicesFirst = false
        await recheck()
        guard let file, let type = machine?.printerApi?.type, let engine = shop.engine else { fit = nil; return }
        var answer = try? await engine.printerUploadCheck(type: type, fileName: file.lastPathComponent)
        // Bambu passes the rule but is not spoken from this app yet.
        if answer?.ok == true, type == "bambu" {
            answer = KhaytEngine.UploadFit(ok: false, code: "unsupported", kind: nil)
        }
        fit = answer
        // A model goes through the slicer first — to any printer that takes
        // G-code, which `sliceAndSend` asks again before it slices.
        if answer?.ok == false, answer?.code == "not_sliced", type != "bambu", shop.defaultSlicer != nil {
            slicesFirst = true
        }
    }

    private func choose() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.message = shop.words.callIt(shop.defaultSlicer == nil ? "mac.send_choose_hint" : "mac.send_choose_hint_model")
        guard panel.runModal() == .OK, let url = panel.url else { return }
        if !files.contains(url) { files.insert(url, at: 0) }
        file = url
    }

    private func commit() {
        guard let file, !machineId.isEmpty else { return }
        let id = machineId
        let go = start
        // The tick, as the text it was about; nil when there was nothing to tick.
        let said = sure ? sureSays : nil
        let answer = shown
        shop.clearQuestion()
        // The job goes with it, so the job records the machine that ran it.
        let jobId = subject.id
        if slicesFirst {
            Task { await shop.sliceAndSend(file, machineId: id, startPrint: go, jobId: jobId, sure: said) }
        } else {
            Task { await shop.sendToPrinter(file, machineId: id, startPrint: go, jobId: jobId, shown: answer) }
        }
    }
}

/// Why Start went off: the file was sliced for another printer, or does not say.
struct StartHeldLine: View {
    let printer: String
    let words: Words
    var body: some View {
        Text(words.callIt("mac.sf_start_off", ["name": .string(printer)]))
            .font(TypeScale.caption()).foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// A project for another printer: it is not sliced, and converting is offered. One
/// nobody can tell about needs the shop's own word.
struct ForeignProjectRows: View {
    let before: SendRule.Before
    var recorded: PrinterIdentity.Recorded = .known
    let printer: String
    let words: Words
    @Binding var sure: Bool
    let convert: (() -> Void)?

    var body: some View {
        let name: [String: JSONValue] = ["name": .string(printer)]
        VStack(alignment: .leading, spacing: 8) {
            Label(title(name), systemImage: "exclamationmark.triangle")
                .font(TypeScale.body()).foregroundStyle(Khayt.attention)
                .fixedSize(horizontal: false, vertical: true)
            if case .notChecked(let ask, let says) = before {
                let way = ForeignPrinter.wayOut(recorded, canAsk: ask)
                // What is missing in Khayt stands under the warning; how to stop the question, by the tick.
                if recorded == .none, let way { hint(way, name) }
                Text(says.isEmpty ? words.callIt("mac.sf_says_none")
                     : words.callIt("mac.sf_says", ["model": .string(says.joined(separator: " · "))]))
                    .font(TypeScale.body()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if ask { Toggle(words.callIt("mac.sf_sure", name), isOn: $sure) }
                if recorded != .none, let way { hint(way, name) }
            } else if let convert {
                Button(words.callIt("mac.sf_convert"), action: convert)
            }
        }
    }

    private func hint(_ key: String, _ name: [String: JSONValue]) -> some View {
        Text(words.callIt(key, name)).font(TypeScale.body()).foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func title(_ name: [String: JSONValue]) -> String {
        switch before {
        case .convertFirst(let model): words.callIt("mac.sf_convert_first", ["name": .string(printer), "model": .string(model)])
        case .notChecked(ask: false, _): words.callIt("mac.sf_unmatched", name)
        default: words.callIt("mac.sf_unknown_here", name)
        }
    }
}
