import SwiftUI
import KhaytCore

/// A job's payment plan on the S1 rule (signed for Turki by Dev Hub, Dec 9:
/// iPhone Figma 408:3 · B–G; the desktop's 108:1593/1688, rules 108:1783).
///
/// The sheet holds the rows as a draft, as the desktop dialog does, and asks
/// the shared rule (`lib/payment-plan.js`, `BookWriter.planSheet`) after every
/// change: what each row is, what is owed, and whether Save would be taken.
/// Nothing is written until Save, Mark paid or Record payment. A paid row is
/// locked: no edit, no remove, no untick.
struct PaymentPlanSheet: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss

    let orderId: String
    let onChanged: () async -> Void

    @State private var sheet: PlanSheetState?
    @State private var rows: [PlanRow] = []
    /// The plan as last read: a write is refused if its unpaid rows moved since.
    @State private var opened: [PlanRow] = []
    /// The plan read: the baseline.
    @State private var planRead = false
    @State private var busy = false
    @State private var problem: String?
    @State private var replacing = false
    @State private var editing: PlanRow?
    @State private var recording: PlanRow?
    @State private var refused: String?
    /// A plan from before Khayt kept its starting point (`instalmentBase`):
    /// asked first, as the desktop asks (`ppd.no_base_q`, #3192 review),
    /// never set silently. The action waits on the answer.
    @State private var baseAsk: BaseAsk?

    private enum BaseAsk: Identifiable {
        case cover(PlanRow), record(PlanRow)
        var id: String { switch self { case .cover(let r): "c" + r.id; case .record(let r): "r" + r.id } }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let sheet {
                        Text(Self.fill("plan.owed_line", ["job": sheet.jobLine, "owed": money(sheet.view.owedNow)]))
                            .font(.khayt(13.5, relativeTo: .subheadline))
                            .foregroundStyle(KhaytDesign.note)
                        content(sheet)
                    } else if let problem {
                        V2Note(text: problem, tone: KhaytDesign.late)
                    } else {
                        ProgressView().frame(maxWidth: .infinity)
                    }
                }
                .padding(16)
            }
            .editsShop()
            .background(KhaytDesign.ground.ignoresSafeArea())
            .navigationTitle(L10n.tr("ppd.title"))
            .navigationBarTitleDisplayMode(.inline)
            .guardsUnsavedChanges(rows, ready: planRead, cancel: "common.cancel")
            .confirmationDialog(L10n.tr("inst.replace_q"), isPresented: $replacing, titleVisibility: .visible) {
                Button(L10n.tr("ppd.monthly"), role: .destructive) { Task { await monthly() } }
            }
            .sheet(item: $editing) { row in
                PlanRowEditor(row: row, currency: sheet?.currency) { edited in
                    if let i = rows.firstIndex(where: { $0.id == edited.id }) { rows[i] = edited }
                    Task { await judge() }
                }
            }
            .sheet(item: $recording) { row in
                PlanRowRecorder(row: row, part: sheet?.state(of: row)?.part ?? 0, owedNow: sheet?.view.owedNow,
                                places: sheet?.places ?? 2, currency: sheet?.currency) { method, day in
                    await record(row, method: method, paidAt: day)
                }
            }
            .confirmationDialog(baseQuestion, isPresented: Binding(get: { baseAsk != nil }, set: { if !$0 { baseAsk = nil } }),
                                titleVisibility: .visible) {
                Button(L10n.tr("ppd.no_base_ok")) {
                    switch baseAsk {
                    case .cover(let row)?: Task { await cover(row) }
                    case .record(let row)?: recording = row
                    case nil: break
                    }
                    baseAsk = nil
                }
                Button(L10n.tr("common.cancel"), role: .cancel) { baseAsk = nil }
            }
            .alert(L10n.tr("ppd.record"), isPresented: Binding(get: { refused != nil }, set: { if !$0 { refused = nil } })) {
                Button(L10n.tr("common.close"), role: .cancel) {}
            } message: { Text(refused ?? "") }
            .task { await load(); planRead = true }
        }
    }

    // MARK: - The plan

    @ViewBuilder
    private func content(_ s: PlanSheetState) -> some View {
        Text(L10n.tr("plan.payments").uppercased() + " · \(rows.count)" + (s.overOwed ? " · " + L10n.tr("plan.too_much").uppercased() : ""))
            .font(.khayt(10.5, .semibold, relativeTo: .caption2))
            .foregroundStyle(s.overOwed ? KhaytDesign.late : KhaytDesign.note)
        if rows.isEmpty {
            V2Note(text: L10n.tr("ppd.empty"))
        }
        ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
            rowCard(row, index: index, s)
        }
        // Half the job's smallest unit (#3239 review): 0.003 dinar recorded outside the plan is said.
        if s.view.unallocated >= PaymentPlanRules.halfUnit(s.places) {
            Text(Self.fill("ppd.outside", ["amount": money(s.view.unallocated)]))
                .font(.khayt(12.5, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
        }
        Text(s.refusal ?? Self.fill("ppd.adds_up", ["open": money(s.open), "owed": money(s.view.owedNow)]))
            .font(.khayt(12.5, .medium, relativeTo: .caption))
            .foregroundStyle(s.refusal == nil ? KhaytDesign.done : KhaytDesign.late)
            .fixedSize(horizontal: false, vertical: true)
        if s.overOwed {
            V2PrimaryButton(title: L10n.tr("plan.trim"), busy: busy) { Task { await trim() } }
        }
        HStack(spacing: 8) {
            pill(L10n.tr("ppd.monthly")) {
                if rows.contains(where: { !$0.paid }) { replacing = true } else { Task { await monthly() } }
            }
            pill(L10n.tr("ppd.add")) {
                let row = PlanRow(id: BookWriter.lanId("INS") + "-\(rows.count)", amount: 0, dueDate: "")
                rows.append(row)
                editing = row
            }
        }
        if let problem { V2Note(text: problem, tone: KhaytDesign.late) }
        HStack(alignment: .bottom, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(L10n.tr("ppd.left")).font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
                Text(money(s.stillToCollect)).font(.khayt(18, .semibold, relativeTo: .title3).monospacedDigit())
                    .foregroundStyle(KhaytDesign.ink)
            }
            Spacer(minLength: 8)
            Button { Task { await save() } } label: {
                Text(L10n.tr("common.save")).font(.khayt(15, .semibold, relativeTo: .body))
                    .padding(.horizontal, 22).frame(minHeight: 46)
            }
            .buttonStyle(.borderedProminent)
            .disabled(busy || s.refusal != nil)
        }
        .padding(.top, 6)
    }

    private func rowCard(_ row: PlanRow, index: Int, _ s: PlanSheetState) -> some View {
        let state = s.state(of: row)
        let reopened = state?.reopened == true
        let locked = row.paid && !reopened
        let covered = state?.state == "covered"
        return HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text("\(index + 1) · " + Self.fill("ppd.due", ["date": DueDateParser.display(row.dueDate) ?? "—"]))
                    .font(.khayt(15, .semibold, relativeTo: .body))
                    .foregroundStyle(s.late(row) ? KhaytDesign.late : KhaytDesign.ink)
                Text(stateLine(row, covered: covered, reopened: reopened))
                    .font(.khayt(12.5, relativeTo: .caption))
                    .foregroundStyle(covered ? KhaytDesign.done : KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
                if !locked {
                    HStack(spacing: 14) {
                        if covered {
                            action(L10n.tr("ppd.cover")) {
                                if s.hasBase { Task { await cover(row) } } else { baseAsk = .cover(row) }
                            }
                        } else {
                            action(L10n.tr("ppd.record")) {
                                if s.hasBase { recording = row } else { baseAsk = .record(row) }
                            }
                        }
                        if !reopened {
                            action(L10n.tr("plan.edit")) { editing = row }
                            action(L10n.tr("common.remove"), tone: KhaytDesign.late) {
                                rows.removeAll { $0.id == row.id }
                                Task { await judge() }
                            }
                        }
                    }
                    .padding(.top, 2)
                }
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 2) {
                Text(money(row.amount)).font(.khayt(14.5, .medium, relativeTo: .body).monospacedDigit())
                    .foregroundStyle(locked ? KhaytDesign.note : KhaytDesign.ink)
                if locked {
                    Image(systemName: "lock.fill").font(.system(size: 11)).foregroundStyle(KhaytDesign.note)
                        .accessibilityLabel(L10n.tr("plan.locked"))
                }
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
        .accessibilityElement(children: .contain)
    }

    private func stateLine(_ row: PlanRow, covered: Bool, reopened: Bool) -> String {
        if covered { return L10n.tr("ppd.covered") }
        if reopened { return L10n.tr("ppd.reopened") }
        guard row.paid else { return row.note.isEmpty ? L10n.tr("ppd.not_paid") : L10n.tr("ppd.not_paid") + " · " + row.note }
        let day = DueDateParser.display(row.paidAt) ?? ""
        if row.recorded {
            return Self.fill("ppd.paid_recorded", ["date": day, "method": row.method.map { L10n.tr("pay.method.\($0)") } ?? ""])
        }
        return Self.fill("ppd.paid_legacy", ["date": day])
    }

    private func pill(_ title: String, _ act: @escaping () -> Void) -> some View {
        Button(action: act) {
            Text(title).font(.khayt(13.5, .semibold, relativeTo: .subheadline)).foregroundStyle(KhaytDesign.ink)
                .padding(.horizontal, 14).frame(minHeight: 40)
                .overlay(Capsule().stroke(KhaytDesign.hairline))
        }
        .buttonStyle(.plain)
        .disabled(busy)
    }

    private func action(_ title: String, tone: Color = KhaytDesign.brand, _ act: @escaping () -> Void) -> some View {
        Button(action: act) {
            Text(title).font(.khayt(13.5, .semibold, relativeTo: .subheadline)).foregroundStyle(tone)
                .frame(minHeight: 32)
        }
        .buttonStyle(.plain)
        .disabled(busy)
    }

    /// The starting point the save will set (`applyPlan`): what is paid, less
    /// what each paid row holds (`rowTaken`), as the desktop names it, so the
    /// figure asked is the one saved (#3242: a row collected short holds less),
    /// at applyPlan's own precision, a thousandth (#3245: at the job's places
    /// 700.005 less 400 asked 300.01 and saved 300.005).
    private var baseQuestion: String {
        let base = Self.noBaseFigure(paidAmount: sheet?.paidAmount ?? 0, rows: rows)
        return Self.fill("ppd.no_base_q", ["amount": money(base)])
    }

    /// The desktop dialog's `noBaseFigure`.
    static func noBaseFigure(paidAmount: Double, rows: [PlanRow]) -> Double {
        let paidRows = rows.filter(\.paid).reduce(0.0) { sum, row in
            guard case .object(let o) = row.json else { return sum }
            return sum + PaymentPlanRules.rowTaken(o)
        }
        return PaymentPlanRules.roundAt(max(0, paidAmount - paidRows), 3)
    }

    private func money(_ n: Double) -> String { Money.text(n, sheet?.currency, places: sheet?.places ?? 2) }

    /// The shared catalogue's `{name}` placeholders, filled.
    static func fill(_ key: String, _ values: [String: String]) -> String {
        values.reduce(L10n.tr(key)) { $0.replacingOccurrences(of: "{\($1.key)}", with: $1.value) }
    }

    // MARK: - Asking the rule

    private func load() async {
        do {
            let s = try await api.planSheet(orderId: orderId)
            rows = s.rows; opened = s.rows; sheet = s; problem = nil
        } catch { problem = KhaytAPIClient.say(error) }
    }

    /// The rule's verdict on the draft as it stands.
    private func judge() async {
        do { sheet = try await api.planSheet(orderId: orderId, rows: rows) } catch { problem = KhaytAPIClient.say(error) }
    }

    private func monthly() async {
        await run(write: false) { rows = try await api.monthlyRows(orderId: orderId, rows: rows) }
    }

    private func trim() async {
        await run(write: false) { rows = try await api.trimmedRows(orderId: orderId, rows: rows) }
    }

    private func save() async {
        await run(write: true) { try await api.savePlan(orderId: orderId, rows: rows, opened: opened) }
        if problem == nil { dismiss() }
    }

    private func cover(_ row: PlanRow) async {
        await run(write: true) { try await api.coverPlanRow(orderId: orderId, rows: rows, opened: opened, rowId: row.id) }
    }

    private func record(_ row: PlanRow, method: String, paidAt: String) async -> Bool {
        do {
            try await api.recordPlanRow(orderId: orderId, rows: rows, opened: opened, rowId: row.id, method: method, paidAt: paidAt)
            CompanionHaptics.success()
            await onChanged()
            await load()
            return true
        } catch {
            refused = KhaytAPIClient.say(error)
            CompanionHaptics.warning()
            return false
        }
    }

    private func run(write: Bool, _ work: () async throws -> Void) async {
        guard !busy else { return }
        busy = true; defer { busy = false }
        problem = nil
        do {
            try await work()
            if write {
                CompanionHaptics.success()
                await onChanged()
                await load()
            } else {
                await judge()
            }
        } catch {
            problem = KhaytAPIClient.say(error)
            CompanionHaptics.warning()
        }
    }
}

/// An unpaid row's amount, due date and note (frame B's Edit).
private struct PlanRowEditor: View {
    @Environment(\.dismiss) private var dismiss
    @State var row: PlanRow
    let currency: String?
    let done: (PlanRow) -> Void
    @State private var amount = ""
    @State private var due = Date()
    @State private var hasDue = false
    /// What it opened on is in place: the unsaved-changes baseline.
    @State private var started = false

    var body: some View {
        NavigationStack {
            ScrollView {
                V2FieldCard {
                    V2Field(label: L10n.tr("ppd.amount")) {
                        TextField(L10n.tr("ppd.amount"), text: $amount, prompt: .hint(L10n.tr("ppd.amount"))).keyboardType(.decimalPad)
                            .font(.khayt(15, relativeTo: .body).monospacedDigit())
                    }
                    V2Field(label: L10n.tr("ppd.due_date")) {
                        DatePicker(L10n.tr("ppd.due_date"), selection: $due, displayedComponents: .date)
                            .labelsHidden()
                            .environment(\.locale, L10n.locale)
                            .environment(\.calendar, Calendar(identifier: .gregorian))
                            .onChange(of: due) { _, _ in hasDue = true }
                    }
                    V2Field(label: L10n.tr("inst.note"), last: true) {
                        TextField(L10n.tr("inst.note"), text: $row.note, prompt: .hint(L10n.tr("inst.note"))).font(.khayt(15, relativeTo: .body))
                    }
                }
                .padding(16)
            }
            .background(KhaytDesign.ground.ignoresSafeArea())
            .navigationTitle(L10n.tr("plan.edit"))
            .navigationBarTitleDisplayMode(.inline)
            // A swipe or Cancel asks first once something was typed (release
            // review, Dec 18).
            .guardsUnsavedChanges([AnyHashable(amount), AnyHashable(row.note), AnyHashable(due)],
                                  ready: started, cancel: "common.cancel")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L10n.tr("common.done")) {
                        // Arabic-Indic digits and a grouping comma read as typed.
                        row.amount = PhoneCalculator.parse(amount) ?? 0
                        if hasDue { row.dueDate = BookWriter.localDay(due) }
                        done(row)
                        dismiss()
                    }
                }
            }
            .onAppear {
                defer { started = true }
                amount = row.amount > 0 ? BookWriter.keyFigure(row.amount) : ""
                if let d = DueDateParser.parse(row.dueDate) { due = d; hasDue = true }
            }
        }
        .presentationDetents([.medium])
    }
}

/// Record payment for one row (frame D): how and when it was paid. The money
/// is recorded as Record payment records it.
private struct PlanRowRecorder: View {
    @Environment(\.dismiss) private var dismiss
    let row: PlanRow
    let part: Double
    /// What the job can still take: the row records no more than this (`rowPayment`), so the title
    /// says what will be taken, not the row's figure (#3239 review: plan-chase p1 said 500, took 400).
    var owedNow: Double? = nil
    var places = 2
    let currency: String?
    let record: (String, String) async -> Bool
    @State private var method = "cash"
    @State private var day = Date()
    @State private var busy = false

    /// `rowPayment`'s figure: what is left of the row, never more than the job still owes.
    private var takes: Double {
        let left = PaymentPlanRules.roundAt(max(0, row.amount - part), places)
        guard let owedNow else { return left }
        return PaymentPlanRules.roundAt(min(left, owedNow), places)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(L10n.tr("ppd.record_hint")).font(.khayt(13.5, relativeTo: .subheadline))
                        .foregroundStyle(KhaytDesign.note).fixedSize(horizontal: false, vertical: true)
                    V2FieldCard {
                        V2Field(label: L10n.tr("ppd.method")) {
                            V2Chips(options: BookWriter.paymentMethods, selection: $method) { L10n.tr("pay.method.\($0)") }
                        }
                        V2Field(label: L10n.tr("ppd.date"), last: true) {
                            DatePicker(L10n.tr("ppd.date"), selection: $day, in: ...Date(), displayedComponents: .date)
                                .labelsHidden()
                                .environment(\.locale, L10n.locale)
                                .environment(\.calendar, Calendar(identifier: .gregorian))
                        }
                    }
                    CheckingTheJobNote()
                    V2PrimaryButton(title: L10n.tr("ppd.record"), busy: busy) {
                        Task {
                            busy = true
                            let ok = await record(method, BookWriter.localDay(day))
                            busy = false
                            if ok { dismiss() }
                        }
                    }
                }
                .padding(16)
            }
            .editsShop()
            .background(KhaytDesign.ground.ignoresSafeArea())
            .navigationTitle(PaymentPlanSheet.fill("ppd.record_title", ["amount": Money.text(takes, currency, places: places)]))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.cancel")) { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
