import SwiftUI
import KhaytCore

/// A credit note: how much, and why (signed frame 270:3 · B). The amount opens
/// on what is left uncredited and can be no more; it is in the job's own
/// currency. The Mac's `CreditNoteSheet`, on the phone.
struct CreditNoteSheet: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss

    let order: QueueOrder
    let currency: String?
    /// Called with the new note's id, to show its paper.
    let onIssued: (String?) async -> Void
    /// Called with what to say when the note is stuck pending (the sheet has closed).
    let onStuck: (String) async -> Void

    /// The job as the sheet shows it: read again when the Mac's copy turned
    /// out different (a note it took, a lost reply's included; a void), so
    /// the room the next tap is judged against is the one on screen.
    @State private var state: InvoiceReversalState
    @State private var amount = ""
    @State private var reason = ""
    @State private var isSaving = false
    @State private var error: String?

    init(order: QueueOrder, state: InvoiceReversalState, currency: String?,
         onStuck: @escaping (String) async -> Void = { _ in },
         onIssued: @escaping (String?) async -> Void) {
        self.order = order
        self.currency = currency
        self.onIssued = onIssued
        self.onStuck = onStuck
        _state = State(initialValue: state)
    }

    private var typed: Double? { SpoolDraft.price(amount) }
    private var valid: Bool { (typed ?? 0) > 0 && (typed ?? 0) <= state.room + 0.005 }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(L10n.format("reversal.credit.ref", order.reference, order.displayTitle,
                                     Money.text(state.price, currency)))
                        .font(.khayt(13.5, relativeTo: .subheadline))
                        .foregroundStyle(KhaytDesign.note)
                        .fixedSize(horizontal: false, vertical: true)
                    if state.voided {
                        V2Note(text: L10n.tr("reversal.credit.voided_meanwhile"))
                    } else if !state.hasInvoice {
                        V2Note(text: L10n.tr("reversal.credit.no_invoice_meanwhile"))
                    } else if state.room < 0.01 {
                        V2Note(text: L10n.tr("reversal.credit.nothing_left"))
                    } else {
                        V2FieldCard {
                            V2Field(label: L10n.format("reversal.credit.amount", currency ?? "")) {
                                TextField(L10n.tr("reversal.credit.amount.plain"), text: $amount, prompt: Text(verbatim: "0.00"))
                                    .keyboardType(.decimalPad)
                                    .font(.khayt(26, .semibold, relativeTo: .title).monospacedDigit())
                            }
                            V2Field(label: L10n.tr("reversal.credit.reason"), last: true) {
                                TextField(L10n.tr("reversal.credit.reason"), text: $reason,
                                          prompt: Text(L10n.tr("reversal.credit.reason.placeholder")), axis: .vertical)
                                    .lineLimit(2...4)
                                    .font(.khayt(16, relativeTo: .body))
                            }
                        }
                        V2Note(text: L10n.format("reversal.credit.room", Money.text(state.room, currency)),
                               tone: (typed ?? 0) > state.room + 0.005 ? KhaytDesign.late : KhaytDesign.note)
                        if let error { V2Note(text: error, tone: KhaytDesign.late) }
                        V2PrimaryButton(title: L10n.tr("reversal.credit.generate"), busy: isSaving, disabled: !valid) {
                            Task { await save() }
                        }
                        .padding(.top, 4)
                    }
                }
                .padding(16)
            }
            .editsShop()
            .scrollDismissesKeyboard(.interactively)
            .background(KhaytDesign.ground.ignoresSafeArea())
            .navigationTitle(L10n.tr("reversal.credit.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } }
            }
            .onAppear {
                amount = String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"), state.room)
            }
        }
    }

    private func save() async {
        guard !isSaving, let typed, valid else { return }
        isSaving = true
        error = nil
        defer { isSaving = false }
        do {
            let id = try await api.issueCreditNote(orderId: order.id, amount: min(max(0.01, typed), state.room),
                                                   reason: reason.trimmingCharacters(in: .whitespacesAndNewlines),
                                                   seenRoom: state.room, currency: currency)
            CompanionHaptics.success()
            dismiss()
            await onIssued(id)
        } catch let stuck as KhaytAPIClient.ReversalStuck {
            // The note is in the book and will travel: no retry against a
            // room that already holds it. Closed, and said on the job.
            CompanionHaptics.warning()
            dismiss()
            await onStuck(stuck.localizedDescription)
        } catch {
            self.error = error.localizedDescription
            CompanionHaptics.warning()
            // The job as the book holds it now. A different room clears the
            // amount: the next note is typed against what is really left.
            if let now = await api.reversalState(orderId: order.id), now != state {
                if abs(now.room - state.room) > 0.005 { amount = "" }
                state = now
            }
        }
    }
}

/// Voiding an invoice (signed frame 270:3 · C). Asked, because it cannot be
/// taken back; a reason, and — when the job has a weight and a material to
/// book — whether its filament goes on the waste log. The Mac's
/// `VoidInvoiceSheet`, on the phone.
struct VoidInvoiceSheet: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss

    let order: QueueOrder
    let onVoided: () async -> Void

    @State private var reason = ""
    @State private var logWaste = true
    @State private var material: VoidMaterial?
    @State private var isSaving = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(L10n.format("reversal.void.confirm", order.reference))
                        .font(.khayt(15, .medium, relativeTo: .body))
                        .foregroundStyle(KhaytDesign.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    V2FieldCard {
                        V2Field(label: L10n.tr("reversal.void.reason"), last: material?.loggable != true) {
                            TextField(L10n.tr("reversal.void.reason"), text: $reason,
                                      prompt: Text(L10n.tr("reversal.void.reason.placeholder")), axis: .vertical)
                                .lineLimit(1...3)
                                .font(.khayt(16, relativeTo: .body))
                        }
                        if let material, material.loggable {
                            V2Field(label: L10n.tr("reversal.void.waste"), last: true) {
                                Toggle(isOn: $logWaste) {
                                    Text(L10n.format("reversal.void.waste.amount",
                                                     Int(material.weight.rounded()).formatted(.number.locale(L10n.locale)),
                                                     material.material))
                                        .font(.khayt(14.5, relativeTo: .subheadline))
                                        .foregroundStyle(KhaytDesign.ink)
                                }
                                .tint(KhaytDesign.brand)
                            }
                        }
                    }
                    V2Note(text: L10n.tr("reversal.void.note"))
                    if let error { V2Note(text: error, tone: KhaytDesign.late) }
                    V2PrimaryButton(title: L10n.tr("reversal.void.button"), busy: isSaving, tint: KhaytDesign.late) {
                        Task { await save() }
                    }
                    .padding(.top, 4)
                }
                .padding(16)
            }
            .editsShop()
            .scrollDismissesKeyboard(.interactively)
            .background(KhaytDesign.ground.ignoresSafeArea())
            .navigationTitle(L10n.tr("reversal.void.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } }
            }
            .task(id: order.id) { material = await api.voidMaterial(orderId: order.id) }
        }
    }

    private func save() async {
        guard !isSaving else { return }
        isSaving = true
        error = nil
        defer { isSaving = false }
        do {
            try await api.voidInvoice(orderId: order.id, reason: reason.trimmingCharacters(in: .whitespacesAndNewlines),
                                      logWaste: logWaste && material?.loggable == true)
            CompanionHaptics.success()
            dismiss()
            await onVoided()
        } catch {
            self.error = error.localizedDescription
            CompanionHaptics.warning()
        }
    }
}

/// A credit note's paper (signed frame 270:3 · D): the document the Mac and
/// the desktop print, drawn on the phone and shared as a PDF.
struct CreditNotePage: View {
    @EnvironmentObject private var api: KhaytAPIClient
    let orderId: String
    let noteId: String

    var body: some View {
        PaperPage(title: L10n.tr("reversal.credit.paper"), failure: InvoiceRefusal.failed.message,
                  onShare: { api.markCreditNoteSent(orderId: orderId, noteId: noteId) }) {
            switch await api.creditNotePaper(orderId: orderId, noteId: noteId) {
            case .refused(let why): return .refused(why.message)
            case .paper(let doc, let filename): return .paper(doc, filename: filename, wholePage: false, warning: nil)
            }
        }
    }
}

/// Which credit note's paper is open.
struct CreditPaperSubject: Identifiable, Hashable {
    let noteId: String
    var id: String { noteId }
}
