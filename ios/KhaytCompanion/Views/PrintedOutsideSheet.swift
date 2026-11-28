import SwiftUI

/// "Printed outside Khayt" from a job (Mac #2751, Figma page 29 frame 6):
/// choose the printer, then the print from its own history, then Keep. The
/// Mac or desktop reads the history and does the one write
/// (`PrintedOutside`); this sheet only asks and shows.
struct PrintedOutsideSheet: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss

    let order: QueueOrder
    let machines: [MachineInfo]
    /// After a keep: the page re-reads the job.
    let onKept: () async -> Void

    @State private var machineId: String?
    @State private var history: PrintedOutside.History?
    @State private var chosen: String?
    @State private var finish = false
    @State private var saving = false
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                PrintedOutsideContent(order: order, printers: PrintedOutside.printers(machines),
                                      machineId: machineId, history: history, chosen: chosen,
                                      finish: $finish, saving: saving, problem: problem,
                                      onPrinter: { pick($0) }, onPrint: { chosen = $0; problem = nil },
                                      onKeep: { Task { await keep() } })
                    .padding(16)
            }
            .background(KhaytDesign.ground)
            .navigationTitle(L10n.tr("outside.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.tr("common.cancel")) { dismiss() }.disabled(saving)
                }
            }
        }
        .task {
            // The printer the job names, when it keeps a history; otherwise
            // the only one there is.
            let printers = PrintedOutside.printers(machines)
            let start = printers.first { $0.id == order.machineId } ?? (printers.count == 1 ? printers.first : nil)
            if let start { pick(start.id) }
        }
    }

    private func pick(_ id: String) {
        guard id != machineId else { return }
        machineId = id
        chosen = nil
        history = nil
        problem = nil
        Task {
            let answer = await api.printerHistory(machineId: id)
            if machineId == id { history = answer }
        }
    }

    private func keep() async {
        guard let machineId, let chosen, !saving else { return }
        saving = true
        defer { saving = false }
        switch await api.keepPrintedOutside(orderId: order.id, machineId: machineId, historyId: chosen,
                                            finish: finish && PrintedOutside.offersFinish(status: order.status)) {
        case .kept:
            CompanionHaptics.success()
            await onKept()
            dismiss()
        case .notServed:
            problem = L10n.tr("outside.not_served")
            CompanionHaptics.warning()
        case .refused(let why):
            problem = why
            CompanionHaptics.warning()
        case .unreachable:
            problem = L10n.tr("outside.unreachable")
            CompanionHaptics.warning()
        }
    }
}

/// The sheet's content, on its own so it can be rendered and checked:
/// plain stacks, no `Form` or `Picker`, which `ImageRenderer` cannot draw.
struct PrintedOutsideContent: View {
    let order: QueueOrder
    let printers: [MachineInfo]
    let machineId: String?
    /// Nil while it is being read.
    let history: PrintedOutside.History?
    let chosen: String?
    @Binding var finish: Bool
    var saving = false
    var problem: String?
    let onPrinter: (String) -> Void
    let onPrint: (String) -> Void
    let onKeep: () -> Void

    private var machine: MachineInfo? { printers.first { $0.id == machineId } }
    private var machineName: String { PrintedOutside.isolated(machine.map { $0.name ?? $0.id } ?? "—") }
    private var prints: [PrintedOutside.Print] {
        if case .prints(let p)? = history { return p } else { return [] }
    }
    private var chosenPrint: PrintedOutside.Print? { prints.first { $0.id == chosen } }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(L10n.format("outside.for", PrintedOutside.isolated(order.displayTitle)))
                .font(.khayt(14, relativeTo: .subheadline))
                .foregroundStyle(KhaytDesign.note)
                .fixedSize(horizontal: false, vertical: true)
            if printers.isEmpty {
                note(L10n.tr("outside.no_printer"), tone: KhaytDesign.attention, icon: "exclamationmark.triangle.fill")
            } else {
                printerCard
                if machine != nil { historyCard }
                if let chosenPrint { optionsCard(chosenPrint) }
                note(L10n.tr("outside.note"), tone: KhaytDesign.note, icon: "info.circle")
                if let problem { note(problem, tone: KhaytDesign.late, icon: "exclamationmark.triangle.fill") }
                Button(action: onKeep) {
                    Text(L10n.tr("outside.keep"))
                        .font(.khayt(16, .semibold, relativeTo: .headline))
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .foregroundStyle(.white)
                        .background(chosenPrint == nil || saving ? KhaytDesign.note.opacity(0.5) : KhaytDesign.brand,
                                    in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(chosenPrint == nil || saving)
            }
        }
    }

    private var printerCard: some View {
        card(title: L10n.tr("outside.printer")) {
            ForEach(printers) { m in
                choice(selected: m.id == machineId, action: { onPrinter(m.id) }) {
                    Text(m.name ?? m.id).foregroundStyle(KhaytDesign.ink)
                }
            }
        }
    }

    @ViewBuilder
    private var historyCard: some View {
        card(title: L10n.format("outside.on", machineName)) {
            switch history {
            case nil:
                line(L10n.format("outside.reading", machineName), tone: KhaytDesign.note)
            case .prints(let list) where list.isEmpty:
                line(L10n.format("outside.empty", machineName), tone: KhaytDesign.note)
            case .prints(let list):
                ForEach(list) { p in
                    choice(selected: p.id == chosen, action: { onPrint(p.id) }) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(p.filename ?? p.id)
                                .font(.khayt(14.5, .medium, relativeTo: .subheadline))
                                .foregroundStyle(KhaytDesign.ink)
                                .lineLimit(2)
                            Text(p.line())
                                .font(.khayt(12.5, relativeTo: .footnote).monospacedDigit())
                                .foregroundStyle(KhaytDesign.note)
                            if let size = p.timelapse?.sizeBytes {
                                Label(L10n.format("outside.lapse", PrintedOutside.isolated(PrintedOutside.size(size))), systemImage: "video")
                                    .font(.khayt(12.5, .medium, relativeTo: .footnote))
                                    .foregroundStyle(KhaytDesign.brand)
                            }
                        }
                    }
                }
            case .notServed:
                line(L10n.tr("outside.not_served"), tone: KhaytDesign.attention)
            case .unreadable(let why):
                line(L10n.format("outside.unreadable", machineName, PrintedOutside.isolated(why)), tone: KhaytDesign.late)
            case .unreachable:
                line(L10n.tr("outside.unreachable"), tone: KhaytDesign.late)
            }
        }
    }

    private func optionsCard(_ print: PrintedOutside.Print) -> some View {
        card(title: nil) {
            if print.timelapse != nil {
                // The server keeps it when the job has none: said, not asked.
                VStack(alignment: .leading, spacing: 4) {
                    Label(L10n.tr("outside.keep_lapse"), systemImage: "checkmark.circle.fill")
                        .font(.khayt(14.5, .medium, relativeTo: .subheadline))
                        .foregroundStyle(KhaytDesign.ink)
                    Text(L10n.format("outside.keep_lapse_hint", machineName))
                        .font(.khayt(12.5, relativeTo: .footnote))
                        .foregroundStyle(KhaytDesign.note)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 14).padding(.vertical, 12)
            }
            if PrintedOutside.offersFinish(status: order.status) {
                if print.timelapse != nil { Divider().overlay(KhaytDesign.hairline) }
                // A box, as on the Mac (and a `Toggle` is a placeholder to
                // `ImageRenderer`, so the shots could not show it).
                Button { finish.toggle() } label: {
                    HStack(spacing: 12) {
                        Image(systemName: finish ? "checkmark.square.fill" : "square")
                            .foregroundStyle(finish ? KhaytDesign.brand : KhaytDesign.note)
                        Text(L10n.tr("outside.mark_finished"))
                            .font(.khayt(14.5, .medium, relativeTo: .subheadline))
                            .foregroundStyle(KhaytDesign.ink)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 14).frame(minHeight: 48)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(saving)
                .accessibilityAddTraits(finish ? .isSelected : [])
            }
        }
    }

    // MARK: - Pieces

    private func card<C: View>(title: String?, @ViewBuilder content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if let title {
                JobRegionTitle(text: title)
                    .padding(.horizontal, 14).padding(.vertical, 12)
                Divider().overlay(KhaytDesign.hairline)
            }
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(KhaytDesign.surface)
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(KhaytDesign.hairline, lineWidth: 1))
    }

    private func choice<L: View>(selected: Bool, action: @escaping () -> Void, @ViewBuilder label: () -> L) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(selected ? KhaytDesign.brand : KhaytDesign.note)
                label()
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14).padding(.vertical, 10)
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(saving)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func line(_ text: String, tone: Color) -> some View {
        Text(text)
            .font(.khayt(13.5, relativeTo: .subheadline))
            .foregroundStyle(tone)
            .fixedSize(horizontal: false, vertical: true)
            .padding(14)
    }

    private func note(_ text: String, tone: Color, icon: String) -> some View {
        Label {
            Text(text).fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: icon)
        }
        .font(.khayt(12.5, relativeTo: .footnote))
        .foregroundStyle(tone)
    }
}
