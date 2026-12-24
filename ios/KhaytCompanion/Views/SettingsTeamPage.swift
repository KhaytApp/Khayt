import SwiftUI
import KhaytCore

/// Settings › Team (frames 540:3 and 542:3, approved Dec 19): the shop's
/// members on Khayt Cloud.
///
/// - A viewer's row carries "Can watch cameras", which only the owner can
///   flip; everyone else sees it dimmed. The switch follows the cloud's
///   answer; a refusal puts it back and says why.
/// - The owner and a manager invite, remove a member (swipe the row, as
///   everywhere on iPhone; VoiceOver gets a Remove action) and see the
///   signed-in devices, with Sign Out on each they may sign out (A, B).
/// - Anyone but the owner may leave the shop, with their own password (D).
/// - The owner, and a manager for operators and viewers, change a member's
///   role from a menu on the row (frame 546:5); making someone a manager, or
///   a viewer who loses the cameras, asks first.
///
/// What a refusal says is picked by its reason (`PhoneTeam.said`).
struct SettingsTeamPage: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss

    @State private var members: [CloudTeam.Member] = []
    @State private var devices: [CloudTeam.Device] = []
    @State private var loaded = false
    @State private var saving: Set<String> = []
    @State private var problem: String?
    @State private var problemTone = KhaytDesign.late
    @State private var notice: String?
    @State private var needsSignIn = false
    @State private var signingIn = false

    @State private var inviteEmail = ""
    @State private var inviteRole = "operator"
    @State private var inviting = false
    @State private var removing: PhoneTeam.Row?
    @State private var signingOut: CloudTeam.Device?
    /// A role change waiting on its sheet (546:5 C).
    @State private var asking: TeamRoleAsk?
    @State private var askingLeave = false
    /// The member's own password for Leave: typed into the alert, sent in
    /// that one request, and cleared on Cancel and after every answer.
    /// Never stored, never logged.
    @State private var leavePassword = ""
    @State private var leavingNow = false
    @State private var unsentAtLeave: Int? = 0
    /// Whether the alert says the shop goes from this phone: what is then done.
    @State private var wipesAtLeave = false

    /// The cloud account's role, capped at this phone's own (`PhoneTeam.gateRole`):
    /// what the page lets this phone do.
    private var myRole: String? { PhoneTeam.gateRole(cloudRole: api.cloud?.role, acting: api.settings.effectiveRole) }
    private var mayEdit: Bool { PhoneTeam.mayEdit(cloudRole: myRole) }
    private var manages: Bool { PhoneTeam.manages(cloudRole: myRole) }
    private var rows: [PhoneTeam.Row] {
        PhoneTeam.rows(members, me: CloudSession.signedInEmail(), myRole: myRole)
    }

    var body: some View {
        SettingsPage {
            SettingsPieces.eyebrow(L10n.tr("cloud.team.title"))
            if !loaded {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 30)
            } else if !rows.isEmpty {
                SettingsTeamCard(rows: rows, mayEdit: mayEdit, saving: saving,
                                 flip: { row, allowed in Task { await flip(row, to: allowed) } },
                                 canRemove: { PhoneTeam.mayRemove($0, myRole: myRole) },
                                 remove: { removing = $0 },
                                 roleChoices: { PhoneTeam.roleChoices(for: $0, myRole: myRole) },
                                 setRole: { row, role in ask(row, role) },
                                 ownerTold: PhoneTeam.ownerIsTold(cloudRole: myRole))
            }
            if let notice { V2Note(text: notice, tone: KhaytDesign.done).padding(.top, 8) }
            if let problem { V2Note(text: problem, tone: problemTone).padding(.top, 8) }
            if needsSignIn {
                Button { signingIn = true } label: {
                    Text(L10n.tr("cloud.sign_in_again")).font(.khayt(15, .semibold, relativeTo: .body))
                        .foregroundStyle(KhaytDesign.brand)
                        .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
                }
                .buttonStyle(.plain)
            }
            if loaded && manages {
                SettingsTeamInviteCard(email: $inviteEmail, role: $inviteRole, busy: inviting) {
                    Task { await invite() }
                }
                .padding(.top, 20)
                if !devices.isEmpty {
                    SettingsPieces.eyebrow(L10n.tr("cloud.team.devices_title")).padding(.top, 20)
                    SettingsTeamDevicesCard(devices: devices, saving: saving,
                                            canSignOut: { PhoneTeam.maySignOut($0, myRole: myRole) },
                                            signOut: { signingOut = $0 })
                }
            }
            if loaded && PhoneTeam.mayLeave(cloudRole: api.cloud?.role) {
                Button {
                    leavePassword = ""
                    Task {
                        // What leaving deletes that has not reached the shop.
                        unsentAtLeave = await api.unsentBeforeSignOut()
                        wipesAtLeave = api.cloudSignOutLeavesShop
                        askingLeave = true
                    }
                } label: {
                    HStack {
                        Text(L10n.tr("cloud.team.leave")).font(.khayt(15, .semibold, relativeTo: .body))
                            .foregroundStyle(KhaytDesign.late)
                        Spacer()
                        if leavingNow { ProgressView() }
                    }
                    .padding(.horizontal, 16)
                    .frame(maxWidth: .infinity, minHeight: 52)
                    .card()
                }
                .buttonStyle(.plain)
                .disabled(leavingNow)
                .padding(.top, 20)
            }
        }
        .settingsPageTitle(L10n.tr("cloud.team.title"))
        .refreshable { await load() }
        .sheet(isPresented: $signingIn) { CloudSignInSheet() }
        .task(id: api.cloud?.token) { await load() }
        .confirmationDialog(L10n.tr("cloud.team.remove_title"),
                            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                            titleVisibility: .visible, presenting: removing) { row in
            Button(L10n.tr("cloud.team.remove"), role: .destructive) { Task { await remove(row) } }
            Button(L10n.tr("common.cancel"), role: .cancel) {}
        } message: { row in
            Text(L10n.format("cloud.team.remove_body", row.email))
        }
        .confirmationDialog(L10n.tr("cloud.team.sign_out_title"),
                            isPresented: Binding(get: { signingOut != nil }, set: { if !$0 { signingOut = nil } }),
                            titleVisibility: .visible, presenting: signingOut) { device in
            Button(L10n.tr("cloud.team.sign_out"), role: .destructive) { Task { await signOut(device) } }
            Button(L10n.tr("common.cancel"), role: .cancel) {}
        } message: { _ in
            Text(L10n.tr("cloud.team.sign_out_body"))
        }
        .confirmationDialog(asking.map(\.title) ?? "",
                            isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }),
                            titleVisibility: .visible, presenting: asking) { change in
            Button(change.action) { Task { await setRole(change.row, change.role) } }
            Button(L10n.tr("common.cancel"), role: .cancel) {}
        } message: { change in
            Text(change.body)
        }
        .alert(L10n.tr("cloud.team.leave_title"), isPresented: $askingLeave) {
            SecureField(L10n.tr("cloud.signin.password"), text: $leavePassword)
                .textContentType(.password)
            Button(L10n.tr("cloud.team.leave_action"), role: .destructive) {
                let password = leavePassword
                leavePassword = ""
                Task { await leave(password: password) }
            }
            .disabled(leavePassword.isEmpty)
            Button(L10n.tr("common.cancel"), role: .cancel) { leavePassword = "" }
        } message: {
            Text(Self.leaveMessage(wipes: wipesAtLeave, unsent: unsentAtLeave, held: api.heldAtSignOut)
                 + (wipesAtLeave ? api.moneyListedLine : ""))
        }
    }

    // MARK: - Answers

    private func say(_ code: MemberCameras.Code) {
        problem = PhoneTeam.words(code)
        problemTone = KhaytDesign.late
        needsSignIn = code == .signedOut
    }

    /// A refused change: the reason's line, in amber as drawn (542:3 C).
    private func refused(_ error: Error, email: String = "") {
        notice = nil
        if let refusal = error as? CloudTeam.Refusal {
            problem = PhoneTeam.said(refusal, email: email)
            problemTone = KhaytDesign.attention
            needsSignIn = PhoneTeam.needsSignIn(refusal)
        } else if let refused = error as? PhoneTeam.Refused {
            say(refused.code)
        } else {
            problem = KhaytAPIClient.say(error)
            problemTone = KhaytDesign.late
            needsSignIn = false
        }
        CompanionHaptics.warning()
    }

    private func load() async {
        defer { loaded = true }
        do {
            members = try await api.teamMembers(); problem = nil; needsSignIn = false
        } catch let refused as PhoneTeam.Refused {
            say(refused.code)
        } catch {
            problem = KhaytAPIClient.say(error); problemTone = KhaytDesign.late; needsSignIn = false
        }
        if manages {
            // The devices are a second list: its failure leaves the members shown.
            devices = (try? await api.teamDevices()) ?? []
        } else {
            devices = []
        }
    }

    // MARK: - Changes

    private func flip(_ row: PhoneTeam.Row, to allowed: Bool) async {
        guard case .toggle(_, true) = row.cell, !saving.contains(row.email) else { return }
        saving.insert(row.email); defer { saving.remove(row.email) }
        problem = nil; notice = nil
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

    private func invite() async {
        let email = inviteEmail.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !email.isEmpty, !inviting else { return }
        inviting = true; defer { inviting = false }
        problem = nil; notice = nil
        do {
            let emailed = try await api.teamInvite(email, role: inviteRole)
            notice = L10n.format(emailed ? "cloud.team.invited" : "cloud.team.invited_no_mail", email)
            inviteEmail = ""
            CompanionHaptics.success()
            await load()
        } catch {
            refused(error, email: email)
        }
    }

    private func remove(_ row: PhoneTeam.Row) async {
        guard !saving.contains(row.email) else { return }
        saving.insert(row.email); defer { saving.remove(row.email) }
        problem = nil; notice = nil
        do {
            try await api.teamRemove(row.email)
            CompanionHaptics.success()
        } catch {
            refused(error, email: row.email)
        }
        await load()
    }

    /// A change from a row's menu: asked first when it makes a manager or
    /// takes the cameras away, else sent at once.
    private func ask(_ row: PhoneTeam.Row, _ role: String) {
        guard role != row.role, !saving.contains(row.email) else { return }
        if let kind = PhoneTeam.roleAsk(row, to: role) {
            asking = TeamRoleAsk(row: row, role: role, ask: kind)
        } else {
            Task { await setRole(row, role) }
        }
    }

    private func setRole(_ row: PhoneTeam.Row, _ role: String) async {
        guard !saving.contains(row.email) else { return }
        saving.insert(row.email); defer { saving.remove(row.email) }
        problem = nil; notice = nil
        do {
            let answer = try await api.teamSetRole(row.email, role: role)
            if answer.changed != false { CompanionHaptics.success() }
        } catch {
            refused(error, email: row.email)
        }
        // Either way: a viewer's camera switch moved with the role, and a
        // `changed` refusal means someone else got there first.
        await load()
    }

    private func signOut(_ device: CloudTeam.Device) async {
        guard !saving.contains(device.id) else { return }
        saving.insert(device.id); defer { saving.remove(device.id) }
        problem = nil; notice = nil
        do {
            try await api.teamSignOut(device: device.id)
            CompanionHaptics.success()
        } catch {
            refused(error)
        }
        await load()
    }

    /// What Leave says first. With no Mac paired (`wipes`) the shop's book goes
    /// from this phone too, and any unsent changes with it: said as Sign out says it.
    static func leaveMessage(wipes: Bool, unsent: Int?, held: Int) -> String {
        let what = L10n.tr("cloud.team.leave_body")
        return wipes ? what + "\n\n" + SettingsCloudPage.leaveMessage(unsent: unsent, held: held) : what
    }

    private func leave(password: String) async {
        guard !password.isEmpty, !leavingNow else { return }
        leavingNow = true; defer { leavingNow = false }
        problem = nil; notice = nil
        do {
            try await api.teamLeave(password: password, saidItWipes: wipesAtLeave)
            CompanionHaptics.success()
            dismiss()
        } catch {
            refused(error)
        }
    }
}

/// A role change the page asks about before sending (546:5 C).
struct TeamRoleAsk: Identifiable {
    let row: PhoneTeam.Row
    let role: String
    let ask: PhoneTeam.RoleAsk
    var id: String { row.email + "→" + role }
    var title: String {
        L10n.format(ask == .manager ? "cloud.team.role_manager_title" : "cloud.team.role_viewer_title", row.email)
    }
    var body: String { L10n.tr(ask == .manager ? "cloud.team.role_manager_body" : "cloud.team.role_viewer_body") }
    var action: String { L10n.tr(ask == .manager ? "cloud.team.role_manager_action" : "cloud.team.role_viewer_action") }
}

/// The list and its foot, without loading or saving: the page hands it rows
/// and does the flip and the remove, so a test can draw the screen with stub
/// members.
struct SettingsTeamCard: View {
    let rows: [PhoneTeam.Row]
    let mayEdit: Bool
    var saving: Set<String> = []
    var flip: (PhoneTeam.Row, Bool) -> Void = { _, _ in }
    /// Whether the row offers Remove (`PhoneTeam.mayRemove`).
    var canRemove: (PhoneTeam.Row) -> Bool = { _ in false }
    /// Asks to remove: the page confirms first.
    var remove: (PhoneTeam.Row) -> Void = { _ in }
    /// A test's way to draw one row swiped open (frame 542:3 A).
    var openRow: String? = nil
    /// The roles the row's menu offers (`PhoneTeam.roleChoices`); none draws
    /// the role as a plain label.
    var roleChoices: (PhoneTeam.Row) -> [String] = { _ in [] }
    /// A role picked from a row's menu: the page asks or sends.
    var setRole: (PhoneTeam.Row, String) -> Void = { _, _ in }
    /// A manager's phone: the owner is told of each change (546:5 B).
    var ownerTold = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                    let removable = canRemove(row) && !saving.contains(row.email)
                    SwipeToRemove(enabled: removable, startsOpen: openRow == row.email,
                                  label: L10n.tr("cloud.team.remove")) {
                        remove(row)
                    } content: {
                        line(row, last: i == rows.count - 1)
                    }
                }
            }
            .card()
            SettingsPieces.foot(L10n.tr(mayEdit ? "cloud.team.note" : "cloud.team.owner_only"))
            if ownerTold { SettingsPieces.foot(L10n.tr("cloud.team.owner_told")) }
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
            if saving.contains(row.email) {
                ProgressView()
            } else {
                let choices = roleChoices(row)
                HStack(spacing: 10) {
                    if !choices.isEmpty { roleMenu(row, choices) }
                    if case .toggle(let on, let editable) = row.cell {
                        Toggle(L10n.tr("cloud.team.cameras"), isOn: Binding(
                            get: { on },
                            set: { new in flip(row, new) }))
                            .labelsHidden()
                            .tint(KhaytDesign.done)
                            .disabled(!editable)
                            .opacity(editable ? 1 : 0.45)
                    } else if choices.isEmpty {
                        Text(L10n.tr("role." + row.role))
                            .font(.khayt(13, .semibold, relativeTo: .footnote))
                            .foregroundStyle(KhaytDesign.note)
                    }
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .frame(minHeight: 60)
        .background(KhaytDesign.surface)
        .overlay(alignment: .bottom) {
            if !last { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
        }
        .accessibilityElement(children: .combine)
    }

    /// The role as a menu (546:5 A, B): the current one ticked, a pick
    /// handed to the page.
    private func roleMenu(_ row: PhoneTeam.Row, _ choices: [String]) -> some View {
        Menu {
            Picker(L10n.tr("cloud.team.role_menu"), selection: Binding(
                get: { row.role },
                set: { new in if new != row.role { setRole(row, new) } })) {
                ForEach(choices, id: \.self) { r in Text(L10n.tr("role." + r)).tag(r) }
            }
        } label: {
            HStack(spacing: 4) {
                Text(L10n.tr("role." + row.role))
                    .font(.khayt(13, .semibold, relativeTo: .footnote))
                Image(systemName: "chevron.up.chevron.down")
                    .font(.system(size: 10, weight: .semibold))
            }
            .foregroundStyle(KhaytDesign.brand)
            .frame(minHeight: 44)
        }
        .accessibilityLabel(L10n.tr("cloud.team.role_menu"))
        .accessibilityValue(L10n.tr("role." + row.role))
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

/// A row that swipes BACK (towards the leading edge: left in English, right
/// in Arabic) to show a red Remove, the iPhone idiom, in a card rather than a
/// List. Letting go past half the button leaves it open; tapping it asks.
/// VoiceOver and Voice Control get the same as a named action.
struct SwipeToRemove<Content: View>: View {
    let enabled: Bool
    var startsOpen = false
    let label: String
    let onRemove: () -> Void
    @ViewBuilder let content: () -> Content

    @Environment(\.layoutDirection) private var direction
    @State private var drag: CGFloat = 0
    @State private var open = false
    static var width: CGFloat { 96 }

    /// The drag is read on screen (global space): towards the leading edge is
    /// left in English, right in Arabic. `.offset` is in the row's own space,
    /// which SwiftUI already mirrors in Arabic, so the row moves by `-shown`
    /// in both.
    private var back: CGFloat { direction == .rightToLeft ? 1 : -1 }
    private var shown: CGFloat { (open ? Self.width : 0) + drag * back }

    var body: some View {
        ZStack(alignment: .trailing) {
            if enabled && shown > 0 {
                Button {
                    withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) { open = false; drag = 0 }
                    onRemove()
                } label: {
                    Text(label)
                        .font(.khayt(14, .semibold, relativeTo: .subheadline))
                        .foregroundStyle(Color.white)
                        .frame(width: max(Self.width, shown))
                        .frame(maxHeight: .infinity)
                        .background(KhaytDesign.late)
                }
                .buttonStyle(.plain)
                .accessibilityHidden(true)
            }
            content()
                .offset(x: -min(max(shown, 0), Self.width * 1.6))
                .gesture(
                    DragGesture(minimumDistance: 14, coordinateSpace: .global)
                        .onChanged { value in
                            guard enabled, abs(value.translation.width) > abs(value.translation.height) else { return }
                            drag = value.translation.width
                        }
                        .onEnded { _ in
                            let total = shown
                            withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                                open = enabled && total > Self.width / 2
                                drag = 0
                            }
                        },
                    including: enabled ? .all : .subviews
                )
        }
        .clipped()
        .onAppear { if startsOpen && enabled { open = true } }
        .onChange(of: enabled) { _, now in if !now { open = false; drag = 0 } }
        .accessibilityElement(children: .combine)
        .accessibilityAction(named: enabled ? label : "") { if enabled { onRemove() } }
    }
}

/// The owner's or a manager's invite (542:3 A): the address, the role, the
/// button, and what the invite does.
struct SettingsTeamInviteCard: View {
    @Binding var email: String
    @Binding var role: String
    var busy = false
    let invite: () -> Void

    private var ready: Bool { !email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !busy }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SettingsPieces.eyebrow(L10n.tr("cloud.team.invite_title"))
            VStack(alignment: .leading, spacing: 12) {
                TextField(L10n.tr("cloud.team.email"), text: $email, prompt: .hint(L10n.tr("cloud.team.email")))
                    .textContentType(.emailAddress)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.send)
                    .onSubmit { if ready { invite() } }
                    .font(.khayt(15, .medium, relativeTo: .body))
                    .padding(.horizontal, 12)
                    .frame(minHeight: 44)
                    .background(KhaytDesign.sunk, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                Picker(L10n.tr("cloud.team.invite_title"), selection: $role) {
                    ForEach(CloudTeam.invitableRoles, id: \.self) { r in
                        Text(L10n.tr("role." + r)).tag(r)
                    }
                }
                .pickerStyle(.segmented)
                Button(action: invite) {
                    HStack {
                        Spacer()
                        if busy { ProgressView().tint(KhaytDesign.ground) }
                        Text(L10n.tr("cloud.team.invite"))
                            .font(.khayt(15, .semibold, relativeTo: .body))
                            .foregroundStyle(KhaytDesign.ground)
                        Spacer()
                    }
                    .frame(minHeight: 46)
                    .background(KhaytDesign.brand, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .opacity(ready ? 1 : 0.5)
                }
                .buttonStyle(.plain)
                .disabled(!ready)
            }
            .padding(16)
            .card()
            SettingsPieces.foot(L10n.tr("cloud.team.invite_hint"))
        }
    }
}

/// The signed-in devices (542:3 B): who each key is, since when, when it was
/// last used; Sign Out on those this phone may sign out. The shop's own key
/// and this iPhone never offer it.
struct SettingsTeamDevicesCard: View {
    let devices: [CloudTeam.Device]
    var saving: Set<String> = []
    var canSignOut: (CloudTeam.Device) -> Bool = { _ in false }
    var signOut: (CloudTeam.Device) -> Void = { _ in }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(spacing: 0) {
                ForEach(Array(devices.enumerated()), id: \.element.id) { i, d in
                    line(d, last: i == devices.count - 1)
                }
            }
            .card()
            SettingsPieces.foot(L10n.tr("cloud.team.devices_explain"))
        }
    }

    private func line(_ d: CloudTeam.Device, last: Bool) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(d.isShopKey ? L10n.tr("cloud.team.devices_shop_key") : (d.account ?? L10n.tr("role.owner")))
                        .font(.khayt(15, .medium, relativeTo: .body))
                        .foregroundStyle(KhaytDesign.ink)
                        .lineLimit(1).truncationMode(.middle)
                    if d.current == true {
                        Text(L10n.tr("cloud.team.devices_this_iphone"))
                            .font(.khayt(11, .semibold, relativeTo: .caption2))
                            .foregroundStyle(KhaytDesign.brand)
                            .padding(.horizontal, 7).padding(.vertical, 2)
                            .background(KhaytDesign.brand.opacity(0.14), in: Capsule())
                    }
                }
                Text(PhoneTeam.deviceLine(d))
                    .font(.khayt(12, .medium, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            if saving.contains(d.id) {
                ProgressView()
            } else if canSignOut(d) {
                Button(L10n.tr("cloud.team.sign_out")) { signOut(d) }
                    .font(.khayt(14, .semibold, relativeTo: .subheadline))
                    .foregroundStyle(KhaytDesign.late)
                    .buttonStyle(.plain)
                    .frame(minHeight: 44)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .frame(minHeight: 60)
        .overlay(alignment: .bottom) {
            if !last { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
        }
    }
}
