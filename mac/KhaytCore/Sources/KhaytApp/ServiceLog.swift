import SwiftUI
import KhaytCore

/// One service, as the book records it.
///
/// Kept deliberately small: the log is a flat list of `{ id, machineId, date,
/// note, cost }` shared with the other app, and a model here that invented
/// fields would be a model the other app's writer knows nothing about.
struct ServiceEntry: Identifiable, Hashable, Sendable {
    let id: String
    let machineId: String
    /// `YYYY-MM-DD`. A string, not a Date — the figures bucket by the text for
    /// the reason `lib/maintenance-cost.js` gives about timezones.
    let date: String
    let note: String
    let cost: Double

    init?(raw: [String: JSONValue]) {
        guard case .string(let id)? = raw["id"] else { return nil }
        self.id = id
        if case .string(let m)? = raw["machineId"] { machineId = m } else { machineId = "" }
        if case .string(let d)? = raw["date"] { date = d } else { date = "" }
        if case .string(let n)? = raw["note"] { note = n } else { note = "" }
        if case .number(let c)? = raw["cost"] { cost = c } else { cost = 0 }
    }
}

/// Changing the service log, as a rule rather than as a closure.
///
/// Both writers — ticking a scheduled task off, and writing a service down by
/// hand — put a row into the same list, and the shape of that row is a
/// contract with the other app, which reads these records back. Pulling it out
/// of the two store closures means the shape is decided once and can be tested
/// without a book on disk to write to.
enum ServiceLogEdit {

    /// The key the log lives under in the STORE FILE.
    ///
    /// ── AND IT WAS THE WRONG ONE ──────────────────────────────────────────
    ///
    /// This was `hub_maint_log_v1`, with a comment saying
    /// `renderer/app-state.js` chose it. The instinct was right and the key
    /// was not: `hub_maint_log_v1` is that app's **localStorage** key, from
    /// the legacy fallback path, and `app-state.js` translates it into
    /// `machMaintLog` on the way in. `collectStoreCollections` — the snapshot
    /// that IS the store file — writes `machMaintLog`, and `loadAll` reads
    /// `store.machMaintLog`.
    ///
    /// So the store file has never held a `hub_maint_log_v1`. Checked against
    /// a real book rather than reasoned about: `machMaintLog` present,
    /// `hub_maint_log_v1` absent.
    ///
    /// Two consequences, both silent. A service typed in here went to a key
    /// the other app does not read, so it was invisible there. And the read
    /// found nothing on any real book, so **the machine P&L charged zero
    /// maintenance however much a shop had spent** — which is the figure that
    /// decides whether a printer is worth keeping.
    ///
    /// Every test passed throughout, because `sample-shop.json` had been
    /// written to match the mistake. That is why `ServiceLogKeyTests` reads
    /// the other app's source instead of trusting a fixture.
    static let collection = "machMaintLog"

    /// Where a Mac alpha put the log before the key was corrected.
    ///
    /// Left as a constant rather than spelled inline because the migration and
    /// its test both need it, and a repair somebody typed into this app is
    /// theirs — it is moved, not dropped.
    static let strandedCollection = "hub_maint_log_v1"

    /// Move a log written under the old key into the right one.
    ///
    /// Merged rather than replaced: a shop that used both apps has rows in
    /// each, and the Mac's are the ones nobody else can see. Returns whether
    /// anything moved, so the caller only writes when there is a reason to.
    ///
    /// Sorted newest-first afterwards, which is the order the log is kept in
    /// — two lists concatenated would interleave wrongly and the machine card
    /// would show June above September.
    static func rescueStranded(_ root: inout [String: JSONValue]) -> Bool {
        guard case .array(let stranded)? = root[strandedCollection], !stranded.isEmpty
        else {
            // An empty stray key is still a stray key, and leaving it means
            // every future book carries a field nothing reads.
            if root[strandedCollection] != nil {
                root[strandedCollection] = nil
                return true
            }
            return false
        }
        var log: [JSONValue] = []
        if case .array(let had)? = root[collection] { log = had }
        // By id, so running this twice cannot double a shop's repair bill.
        var seen = Set<String>()
        for row in log { if case .object(let r) = row, case .string(let id)? = r["id"] { seen.insert(id) } }
        for row in stranded {
            guard case .object(let r) = row else { continue }
            if case .string(let id)? = r["id"], !seen.insert(id).inserted { continue }
            log.append(row)
        }
        root[collection] = .array(log.sorted { lhs, rhs in
            func day(_ v: JSONValue) -> String {
                if case .object(let o) = v, case .string(let d)? = o["date"] { return d }
                return ""
            }
            return day(lhs) > day(rhs)
        })
        root[strandedCollection] = nil
        return true
    }

    /// A service, in the shape the other app writes and reads.
    ///
    /// `cost` is separate from `note` on purpose: a figure inside a sentence
    /// is a figure nothing can total.
    static func entry(machineId: String, day: String, note: String, cost: Double,
                      id: String) -> [String: JSONValue] {
        [
            "id": .string(id),
            "machineId": .string(machineId),
            "date": .string(day),
            // Never negative. A refund on a repair is not a negative service,
            // and a negative row would subtract from what a machine has cost.
            "cost": .number(max(0, cost)),
            "note": .string(note.trimmingCharacters(in: .whitespaces)),
        ]
    }

    /// Newest first, which is the order the log is read in and the order the
    /// other app writes it in.
    static func appending(_ entry: [String: JSONValue], to log: [JSONValue]) -> [JSONValue] {
        var next = log
        next.insert(.object(entry), at: 0)
        return next
    }

    /// Without the entry named. Everything else is untouched, including rows
    /// this app cannot read — a log written by a newer Khayt is still the
    /// shop's log.
    static func removing(_ entryId: String, from log: [JSONValue]) -> [JSONValue] {
        log.filter { row in
            if case .object(let o) = row, case .string(let id)? = o["id"] { return id != entryId }
            return true
        }
    }

    /// This machine's services, newest first.
    static func entries(of machineId: String, in log: [JSONValue]) -> [ServiceEntry] {
        log.compactMap { if case .object(let o) = $0 { return ServiceEntry(raw: o) } else { return nil } }
            .filter { $0.machineId == machineId }
            .sorted { $0.date > $1.date }
    }
}

/// What has been done to this machine, and what it cost.
///
/// ── THE SCHEDULE IS NOT THE HISTORY ───────────────────────────────────────
///
/// The section above this one says what the machine is DUE for. This says what
/// was actually done to it. They are different records and only the second is
/// evidence: a shop selling a printer, arguing a warranty claim, or deciding
/// whether a machine has become expensive to keep is reading this one.
///
/// It is also where every maintenance figure in the app comes from — the
/// machine P&L subtracts these costs, and the Reports chart totals them. Until
/// this existed the Mac could tick a task off and write nothing here, so a
/// shop that did its servicing on this app had no history of it and every one
/// of those figures read zero.
struct ServiceLog: View {
    let shop: Shop
    let machine: Machine
    /// How many to show before the section becomes a list nobody reads. The
    /// rest are still in the book and still in every figure.
    private static let shown = 6

    @State private var adding = false
    @State private var confirming: ServiceEntry?

    private var entries: [ServiceEntry] {
        ServiceLogEdit.entries(of: machine.id, in: shop.maintenanceRows)
    }

    var body: some View {
        let words = shop.words
        let rows = entries
        DetailSection(words.callIt("maint.title")) {
            VStack(alignment: .leading, spacing: 7) {
                if rows.isEmpty {
                    Text(words.callIt("maint.empty"))
                        .font(TypeScale.body()).foregroundStyle(.secondary)
                } else {
                    ForEach(rows.prefix(Self.shown)) { entry in
                        Row(shop: shop, entry: entry) { confirming = entry }
                    }
                    if rows.count > Self.shown {
                        // Said rather than hidden: a shop that has serviced a
                        // machine thirty times should not read six and think
                        // that is all of them.
                        Text(words.callIt("mac.sl_more",
                                          ["n": .number(Double(rows.count - Self.shown))]))
                            .font(TypeScale.caption()).foregroundStyle(Khayt.faint)
                    }
                    // What this machine has cost so far, over everything in the
                    // log rather than the six drawn — the total of a visible
                    // subset is a figure that looks checkable and is not.
                    let spent = rows.reduce(0) { $0 + $1.cost }
                    if spent > 0 {
                        Divider()
                        HStack {
                            Text(words.callIt("mac.sl_total")).foregroundStyle(.secondary)
                            Spacer()
                            Text(Money.text(spent, shop.currency)).monospacedDigit()
                        }
                        .font(TypeScale.body())
                    }
                }
                Button(words.callIt("mac.sl_add")) { adding = true }
                    .buttonStyle(.borderless).font(TypeScale.caption())
                    // A sample book is not the shop's to write to.
                    .disabled(!shop.canMoveJobs)
            }
        }
        .shopSheet(isPresented: $adding) {
            ServiceEntrySheet(shop: shop, machine: machine)
        }
        .confirmationDialog(shop.words.callIt("common.delete") + "?",
                            isPresented: Binding(get: { confirming != nil },
                                                 set: { if !$0 { confirming = nil } }),
                            presenting: confirming) { entry in
            Button(shop.words.callIt("common.delete"), role: .destructive) {
                Task { await shop.deleteServiceEntry(entry.id) }
            }
        } message: { entry in
            Text(entry.note)
        }
    }

    private struct Row: View {
        let shop: Shop
        let entry: ServiceEntry
        let remove: () -> Void
        @State private var hovering = false

        var body: some View {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(entry.date)
                    .font(TypeScale.caption()).monospacedDigit().foregroundStyle(Khayt.faint)
                    .frame(width: 78, alignment: .leading)
                Text(entry.note.isEmpty ? shop.words.callIt("mac.unnamed") : entry.note)
                    .font(TypeScale.body()).lineLimit(1)
                Spacer(minLength: 6)
                // A service with no price on it is not a free service — it is
                // one nobody has typed a figure for. A dash says that; a zero
                // would claim it cost nothing.
                Text(entry.cost > 0 ? Money.short(entry.cost, shop.currency) : "—")
                    .font(TypeScale.body()).monospacedDigit()
                    .foregroundStyle(entry.cost > 0 ? AnyShapeStyle(.primary) : AnyShapeStyle(Khayt.faint))
                Button(action: remove) {
                    Image(systemName: "xmark.circle.fill")
                }
                .buttonStyle(.borderless)
                .font(TypeScale.caption())
                .foregroundStyle(Khayt.faint)
                .opacity(hovering ? 1 : 0)
                .disabled(!shop.canMoveJobs)
                .accessibilityLabel(shop.words.callIt("common.delete"))
            }
            .contentShape(.rect)
            .onHover { hovering = $0 }
        }
    }
}

/// Writing down a service that has just been done.
struct ServiceEntrySheet: View {
    let shop: Shop
    let machine: Machine
    @Environment(\.dismiss) private var dismiss

    @State private var day = Date()
    @State private var note = ""
    @State private var cost: Double = 0
    @State private var alsoAnExpense = false

    static let width: CGFloat = 400

    private var canSave: Bool { !note.trimmingCharacters(in: .whitespaces).isEmpty }

    var body: some View {
        let words = shop.words
        SheetFrame(width: Self.width) {
            Text(words.callIt("mac.sl_add")).font(TypeScale.title())
            Text(machine.name).font(TypeScale.body()).foregroundStyle(.secondary)
            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 10) {
                GridRow {
                    Text(words.callIt("maint.date")).foregroundStyle(.secondary)
                    // Never in the future: a service is something that has been
                    // done, and a date after today is a typo every time.
                    DatePicker("", selection: $day, in: ...Date(), displayedComponents: .date)
                        .labelsHidden()
                }
                GridRow {
                    Text(words.callIt("maint.note")).foregroundStyle(.secondary)
                    TextField(words.callIt("mach.log_service"), text: $note)
                        .textFieldStyle(.roundedBorder)
                }
                GridRow {
                    Text(words.callIt("maint.cost")).foregroundStyle(.secondary)
                    HStack(spacing: 4) {
                        TextField("", value: $cost, format: .number.locale(Money.digits).precision(.fractionLength(2)))
                            .textFieldStyle(.roundedBorder).monospacedDigit().frame(width: 110)
                        Text(Money.mark(shop.currency)).foregroundStyle(.secondary)
                    }
                }
            }
            // ── AND WHETHER IT IS ALSO AN EXPENSE ─────────────────────────
            //
            // Off by default, and asked rather than decided: this machine's
            // profit already has its servicing subtracted, so booking the
            // repair as an expense as well charges the shop twice. Which the
            // shop wants depends on how it keeps its books.
            Toggle(words.callIt("mac.sl_as_expense"), isOn: $alsoAnExpense)
                .disabled(cost <= 0)
            Text(words.callIt("mac.sl_as_expense_why"))
                .font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        } footer: {
            HStack {
                Spacer()
                Button(words.callIt("common.cancel")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(words.callIt("common.save")) {
                    let entry = (day, note, cost, alsoAnExpense)
                    dismiss()
                    Task {
                        await shop.addServiceEntry(machineId: machine.id, date: entry.0,
                                                   note: entry.1, cost: entry.2,
                                                   alsoAnExpense: entry.3)
                    }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(!canSave)
            }
        }
    }
}

/// Changing a machine's maintenance SCHEDULE, as a rule rather than a closure.
///
/// ── THE HALF THE MAC COULD NOT DO ─────────────────────────────────────────
///
/// This app could read a shop's recurring tasks, show what each machine was due
/// for, and tick one off. It could not create one, change an interval, or
/// delete one — those lived only in the other app's machine editor. So a shop
/// whose only app is this one could see a maintenance schedule it had no way to
/// write, which for a Mac-only shop means no schedule at all.
///
/// The record's shape is a contract: the other app reads these back, and
/// `lib/maintenance.js` reads the fields to decide what is due. It is decided
/// once here rather than inside a store closure, which also makes it testable
/// without a book on disk to write to.
enum MaintenanceTaskEdit {

    /// The key the tasks live under, as `renderer/app-state.js` writes it.
    static let collection = "machMaintTasks"

    /// Why a task cannot be saved yet, or nil when it can.
    ///
    /// An interval of nothing is the one worth refusing: `lib/maintenance.js`
    /// treats a task with neither clock as never due, so it would sit in the
    /// list for ever looking scheduled and never ask for anything.
    static func problem(name: String, intervalHours: Double, intervalDays: Double) -> String? {
        if name.trimmingCharacters(in: .whitespaces).isEmpty { return "maint.need_name" }
        if intervalHours <= 0 && intervalDays <= 0 { return "maint.need_interval" }
        return nil
    }

    /// A new task, counted FROM NOW.
    ///
    /// `lastDoneHours` is the machine's meter as it reads today and `lastDoneAt`
    /// is this moment — so a task created this morning is not instantly overdue
    /// on a printer that has been running for two years. The other app does the
    /// same thing for the same reason.
    static func record(machineId: String, name: String,
                       intervalHours: Double, intervalDays: Double,
                       hours: Double, nowIso: String, id: String) -> [String: JSONValue] {
        [
            "id": .string(id),
            "machineId": .string(machineId),
            "name": .string(name.trimmingCharacters(in: .whitespaces)),
            // NULL, not zero, for the clock a task does not use. The rule reads
            // `intervalHours > 0` to decide whether it is hours-driven at all,
            // and a zero would read the same — but the other app writes null and
            // these records pass between the two.
            "intervalHours": intervalHours > 0 ? .number(intervalHours) : .null,
            "intervalDays": intervalDays > 0 ? .number(intervalDays) : .null,
            "lastDoneHours": .number(hours),
            "lastDoneAt": .string(nowIso),
        ]
    }

    /// The same task with a new name and intervals, and its history untouched.
    ///
    /// Editing an interval must NOT restamp `lastDoneHours`/`lastDoneAt`:
    /// changing "every 100 hours" to "every 80" is a statement about the
    /// schedule, not a claim that the work was just done. Restamping would
    /// quietly clear a task that is overdue right now.
    static func edited(_ task: [String: JSONValue], name: String,
                       intervalHours: Double, intervalDays: Double) -> [String: JSONValue] {
        var next = task
        next["name"] = .string(name.trimmingCharacters(in: .whitespaces))
        next["intervalHours"] = intervalHours > 0 ? .number(intervalHours) : .null
        next["intervalDays"] = intervalDays > 0 ? .number(intervalDays) : .null
        return next
    }

    /// What the sheet opened with, to tell an edit from a re-spelling.
    struct Opened: Equatable, Sendable {
        var name: String
        var intervalHours: Double
        var intervalDays: Double
    }

    /// The sheet's fields as it opens a task.
    static func opening(_ task: KhaytEngine.MaintenanceCard.Task) -> Opened {
        Opened(name: task.name, intervalHours: task.intervalHours ?? 0,
               intervalDays: task.intervalDays ?? 0)
    }

    /// `edited`, keeping every field the shop did not change as the book
    /// spells it: `"250"` stays `"250"`, a name with a trailing space keeps it,
    /// `0` stays `0` rather than becoming `null`.
    static func edited(_ task: [String: JSONValue], name: String,
                       intervalHours: Double, intervalDays: Double,
                       opened: Opened?) -> [String: JSONValue] {
        let written = edited(task, name: name, intervalHours: intervalHours, intervalDays: intervalDays)
        guard let opened else { return written }
        let baseline = edited(task, name: opened.name, intervalHours: opened.intervalHours,
                              intervalDays: opened.intervalDays)
        return RoundTrip.keepUntouched(written: written, baseline: baseline, stored: task)
    }

    /// Without the task named. Rows this build cannot read are left alone.
    static func removing(_ taskId: String, from tasks: [JSONValue]) -> [JSONValue] {
        tasks.filter { row in
            if case .object(let o) = row, case .string(let id)? = o["id"] { return id != taskId }
            return true
        }
    }
}

/// Setting up what a machine is due for, and how often.
///
/// One sheet for both adding and editing: the fields are the same three, and a
/// second sheet that differed only in its title is a second place for the
/// validation to drift.
struct MaintenanceTaskSheet: View {
    let shop: Shop
    let machine: Machine
    /// The task being changed, or nil to set up a new one.
    var existing: KhaytEngine.MaintenanceCard.Task?
    @Environment(\.dismiss) private var dismiss

    @State private var name = ""
    @State private var hours: Double = 0
    @State private var days: Double = 0
    @State private var started = false
    @State private var saving = false
    @State private var starters: [KhaytEngine.MaintenanceStarter] = []

    static let width: CGFloat = 400

    private var refusal: String? {
        MaintenanceTaskEdit.problem(name: name, intervalHours: hours, intervalDays: days)
    }

    var body: some View {
        let words = shop.words
        SheetFrame(width: Self.width) {
            Text(words.callIt(existing == nil ? "mac.mt_new" : "mac.mt_edit")).font(TypeScale.title())
            Text(machine.name).font(TypeScale.body()).foregroundStyle(.secondary)
            // A new shop starts from the usual dozen rather than a blank form.
            // Picking one fills the three fields, which stay editable — the
            // intervals are starting points and the maker's manual wins.
            if existing == nil, !starters.isEmpty {
                Menu(words.callIt("mac.mt_common")) {
                    ForEach(starters, id: \.id) { t in
                        Button(words.callIt("mac.mt_t_" + t.id)) {
                            name = words.callIt("mac.mt_t_" + t.id)
                            hours = t.intervalHours
                            days = t.intervalDays
                        }
                    }
                }
                .fixedSize()
                Text(words.callIt("mac.mt_common_hint"))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 10) {
                GridRow {
                    Text(words.callIt("maint.task_name")).foregroundStyle(.secondary)
                    TextField(words.callIt("maint.task_ph"), text: $name)
                        .textFieldStyle(.roundedBorder)
                }
                GridRow {
                    Text(words.callIt("maint.every_hours")).foregroundStyle(.secondary)
                    TextField("", value: $hours, format: .number.locale(Money.digits).precision(.fractionLength(0)))
                        .textFieldStyle(.roundedBorder).monospacedDigit().frame(width: 110)
                }
                GridRow {
                    Text(words.callIt("maint.or_days")).foregroundStyle(.secondary)
                    TextField("", value: $days, format: .number.locale(Money.digits).precision(.fractionLength(0)))
                        .textFieldStyle(.roundedBorder).monospacedDigit().frame(width: 110)
                }
            }
            // ── WHY EITHER CLOCK WILL DO, BUT NOT NEITHER ─────────────────
            //
            // A nozzle wears by HOURS and a filter ages by DAYS, so the shop
            // picks whichever fits and may set both. A task with neither is
            // read by the shared rule as never due — it would sit in the list
            // looking scheduled and never ask for anything, which is worse than
            // refusing to save it.
            Text(words.callIt("mac.mt_why_interval"))
                .font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if existing != nil {
                // Said out loud, because it is the question somebody editing an
                // interval is actually asking.
                Text(words.callIt("mac.mt_edit_keeps"))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } footer: {
            HStack {
                if let refusal { Text(words.callIt(refusal)).font(TypeScale.caption()).foregroundStyle(.secondary) }
                else { SaveProblem(text: shop.writeProblem) }
                Spacer()
                Button(words.callIt("common.cancel")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(words.callIt("common.save")) {
                    let draft = (name, hours, days, existing?.id)
                    let opened = existing.map(MaintenanceTaskEdit.opening)
                    // It closes when the task is IN the book: a refusal used to lose what was typed.
                    guard !saving else { return }
                    saving = true
                    Task {
                        if let id = draft.3 {
                            await shop.editMaintenanceTask(id, name: draft.0,
                                                           intervalHours: draft.1, intervalDays: draft.2,
                                                           opened: opened)
                        } else {
                            await shop.addMaintenanceTask(machineId: machine.id, name: draft.0,
                                                          intervalHours: draft.1, intervalDays: draft.2)
                        }
                        saving = false
                        if shop.writeProblem == nil { dismiss() }
                    }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(refusal != nil || saving)
            }
        }
        .onAppear {
            guard !started else { return }
            started = true
            shop.writeProblem = nil
            if existing == nil {
                starters = (try? shop.engine?.maintenanceStarters(kind: shop.kind(of: machine)?.kind ?? "fdm")) ?? []
            }
            guard let existing else { return }
            let opened = MaintenanceTaskEdit.opening(existing)
            name = opened.name
            hours = opened.intervalHours
            days = opened.intervalDays
        }
    }
}

/// "Set one up" — the button a machine with no schedule needs most.
struct AddMaintenanceTask: View {
    let shop: Shop
    let machine: Machine
    @State private var adding = false

    var body: some View {
        Button(shop.words.callIt("mac.mt_new")) { adding = true }
            .buttonStyle(.borderless).font(TypeScale.caption())
            // A sample book is not the shop's to write to.
            .disabled(!shop.canMoveJobs)
            .shopSheet(isPresented: $adding) {
                MaintenanceTaskSheet(shop: shop, machine: machine)
            }
    }
}
