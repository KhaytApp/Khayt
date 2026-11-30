import KhaytCore
import SwiftUI

// SLICE & PRINT: THE CHOICE SHEET (Figma 7Iqw0GcrLLRW7CLDEhTa1P page 143:151,
// M1–M3 and AR M3; signed off by Turki, Nov 30). Opens on EVERY Slice & print,
// before slicing: the printer (and the rule that chose it), the process, what
// is loaded now, and each filament on the head it will print from.
//
//   - A filament no head can take stops the send, said in one sentence
//     (`KhaytEngine.headSay`); choosing a head for it is a SUBSTITUTE, on
//     purpose. Any loaded head may be chosen, any material (Turki); an empty
//     or a taken head may not.
//   - A swap is for this send only, unless "Use for this job too" is ticked:
//     then it is saved to the job (`order.filamentSubstitutes`, with what it
//     replaced; `lib/head-map.js applySubstitutes`).
//
// The desktop's sheet is `renderer/slice-choice-sheet.js`; `SliceChoiceState`
// is its `sheetState`, line for line, so the two sheets decide alike.

/// What the sheet draws, from the plan and the shop's choices so far. Pure.
struct SliceChoiceState: Equatable {
    struct Option: Equatable {
        let head: Int
        let hex: String?
        let material: String?
        /// Another filament is on it.
        let taken: Bool
    }

    enum Status: Equatable { case same, substitute, none }

    struct Row: Equatable {
        let index: Int
        let filament: KhaytEngine.SheetFilament
        /// The head it prints from, or nil when none (yet).
        let head: Int?
        let status: Status
        let options: [Option]
    }

    /// A swap as the job would save it (`order.filamentSubstitutes`).
    struct Substitute: Equatable {
        let index: Int
        let fromType: String
        let fromColour: String
        let type: String
        let colour: String

        var json: JSONValue {
            .object(["index": .number(Double(index)),
                     "from": .object(["type": .string(fromType), "colour": .string(fromColour)]),
                     "type": .string(type), "colour": .string(colour)])
        }
    }

    var rows: [Row] = []
    var blocked = false
    var canSlice = false
    var substitutes: [Substitute] = []
    var asIs = false

    /// `chosen`: { filament index: head }.
    static func of(_ plan: SlicerRun.SlicePlan, chosen: [Int: Int]) -> SliceChoiceState {
        guard !plan.asIs, let pr = plan.proposal else {
            return SliceChoiceState(canSlice: plan.problem == nil, asIs: plan.asIs)
        }
        let heads = pr.heads
        var headOf: [Int: Int] = [:]
        for a in pr.assign { headOf[a.index] = a.head }
        var problem: [Int: KhaytEngine.HeadMap.Problem] = [:]
        for q in pr.problems { problem[q.index] = q }
        // The heads as they stand: the shop's choice wins over the proposal.
        var final: [Int: Int] = [:]
        for f in pr.filaments { final[f.index] = chosen[f.index] ?? headOf[f.index] }
        var takenBy: [Int: [Int]] = [:]
        for f in pr.filaments { if let h = final[f.index] { takenBy[h, default: []].append(f.index) } }
        var out = SliceChoiceState()
        var open = 0
        for f in pr.filaments {
            let head = final[f.index]
            let h = head.flatMap { slot in heads.first { $0.slot == slot } }
            let picked = chosen[f.index] != nil
            let clash = head.map { (takenBy[$0] ?? []).count > 1 } ?? false
            let status: Status
            if h == nil || clash {
                status = .none; open += 1
            } else if picked, problem[f.index] != nil || head != headOf[f.index], let h {
                status = .substitute
                out.substitutes.append(Substitute(index: f.index, fromType: f.type, fromColour: f.colour,
                                                  type: h.material ?? f.type, colour: h.hex ?? ""))
            } else if problem[f.index] != nil {
                status = .none; open += 1   // a far colour the shop has not answered
            } else {
                status = .same
            }
            out.rows.append(Row(index: f.index, filament: f, head: h != nil ? head : nil, status: status,
                                options: heads.map { x in
                                    Option(head: x.slot, hex: x.hex, material: x.material,
                                           taken: (takenBy[x.slot] ?? []).contains { $0 != f.index })
                                }))
        }
        out.blocked = open > 0
        out.canSlice = !out.blocked && plan.problem == nil
        return out
    }
}

/// One Slice & print waiting on the sheet.
struct SliceChoiceRequest: Identifiable {
    let id = UUID()
    let model: URL
    let machineId: String
    let printer: String
    let startPrint: Bool
    let jobId: String?
    /// "Job 3A7F · Bracket", or nil for a send with no job.
    let jobLine: String?
    let plan: SlicerRun.SlicePlan
    /// The blocked sentence, in the shop's words (`headSay`), or "".
    let verdictLine: String
    /// Each colour named (`colourName`), by its hex.
    let colourNames: [String: String]
}

struct SliceChoiceSheet: View {
    let shop: Shop
    let request: SliceChoiceRequest
    @State private var chosen: [Int: Int]
    @State private var saveToJob = false

    /// `chosen`: a choice already made (the snapshot run's M3); empty in the app.
    init(shop: Shop, request: SliceChoiceRequest, chosen: [Int: Int] = [:]) {
        self.shop = shop
        self.request = request
        _chosen = State(initialValue: chosen)
    }

    private var w: Words { shop.words }
    private var state: SliceChoiceState { .of(request.plan, chosen: chosen) }

    var body: some View {
        let st = state
        // `SheetFrame`: past a laptop's height it scrolls, the buttons stay.
        SheetFrame(width: 520) {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: w.callIt("scs.title", ["printer": .string(request.printer)])).font(.headline)
                Text(verbatim: [request.model.lastPathComponent, request.jobLine].compactMap { $0 }.joined(separator: " · "))
                    .font(.callout).foregroundStyle(.secondary)
            }
            printerCard
            if let problem = request.plan.problem {
                line("xmark", problem, Khayt.late)
            }
            if st.asIs {
                Text(verbatim: w.callIt("scs.as_is")).font(.callout).foregroundStyle(.secondary)
            }
            loadedStrip
            if st.blocked, !request.verdictLine.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    line("xmark", request.verdictLine, Khayt.late)
                    Text(verbatim: w.callIt("scs.stop_hint")).font(.caption).foregroundStyle(Khayt.late)
                        .padding(.leading, 18)
                }
                .accessibilityElement(children: .combine)
            }
            if !st.rows.isEmpty {
                // One grid for every row, so the pickers share a column.
                Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 6) {
                    ForEach(st.rows, id: \.index) { row in rowCells(row) }
                }
                .padding(14)
                .background(Self.card)
            }
            if let first = st.substitutes.first, request.jobId != nil {
                Toggle(isOn: $saveToJob) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: w.callIt("scs.use_for_job"))
                        Text(verbatim: w.callIt("scs.use_for_job_hint", ["to": .string(spool(first.colour, first.type))]))
                            .font(.callout).foregroundStyle(.secondary)
                    }
                }
                .toggleStyle(.checkbox)
            }
        } footer: {
            HStack {
                Spacer()
                Button(w.callIt("common.cancel")) { shop.pendingSliceChoice = nil }
                    .keyboardShortcut(.cancelAction)
                Button(w.callIt("scs.slice_check")) {
                    let now = SliceChoiceState.of(request.plan, chosen: chosen)
                    guard now.canSlice else { return }
                    let picked = chosen
                    let save = saveToJob && request.jobId != nil
                    Task { await shop.confirmSliceChoice(request, chosen: picked, saveToJob: save, substitutes: now.substitutes) }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(!st.canSlice)
            }
        }
        // Right to left comes from the whole app (`Direction`), never from
        // `.environment(\.layoutDirection)` here: AR M3 is the same sheet.
    }

    // MARK: - Parts

    private var printerCard: some View {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 8) {
            if let machine = request.plan.machine {
                GridRow {
                    Text(verbatim: w.callIt("scs.printer")).foregroundStyle(.secondary).gridColumnAlignment(.trailing)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: machine).bold()
                        Text(verbatim: sourceLine).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            if let process = request.plan.process {
                GridRow {
                    Text(verbatim: w.callIt("scs.process")).foregroundStyle(.secondary)
                    Text(verbatim: process).bold()
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Self.card)
    }

    /// The frames' white card on the sheet's grey (Figma 143:151).
    static var card: some View {
        RoundedRectangle(cornerRadius: 10)
            .fill(Color(nsColor: .controlBackgroundColor))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color(nsColor: .separatorColor)))
    }

    private var sourceLine: String {
        switch request.plan.printerFrom {
        case "job": w.callIt("scs.from_job")
        case "project": w.callIt("scs.from_project")
        default: w.callIt("scs.from_last")
        }
    }

    @ViewBuilder private var loadedStrip: some View {
        if let heads = request.plan.proposal?.heads, !heads.isEmpty {
            HStack(spacing: 12) {
                Text(verbatim: w.callIt("scs.eyebrow_loaded", ["printer": .string(request.printer)]))
                    .foregroundStyle(.secondary)
                ForEach(heads, id: \.slot) { h in
                    HStack(spacing: 4) {
                        swatch(h.hex)
                        Text(verbatim: headLabel(h.slot, h.hex, h.material))
                    }
                }
            }
            .font(.caption)
        }
    }

    @ViewBuilder private func rowCells(_ row: SliceChoiceState.Row) -> some View {
        let f = row.filament
        GridRow {
            HStack(spacing: 6) {
                swatch(f.colour)
                Text(verbatim: spool(f.colour, f.type))
            }
            .gridColumnAlignment(.trailing)
            Picker(selection: Binding(get: { row.head ?? -1 },
                                      set: { if $0 >= 0 { chosen[row.index] = $0 } })) {
                if row.head == nil {
                    Text(verbatim: w.callIt("scs.choose_head", ["spool": .string(spool(f.colour, f.type))])).tag(-1)
                }
                ForEach(row.options, id: \.head) { o in
                    Text(verbatim: headLabel(o.head, o.hex, o.material)
                         + (o.taken ? " · " + w.callIt("scs.taken") : ""))
                        .tag(o.head)
                        .selectionDisabled(o.taken)
                }
            } label: { EmptyView() }
            .labelsHidden()
            .fixedSize()
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityLabel(Text(verbatim: w.callIt("scs.choose_head", ["spool": .string(spool(f.colour, f.type))])))
        }
        GridRow {
            Color.clear.frame(width: 1, height: 1)
            status(row).frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.bottom, 6)
    }

    @ViewBuilder private func status(_ row: SliceChoiceState.Row) -> some View {
        let f = row.filament
        switch row.status {
        case .same:
            line("checkmark", w.callIt("scs.ok_same"), Khayt.done)
        case .substitute:
            let h = row.options.first { $0.head == row.head }
            VStack(alignment: .leading, spacing: 2) {
                line("exclamationmark", w.callIt("scs.sub_line", ["to": .string(spool(h?.hex ?? "", h?.material ?? "")),
                                                                  "from": .string(spool(f.colour, f.type))]), Khayt.attention)
                if !saveToJob {
                    Text(verbatim: w.callIt("scs.sub_banner_hint", ["from": .string(spool(f.colour, f.type))]))
                        .font(.caption).foregroundStyle(Khayt.attention).padding(.leading, 18)
                }
            }
        case .none:
            line("xmark", w.callIt("scs.no_head", ["spool": .string(spool(f.colour, f.type))]), Khayt.late)
        }
    }

    private func line(_ symbol: String, _ text: String, _ colour: Color) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: symbol).imageScale(.small)
            Text(verbatim: text).fixedSize(horizontal: false, vertical: true)
        }
        .font(.caption)
        .foregroundStyle(colour)
    }

    private func swatch(_ hex: String?) -> some View {
        Circle()
            .fill(hex.flatMap(Self.colour) ?? .clear)
            .overlay(Circle().strokeBorder(.secondary.opacity(hex.flatMap(Self.colour) == nil ? 0.6 : 0.3),
                                           style: StrokeStyle(lineWidth: 1, dash: hex.flatMap(Self.colour) == nil ? [2] : [])))
            .frame(width: 10, height: 10)
    }

    /// "Black PLA SnapSpeed": the colour named (never a hex) and the material,
    /// as the send's own sentences say it (`spoolName` on the desktop).
    private func spool(_ hex: String, _ material: String) -> String {
        Self.spool(hex, material, names: request.colourNames, words: w)
    }

    static func spool(_ hex: String, _ material: String, names: [String: String], words: Words) -> String {
        guard let name = names[hex.uppercased()], !name.isEmpty else { return material }
        return words.callIt("slicer.head_spool", ["colour": .string(name), "material": .string(material)])
            .trimmingCharacters(in: .whitespaces)
    }

    private func headLabel(_ slot: Int, _ hex: String?, _ material: String?) -> String {
        w.callIt("scs.head_opt", ["n": .number(Double(slot + 1)), "spool": .string(spool(hex ?? "", material ?? ""))])
    }

    static func colour(_ hex: String) -> Color? {
        let h = hex.trimmingCharacters(in: CharacterSet(charactersIn: "# "))
        guard h.count >= 6, let v = UInt32(h.prefix(6), radix: 16) else { return nil }
        return Color(red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255,
                     blue: Double(v & 0xFF) / 255)
    }
}
