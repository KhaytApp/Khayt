import SwiftUI
import KhaytCore

/// Settings › Team (frame 540:3, approved Dec 19): the shop's members on
/// Khayt Cloud. A viewer's row carries "Can watch cameras", which only the
/// owner can flip (A); everyone else sees it dimmed (B). The switch follows
/// the cloud's answer; a refusal puts it back and says why.
struct SettingsTeamPage: View {
    @EnvironmentObject private var api: KhaytAPIClient

    @State private var rows: [PhoneTeam.Row] = []
    @State private var loaded = false
    @State private var saving: Set<String> = []
    @State private var problem: String?
    @State private var needsSignIn = false
    @State private var signingIn = false

    private var mayEdit: Bool { PhoneTeam.mayEdit(cloudRole: api.cloud?.role) }

    var body: some View {
        SettingsPage {
            SettingsPieces.eyebrow(L10n.tr("cloud.team.title"))
            if !loaded {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 30)
            } else if !rows.isEmpty {
                VStack(spacing: 0) {
                    ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                        line(row, last: i == rows.count - 1)
                    }
                }
                .card()
                SettingsPieces.foot(L10n.tr(mayEdit ? "cloud.team.note" : "cloud.team.owner_only"))
            }
            if let problem { V2Note(text: problem, tone: KhaytDesign.late).padding(.top, 8) }
            if needsSignIn {
                Button { signingIn = true } label: {
                    Text(L10n.tr("cloud.sign_in_again")).font(.khayt(15, .semibold, relativeTo: .body))
                        .foregroundStyle(KhaytDesign.brand)
                        .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
                }
                .buttonStyle(.plain)
            }
        }
        .settingsPageTitle(L10n.tr("cloud.team.title"))
        .refreshable { await load() }
        .sheet(isPresented: $signingIn) { CloudSignInSheet() }
        .task(id: api.cloud?.token) { await load() }
    }

    private func line(_ row: PhoneTeam.Row, last: Bool) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(row.isMe ? L10n.format("cloud.team.you", row.email) : row.email)
                    .font(.khayt(15, .medium, relativeTo: .body))
                    .foregroundStyle(KhaytDesign.ink)
                    .lineLimit(1).truncationMode(.middle)
                Text(subtitle(row))
                    .font(.khayt(12, .medium, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            if let on = row.cameras {
                Toggle(L10n.tr("cloud.team.cameras"), isOn: Binding(
                    get: { on },
                    set: { new in Task { await flip(row, to: new) } }))
                    .labelsHidden()
                    .tint(KhaytDesign.done)
                    .disabled(!mayEdit || saving.contains(row.email))
                    .opacity(mayEdit ? 1 : 0.45)
            } else {
                Text(L10n.tr("role." + row.role))
                    .font(.khayt(13, .semibold, relativeTo: .footnote))
                    .foregroundStyle(KhaytDesign.note)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .frame(minHeight: 60)
        .overlay(alignment: .bottom) {
            if !last { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
        }
        .accessibilityElement(children: .combine)
    }

    private func subtitle(_ row: PhoneTeam.Row) -> String {
        var parts = [L10n.tr("role." + row.role),
                     L10n.tr(row.cameras == nil ? "cloud.team.cameras_always" : "cloud.team.cameras")]
        if !row.verified { parts.append(L10n.tr("cloud.team.not_verified")) }
        return parts.joined(separator: " · ")
    }

    private func failed(_ error: Error) {
        if let f = error as? PhoneTeam.Failure {
            problem = PhoneTeam.words(f)
            needsSignIn = f == .signInAgain
        } else {
            problem = KhaytAPIClient.say(error)
            needsSignIn = false
        }
    }

    private func load() async {
        defer { loaded = true }
        do { rows = try await api.teamRows(); problem = nil; needsSignIn = false } catch { failed(error) }
    }

    private func flip(_ row: PhoneTeam.Row, to allowed: Bool) async {
        guard mayEdit, !saving.contains(row.email) else { return }
        saving.insert(row.email); defer { saving.remove(row.email) }
        problem = nil
        do {
            let answer = try await api.setCameras(email: row.email, allowed: allowed)
            rows = PhoneTeam.applying(answer, to: rows)
            CompanionHaptics.success()
        } catch {
            // The switch was never moved locally, so it stays where the cloud has it.
            failed(error)
            CompanionHaptics.warning()
            if (error as? PhoneTeam.Failure) == .gone { await load() }
        }
    }
}
