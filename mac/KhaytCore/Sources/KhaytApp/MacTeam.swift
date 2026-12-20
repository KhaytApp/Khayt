import Foundation
import KhaytCore

/// What Settings › Online › Team offers on each row, and what an answer
/// means — the rules of Figma 392:235 (approved, Dev Hub for Turki, Dec 20),
/// the Mac's side of the iPhone's 546:5 and 542:3 D (`PhoneTeam`).
///
/// The cloud decides every one of these (khayt-cloud #298): a button shown
/// here that the cloud would refuse is a button that only ever fails, so the
/// Mac offers what the cloud allows this role and nothing more.
///
/// - The owner gives anyone but themselves Manager, Operator or Viewer, and
///   removes anyone but themselves.
/// - A manager moves operators and viewers between those two, and removes
///   only them: moving anyone to or from Manager, or removing a manager, is
///   the owner's (`owner-only`).
/// - Ownership never moves: Owner is never offered (`bad-role`).
/// - Anyone but the owner may leave, with their own password. The owner's
///   way out is deleting the shop.
enum MacTeam {

    /// The owner or a manager: who may invite, remove, change roles and see
    /// the devices.
    static func manages(_ myRole: String?) -> Bool { myRole == "owner" || myRole == "manager" }

    /// The roles this Mac offers for a row, in the menu's order; empty when
    /// the role is a plain label.
    static func roleChoices(role: String, isMe: Bool, myRole: String?) -> [String] {
        guard manages(myRole), !isMe, role != "owner" else { return [] }
        if myRole == "owner" { return CloudTeam.invitableRoles }
        return ["operator", "viewer"].contains(role) ? ["operator", "viewer"] : []
    }

    /// Whether this Mac offers Remove on a row: never the owner, never
    /// oneself, and a manager only on an operator or a viewer.
    static func mayRemove(role: String, isMe: Bool, myRole: String?) -> Bool {
        guard manages(myRole), !isMe, role != "owner" else { return false }
        return myRole == "owner" || !["owner", "manager"].contains(role)
    }

    /// What a role change asks before it is sent.
    enum Ask: Equatable { case manager, viewer }

    /// `nil` sends at once. Making a manager always asks. Making a viewer
    /// asks when it takes the cameras away: the cloud turns them off for a
    /// viewer, and every operator and manager can watch them. A cloud that
    /// says nothing about cameras has nothing to take away.
    static func ask(_ member: CloudTeam.Member, to role: String, myRole: String?) -> Ask? {
        guard role != member.role else { return nil }
        if role == "manager" { return .manager }
        guard role == "viewer" else { return nil }
        switch MemberCameras.cell(member, myRole: myRole) {
        case .always, .toggle(on: true, _): return .viewer
        default: return nil
        }
    }

    /// A manager's Mac says the owner is emailed about each change.
    static func ownerIsTold(_ myRole: String?) -> Bool { myRole == "manager" }

    /// Anyone signed in but the owner may leave.
    static func mayLeave(_ myRole: String?) -> Bool { myRole != nil && myRole != "owner" }

    /// The Mac's words for a team refusal's `reason`, by key; nil for one not
    /// known here (the caller shows the cloud's own sentence). Never chosen
    /// by the HTTP status.
    static func refusalKey(_ reason: String) -> String? {
        switch reason {
        case "role": return "mac.team_not_allowed"
        case "owner-only": return "mac.team_r_owner_only"
        case "owner": return "mac.team_r_owner"
        case "no-member", "not-member": return "mac.team_r_no_member"
        case "bad-role": return "mac.team_r_bad_role"
        case "changed": return "mac.team_r_changed"
        case "role-change": return "mac.team_r_role_change"
        default: return nil
        }
    }

    /// What `POST /v1/account/leave` answered, as the sheet reads it.
    enum Left: Equatable {
        /// Gone from the team: sign this Mac out.
        case left
        /// Already off the team (`not-member`): said, then signed out too.
        case notMember
        /// This Mac's sign-in no longer works: said, with Sign in again.
        case signedOut
        /// Said under the password; the sheet stays open.
        case refused(key: String)
        /// A refusal not known here, in the cloud's own words, or a lost
        /// connection.
        case other(String)
    }

    static func left(_ error: Error?) -> Left {
        guard let error else { return .left }
        guard let r = error as? CloudTeam.Refusal else { return .other(ErrorText.plain(error)) }
        switch r.reason {
        case "wrong-password": return .refused(key: "mac.team_leave_wrong_password")
        case "not-member": return .notMember
        case "no-account", "web-token": return .signedOut
        case "owner": return .refused(key: "mac.team_r_owner")
        default: break
        }
        if r.status == 429 { return .refused(key: "mac.team_leave_too_many") }
        if r.status == 401 { return .signedOut }
        return .other(r.error.isEmpty ? r.description : r.error)
    }

    // MARK: - Can watch cameras (Figma 398:151)

    /// The Mac's words for a refused switch: the desktop's `mcam.err_*`,
    /// copied into this app's catalogue as `mac.mcam_err_*`.
    static func cameraKey(_ code: MemberCameras.Code) -> String {
        "mac." + code.say.replacingOccurrences(of: "mcam.", with: "mcam_")
    }

    /// The line under the team: only when some row carries a switch (a cloud
    /// that sends `canWatchCameras`, and a viewer on the team). The owner is
    /// told why it starts off; anyone else that only the owner moves it.
    static func cameraHint(_ members: [CloudTeam.Member], myRole: String?) -> String? {
        let switches = members.contains {
            if case .toggle = MemberCameras.cell($0, myRole: myRole) { return true }
            return false
        }
        guard switches else { return nil }
        return myRole == "owner" ? "mac.mcam_hint_owner" : "mac.mcam_hint_not_owner"
    }
}

extension Shop {
    /// This Mac's role on Khayt Cloud, lower-cased; nil when not signed in.
    var cloudRole: String? {
        guard case .object(let cloud)? = settingsDict["cloud"],
              case .string(let role)? = cloud["role"], !role.isEmpty else { return nil }
        return role.lowercased()
    }

    /// The owner or a manager: who the cloud lets invite, remove and see devices.
    /// Unknown is no, as for the plan — the cost is a hidden button, and the
    /// cloud decides anyway.
    var cloudCanManageTeam: Bool { MacTeam.manages(cloudRole) }

    /// The email this Mac signed in to Khayt Cloud with, lower-cased.
    var cloudAccount: String? { cloudEmail?.lowercased() }
}
