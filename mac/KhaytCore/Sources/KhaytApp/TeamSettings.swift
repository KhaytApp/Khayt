import SwiftUI
import KhaytCore

/// Settings › Online › Team and Devices: who is on the shop's Khayt Cloud
/// account, and which signed-in devices hold a token for it.
///
/// Asked for after a leaked store token (Oct 2026): replacing it needs a new
/// viewer account, and seeing whether the old token is still used needs the
/// device list. Both lived only in the desktop's Team dialog
/// (`renderer/settings.js openTeamModal`) and the web dashboard.
///
/// Everyone signed in sees the team. Inviting, removing, changing a role and
/// the device list are the owner's and a manager's, as the cloud allows
/// (`MacTeam`); anyone but the owner may leave the shop (Figma 392:235). The
/// cloud still decides, and its refusal is said in the Mac's words for its
/// reason, or in its own when the reason is not known here.
struct TeamSettings: View {
    let shop: Shop

    @State private var members: [CloudTeam.Member] = []
    @State private var devices: [CloudTeam.Device] = []
    @State private var loaded = false
    /// Signed in to Khayt Cloud: without it, inviting can only fail.
    @State private var connected = false
    @State private var problem: String?
    @State private var note: String?
    @State private var busy = false
    @State private var email = ""
    @State private var role = "operator"
    @State private var removing: CloudTeam.Member?
    @State private var signingOut: CloudTeam.Device?
    /// The member whose role is on its way to the cloud.
    @State private var changing: String?
    /// A role change that asks first (`MacTeam.ask`).
    @State private var asking: Asking?
    @State private var leaving = false
    /// Viewers whose "Can watch cameras" is on its way to the cloud.
    @State private var flipping: Set<String> = []
    /// A refused switch, said under its row (Figma 398:151 C); keyed by the
    /// lowercased address.
    @State private var cameraRefusals: [String: MemberCameras.Code] = [:]
    /// The switched member was gone (`no_member`): said under the team, which
    /// was read again.
    @State private var cameraGone = false

    struct Asking: Identifiable {
        let member: CloudTeam.Member
        let role: String
        let ask: MacTeam.Ask
        var id: String { member.email + "→" + role }
    }

    /// Review shots only (`SnapshotReview`, Figma 392:235): a made-up team seen
    /// as `role`, signed in as `me`. Nothing is asked of the cloud.
    struct Staged {
        var members: [CloudTeam.Member]
        var role: String
        var me: String
        var refusals: [String: MemberCameras.Code] = [:]
        var gone = false
    }
    let staged: Staged?

    init(shop: Shop, staged: Staged? = nil) {
        self.shop = shop
        self.staged = staged
        _members = State(initialValue: staged?.members ?? [])
        _loaded = State(initialValue: staged != nil)
        _connected = State(initialValue: staged != nil)
        _cameraRefusals = State(initialValue: staged?.refusals ?? [:])
        _cameraGone = State(initialValue: staged?.gone ?? false)
    }

    private var myRole: String? { staged?.role ?? shop.cloudRole }
    private var manages: Bool { MacTeam.manages(myRole) }

    var body: some View {
        Group { sections }
            // On the Group: the task loads both sections at once.
            .task { if staged == nil { await load() } }
            .confirmationDialog(shop.words.callIt("mac.team_remove_title"),
                                isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                                presenting: removing) { m in
                Button(shop.words.callIt("mac.team_remove"), role: .destructive) { Task { await remove(m) } }
                Button(shop.words.callIt("common.cancel"), role: .cancel) {}
            } message: { m in
                Text(shop.words.callIt("mac.team_remove_body", ["email": .string(m.email)]))
            }
            .confirmationDialog(shop.words.callIt("mac.devices_sign_out_title"),
                                isPresented: Binding(get: { signingOut != nil }, set: { if !$0 { signingOut = nil } }),
                                presenting: signingOut) { d in
                Button(shop.words.callIt("mac.devices_sign_out"), role: .destructive) { Task { await signOut(d) } }
                Button(shop.words.callIt("common.cancel"), role: .cancel) {}
            } message: { _ in
                Text(shop.words.callIt("mac.devices_sign_out_body"))
            }
            .confirmationDialog(asking.map { askTitle($0) } ?? "",
                                isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }),
                                presenting: asking) { a in
                Button(shop.words.callIt(a.ask == .manager ? "mac.team_make_manager" : "mac.team_make_viewer")) {
                    Task { await setRole(a.member, a.role) }
                }
                Button(shop.words.callIt("common.cancel"), role: .cancel) {}
            } message: { a in
                Text(shop.words.callIt(a.ask == .manager ? "mac.team_make_manager_body" : "mac.team_make_viewer_body"))
            }
            .shopSheet(isPresented: $leaving) { LeaveShopSheet(shop: shop) }
    }

    @ViewBuilder
    private var sections: some View {
        Section(shop.words.callIt("mac.team_title")) {
            if !loaded {
                ProgressView().controlSize(.small)
            }
            ForEach(members) { m in row(m) }
            if cameraGone {
                Label(shop.words.callIt(MacTeam.cameraKey(.noMember)), systemImage: "exclamationmark.triangle")
                    .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let hint = MacTeam.cameraHint(members, myRole: myRole) {
                Text(shop.words.callIt(hint)).font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if manages && connected {
                HStack {
                    TextField(shop.words.callIt("mac.team_email"), text: $email)
                        .textFieldStyle(.roundedBorder)
                        .textContentType(.emailAddress)
                    Picker("", selection: $role) {
                        ForEach(CloudTeam.invitableRoles, id: \.self) { Text(roleName($0)).tag($0) }
                    }
                    .labelsHidden().fixedSize()
                    Button(shop.words.callIt("mac.team_invite")) { Task { await invite() } }
                        .disabled(busy || !email.contains("@"))
                }
                Text(shop.words.callIt("mac.team_invite_hint")).font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if MacTeam.ownerIsTold(myRole) && connected {
                Text(shop.words.callIt("mac.team_owner_told")).font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let note {
                Text(note).font(TypeScale.body()).fixedSize(horizontal: false, vertical: true)
            }
            if let problem {
                Label(problem, systemImage: "exclamationmark.triangle")
                    .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if MacTeam.mayLeave(myRole) && connected && (staged != nil || shop.lockAllows("cloud", "edit")) {
                HStack {
                    Button(shop.words.callIt("mac.team_leave_button"), role: .destructive) { leaving = true }
                        .disabled(busy)
                    Spacer()
                }
            }
        }
        if manages && !devices.isEmpty {
            Section(shop.words.callIt("mac.devices_title")) {
                Text(shop.words.callIt("mac.devices_explain")).font(TypeScale.body()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                ForEach(devices) { d in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: d.isShopKey ? shop.words.callIt("mac.devices_shop_key")
                                                       : (d.account ?? shop.words.callIt("mac.devices_owner")))
                                .lineLimit(1).truncationMode(.middle)
                            Text(deviceLine(d)).font(TypeScale.caption()).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if d.current == true {
                            Text(shop.words.callIt("mac.devices_this_mac")).font(TypeScale.caption()).foregroundStyle(.secondary)
                        } else if !d.isShopKey {
                            Button(shop.words.callIt("mac.devices_sign_out"), role: .destructive) { signingOut = d }
                                .disabled(busy)
                        }
                    }
                }
            }
        }
    }

    private func isMe(_ m: CloudTeam.Member) -> Bool {
        guard let me = staged?.me.lowercased() ?? shop.cloudAccount else { return false }
        return m.email.lowercased() == me
    }

    @ViewBuilder
    private func row(_ m: CloudTeam.Member) -> some View {
        let me = isMe(m)
        let choices = MacTeam.roleChoices(role: m.role, isMe: me, myRole: myRole)
        let inFlight = changing == m.email || flipping.contains(m.email)
        let cell = MemberCameras.cell(m, myRole: myRole)
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: me ? shop.words.callIt("mac.team_you", ["email": .string(m.email)]) : m.email)
                    .lineLimit(1).truncationMode(.middle)
                Text(roleLine(m, cell))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                if case .toggle(let on, let editable) = cell {
                    // Never moved here: it shows what the cloud last stored.
                    // Switch then words, side by side (Figma 398:151); the
                    // switch keeps its label for VoiceOver.
                    HStack(spacing: 6) {
                        Toggle(isOn: Binding(get: { on }, set: { want in Task { await flip(m, to: want) } })) {
                            Text(shop.words.callIt("mac.mcam_can"))
                        }
                        .labelsHidden().toggleStyle(.switch).controlSize(.mini)
                        .disabled(!editable || !connected || flipping.contains(m.email))
                        Text(shop.words.callIt("mac.mcam_can")).font(TypeScale.caption())
                            .foregroundStyle(editable ? .primary : .secondary)
                            .accessibilityHidden(true)
                    }
                }
            }
            Spacer()
            if inFlight { ProgressView().controlSize(.small) }
            if choices.isEmpty || !connected {
                Text(roleName(m.role)).foregroundStyle(.secondary)
            } else {
                Picker(shop.words.callIt("mac.team_role_label"),
                       selection: Binding(get: { m.role }, set: { pick(m, $0) })) {
                    ForEach(choices, id: \.self) { Text(roleName($0)).tag($0) }
                }
                .labelsHidden().pickerStyle(.menu).fixedSize()
                .disabled(busy)
            }
            if connected && MacTeam.mayRemove(role: m.role, isMe: me, myRole: myRole) {
                Button(shop.words.callIt("mac.team_remove"), role: .destructive) { removing = m }
                    .disabled(busy)
            }
        }
        .opacity(inFlight ? 0.5 : 1)
        if let code = cameraRefusals[m.email.lowercased()] {
            Label(shop.words.callIt(MacTeam.cameraKey(code)), systemImage: "exclamationmark.triangle")
                .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    /// "Viewer · invite not accepted yet", and "· Can always watch cameras"
    /// on the rows the switch never holds.
    private func roleLine(_ m: CloudTeam.Member, _ cell: MemberCameras.Cell) -> String {
        var parts = [roleName(m.role)]
        if cell == .always { parts.append(shop.words.callIt("mac.mcam_always")) }
        if m.verified == false { parts.append(shop.words.callIt("mac.team_unverified")) }
        return parts.joined(separator: " · ")
    }

    private func roleName(_ role: String) -> String {
        ["owner", "manager", "operator", "viewer"].contains(role) ? shop.words.callIt("mac.team_role_" + role) : role
    }

    private func askTitle(_ a: Asking) -> String {
        shop.words.callIt(a.ask == .manager ? "mac.team_make_manager_title" : "mac.team_make_viewer_title",
                          ["email": .string(a.member.email)])
    }

    private func deviceLine(_ d: CloudTeam.Device) -> String {
        var parts: [String] = []
        if let r = d.role { parts.append(roleName(r)) }
        if let c = d.createdAt, !c.isEmpty {
            parts.append(shop.words.callIt("mac.devices_since", ["day": .string(Calendar.localDay(ofInstant: c))]))
        }
        parts.append(d.lastUsedOn.map { shop.words.callIt("mac.devices_last_used", ["day": .string($0)]) }
                     ?? shop.words.callIt("mac.devices_never_used"))
        return parts.joined(separator: " · ")
    }

    // MARK: - Asking the cloud

    private func session() async -> (CloudReader.Connection, String)? {
        guard let s = await shop.vaultSession() else {
            connected = false
            problem = shop.words.callIt("mac.team_sign_in"); return nil
        }
        connected = true
        return s
    }

    private func load() async {
        defer { loaded = true }
        guard let (c, t) = await session() else { return }
        do {
            members = try await CloudTeam.members(c, token: t, fetch: Shop.plansFetch)
            let here = Set(members.map { $0.email.lowercased() })
            cameraRefusals = cameraRefusals.filter { here.contains($0.key) }
            devices = manages ? try await CloudTeam.devices(c, token: t, fetch: Shop.plansFetch) : []
            problem = nil
        } catch {
            // Cleared, not kept: a list from before a removal or a sign-out
            // would show someone as still there.
            members = []; devices = []
            problem = said(error)
        }
    }

    private func invite() async {
        guard let (c, t) = await session() else { return }
        busy = true; defer { busy = false }
        let address = email.trimmingCharacters(in: .whitespaces)
        do {
            let emailed = try await CloudTeam.invite(address, role: role, c, token: t, fetch: Shop.plansFetch)
            note = shop.words.callIt(emailed ? "mac.team_invited" : "mac.team_invited_no_mail", ["email": .string(address)])
            email = ""
            problem = nil
            await load()
        } catch let refusal as CloudTeam.Refusal where refusal.reason == "invite-pending-elsewhere" {
            // Said in the shop's words: the cloud's sentence is English, and
            // the other shop's invite is still standing, so there is nothing
            // to retry until it is used or runs out (7 days).
            problem = shop.words.callIt("mac.team_invite_elsewhere", ["email": .string(address)])
        } catch {
            problem = said(error)
        }
    }

    /// A role picked from a row's menu: asked first when `MacTeam.ask` says so.
    private func pick(_ m: CloudTeam.Member, _ to: String) {
        guard to != m.role else { return }
        if let ask = MacTeam.ask(m, to: to, myRole: myRole) {
            asking = Asking(member: m, role: to, ask: ask)
        } else {
            Task { await setRole(m, to) }
        }
    }

    /// `PUT …/members/{email}/role`, then the team read again either way:
    /// becoming a viewer turns its cameras off, and a refusal may mean the
    /// list is out of date (`changed`, `no-member`).
    private func setRole(_ m: CloudTeam.Member, _ to: String) async {
        guard let (c, t) = await session() else { return }
        busy = true; changing = m.email
        defer { busy = false; changing = nil }
        var refused: String?
        do {
            _ = try await CloudTeam.setRole(m.email, role: to, c, token: t, fetch: Shop.plansFetch)
            note = nil
        } catch {
            refused = said(error)
        }
        await load()
        if let refused { problem = refused }
    }

    /// `PUT …/members/{email}/cameras`: the row takes the cloud's answer,
    /// never its own guess; a gone member reads the team again.
    private func flip(_ m: CloudTeam.Member, to allowed: Bool) async {
        guard case .toggle(_, true) = MemberCameras.cell(m, myRole: myRole), !flipping.contains(m.email),
              staged == nil else { return }
        guard let (c, t) = await session() else { return }
        flipping.insert(m.email); defer { flipping.remove(m.email) }
        cameraRefusals[m.email.lowercased()] = nil
        cameraGone = false
        let answer = await CloudTeam.setCameras(m.email, allowed: allowed, c, token: t, fetch: Shop.plansFetch)
        members = MemberCameras.apply(members, answer)
        guard case .refused(let code) = answer else { return }
        if code.reread {
            cameraGone = true
            await load()
        } else {
            cameraRefusals[m.email.lowercased()] = code
        }
    }

    private func remove(_ m: CloudTeam.Member) async {
        guard let (c, t) = await session() else { return }
        busy = true; defer { busy = false }
        do {
            try await CloudTeam.remove(m.email, c, token: t, fetch: Shop.plansFetch)
            note = nil
            await load()
        } catch {
            problem = said(error)
        }
    }

    private func signOut(_ d: CloudTeam.Device) async {
        guard let (c, t) = await session() else { return }
        busy = true; defer { busy = false }
        do {
            try await CloudTeam.signOut(device: d.id, c, token: t, fetch: Shop.plansFetch)
            await load()
        } catch {
            problem = said(error)
        }
    }

    private func said(_ error: Error) -> String {
        if let r = error as? CloudTeam.Refusal {
            if let key = MacTeam.refusalKey(r.reason) { return shop.words.callIt(key) }
            if r.status == 403 { return r.error.isEmpty ? shop.words.callIt("mac.team_not_allowed") : r.error }
            if !r.error.isEmpty { return r.error }
        }
        return ErrorText.plain(error)
    }
}

/// "Leave this shop?" (Figma 392:235 D): the member's own password, then
/// `POST /v1/account/leave`, then this Mac signs out of Khayt Cloud.
///
/// The password lives in this sheet's state and in the one request body,
/// and nowhere else: never written, never logged, cleared when the sheet
/// closes.
struct LeaveShopSheet: View {
    let shop: Shop
    @Environment(\.dismiss) private var dismiss
    @State private var password: String
    @State private var busy = false
    @State private var problem: String?

    /// `password` and `problem` are for review shots only (`SnapshotReview`):
    /// made-up dots and a refusal line, nothing sent.
    init(shop: Shop, password: String = "", problem: String? = nil) {
        self.shop = shop
        _password = State(initialValue: password)
        _problem = State(initialValue: problem)
    }
    @State private var signedOut = false
    @State private var signingIn = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(shop.words.callIt("mac.team_leave_title")).font(TypeScale.title())
            Text(shop.words.callIt("mac.team_leave_body")).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Text(shop.words.callIt("mac.cloud_password"))
                SecureField(shop.words.callIt("mac.cloud_password"), text: $password)
                    .labelsHidden()
                    .textContentType(.password)
                    .textFieldStyle(.roundedBorder)
                    .disabled(busy)
            }
            if let problem {
                Label(problem, systemImage: "exclamationmark.triangle")
                    .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if signedOut {
                Button(shop.words.callIt("mac.net_h_sign_in")) { signingIn = true }
                    .controlSize(.small)
            }
            HStack {
                if busy { ProgressView().controlSize(.small) }
                Spacer()
                Button(shop.words.callIt("common.cancel"), role: .cancel) { close() }
                    .keyboardShortcut(.cancelAction)
                // No default action: Return in the field does not leave.
                Button(shop.words.callIt("mac.team_leave"), role: .destructive) { Task { await leave() } }
                    .disabled(busy || password.isEmpty)
            }
        }
        .padding(20)
        .frame(width: 420)
        .onDisappear { password = "" }
        .shopSheet(isPresented: $signingIn) { CloudSignInSheet(shop: shop) }
    }

    private func close() {
        password = ""
        dismiss()
    }

    private func leave() async {
        // Busy BEFORE the first wait: a second tap while the session was read sent
        // a second leave, answered "not a member" (beta.48 review).
        guard !busy else { return }
        busy = true; defer { busy = false }
        guard let (c, t) = await shop.vaultSession() else {
            signedOut = true
            problem = shop.words.callIt("mac.team_leave_signed_out")
            return
        }
        problem = nil; signedOut = false
        var failure: Error?
        do { try await CloudTeam.leave(password: password, c, token: t, fetch: Shop.plansFetch) }
        catch { failure = error }
        switch MacTeam.left(failure) {
        case .left:
            close()
            await shop.signOutOfCloud(notice: shop.words.callIt("mac.team_left"))
        case .notMember:
            close()
            await shop.signOutOfCloud(notice: shop.words.callIt("mac.team_leave_not_member"))
        case .signedOut:
            signedOut = true
            problem = shop.words.callIt("mac.team_leave_signed_out")
        case .refused(let key):
            problem = shop.words.callIt(key)
        case .other(let s):
            problem = s
        }
    }
}
