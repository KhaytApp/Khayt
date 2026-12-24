import SwiftUI

/// "Duplicate job" (Figma 455:372): another of this job, built by the shop's
/// own rules (duplicate-job-lan.md): by the host, or on the phone that keeps
/// the book (§6, `BookWriter.duplicate`, through the engine). The person may
/// rename it, give it a due date (a job, never a quote) and put it on a
/// machine; nothing else. The total shown after Save is the rule's answer
/// (the host's SIGNED one when the host made it): Swift works out no price.
/// Cancel writes nothing.
///
/// A try with no clear answer is held (`PendingRoutes`), and while it is the
/// sheet shows what was sent (Figma 579:2): Ask again sends exactly that, and
/// the computer answers with the copy it made; Discard forgets it. After 24
/// hours it is only to look for or discard (`DuplicateAsk.mayAskAgain`).
struct DuplicateJobSheet: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var ordersNav: OrdersNavigationState
    @Environment(\.dismiss) private var dismiss

    let order: QueueOrder
    let isQuote: Bool
    let machines: [MachineInfo]
    let currency: String?
    /// Told before the sheet closes to show the list the copy would be in.
    let lookForCopy: () -> Void

    @State private var project: String
    @State private var setDue = false
    @State private var due = Calendar.current.date(byAdding: .day, value: 7, to: Date()) ?? Date()
    @State private var machineId = ""
    @State private var saving = false
    @State private var problem: String?
    @State private var made: DuplicateAsk.Made?
    @State private var held: PendingRoutes.Entry?
    @State private var discarding = false

    init(order: QueueOrder, isQuote: Bool, machines: [MachineInfo], currency: String?,
         lookForCopy: @escaping () -> Void = {}) {
        self.order = order
        self.isQuote = isQuote
        self.machines = machines
        self.currency = currency
        self.lookForCopy = lookForCopy
        _project = State(initialValue: order.project ?? "")
        #if DEBUG
        if KhaytAPIClient.debugDuplicateShot == "made" {
            _made = State(initialValue: DuplicateAsk.Made(id: "INV-2026-0042-0h2k", project: order.project, status: "pending",
                                                          price: 180, duplicateOf: order.id))
        }
        if let shot = KhaytAPIClient.debugDuplicateShot, shot == "held" || shot == "old" {
            let body = Data(#"{"dueDate":"2026-12-29","project":"Dragon (large) v2"}"#.utf8)
            _held = State(initialValue: .init(shop: "shot", form: DuplicateAsk.form(order.id), key: "shot",
                                              digest: PendingRoutes.digest(body),
                                              sentAt: Date().addingTimeInterval(shot == "old" ? -30 * 3600 : -60), body: body))
        }
        #endif
    }

    /// The words for a copy priced on this phone (it keeps the book) or by the Mac.
    private var here: String {
        if let book = api.writableBook, book.exists { return ".here" }
        return ""
    }

    var body: some View {
        NavigationStack {
            Form {
                if let made {
                    Section {
                        LabeledContent(L10n.tr("dup.made.title"), value: made.project ?? project)
                        if let price = made.price {
                            LabeledContent(L10n.tr("dup.made.total"), value: Money.text(price, currency))
                        }
                    } footer: { Text(L10n.tr((isQuote ? "dup.made.quote_note" : "dup.made.note") + here)) }
                    Button(L10n.tr("dup.open_copy")) {
                        let id = made.id
                        dismiss()
                        ordersNav.openOrder(id: id)
                    }
                } else if let held {
                    heldTry(held)
                } else {
                    Section {
                        TextField(L10n.tr("dup.project"), text: $project, prompt: .hint(L10n.tr("dup.project")))
                    } footer: { Text(L10n.tr((isQuote ? "dup.footer.quote" : "dup.footer.job") + here)) }
                    if !isQuote {
                        Section {
                            Toggle(L10n.tr("dup.set_due"), isOn: $setDue)
                            if setDue {
                                // Gregorian, as every picker here: a Saudi phone's own calendar
                                // is Umm al-Qura, and the book keeps Gregorian days.
                                DatePicker(L10n.tr("dup.due"), selection: $due, displayedComponents: .date)
                                    .environment(\.calendar, Calendar(identifier: .gregorian))
                            }
                        }
                    }
                    if !machines.isEmpty {
                        Picker(L10n.tr("dup.machine"), selection: $machineId) {
                            Text(L10n.tr("dup.machine.none")).tag("")
                            ForEach(machines) { m in Text(m.name ?? m.id).tag(m.id) }
                        }
                    }
                    if let problem {
                        Text(problem).font(.footnote).foregroundStyle(KhaytDesign.late)
                    }
                }
            }
            .navigationTitle(L10n.tr(isQuote ? "dup.title.quote" : "dup.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if made != nil {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(L10n.tr("common.done")) { dismiss() }
                    }
                } else if let held {
                    ToolbarItem(placement: .confirmationAction) {
                        if DuplicateAsk.mayAskAgain(held) {
                            Button(L10n.tr(saving ? "dup.asking" : "dup.ask_again")) { Task { await askAgain() } }
                                .disabled(saving)
                        } else {
                            Button(L10n.tr(isQuote ? "dup.look.quote" : "dup.look")) {
                                lookForCopy()
                                dismiss()
                            }
                        }
                    }
                } else {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(L10n.tr(saving ? "dup.saving" : "dup.save")) { Task { await save() } }
                            .disabled(saving || project.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
            }
            // O3: Cancel or a swipe asks before what was typed is lost. Once
            // the copy is made there is nothing left to lose.
            .guardsUnsavedChanges(made == nil && held == nil ? change : DuplicateAsk.Change(),
                                  cancel: made == nil ? "common.cancel" : nil)
            .interactiveDismissDisabled(saving)
            .alert(L10n.tr("dup.discard.title"), isPresented: $discarding) {
                Button(L10n.tr("dup.discard.keep"), role: .cancel) {}
                Button(L10n.tr("dup.discard.yes"), role: .destructive) { discard() }
            } message: { Text(L10n.tr(isQuote ? "dup.discard.body.quote" : "dup.discard.body")) }
            .onAppear { if held == nil, made == nil { held = heldNow } }
        }
    }

    private var heldNow: PendingRoutes.Entry? { api.pendingRoute(form: DuplicateAsk.form(order.id)) }

    /// What was sent and not answered. Nothing here can be changed.
    @ViewBuilder
    private func heldTry(_ held: PendingRoutes.Entry) -> some View {
        let fresh = DuplicateAsk.mayAskAgain(held)
        Section {
            Label(L10n.tr(fresh ? "dup.held.note" : (isQuote ? "dup.held.old.quote" : "dup.held.old")),
                  systemImage: "exclamationmark.triangle")
                .foregroundStyle(KhaytDesign.attention)
            if let asked = DuplicateAsk.asked(held) {
                if let name = asked.project ?? order.project, !name.isEmpty {
                    LabeledContent(L10n.tr("dup.project"), value: name)
                }
                if let day = DueDateParser.display(asked.dueDate) { LabeledContent(L10n.tr("dup.due"), value: day) }
                if let id = asked.machineId {
                    LabeledContent(L10n.tr("dup.machine"), value: machines.first { $0.id == id }?.name ?? id)
                }
            }
        } footer: {
            if fresh { Text(L10n.tr("dup.held.safe")) }
            else if let sent = held.sentAt { Text(L10n.format("dup.held.sent", Self.sentText(sent))) }
        }
        if let problem {
            Text(problem).font(.footnote).foregroundStyle(KhaytDesign.late)
        }
        Button(L10n.tr("dup.discard")) { discarding = true }
            .disabled(saving)
    }

    static func sentText(_ at: Date) -> String {
        "\u{2068}" + at.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened)
            .locale(L10n.locale).gregorian()) + "\u{2069}"
    }

    /// What the person changed, and nothing they did not.
    var change: DuplicateAsk.Change {
        let name = project.trimmingCharacters(in: .whitespacesAndNewlines)
        return DuplicateAsk.Change(
            project: name == (order.project ?? "").trimmingCharacters(in: .whitespacesAndNewlines) ? nil : name,
            dueDate: !isQuote && setDue ? Self.day(due) : nil,
            machineId: machineId.isEmpty ? nil : machineId)
    }

    static func day(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }

    private func save() async {
        await run { try await api.duplicateJob(order.id, change: change, isQuote: isQuote) }
        // No clear answer: the held try says so itself.
        if made == nil, let now = heldNow {
            held = now
            problem = nil
        }
    }

    private func askAgain() async {
        await run { try await api.duplicateAgain(order.id) }
        // A refusal let it go: the form again, as it was sent, with the reason.
        if made == nil, heldNow == nil { backToForm() }
    }

    private func run(_ ask: () async throws -> DuplicateAsk.Made) async {
        saving = true
        problem = nil
        do {
            made = try await ask()
        } catch let p as KhaytAPIClient.DuplicateProblem {
            problem = p.message
        } catch {
            problem = ErrorWords.say(error)
        }
        saving = false
    }

    private func discard() {
        api.discardPendingRoute(form: DuplicateAsk.form(order.id))
        problem = nil
        backToForm()
    }

    /// The ordinary form, holding what the let-go try asked for.
    private func backToForm() {
        if let asked = held.flatMap(DuplicateAsk.asked) {
            if let name = asked.project { project = name }
            if !isQuote, let day = asked.dueDate.flatMap(DueDateParser.parse) {
                setDue = true
                due = day
            }
            if let id = asked.machineId, machines.contains(where: { $0.id == id }) { machineId = id }
        }
        held = nil
    }
}
