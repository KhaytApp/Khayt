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
    @State private var needsSignIn = false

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
                        TextField(L10n.tr("paylink.url"), text: $url, prompt: .hint("https://"))
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                            .font(.khayt(15, relativeTo: .body))
                            .disabled(!mayWrite || busy)
                    }
                    V2Field(label: L10n.tr("paylink.label"), last: true) {
                        TextField(L10n.tr("paylink.label"), text: $label, prompt: .hint(L10n.tr("paylink.label")))
                            .font(.khayt(15, relativeTo: .body))
                            .disabled(!mayWrite || busy)
                    }
                }
                SettingsPieces.foot(L10n.tr("paylink.note"))
                if !mayWrite, loaded { SettingsPieces.foot(L10n.tr("paylink.role")) }
                if let problem { V2Note(text: problem, tone: KhaytDesign.late).padding(.top, 8) }
                if needsSignIn {
                    Button { signingIn = true } label: {
                        Text(L10n.tr("cloud.sign_in_again")).font(.khayt(15, .semibold, relativeTo: .body))
                            .foregroundStyle(KhaytDesign.brand)
                            .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
                    }
                    .buttonStyle(.plain)
                }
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

    /// In the phone's words (`say`), and Sign in again when the cloud no
    /// longer takes this sign-in.
    private func failed(_ error: Error) {
        problem = KhaytAPIClient.say(error)
        needsSignIn = error is KhaytAPIClient.PayLinkSignInAgain
    }

    private func adopt(_ link: CloudPayLink.Link?) {
        saved = link
        url = link?.url ?? ""
        label = link?.label ?? ""
    }

    private func load() async {
        defer { loaded = true }
        guard access != .signedOut else { return }
        do { adopt(try await api.payLink()); problem = nil; needsSignIn = false } catch { failed(error) }
    }

    private func save() async {
        guard !busy else { return }
        busy = true; defer { busy = false }
        problem = nil; note = nil; needsSignIn = false
        do {
            adopt(try await api.savePayLink(url: trimmedURL, label: label))
            note = L10n.tr("paylink.saved")
            CompanionHaptics.success()
        } catch {
            failed(error)
            CompanionHaptics.warning()
        }
    }

    private func remove() async {
        guard !busy else { return }
        busy = true; defer { busy = false }
        problem = nil; note = nil; needsSignIn = false
        do {
            try await api.removePayLink()
            adopt(nil)
            note = L10n.tr("paylink.removed")
        } catch {
            failed(error)
        }
    }
}
