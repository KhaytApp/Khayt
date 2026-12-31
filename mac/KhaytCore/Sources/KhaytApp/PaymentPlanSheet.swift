import SwiftUI
import KhaytCore

/// A customer paying a job off over months: the S1 Payment plan sheet.
///
/// Figma: Mac file page 47 (365:221), adapted from the desktop's 108:1593 /
/// 108:1688 / 108:1783 and the iPhone's 408:2. The plan is the SCHEDULE; money
/// moves only through Record payment. Every figure and refusal is
/// `PaymentPlanRules` (the native `lib/payment-plan.js`), what is owed is read
/// with the whole book (`Shop.planContext`), and the writes are
/// `Shop.savePlan` / `recordPlanRow` / `coverPlanRow` (Shop+PaymentPlan.swift).
///
/// The rows are a DRAFT, as the desktop dialog holds them: nothing is written
/// until Save, Record payment… or Covered. A paid row is locked (no edit, no
/// remove, no untick): a wrong payment is reversed where payments are.
struct PaymentPlanSheet: View {
    @Bindable var shop: Shop
    let job: Order

    @State private var rows: [PlanDraftRow] = []
    @State private var context: PlanContext?
    @State private var loaded = false
    /// The row whose payment is being recorded (the sheet on the sheet).
    @State private var recording: PlanRecording?
    /// What is in each amount box AS TYPED, by row: the draft's figure follows every
    /// keystroke (`TypedNumber.parse`), so a click straight on Save or Record payment…
    /// takes the figure in the box. A `TextField(value:)` only commits on Return or
    /// Tab, and Save then read the figure from before the typing (#3234 review).
    @State private var typed: [String: String] = [:]
    /// "Three monthly payments" over unpaid rows asks first.
    @State private var replacing = false
    /// A plan from before Khayt kept its starting point: asked before Record or Covered.
    @State private var askBase: (() -> Void)?
    @State private var busy = false
    /// Given its figures (snapshots): nothing is read from the book.
    private let preset: Bool

    init(shop: Shop, job: Order, preset: (PlanContext, [PlanDraftRow])? = nil) {
        self.shop = shop
        self.job = job
        self.preset = preset != nil
        if let preset {
            _context = State(initialValue: preset.0)
            _rows = State(initialValue: preset.1)
            _loaded = State(initialValue: true)
        }
    }

    private var currency: String { context?.currency ?? (job.currency.isEmpty ? shop.currency : job.currency) }
    /// The job currency's own minor places (a dinar's 10.345), as PaymentSheet shows it.
    private var digits: Int { CurrencyDigits.minor(currency) }
    private func money(_ n: Double) -> String { Money.text(n, currency, digits: digits) }
    /// The places the rule reads the plan at (`digitsFor`, from the context).
    private var places: Int { context?.places ?? digits }

    /// The job as the draft would make it, for the rule's reading of the rows.
    private var shown: [String: JSONValue] {
        var o = context?.before ?? [:]
        o["instalments"] = .array(rows.map(\.json))
        return o
    }
    private var allocation: PaymentPlanRules.Allocation { PaymentPlanRules.allocate(shown, places: places) }
    private var applied: PaymentPlanRules.Applied? {
        guard var o = context?.before, let owed = context?.owedNow else { return nil }
        return PaymentPlanRules.apply(&o, rows: rows.map(\.json), owedNow: owed, places: places)
    }
    private var openSum: Double {
        let al = allocation
        return PaymentPlanRules.roundAt(rows.indices.reduce(0) { sum, i in
            (!rows[i].paid || (i < al.rows.count && al.rows[i].reopened)) ? sum + rows[i].amount : sum
        }, places)
    }
    private var stillToCollect: Double { max(0, PaymentPlanRules.roundAt(openSum - max(0, allocation.unallocated), places)) }
    private var hasBase: Bool { context.map { PaymentPlanRules.hasBase($0.before) } ?? false }

    var body: some View {
        SheetFrame(width: 560) {
            VStack(alignment: .leading, spacing: 2) {
                Text(shop.words.callIt("ppd.title")).font(TypeScale.title())
                Text(job.client.isEmpty ? job.project : "\(job.project) · \(job.client)")
                    .font(TypeScale.body()).foregroundStyle(.secondary).lineLimit(1)
            }
            if !loaded {
                ProgressView().controlSize(.small)
            } else if rows.isEmpty {
                Text(shop.words.callIt("ppd.empty")).font(TypeScale.body()).foregroundStyle(.secondary)
            } else {
                let al = allocation
                ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                    rowView(i, row, i < al.rows.count ? al.rows[i] : nil)
                }
            }
            if loaded { summary }
            if let problem = shop.moveProblem {
                Label(problem, systemImage: "exclamationmark.triangle")
                    .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 8) {
                Button(shop.words.callIt("ppd.monthly")) {
                    if rows.contains(where: { !$0.paid }) { replacing = true } else { monthly() }
                }
                Button(shop.words.callIt("ppd.add")) {
                    rows.append(PlanDraftRow(id: Self.newId(), amount: 0, dueDate: Shop.localDay()))
                }
            }
            .disabled(!loaded || busy)
        } footer: {
            HStack {
                VStack(alignment: .leading, spacing: 1) {
                    Text(shop.words.callIt("ppd.left")).font(TypeScale.caption()).foregroundStyle(.secondary)
                    Text(money(stillToCollect)).font(TypeScale.title(weight: .semibold)).monospacedDigit()
                        .environment(\.layoutDirection, .leftToRight)
                }
                Spacer()
                Button(shop.words.callIt("common.cancel")) { shop.planFor = nil }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("common.save")) { save() }
                    .keyboardShortcut(.defaultAction)
                    .disabled(busy || applied?.ok != true)
            }
        }
        .confirmationDialog(shop.words.callIt("inst.replace_q"), isPresented: $replacing, titleVisibility: .visible) {
            Button(shop.words.callIt("ppd.monthly"), role: .destructive) { monthly() }
            Button(shop.words.callIt("common.cancel"), role: .cancel) {}
        }
        .confirmationDialog(baseQuestion, isPresented: Binding(get: { askBase != nil }, set: { if !$0 { askBase = nil } }),
                            titleVisibility: .visible) {
            Button(shop.words.callIt("ppd.no_base_ok")) { let go = askBase; askBase = nil; go?() }
            Button(shop.words.callIt("common.cancel"), role: .cancel) { askBase = nil }
        }
        .shopSheet(item: $recording) { r in
            PlanRecordSheet(shop: shop, amount: r.pay, currency: currency) { method, day in
                recording = nil
                act { await shop.recordPlanRow(job.id, rows: rows, rowId: r.row.ruleId, method: method, paidAt: day,
                                               opened: openedRows) }
            } cancel: { recording = nil }
        }
        .task { if !preset { await reload() } }
    }

    // MARK: - One row

    @ViewBuilder
    private func rowView(_ i: Int, _ row: PlanDraftRow, _ al: PaymentPlanRules.RowAllocation?) -> some View {
        let reopened = al?.reopened == true
        let locked = row.paid && !reopened
        let covered = al?.state == "covered"
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(i + 1)" + (locked ? " · " + shop.words.callIt("ppd.due", ["date": .string(row.dueDate.isEmpty ? "—" : Self.ltr(row.dueDate))]) : ""))
                        .font(TypeScale.body(weight: .semibold))
                    Text(stateLine(row, covered: covered, reopened: reopened))
                        .font(TypeScale.caption())
                        .foregroundStyle(reopened ? AnyShapeStyle(Khayt.attention) : AnyShapeStyle(.secondary))
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer()
                if locked {
                    // What the paid row HOLDS (`rowTaken`, #3236): 400 for a 500 row collected short.
                    Text(money(PaymentPlanRules.rowTaken(rowRecord(row)))).monospacedDigit().environment(\.layoutDirection, .leftToRight)
                } else {
                    if !covered {
                        Button(shop.words.callIt("ppd.record") + "\u{2026}") {
                            whenBased { askRecord(row) }
                        }
                        .buttonStyle(.link)
                    }
                    if !reopened {
                        Button(shop.words.callIt("jpc.remove")) { rows.removeAll { $0.id == row.id } }.buttonStyle(.link)
                    }
                }
            }
            // The long "Covered by…" action has a line of its own, so it is never cut.
            if covered && !locked {
                Button(shop.words.callIt("ppd.cover")) {
                    whenBased { act { await shop.coverPlanRow(job.id, rows: rows, rowId: row.ruleId, opened: openedRows) } }
                }
                .buttonStyle(.link)
            }
            if !locked && !reopened {
                HStack(spacing: 10) {
                    field("ppd.amount") {
                        TextField("", text: amountText(row.id))
                            .multilineTextAlignment(.leading).monospacedDigit()
                            .environment(\.layoutDirection, .leftToRight)
                            .frame(width: 100)
                    }
                    field("ppd.due_date") {
                        DatePicker("", selection: dayBinding(row.id), displayedComponents: .date).labelsHidden()
                    }
                    field("inst.note") { TextField("", text: noteText(row.id)) }
                }
            }
        }
        .padding(.vertical, 8).padding(.horizontal, 10)
        .background(locked ? AnyShapeStyle(.quaternary.opacity(0.5)) : AnyShapeStyle(.background),
                    in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(.separator))
    }

    private func field<C: View>(_ key: String, @ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(shop.words.callIt(key)).font(TypeScale.caption()).foregroundStyle(.secondary)
            content()
        }
    }

    private func stateLine(_ r: PlanDraftRow, covered: Bool, reopened: Bool) -> String {
        if covered { return shop.words.callIt("ppd.covered") }
        if reopened { return shop.words.callIt("ppd.reopened") }
        switch PaymentPlanRules.rowState(rowRecord(r)) {
        case "recorded":
            let method = r.method.map { shop.words.callIt("pay.method." + $0) } ?? ""
            return shop.words.callIt("ppd.paid_recorded", ["date": .string(Self.ltr(r.paidAt ?? "")), "method": .string(method)])
        case "legacy": return shop.words.callIt("ppd.paid_legacy", ["date": .string(Self.ltr(r.paidAt ?? ""))])
        default: return shop.words.callIt("ppd.not_paid")
        }
    }

    /// A day (2026-12-18) reads left to right inside an Arabic sentence: first-strong
    /// isolate (U+2068 … U+2069), or bidi reorders it to 18-12-2026.
    static func ltr(_ s: String) -> String { s.isEmpty ? s : "\u{2068}" + s + "\u{2069}" }

    private func rowRecord(_ r: PlanDraftRow) -> [String: JSONValue] {
        if case .object(let o) = r.json { return o }
        return [:]
    }

    // MARK: - The summary

    @ViewBuilder
    private var summary: some View {
        let al = allocation
        if al.unallocated > 0.005 {
            Text(shop.words.callIt("ppd.outside", ["amount": .string(money(al.unallocated))]))
                .font(TypeScale.caption()).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
        if let a = applied {
            if a.ok {
                Text(shop.words.callIt("ppd.adds_up", ["open": .string(money(openSum)),
                                                        "owed": .string(money(context?.owedNow ?? 0))]))
                    .font(TypeScale.caption()).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    Text(shop.planRefusal(a.reason ?? "", over: a.over, currency: currency))
                        .font(TypeScale.caption(weight: .medium)).foregroundStyle(Khayt.attention)
                        .fixedSize(horizontal: false, vertical: true)
                    if a.reason == "over_owed", let c = context {
                        Button(shop.words.callIt("ppd.trim")) { Self.trim(&rows, typed: &typed, c) }
                    }
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Khayt.attention.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
            }
        }
    }

    // MARK: - Doing

    /// The amount box: what was typed, else the draft's figure at the currency's places.
    /// The boxes find their row by ID, never by position: a box still editing when its row's
    /// Remove is pressed (a link takes no focus) writes once more after the row is gone, and by
    /// position that was past the end (a crash) or the NEXT row's amount (beta.46 review).
    private func amountText(_ key: String) -> Binding<String> {
        Binding(
            get: { rows.first { $0.id == key }.map { Self.boxText($0, typed: typed, digits: digits) } ?? "" },
            set: { text in
                guard let i = rows.firstIndex(where: { $0.id == key }) else { return }
                typed[key] = text
                rows[i].amount = Self.amount(typed: text)
            })
    }

    private func noteText(_ key: String) -> Binding<String> {
        Binding(
            get: { rows.first { $0.id == key }?.note ?? "" },
            set: { text in
                guard let i = rows.firstIndex(where: { $0.id == key }) else { return }
                rows[i].note = text
            })
    }

    /// "Use the trimmed amounts" (`trimToOwed`): the rows replaced AND what was typed in their boxes
    /// forgotten. A trimmed row keeps its id, so a box still holding what was typed (1200) would show it
    /// over the draft's trimmed 1000, and Save would store 1000 under a box reading 1200 (#3234 re-check).
    static func trim(_ rows: inout [PlanDraftRow], typed: inout [String: String], _ c: PlanContext) {
        rows = PaymentPlanRules.trim(c.before, rows: rows.map(\.json), owedNow: c.owedNow, places: c.places)
            .enumerated().map { PlanDraftRow($1, index: $0) }
        typed = [:]
    }

    /// The box's text: what was typed, else the draft's figure. Static, so a test reads what the box shows.
    static func boxText(_ row: PlanDraftRow, typed: [String: String], digits: Int) -> String {
        typed[row.id] ?? figure(row.amount, digits: digits)
    }

    /// A typed amount as the draft holds it: unreadable or empty is 0, which the rule
    /// refuses as `bad_amount` ("Type each amount as a number"), never a silent old figure.
    static func amount(typed text: String) -> Double { TypedNumber.parse(text) ?? 0 }

    /// A figure for the box: up to the currency's places, no grouping, Western digits.
    static func figure(_ n: Double, digits: Int) -> String {
        n.formatted(.number.precision(.fractionLength(0...digits)).grouping(.never).locale(Money.digits))
    }

    /// Record payment… on a row: the sheet says what the rule will TAKE (what is left of
    /// the row, never more than the job can take), not the row's amount; a refusal is said here.
    private func askRecord(_ row: PlanDraftRow) {
        guard let c = context else { return }
        switch Shop.rowPayment(rows, rowId: row.ruleId, c) {
        case .refused(let code): shop.moveProblem = shop.planRefusal(code, currency: currency)
        case .pay(let pay, _): shop.moveProblem = nil; recording = PlanRecording(row: row, pay: pay)
        }
    }

    private func dayBinding(_ key: String) -> Binding<Date> {
        Binding(get: { rows.first { $0.id == key }.flatMap { Recurring.day($0.dueDate) } ?? Date() },
                set: { day in
                    guard let i = rows.firstIndex(where: { $0.id == key }) else { return }
                    rows[i].dueDate = Recurring.string(day)
                })
    }

    private static func newId() -> String { Shop.uids("INS", count: 1).first ?? "INS-" + UUID().uuidString.prefix(8) }

    /// Paid rows stay; the unpaid ones are replaced by three monthly payments over what is owed now.
    private func monthly() {
        guard let c = context else { return }
        let plan = PaymentPlanRules.monthly(owed: c.owedNow, today: Shop.localDay(), digits: c.places)
        guard !plan.isEmpty else {
            shop.moveProblem = shop.planRefusal(job.price > 0 ? "nothing_owed" : "need_price", currency: currency)
            return
        }
        let ids = Shop.uids("INS", count: plan.count)
        rows = rows.filter(\.paid) + zip(plan, ids).map { PlanDraftRow(id: $1, amount: $0.amount, dueDate: $0.dueDate) }
        typed = [:]
    }

    /// A plan from before the base was kept is asked about before a row is
    /// recorded or covered (saving it sets the base, `applyPlan`).
    private func whenBased(_ go: @escaping () -> Void) {
        if hasBase || rows.isEmpty { go(); return }
        askBase = go
    }

    private var baseQuestion: String {
        let paidRows = rows.filter(\.paid).reduce(0) { $0 + $1.amount }
        var paid = 0.0
        if case .number(let p)? = context?.before["paidAmount"] { paid = p }
        return shop.words.callIt("ppd.no_base_q", ["amount": .string(money(PaymentPlanRules.roundAt(max(0, paid - paidRows), places)))])
    }

    /// The plan as the book held it when these rows were read (`ListClash`).
    private var openedRows: [JSONValue]? { context.map { PaymentPlanRules.rows($0.before) } }

    private func save() {
        act(closeOnSuccess: true) { await shop.savePlan(job.id, rows: rows, opened: openedRows) }
    }

    private func act(closeOnSuccess: Bool = false, _ write: @escaping () async -> Bool) {
        guard !busy else { return }
        busy = true
        Task {
            let ok = await write()
            busy = false
            if ok && closeOnSuccess { shop.planFor = nil; return }
            if ok { await reload() }
        }
    }

    /// The job as the book holds it now: its rows and what it owes.
    private func reload() async {
        context = await shop.planContext(job.id)
        if let c = context { rows = PlanDraftRow.rows(of: c.before); typed = [:] }
        loaded = true
    }
}

/// Record payment on one row: how and when it was paid. A sheet on the plan sheet.
struct PlanRecordSheet: View {
    @Bindable var shop: Shop
    let amount: Double
    let currency: String
    let record: (String, String) -> Void
    let cancel: () -> Void
    @State private var method = Shop.paymentMethods.first ?? "cash"
    @State private var paidAt = Date()

    var body: some View {
        SheetFrame(width: 420) {
            Text(shop.words.callIt("ppd.record_title", ["amount": .string(Money.text(amount, currency, digits: CurrencyDigits.minor(currency)))])).font(TypeScale.title())
            Text(shop.words.callIt("ppd.record_hint")).font(TypeScale.body()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 14) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(shop.words.callIt("ppd.method")).font(TypeScale.caption()).foregroundStyle(.secondary)
                    Picker("", selection: $method) {
                        ForEach(Shop.paymentMethods, id: \.self) { Text(shop.words.callIt("pay.method." + $0)).tag($0) }
                    }
                    .labelsHidden().fixedSize()
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(shop.words.callIt("ppd.date")).font(TypeScale.caption()).foregroundStyle(.secondary)
                    // No future date: money is recorded when it arrives.
                    DatePicker("", selection: $paidAt, in: ...Date(), displayedComponents: .date).labelsHidden()
                }
            }
        } footer: {
            HStack {
                Spacer()
                Button(shop.words.callIt("common.cancel")) { cancel() }.keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("ppd.record")) { record(method, Shop.localDay(paidAt)) }
                    .keyboardShortcut(.defaultAction)
            }
        }
    }
}

/// The row Record payment… acts on, and what it will take.
struct PlanRecording: Identifiable {
    let row: PlanDraftRow
    let pay: Double
    var id: String { row.id }
}

extension PlanDraftRow: Hashable {
    func hash(into h: inout Hasher) { h.combine(id) }
}
