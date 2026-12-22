import SwiftUI
import KhaytCore

/// "Printed outside Khayt" (page 29, frame 6): which printer, which print from
/// its own history, keep its time-lapse, mark the job finished. See
/// `Shop+PrintedOutside.swift` for what is read and what is written.
struct PrintedOutsideSheet: View {
    static let width: CGFloat = 520

    let shop: Shop
    let subject: Shop.PendingHold
    /// A capture's stand-ins: the printer and its prints, read from nowhere.
    var pretend: (machineId: String, prints: [OutsidePrint])? = nil

    @Environment(\.photographFlat) private var flat
    @State private var machineId = ""
    @State private var prints: [OutsidePrint]?
    @State private var problem: String?
    @State private var chosen: String?
    @State private var keepLapse = true
    @State private var markFinished = true
    @State private var saving = false
    @State private var started = false

    private var job: Order? { shop.orders.first { $0.id == subject.id } }
    /// A capture's printer stands in for one that keeps a history: the
    /// sample's machines have no connection.
    private var printers: [Machine] {
        if let pretend { return shop.machines.filter { $0.id == pretend.machineId } }
        return shop.historyPrinters
    }
    private var machine: Machine? { printers.first { $0.id == machineId } }
    private var picked: OutsidePrint? { prints?.first { $0.id == chosen } }
    /// Already past printing: there is nothing to finish.
    private var finishedAlready: Bool { ["post", "qc", "completed"].contains(job?.status ?? "") }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(shop.words.callIt("mac.outside_title")).font(TypeScale.title())
            Text(shop.words.callIt("mac.outside_for", ["job": .string(subject.project)]))
                .font(TypeScale.body()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            if printers.isEmpty {
                Text(shop.words.callIt("mac.outside_no_printer"))
                    .font(TypeScale.body()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                HStack(spacing: 10) {
                    Text(shop.words.callIt("mac.outside_printer")).foregroundStyle(.secondary)
                    Picker("", selection: $machineId) {
                        ForEach(printers) { m in Text(verbatim: m.name).tag(m.id) }
                    }
                    .labelsHidden().fixedSize()
                }
                printList
                if let picked, picked.lapse != nil, let machine {
                    VStack(alignment: .leading, spacing: 2) {
                        Toggle(shop.words.callIt("mac.outside_keep_lapse"), isOn: $keepLapse).toggleStyle(.checkbox)
                        Text(shop.words.callIt("mac.outside_keep_lapse_hint", ["machine": .string(machine.name)]))
                            .font(TypeScale.caption()).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                if !finishedAlready {
                    Toggle(shop.words.callIt("mac.outside_mark_finished"), isOn: $markFinished).toggleStyle(.checkbox)
                }
                Text(shop.words.callIt("mac.outside_note"))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack {
                Spacer()
                SaveProblem(text: shop.moveProblem)
                Button(shop.words.callIt("common.cancel")) { shop.clearQuestion() }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("mac.outside_keep"), action: keep)
                    .keyboardShortcut(.defaultAction)
                    .disabled(picked == nil || machine == nil || saving)
            }
        }
        .padding(18)
        .frame(width: Self.width)
        .onAppear {
            guard !started else { return }
            started = true
            if let pretend {
                machineId = pretend.machineId; prints = pretend.prints; chosen = pretend.prints.first?.id
                return
            }
            // The printer the job names, when it keeps a history; else the first that does.
            let named = job?.machineId ?? ""
            machineId = printers.contains(where: { $0.id == named }) ? named : (printers.first?.id ?? "")
        }
        .task(id: machineId) { await read() }
    }

    /// The printer's prints, one row each; the chosen one is the print kept.
    @ViewBuilder private var printList: some View {
        if let machine {
            Text(shop.words.callIt("mac.outside_on", ["machine": .string(machine.name)]).uppercased())
                .font(TypeScale.caption(weight: .semibold)).foregroundStyle(.secondary)
        }
        if let problem {
            Label(problem, systemImage: "exclamationmark.triangle")
                .font(TypeScale.body()).foregroundStyle(Khayt.attention)
                .fixedSize(horizontal: false, vertical: true)
        } else if let prints {
            if prints.isEmpty, let machine {
                Text(shop.words.callIt("mac.outside_empty", ["machine": .string(machine.name)]))
                    .font(TypeScale.body()).foregroundStyle(.secondary)
            } else {
                // At most `outsideHistoryLimit` rows, and capped besides: a
                // sheet cannot be moved, so it must never outgrow the screen.
                let rows = VStack(spacing: 6) {
                    ForEach(prints) { p in row(p) }
                }
                if flat { rows } else { ScrollView { rows }.frame(maxHeight: 260) }
            }
        } else if let machine {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(shop.words.callIt("mac.outside_reading", ["machine": .string(machine.name)]))
                    .font(TypeScale.body()).foregroundStyle(.secondary)
            }
        }
    }

    private func row(_ p: OutsidePrint) -> some View {
        let on = chosen == p.id
        return Button { chosen = p.id } label: {
            HStack(spacing: 10) {
                Image(systemName: on ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(on ? Color.accentColor : .secondary)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: p.filename).lineLimit(1).truncationMode(.middle)
                    Text(Self.line(p, shop.words)).font(TypeScale.caption()).foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                if let lapse = p.lapse {
                    Text(shop.words.callIt("mac.outside_lapse", ["size": .string(TimelapseLine.size(lapse.bytes, shop.words))]))
                        .font(TypeScale.caption()).foregroundStyle(Khayt.done)
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 8).fill(on ? Color.accentColor.opacity(0.08) : Color.clear))
            .overlay(RoundedRectangle(cornerRadius: 8)
                .strokeBorder(on ? Color.accentColor : Color.secondary.opacity(0.3), lineWidth: on ? 1.5 : 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// "Finished 28 Nov 2026, 22:58 · 18 min", in the shop's words and digits.
    static func line(_ p: OutsidePrint, _ words: Words) -> String {
        let key = switch p.status {
        case "completed": "mac.outside_finished"
        case "cancelled": "mac.outside_cancelled"
        default: "mac.outside_stopped"
        }
        // The book's calendar and the shop's digits (`Words.say`).
        let when = p.endedAt.map { words.say($0, Date.FormatStyle(date: .abbreviated, time: .shortened)) } ?? ""
        let time = p.seconds.map { PrinterWatch.spell($0, words) } ?? ""
        return words.callIt(key, ["when": .string(when), "time": .string(time)])
    }

    private func read() async {
        guard pretend == nil, let machine else { return }
        prints = nil; problem = nil; chosen = nil
        do {
            let found = try await shop.outsidePrints(on: machine)
            guard machine.id == machineId else { return }
            prints = found
            chosen = found.first?.id
        } catch {
            guard machine.id == machineId else { return }
            problem = shop.words.callIt("mac.outside_unreadable",
                                        ["machine": .string(machine.name), "why": .string(PrinterWatch.say(error, shop.words))])
        }
    }

    private func keep() {
        guard let picked, let machine else { return }
        saving = true
        let finish = markFinished && !finishedAlready
        let lapse = keepLapse
        Task {
            await shop.keepOutsidePrint(subject.id, machine: machine, print: picked, keepLapse: lapse, markFinished: finish)
            saving = false
        }
    }
}
