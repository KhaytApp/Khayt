import SwiftUI
import KhaytCore

/// A job's milestones (iPhone parity 5a, signed frame 397:2 · B): each part
/// of the price, asked for with its own proforma. The phone-sized form of the
/// Mac's MilestonesSheet, on the same KhaytCore rules.
struct MilestonesSheet: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss

    let order: QueueOrder
    let currency: String?

    @State private var price: Double = 0
    @State private var rows: [Milestone] = []
    @State private var adding = false
    @State private var open: OpenMilestone?

    private var planned: Double { rows.reduce(0) { $0 + $1.amount } }
    private var plannedPercent: Double { rows.reduce(0) { $0 + $1.percentage } }
    /// The parts do not come to the price (to the cent).
    private var off: Bool { !rows.isEmpty && abs(planned - price) > 0.005 }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    if rows.isEmpty {
                        Text(L10n.tr("milestones.empty"))
                            .font(.khayt(14, relativeTo: .subheadline))
                            .foregroundStyle(KhaytDesign.textDim)
                    }
                    ForEach(rows) { row in
                        Button { open = OpenMilestone(id: row.id) } label: { line(row) }
                            .buttonStyle(.plain)
                    }
                    if !rows.isEmpty {
                        HStack(alignment: .firstTextBaseline) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(L10n.tr("milestones.planned")).font(.khayt(15, .semibold, relativeTo: .body))
                                Text(Self.percent(plannedPercent)).font(.khayt(12.5, relativeTo: .caption))
                                    .foregroundStyle(KhaytDesign.textDim)
                            }
                            Spacer()
                            Text(Money.text(planned, currency))
                                .font(.khayt(14, .semibold, relativeTo: .body).monospacedDigit())
                                .foregroundStyle(off ? KhaytDesign.late : KhaytDesign.ok)
                        }
                        if off {
                            Text(L10n.format("milestones.off_price", Money.text(planned, currency), Money.text(price, currency)))
                                .font(.khayt(12.5, relativeTo: .caption))
                                .foregroundStyle(KhaytDesign.late)
                        }
                    }
                } header: {
                    Text(verbatim: [order.displayTitle, Money.text(price, currency)].joinedLine())
                } footer: {
                    Text(L10n.tr("milestones.footer"))
                }
                Section {
                    Button { adding = true } label: {
                        Label(L10n.tr("milestones.add"), systemImage: "plus.circle.fill")
                    }
                    .disabled(!api.canWrite || price <= 0)
                }
            }
            .navigationTitle(L10n.tr("milestones.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } }
            }
            .task {
                reload()
                #if DEBUG
                switch UserDefaults.standard.string(forKey: "KhaytMilestones") {
                case "add": adding = true
                case "detail": if rows.count > 1 { open = OpenMilestone(id: rows[1].id) }
                default: break
                }
                #endif
            }
            .sheet(isPresented: $adding, onDismiss: reload) {
                AddMilestoneSheet(orderId: order.id, price: price, currency: currency, left: max(0, 100 - plannedPercent))
                    .presentationDetents([.medium, .large])
            }
            .navigationDestination(item: $open) { which in
                if let row = rows.first(where: { $0.id == which.id }) {
                    MilestoneDetail(orderId: order.id, milestone: row, currency: currency) { _ in reload() }
                }
            }
        }
    }

    private func reload() {
        let now = api.milestones(orderId: order.id)
        price = now.price
        rows = now.rows
    }

    private func line(_ row: Milestone) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(row.label).font(.khayt(15, .medium, relativeTo: .body)).lineLimit(1)
                Text(Self.sub(row)).font(.khayt(12.5, relativeTo: .caption)).foregroundStyle(KhaytDesign.textDim)
            }
            Spacer()
            Text(Money.text(row.amount, currency)).font(.khayt(14, .medium, relativeTo: .body).monospacedDigit())
            Image(systemName: "chevron.forward").font(.caption).foregroundStyle(.tertiary)
        }
        .contentShape(Rectangle())
    }

    /// "30% · proforma 1 Dec 2026", "40% · due 15 Dec 2026", "30% · not asked for yet".
    static func sub(_ row: Milestone) -> String {
        var bits = [percent(row.percentage)]
        if let day = row.issuedAt, !day.isEmpty {
            bits.append(L10n.format("milestones.asked_on", BookDayText.shown(day)))
        }
        if let due = row.dueDate, Milestones.isDay(due) {
            bits.append(L10n.format("milestones.due_on", BookDayText.shown(due)))
        }
        if bits.count == 1 { bits.append(L10n.tr("milestones.not_asked")) }
        return bits.joined(separator: " · ")
    }

    static func percent(_ p: Double) -> String {
        (p / 100).formatted(.percent.locale(L10n.locale).precision(.fractionLength(0...2)))
    }
}

/// Which milestone's page is open (by id: `Milestone` is not Hashable).
struct OpenMilestone: Identifiable, Hashable {
    let id: String
}

/// Add a milestone (frame 397:2 · C). The amount starts at the percentage of
/// the price, to the cent, and follows it until it is typed over.
struct AddMilestoneSheet: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss

    let orderId: String
    let price: Double
    let currency: String?
    /// What is left of 100%: where the percentage starts.
    let left: Double

    @State private var label = ""
    @State private var percent = ""
    @State private var amount = ""
    /// Typed over: the amount no longer follows the percentage.
    @State private var amountTyped = false
    @State private var saving = false
    @State private var failed = false

    private var pct: Double? { SpoolDraft.price(percent) }
    private var value: Double? { SpoolDraft.price(amount) }
    private var valid: Bool {
        !label.trimmingCharacters(in: .whitespaces).isEmpty && (pct ?? 0) > 0 && (pct ?? 0) <= 100 && (value ?? 0) > 0
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    V2FieldCard {
                        V2Field(label: L10n.tr("milestones.label")) {
                            TextField(L10n.tr("milestones.label"), text: $label,
                                      prompt: .hint(L10n.tr("milestones.label.placeholder")))
                                .font(.khayt(16, relativeTo: .body))
                        }
                        V2Field(label: L10n.tr("milestones.percent")) {
                            TextField(L10n.tr("milestones.percent"), text: $percent, prompt: .hint("50"))
                                .keyboardType(.decimalPad)
                                .font(.khayt(16, relativeTo: .body).monospacedDigit())
                                .onChange(of: percent) { _, _ in follow() }
                        }
                        V2Field(label: L10n.format("milestones.amount", currency ?? ""), last: true) {
                            TextField(L10n.tr("milestones.amount.plain"), text: Binding(get: { amount }, set: {
                                amount = $0; amountTyped = true
                            }), prompt: .hint("0.00"))
                                .keyboardType(.decimalPad)
                                .font(.khayt(16, relativeTo: .body).monospacedDigit())
                        }
                    }
                    V2Note(text: L10n.format("milestones.amount.hint", MilestonesSheet.percent(pct ?? 0),
                                             Money.text(price, currency)))
                    if failed { V2Note(text: L10n.tr("milestones.not_saved"), tone: KhaytDesign.late) }
                    V2PrimaryButton(title: L10n.tr("milestones.add.confirm"), busy: saving, disabled: !valid) {
                        Task { await save() }
                    }
                    .padding(.top, 4)
                }
                .padding(16)
            }
            .editsShop()
            .scrollDismissesKeyboard(.interactively)
            .background(KhaytDesign.ground.ignoresSafeArea())
            .navigationTitle(L10n.tr("milestones.add"))
            .navigationBarTitleDisplayMode(.inline)
            .guardsUnsavedChanges([label, percent, amount], cancel: "common.cancel")
            .onAppear {
                // What is left of 100%; nothing when the parts already make it.
                if left > 0.005 { percent = Self.plain(left); follow() }
            }
        }
    }

    private func follow() {
        guard !amountTyped, let pct else { return }
        amount = String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"), Milestones.amount(percent: pct, of: price))
    }

    static func plain(_ n: Double) -> String {
        n.formatted(.number.locale(Locale(identifier: "en_US_POSIX")).grouping(.never).precision(.fractionLength(0...2)))
    }

    private func save() async {
        guard let pct, let value else { return }
        saving = true
        defer { saving = false }
        if await api.addMilestone(orderId: orderId, label: label, percentage: pct, amount: value) {
            CompanionHaptics.success()
            dismiss()
        } else {
            failed = true
            CompanionHaptics.warning()
        }
    }
}

/// One milestone (frame 397:2 · E): its proforma, when it is due, and
/// removing it. Removing asks first, and warns when its proforma went out
/// (`Milestones.removal`, the rule all three apps share).
struct MilestoneDetail: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss

    let orderId: String
    let milestone: Milestone
    let currency: String?
    /// Called after a change; `true` when the proforma was opened.
    let changed: (Bool) -> Void

    @State private var due = Date()
    @State private var hasDue = false
    @State private var removing = false
    @State private var failed = false

    var body: some View {
        List {
            Section {
                HStack {
                    Text(MilestonesSheet.percent(milestone.percentage)).foregroundStyle(KhaytDesign.textDim)
                    Spacer()
                    Text(Money.text(milestone.amount, currency)).font(.khayt(15, .semibold, relativeTo: .body).monospacedDigit())
                }
                NavigationLink {
                    MilestoneProformaPage(orderId: orderId, milestoneId: milestone.id, label: milestone.label)
                        .onDisappear { changed(true) }
                } label: {
                    Label(L10n.tr("milestones.proforma"), systemImage: "doc.text.below.ecg")
                }
                .disabled(!api.canWrite)
            } footer: {
                if let day = milestone.issuedAt, !day.isEmpty {
                    Text(L10n.format("milestones.asked_on.long", BookDayText.shown(day)))
                }
            }
            Section {
                DatePicker(L10n.tr("milestones.due"), selection: $due, displayedComponents: .date)
                    .environment(\.calendar, Calendar(identifier: .gregorian))
                    .onChange(of: due) { _, day in
                        hasDue = true
                        Task { await setDue(day) }
                    }
                if hasDue {
                    Button(L10n.tr("milestones.due.clear")) {
                        hasDue = false
                        Task { await setDue(nil) }
                    }
                }
            } footer: {
                VStack(alignment: .leading, spacing: 6) {
                    if failed { Text(L10n.tr("milestones.not_saved")).foregroundStyle(KhaytDesign.late) }
                    Text(L10n.tr("milestones.due.footer"))
                }
            }
            .disabled(!api.canWrite)
            Section {
                Button(L10n.tr("milestones.remove"), role: .destructive) { removing = true }
                    .disabled(!api.canWrite)
            }
        }
        .navigationTitle(milestone.label)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            if let d = BookDayText.date(milestone.dueDate) { due = d; hasDue = true }
        }
        .alert(Self.removeTitle(milestone), isPresented: $removing) {
            Button(L10n.tr("common.cancel"), role: .cancel) {}
            Button(L10n.tr("milestones.remove.confirm"), role: .destructive) {
                Task {
                    if await api.removeMilestone(orderId: orderId, milestone: milestone.id) {
                        changed(false)
                        dismiss()
                    } else {
                        failed = true
                        CompanionHaptics.warning()
                    }
                }
            }
        } message: {
            if let warning = Self.removeWarning(milestone) { Text(warning) }
        }
    }

    /// Not saved (the job or this part was deleted on another device): said,
    /// and the page stays with the day that was picked.
    private func setDue(_ day: Date?) async {
        failed = !(await api.setMilestoneDue(orderId: orderId, milestone: milestone.id, day: day))
        if failed { CompanionHaptics.warning() } else { changed(false) }
    }

    static func removeTitle(_ m: Milestone) -> String { L10n.format("milestones.remove.q", m.label) }

    /// Said only when its proforma went out (`Milestones.removal`).
    static func removeWarning(_ m: Milestone) -> String? {
        switch Milestones.removal(m) {
        case .allowed: return nil
        case .warn(let day): return L10n.format("milestones.remove.warn", BookDayText.shown(day))
        }
    }
}

/// A milestone's proforma (frame 397:2 · D): stamped as asked for, then the
/// paper, shared as a PDF.
struct MilestoneProformaPage: View {
    @EnvironmentObject private var api: KhaytAPIClient
    let orderId: String
    let milestoneId: String
    let label: String

    var body: some View {
        PaperPage(title: L10n.format("milestones.proforma.title", label), failure: InvoiceRefusal.failed.message,
                  mayShare: { await api.storeGate(orderId: orderId, act: .invoice) }) {
            switch await api.milestoneProforma(orderId: orderId, milestone: milestoneId) {
            case .refused(let why): return .refused(why.message)
            case .paper(let doc, let filename): return .paper(doc, filename: filename, wholePage: false, warning: nil)
            }
        }
    }
}
