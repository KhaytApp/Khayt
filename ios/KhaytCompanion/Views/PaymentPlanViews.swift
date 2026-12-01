import SwiftUI
import KhaytCore

/// Settings › Payment link (signed frame 276:3 · A, B): the shop's own
/// provider link on Khayt Cloud, shown to the customer on their page as Pay
/// deposit / Pay balance / Pay. The owner or a manager edits it; anyone
/// signed in sees it; signed out, the page says where it lives.
struct SettingsPayLinkPage: View {
    @EnvironmentObject private var api: KhaytAPIClient

    @State private var url = ""
    @State private var label = ""
    @State private var saved: CloudPayLink.Link?
    @State private var loaded = false
    @State private var busy = false
    @State private var problem: String?
    @State private var note: String?
    @State private var confirmRemove = false
    @State private var signingIn = false

    private var access: KhaytAPIClient.PayLinkAccess { api.payLinkAccess }
    private var mayWrite: Bool { access == .canEdit }
    private var trimmedURL: String { url.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var changed: Bool {
        trimmedURL != (saved?.url ?? "") || label.trimmingCharacters(in: .whitespacesAndNewlines) != (saved?.label ?? "")
    }

    var body: some View {
        SettingsPage {
            if access == .signedOut {
                SettingsPieces.eyebrow(L10n.tr("paylink.title"))
                Button { signingIn = true } label: {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(L10n.tr("cloud.sign_in")).font(.khayt(15, .semibold, relativeTo: .body)).foregroundStyle(KhaytDesign.brand)
                        Text(L10n.tr("paylink.signed_out")).font(.khayt(12.5, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(16)
                    .card()
                }
                .buttonStyle(.plain)
            } else {
                SettingsPieces.eyebrow(L10n.tr("paylink.title"))
                V2FieldCard {
                    V2Field(label: L10n.tr("paylink.url")) {
                        TextField(L10n.tr("paylink.url"), text: $url, prompt: Text(verbatim: "https://"))
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                            .font(.khayt(15, relativeTo: .body))
                            .disabled(!mayWrite || busy)
                    }
                    V2Field(label: L10n.tr("paylink.label"), last: true) {
                        TextField(L10n.tr("paylink.label"), text: $label)
                            .font(.khayt(15, relativeTo: .body))
                            .disabled(!mayWrite || busy)
                    }
                }
                SettingsPieces.foot(L10n.tr("paylink.note"))
                if !mayWrite, loaded { SettingsPieces.foot(L10n.tr("paylink.role")) }
                if let problem { V2Note(text: problem, tone: KhaytDesign.late).padding(.top, 8) }
                else if let note { V2Note(text: note).padding(.top, 8) }
                if mayWrite {
                    V2PrimaryButton(title: L10n.tr("paylink.save"), busy: busy,
                                    disabled: !changed || trimmedURL.isEmpty || !trimmedURL.lowercased().hasPrefix("https://")) {
                        Task { await save() }
                    }
                    .padding(.top, 14)
                    if saved != nil {
                        Button(role: .destructive) { confirmRemove = true } label: {
                            Text(L10n.tr("paylink.remove")).font(.khayt(15, .semibold, relativeTo: .body))
                                .frame(maxWidth: .infinity, minHeight: 46)
                        }
                        .disabled(busy)
                    }
                }
            }
        }
        .settingsPageTitle(L10n.tr("paylink.title"))
        .confirmationDialog(L10n.tr("paylink.remove_q"), isPresented: $confirmRemove, titleVisibility: .visible) {
            Button(L10n.tr("paylink.remove"), role: .destructive) { Task { await remove() } }
        } message: { Text(L10n.tr("paylink.remove_msg")) }
        .sheet(isPresented: $signingIn) { CloudSignInSheet() }
        .task(id: access) { await load() }
    }

    private func adopt(_ link: CloudPayLink.Link?) {
        saved = link
        url = link?.url ?? ""
        label = link?.label ?? ""
    }

    private func load() async {
        defer { loaded = true }
        guard access != .signedOut else { return }
        do { adopt(try await api.payLink()); problem = nil } catch { problem = error.localizedDescription }
    }

    private func save() async {
        guard !busy else { return }
        busy = true; defer { busy = false }
        problem = nil; note = nil
        do {
            adopt(try await api.savePayLink(url: trimmedURL, label: label))
            note = L10n.tr("paylink.saved")
            CompanionHaptics.success()
        } catch {
            problem = error.localizedDescription
            CompanionHaptics.warning()
        }
    }

    private func remove() async {
        guard !busy else { return }
        busy = true; defer { busy = false }
        problem = nil; note = nil
        do {
            try await api.removePayLink()
            adopt(nil)
            note = L10n.tr("paylink.removed")
        } catch {
            problem = error.localizedDescription
        }
    }
}

/// A job's payment plan (signed frame 276:3 · C, D, F): make one from what
/// is owed, tick each payment off as it arrives, replace or remove it. The
/// Mac's `PaymentPlanSheet`, on the phone.
struct PaymentPlanSheet: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss

    let order: QueueOrder
    let currency: String?
    let onChanged: () async -> Void

    @State private var plan: PaymentPlanState?
    @State private var busy = false
    @State private var problem: String?
    @State private var replacing = false
    @State private var removing = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text([order.displayTitle, order.displayClient].filter { $0 != "—" }.joined(separator: " · "))
                        .font(.khayt(13.5, relativeTo: .subheadline))
                        .foregroundStyle(KhaytDesign.note)
                    if let plan {
                        if plan.rows.isEmpty { empty(plan) } else { rows(plan) }
                    } else {
                        ProgressView().frame(maxWidth: .infinity)
                    }
                    if let problem { V2Note(text: problem, tone: KhaytDesign.late) }
                }
                .padding(16)
            }
            .editsShop()
            .background(KhaytDesign.ground.ignoresSafeArea())
            .navigationTitle(L10n.tr("plan.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } }
            }
            .confirmationDialog(L10n.tr("plan.replace_q"), isPresented: $replacing, titleVisibility: .visible) {
                Button(L10n.tr("plan.generate"), role: .destructive) { Task { await run { try await api.makePlan(orderId: order.id) } } }
            }
            .confirmationDialog(L10n.tr("plan.remove_q"), isPresented: $removing, titleVisibility: .visible) {
                Button(L10n.tr("plan.remove"), role: .destructive) { Task { await run { try await api.dropPlan(orderId: order.id) } } }
            } message: { Text(L10n.tr("plan.remove_msg")) }
            .task { plan = await api.paymentPlan(orderId: order.id) }
        }
    }

    @ViewBuilder
    private func empty(_ plan: PaymentPlanState) -> some View {
        V2Note(text: L10n.tr("plan.explains"))
        V2FieldCard {
            V2Field(label: L10n.tr("job.money.owing"), last: true) {
                Text(Money.text(plan.owed, currency))
                    .font(.khayt(22, .semibold, relativeTo: .title2).monospacedDigit())
                    .foregroundStyle(KhaytDesign.ink)
            }
        }
        if plan.owed > 0 {
            V2PrimaryButton(title: L10n.tr("plan.generate"), busy: busy) {
                Task { await run { try await api.makePlan(orderId: order.id) } }
            }
        } else {
            V2Note(text: L10n.tr(plan.price > 0 ? "plan.nothing_owed" : "plan.need_price"))
        }
    }

    @ViewBuilder
    private func rows(_ plan: PaymentPlanState) -> some View {
        Text(L10n.format("plan.progress", Money.text(plan.collected, currency), Money.text(plan.scheduled, currency)))
            .font(.khayt(15, .semibold, relativeTo: .body))
            .foregroundStyle(KhaytDesign.ink)
        VStack(spacing: 0) {
            ForEach(Array(plan.rows.enumerated()), id: \.element.id) { index, row in
                if index > 0 { Divider().overlay(KhaytDesign.hairline) }
                Button {
                    Task { await run { try await api.collectInstalment(orderId: order.id, rowId: row.id, collected: !row.paid) } }
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: row.paid ? "checkmark.circle.fill" : "circle")
                            .font(.system(size: 22))
                            .foregroundStyle(row.paid ? KhaytDesign.done : KhaytDesign.note)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(Money.text(row.amount, currency))
                                .font(.khayt(15.5, .semibold, relativeTo: .body).monospacedDigit())
                                .foregroundStyle(KhaytDesign.ink)
                            Text(dueLine(row))
                                .font(.khayt(12.5, relativeTo: .caption))
                                .foregroundStyle(overdue(row) ? KhaytDesign.late : KhaytDesign.note)
                        }
                        Spacer(minLength: 8)
                        Text(L10n.tr(row.paid ? "plan.paid" : "plan.unpaid"))
                            .font(.khayt(12.5, .semibold, relativeTo: .caption))
                            .foregroundStyle(row.paid ? KhaytDesign.note : KhaytDesign.attention)
                    }
                    .padding(.horizontal, 14).frame(minHeight: 58)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(busy || row.amount <= 0)
                .accessibilityLabel(Money.text(row.amount, currency) + ", " + dueLine(row))
                .accessibilityValue(L10n.tr(row.paid ? "plan.paid" : "plan.unpaid"))
                .accessibilityHint(L10n.tr(row.paid ? "plan.untick.hint" : "plan.tick.hint"))
            }
        }
        .card()
        V2PrimaryButton(title: L10n.tr("plan.replace"), busy: busy) { replacing = true }
            .padding(.top, 4)
        Button(role: .destructive) { removing = true } label: {
            Text(L10n.tr("plan.remove_button")).font(.khayt(15, .semibold, relativeTo: .body)).frame(maxWidth: .infinity, minHeight: 46)
        }
        .disabled(busy)
    }

    private func dueLine(_ row: PaymentPlanState.Row) -> String {
        if row.paid { return L10n.format("plan.paid_on", DueDateParser.display(row.paidAt) ?? "—") }
        return L10n.format("plan.due_on", DueDateParser.display(row.dueDate) ?? "—")
    }

    private func overdue(_ row: PaymentPlanState.Row) -> Bool {
        !row.paid && !row.dueDate.isEmpty && row.dueDate < BookWriter.localDay(Date())
    }

    private func run(_ work: () async throws -> Void) async {
        guard !busy else { return }
        busy = true; defer { busy = false }
        problem = nil
        do {
            try await work()
            CompanionHaptics.success()
            plan = await api.paymentPlan(orderId: order.id)
            await onChanged()
        } catch {
            problem = error.localizedDescription
            CompanionHaptics.warning()
        }
    }
}
