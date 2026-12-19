import SwiftUI
import KhaytCore

/// Settings › Team (frame 540:3, approved Dec 19): the shop's members on
/// Khayt Cloud. A viewer's row carries "Can watch cameras", which only the
/// owner can flip (A); everyone else sees it dimmed (B). The switch follows
/// the cloud's answer; a refusal puts it back and says why.
struct SettingsTeamPage: View {
    @EnvironmentObject private var api: KhaytAPIClient

    @State private var members: [CloudTeam.Member] = []
    @State private var loaded = false
    @State private var saving: Set<String> = []
    @State private var problem: String?
    @State private var needsSignIn = false
    @State private var signingIn = false

    private var mayEdit: Bool { PhoneTeam.mayEdit(cloudRole: api.cloud?.role) }
    private var rows: [PhoneTeam.Row] {
        PhoneTeam.rows(members, me: CloudSession.signedInEmail(), myRole: api.cloud?.role)
    }

    var body: some View {
        SettingsPage {
            SettingsPieces.eyebrow(L10n.tr("cloud.team.title"))
            if !loaded {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 30)
            } else if !rows.isEmpty {
                SettingsTeamCard(rows: rows, mayEdit: mayEdit, saving: saving) { row, allowed in
                    Task { await flip(row, to: allowed) }
                }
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

    private func say(_ code: MemberCameras.Code) {
        problem = PhoneTeam.words(code)
        needsSignIn = code == .signedOut
    }

    private func load() async {
        defer { loaded = true }
        do {
            members = try await api.teamMembers(); problem = nil; needsSignIn = false
        } catch let refused as PhoneTeam.Refused {
            say(refused.code)
        } catch {
            problem = KhaytAPIClient.say(error); needsSignIn = false
        }
    }

    private func flip(_ row: PhoneTeam.Row, to allowed: Bool) async {
        guard case .toggle(_, true) = row.cell, !saving.contains(row.email) else { return }
        saving.insert(row.email); defer { saving.remove(row.email) }
        problem = nil
        let answer = await api.setCameras(email: row.email, allowed: allowed)
        // The switch was never moved locally: it follows what the cloud stored.
        members = MemberCameras.apply(members, answer)
        switch answer {
        case .stored: CompanionHaptics.success()
        case .refused(let code):
            say(code)
            CompanionHaptics.warning()
            if code.reread { await load() }
        }
    }
}

/// The list and its foot, without loading or saving: the page hands it rows
/// and does the flip, so a test can draw the screen with stub members.
struct SettingsTeamCard: View {
    let rows: [PhoneTeam.Row]
    let mayEdit: Bool
    var saving: Set<String> = []
    var flip: (PhoneTeam.Row, Bool) -> Void = { _, _ in }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                    line(row, last: i == rows.count - 1)
                }
            }
            .card()
            SettingsPieces.foot(L10n.tr(mayEdit ? "cloud.team.note" : "cloud.team.owner_only"))
        }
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
            if case .toggle(let on, let editable) = row.cell {
                Toggle(L10n.tr("cloud.team.cameras"), isOn: Binding(
                    get: { on },
                    set: { new in flip(row, new) }))
                    .labelsHidden()
                    .tint(KhaytDesign.done)
                    .disabled(!editable || saving.contains(row.email))
                    .opacity(editable ? 1 : 0.45)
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
        var parts = [L10n.tr("role." + row.role)]
        switch row.cell {
        case .toggle: parts.append(L10n.tr("cloud.team.cameras"))
        case .always: parts.append(L10n.tr("cloud.team.cameras_always"))
        case .none: break   // a cloud older than the switch says nothing about cameras
        }
        if !row.verified { parts.append(L10n.tr("cloud.team.not_verified")) }
        return parts.joined(separator: " · ")
    }
}
