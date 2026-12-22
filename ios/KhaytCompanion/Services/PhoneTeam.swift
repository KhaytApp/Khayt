import Foundation
import KhaytCore

// ── SETTINGS › TEAM (Dec 19, frame 540:3) ─────────────────────────────────
//
// The shop's members on Khayt Cloud, for a phone signed in as owner, manager
// or operator, through the same `CloudTeam` the Mac's Team settings use.
// One thing can be changed here: a viewer's "Can watch cameras" (khayt-cloud
// #295), the owner's switch alone. What a row shows and what an answer means
// are `MemberCameras`, KhaytCore's port of the desktop's
// `lib/member-cameras.js`, held to the same vectors.
//
// INVITE, REMOVE, DEVICES, LEAVE (frames 542:3, approved Dec 19): the owner
// and a manager invite, remove (swipe) and sign devices out, as on the Mac;
// only the owner removes a manager or signs out the owner's or a manager's
// device (Cloud #298). Everyone else may leave the shop, with their own
// password. A refusal reads in the phone's words for its `reason`
// (`reasonWords`), never picked by the HTTP status alone; a reason not known
// here shows the cloud's own sentence.
//
// ROLES (frame 546:5, approved Dec 20): the owner gives any member but
// themselves Manager, Operator or Viewer; a manager moves operators and
// viewers between those two only (Cloud #298 decides either way). Making
// someone a manager, or a viewer who can watch cameras now, asks first.
// A manager's phone says the owner is told by email.

enum PhoneTeam {

    /// One row of the list.
    struct Row: Equatable, Identifiable {
        let email: String
        let role: String
        let verified: Bool
        /// The switch, "always", or nothing (an older cloud).
        let cell: MemberCameras.Cell
        let isMe: Bool
        var id: String { email }
    }

    /// Whether Settings offers Team: signed in to the cloud, any role, and not
    /// the sample shop. A viewer sees the team read-only and may leave
    /// (frame 542:3 D); `GET /members` answers any role.
    static func shows(cloudRole: String?, sample: Bool) -> Bool {
        cloudRole != nil && !sample
    }

    /// The role the Team and Payment link screens act on: the cloud account's,
    /// but never above the role this phone acts on (`effectiveRole`). A phone
    /// the Mac paired as an operator but signed in with the owner's account
    /// would otherwise remove managers, change roles, sign out devices and
    /// replace the shop's payment link (week-52 review; the beta sheet's
    /// `BetaThanks.mayUseCloud` rule). The lower of the two, by the ladder;
    /// an unknown acting role is a viewer, an unknown cloud role the owner's.
    static func gateRole(cloudRole: String?, acting: String) -> String? {
        guard let cloudRole else { return nil }
        let ladder = DeviceRole.ladder
        let held = ladder.firstIndex(of: acting) ?? (ladder.count - 1)
        let account = ladder.firstIndex(of: cloudRole) ?? 0
        return ladder[max(held, account)]
    }

    /// The owner or a manager: who may invite, remove and see the devices.
    static func manages(cloudRole: String?) -> Bool { cloudRole == "owner" || cloudRole == "manager" }

    /// Whether this phone may offer Remove on `row`: never the owner, never
    /// oneself, and a manager only on an operator or a viewer.
    static func mayRemove(_ row: Row, myRole: String?) -> Bool {
        guard manages(cloudRole: myRole), !row.isMe, row.role != "owner" else { return false }
        return myRole == "owner" || !["owner", "manager"].contains(row.role)
    }

    /// Whether this phone may offer Sign Out on `device`: never the shop's own
    /// key, nor this phone's own token (that is Khayt Cloud › Sign out), and a
    /// manager only on an operator's or a viewer's device.
    static func maySignOut(_ device: CloudTeam.Device, myRole: String?) -> Bool {
        guard manages(cloudRole: myRole), !device.isShopKey, device.current != true else { return false }
        if myRole == "owner" { return true }
        let role = device.role ?? "owner"   // a token from before accounts is read as the owner's
        return !["owner", "manager"].contains(role)
    }

    /// The roles this phone may offer for `row`, in the menu's order; empty
    /// when the role is shown as a plain label: the owner's row, one's own,
    /// a manager's for a manager, and anyone for an operator or a viewer.
    static func roleChoices(for row: Row, myRole: String?) -> [String] {
        guard manages(cloudRole: myRole), !row.isMe, row.role != "owner" else { return [] }
        if myRole == "owner" { return CloudTeam.invitableRoles }
        return ["operator", "viewer"].contains(row.role) ? ["operator", "viewer"] : []
    }

    /// What a role change asks before it is sent (546:5 C), or nil to send it.
    enum RoleAsk: Equatable { case manager, viewer }

    static func roleAsk(_ row: Row, to role: String) -> RoleAsk? {
        guard role != row.role else { return nil }
        if role == "manager" { return .manager }
        if role == "viewer" {
            // The cloud turns cameras off for a viewer: ask when that takes
            // something away. An older cloud that says nothing about cameras
            // has nothing to lose.
            switch row.cell {
            case .always, .toggle(on: true, _): return .viewer
            default: return nil
            }
        }
        return nil
    }

    /// A manager's phone says the owner hears of each change (546:5 B).
    static func ownerIsTold(cloudRole: String?) -> Bool { cloudRole == "manager" }

    /// Only someone other than the owner leaves (the owner's way out is
    /// deleting the shop).
    static func mayLeave(cloudRole: String?) -> Bool { cloudRole != nil && cloudRole != "owner" }

    /// The devices in the cloud's order (the shop's own key first, then
    /// oldest first), as the list draws them.
    static func deviceLine(_ d: CloudTeam.Device) -> String {
        var parts: [String] = []
        if let r = d.role { parts.append(L10n.tr("role." + r)) }
        if let c = d.createdAt, let day = day(c) { parts.append(L10n.format("cloud.team.devices_since", day)) }
        if let used = d.lastUsedOn, let day = day(used) {
            parts.append(L10n.format("cloud.team.devices_last_used", day))
        } else {
            parts.append(L10n.tr("cloud.team.devices_never_used"))
        }
        return parts.joined(separator: " · ")
    }

    /// A day the cloud sends (`YYYY-MM-DD`, or an ISO instant) in the
    /// Gregorian calendar, in the app's language.
    static func day(_ s: String) -> String? {
        let ymd = String(s.prefix(10))
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        let parts = ymd.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, let date = cal.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) else { return nil }
        let f = DateFormatter()
        f.calendar = cal
        f.timeZone = cal.timeZone
        f.locale = L10n.locale
        f.setLocalizedDateFormatFromTemplate("d MMM yyyy")
        return f.string(from: date)
    }

    /// The phone's words for a refusal's `reason` (column E of 542:3), or nil
    /// for a reason not known here: the caller then shows the cloud's sentence.
    static func reasonWords(_ reason: String, email: String = "") -> String? {
        switch reason {
        case "role": return L10n.tr("cloud.team.reason.role")
        case "owner-only": return L10n.tr("cloud.team.reason.owner_only")
        case "manager-device": return L10n.tr("cloud.team.reason.manager_device")
        case "owner-device": return L10n.tr("cloud.team.reason.owner_device")
        case "owner": return L10n.tr("cloud.team.reason.owner")
        case "self": return L10n.tr("cloud.team.reason.self")
        case "email": return L10n.tr("cloud.team.reason.email")
        case "not-member", "no-member": return L10n.tr("cloud.team.reason.not_member")
        case "bad-role": return L10n.tr("cloud.team.reason.bad_role")
        case "changed": return L10n.tr("cloud.team.reason.changed")
        case "role-change": return L10n.tr("cloud.team.reason.role_change")
        case "shop-key": return L10n.tr("cloud.team.reason.shop_key")
        case "no-device": return L10n.tr("cloud.team.reason.no_device")
        case "invite-shop": return L10n.tr("cloud.team.reason.invite_shop")
        case "invite-recipient": return L10n.format("cloud.team.reason.invite_recipient", email)
        case "invite-pending-elsewhere": return L10n.format("cloud.team.reason.invite_elsewhere", email)
        case "wrong-password": return L10n.tr("cloud.team.reason.wrong_password")
        case "no-account", "web-token": return L10n.tr("cloud.signed_out")
        default: return nil
        }
    }

    /// A refused change in the phone's words: the reason's line; else, for a
    /// reason not known here, the cloud's own sentence; else (no sentence
    /// either) what the status says.
    static func said(_ refusal: CloudTeam.Refusal, email: String = "") -> String {
        if let line = reasonWords(refusal.reason, email: email) { return line }
        if refusal.status == 429 { return L10n.tr("cloud.team.reason.too_many") }
        if !refusal.error.isEmpty { return refusal.error }
        return words(PhoneTeam.refused(status: refusal.status).code)
    }

    /// Whether a refusal means this phone's sign-in no longer works: the
    /// page offers "Sign in again".
    static func needsSignIn(_ refusal: CloudTeam.Refusal) -> Bool {
        refusal.status == 401 || ["no-account", "web-token"].contains(refusal.reason)
    }

    /// Only the owner's sign-in may flip the switch (`MemberCameras.cell`).
    static func mayEdit(cloudRole: String?) -> Bool { cloudRole == "owner" }

    static let order = ["owner", "manager", "operator", "viewer"]

    /// Owner first, then manager, operator and viewer, each by address.
    static func rows(_ members: [CloudTeam.Member], me: String?, myRole: String?) -> [Row] {
        let mine = me?.lowercased()
        return members
            .map { m in
                Row(email: m.email, role: m.role, verified: m.verified ?? true,
                    cell: MemberCameras.cell(m, myRole: myRole),
                    isMe: mine != nil && m.email.lowercased() == mine)
            }
            .sorted { a, b in
                let ra = order.firstIndex(of: a.role) ?? order.count, rb = order.firstIndex(of: b.role) ?? order.count
                return ra != rb ? ra < rb : a.email.localizedCaseInsensitiveCompare(b.email) == .orderedAscending
            }
    }

    /// A refusal in the phone's words.
    static func words(_ code: MemberCameras.Code) -> String {
        switch code {
        case .signedOut: return L10n.tr("cloud.signed_out")
        case .ownerOnly: return L10n.tr("cloud.team.owner_only")
        case .isOwner: return L10n.tr("cloud.team.is_owner")
        case .noMember: return L10n.tr("cloud.team.gone")
        case .offline: return L10n.tr("cloud.team.offline")
        case .server: return L10n.tr("cloud.team.server")
        case .badValue, .unexpected: return L10n.tr("cloud.team.failed")
        }
    }

    /// Reading the list failed: the same codes, from its status.
    struct Refused: Error, Equatable { let code: MemberCameras.Code }

    static func refused(status: Int) -> Refused {
        if case .refused(let code) = MemberCameras.answer(status: status, body: nil, sentEmail: "") { return Refused(code: code) }
        return Refused(code: .unexpected)
    }
}

extension KhaytAPIClient {

    var showsTeam: Bool { PhoneTeam.shows(cloudRole: cloud?.role, sample: isSampleShop) }

    private func teamConnection() -> (CloudReader.Connection, String)? {
        guard let cloud else { return nil }
        return (CloudReader.Connection(url: cloud.url, shopId: cloud.shopId, storedToken: ""), cloud.token)
    }

    /// The members as the cloud keeps them.
    func teamMembers() async throws -> [CloudTeam.Member] {
        guard let (connection, token) = teamConnection() else { throw PhoneTeam.Refused(code: .signedOut) }
        do {
            return try await CloudTeam.members(connection, token: token, fetch: { try await CloudReader.session.data(for: $0) })
        } catch let refusal as CloudTeam.Refusal {
            throw PhoneTeam.refused(status: refusal.status)
        }
    }

    private var teamFetch: S3.Fetch { { try await CloudReader.session.data(for: $0) } }

    /// The signed-in devices (the owner and managers). Refusals come back as
    /// `CloudTeam.Refusal`, for `PhoneTeam.said`.
    func teamDevices() async throws -> [CloudTeam.Device] {
        guard let (connection, token) = teamConnection() else { throw PhoneTeam.Refused(code: .signedOut) }
        return try await CloudTeam.devices(connection, token: token, fetch: teamFetch)
    }

    /// Invite `email` as `role`; answers whether the cloud could email the code.
    func teamInvite(_ email: String, role: String) async throws -> Bool {
        guard let (connection, token) = teamConnection() else { throw PhoneTeam.Refused(code: .signedOut) }
        return try await CloudTeam.invite(email, role: role, connection, token: token, fetch: teamFetch)
    }

    func teamRemove(_ email: String) async throws {
        guard let (connection, token) = teamConnection() else { throw PhoneTeam.Refused(code: .signedOut) }
        try await CloudTeam.remove(email, connection, token: token, fetch: teamFetch)
    }

    /// Give `email` another role; the caller reads the members again.
    @discardableResult
    func teamSetRole(_ email: String, role: String) async throws -> CloudTeam.RoleChange {
        guard let (connection, token) = teamConnection() else { throw PhoneTeam.Refused(code: .signedOut) }
        return try await CloudTeam.setRole(email, role: role, connection, token: token, fetch: teamFetch)
    }

    func teamSignOut(device id: String) async throws {
        guard let (connection, token) = teamConnection() else { throw PhoneTeam.Refused(code: .signedOut) }
        try await CloudTeam.signOut(device: id, connection, token: token, fetch: teamFetch)
    }

    /// Leave the shop with the member's own password, then sign this phone out
    /// as Sign out does (`leaveCloud`): with no Mac paired the shop's book,
    /// pictures and traces go too. Signing out alone left all of it on a phone
    /// whose person had just left, with Settings out of reach (review of Dec
    /// 22, M6). The page has said what is unsent before asking. The password
    /// is passed straight to the request and kept nowhere.
    func teamLeave(password: String, saidItWipes: Bool) async throws {
        guard let (connection, token) = teamConnection() else { throw PhoneTeam.Refused(code: .signedOut) }
        try await CloudTeam.leave(password: password, connection, token: token, fetch: teamFetch)
        leaveCloud(saidItWipes: saidItWipes)
    }

    func setCameras(email: String, allowed: Bool) async -> MemberCameras.Answer {
        guard let (connection, token) = teamConnection() else { return .refused(.signedOut) }
        return await CloudTeam.setCameras(email, allowed: allowed, connection, token: token,
                                          fetch: { try await CloudReader.session.data(for: $0) })
    }
}
