import SwiftUI

/// The Sync sheet's list of edits waiting to send, one row each, newest first,
/// with Undo where it can be (B2 part b; Figma frame 491:3, approved Dec 15).
///
/// Undo is offered only while every record the edit touched is still as it
/// wrote it and none of it has been sent (`EditJournal.listing`), and asks
/// first. Money is listed and never undone here: its row opens the job, where
/// Void or Refund lives. A new job the delete rule keeps (invoiced, paid) is
/// voided, not undone. While a send, pull or cloud round is under way, Undo
/// waits ("Sending…").
struct WaitingEditsSection: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var ordersNav: OrdersNavigationState
    /// Runs an action after the sheet has closed (see `SyncChip.after`).
    let handoff: (@escaping () -> Void) -> Void

    @State private var listing = EditJournal.Listing()
    @State private var asking: EditJournal.Row?
    @State private var problem: String?
    @State private var undoing = false

    var body: some View {
        // Never an empty Group carrying `.task`: it would not run
        // (swiftui-task-on-empty-group). The stack is always there.
        VStack(alignment: .leading, spacing: 0) {
            if !listing.rows.isEmpty || listing.earlier > 0 {
                Text(L10n.format("waiting.section", listing.rows.count + listing.earlier))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(KhaytDesign.note)
                    .textCase(.uppercase)
                    .padding(.bottom, 6)
                ForEach(listing.rows) { row in
                    rowView(row)
                    Divider()
                }
                if listing.earlier > 0 { earlierRow }
                if let problem {
                    Text(problem).font(.footnote).foregroundStyle(KhaytDesign.attention).padding(.top, 6)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: "\(api.pendingCount)-\(api.bookBusy)") { await reload() }
        .confirmationDialog(L10n.tr("waiting.confirm.title"),
                            isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }),
                            titleVisibility: .visible, presenting: asking) { row in
            Button(L10n.tr("waiting.confirm.undo"), role: .destructive) { Task { await undo(row) } }
            Button(L10n.tr("waiting.confirm.keep"), role: .cancel) {}
        } message: { row in
            Text(Self.title(row.entry) + "\n" + L10n.format("waiting.confirm.message", Self.time(row.entry.at)))
        }
    }

    private func reload() async { listing = await api.waitingEdits() }

    private func undo(_ row: EditJournal.Row) async {
        undoing = true
        problem = await api.undoWaitingEdit(row)?.message
        undoing = false
        await reload()
    }

    @ViewBuilder
    private func rowView(_ row: EditJournal.Row) -> some View {
        let dimmed = row.state != .undoable && row.state != .money && !Self.opens(row)
        HStack(alignment: .center, spacing: 10) {
            Circle().fill(Self.dot(row.state)).frame(width: 7, height: 7)
            VStack(alignment: .leading, spacing: 2) {
                Text(Self.title(row.entry)).font(.subheadline.weight(.medium)).lineLimit(2)
                Text(subtitle(row)).font(.caption).foregroundStyle(KhaytDesign.note).lineLimit(2)
            }
            .opacity(dimmed ? 0.55 : 1)
            Spacer(minLength: 8)
            action(row)
        }
        .padding(.vertical, 8)
        .accessibilityElement(children: .contain)
    }

    private func subtitle(_ row: EditJournal.Row) -> String {
        if api.bookBusy && row.state == .undoable { return L10n.tr("waiting.sending") }
        let at = L10n.format("waiting.at", Self.time(row.entry.at))
        let why: String?
        switch row.state {
        case .undoable: why = nil
        case .money: why = L10n.tr("waiting.money")
        case .laterFirst(let when): why = L10n.format("waiting.later_first", Self.time(when))
        case .changed: return L10n.tr("waiting.changed")
        case .sent: return L10n.tr("waiting.sent")
        case .keeps(let reason): why = L10n.tr(reason == KhaytAPIClient.unchecked ? "waiting.unchecked" : "waiting.keeps")
        }
        return why.map { at + " · " + $0 } ?? at
    }

    @ViewBuilder
    private func action(_ row: EditJournal.Row) -> some View {
        if row.state == .undoable {
            Button(L10n.tr(api.bookBusy ? "waiting.sending" : "waiting.undo")) { problem = nil; asking = row }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(api.bookBusy || undoing)
        } else if Self.opens(row), let job = Self.job(row.entry) {
            Button(L10n.tr("waiting.open")) { handoff { ordersNav.openOrder(id: job) } }
                .buttonStyle(.bordered)
                .controlSize(.small)
        }
    }

    private var earlierRow: some View {
        HStack(spacing: 10) {
            Circle().fill(KhaytDesign.note.opacity(0.5)).frame(width: 7, height: 7)
            VStack(alignment: .leading, spacing: 2) {
                Text(L10n.format("waiting.earlier.title", listing.earlier)).font(.subheadline.weight(.medium))
                Text(L10n.tr("waiting.earlier.detail")).font(.caption).foregroundStyle(KhaytDesign.note)
            }
            Spacer()
        }
        .padding(.vertical, 8)
    }

    // ── Words ─────────────────────────────────────────────────────────────

    /// Money and a job kept by the delete rule open their job.
    static func opens(_ row: EditJournal.Row) -> Bool {
        switch row.state {
        case .money, .keeps: return job(row.entry) != nil
        default: return false
        }
    }

    /// The job an edit touched, if any.
    static func job(_ entry: EditJournal.Entry) -> String? {
        if let s = entry.subject, entry.keys.contains("printLog/" + s) { return s }
        return entry.keys.sorted().first { $0.hasPrefix("printLog/") }.map { String($0.dropFirst("printLog/".count)) }
    }

    static func time(_ date: Date) -> String {
        date.formatted(Date.FormatStyle(date: .omitted, time: .shortened).locale(L10n.locale).gregorian())
    }

    static func dot(_ state: EditJournal.State) -> Color {
        switch state {
        case .undoable: return KhaytDesign.note
        case .money, .keeps: return KhaytDesign.attention
        default: return KhaytDesign.note.opacity(0.5)
        }
    }

    /// "Stage: Cable clips → Printing".
    static func title(_ entry: EditJournal.Entry) -> String {
        var title = L10n.tr("waiting.kind." + group(entry.bookEdit))
        if let name = entry.name { title += ": " + name }
        if let detail = entry.detail {
            // `cancelled` is not an `OrderStatus`: its own word, not the raw one.
            title += " → " + (OrderStatus(rawValue: detail)?.localizedLabel ?? DeferredMove.stageName(detail))
        }
        return title
    }

    static func group(_ kind: BookEdit.Kind?) -> String {
        guard let kind else { return "change" }
        switch kind {
        case .moveJob: return "stage"
        case .assignMachine, .printingOn: return "machine"
        case .editJob, .milestones, .connectorValues, .markShipped, .markDelivered: return "job"
        case .reviseQuote, .quoteFollowUp, .quoteShared: return "quote"
        case .ship: return "ship"
        case .newJob, .takeWaiting: return "new_job"
        case .waitingStatus: return "waiting_list"
        case .payment, .aboveBill: return "payment"
        case .refund: return "refund"
        case .paymentPlan: return "plan"
        case .voidInvoice, .voidUndone: return "void"
        case .creditNote, .creditNoteNumber, .creditNoteSent: return "credit_note"
        case .expense: return "expense"
        case .spoolRemaining, .addSpools, .deleteSpool: return "spool"
        case .logWaste: return "waste"
        case .draftOrder, .closeOrder, .receiveGoods: return "purchase_order"
        case .qcFailure: return "qc"
        case .careDone, .careDeferred: return "care"
        case .supplier: return "supplier"
        case .customerNote: return "customer"
        default: return "change"
        }
    }
}
