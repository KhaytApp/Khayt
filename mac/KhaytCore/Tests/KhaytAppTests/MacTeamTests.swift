import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Settings › Online › Team: what each row offers and what each answer
/// means (Figma 392:235, approved Dec 20), the Mac's side of the iPhone's
/// `PhoneTeam` rules — the same table, so the two apps offer the same.
@MainActor @Suite struct MacTeamTests {

    static func m(_ role: String, cameras: Bool? = nil) -> CloudTeam.Member {
        CloudTeam.Member(email: role + "@sample.shop", role: role, verified: true, canWatchCameras: cameras)
    }

    @Test func theOwnerGivesAnyRoleToAnyoneButThemselves() {
        for role in ["manager", "operator", "viewer"] {
            #expect(MacTeam.roleChoices(role: role, isMe: false, myRole: "owner") == ["manager", "operator", "viewer"])
            #expect(MacTeam.mayRemove(role: role, isMe: false, myRole: "owner"))
        }
        #expect(MacTeam.roleChoices(role: "owner", isMe: true, myRole: "owner").isEmpty)
        #expect(!MacTeam.mayRemove(role: "owner", isMe: true, myRole: "owner"))
        // Owner is never offered: ownership does not move.
        #expect(!CloudTeam.invitableRoles.contains("owner"))
    }

    @Test func aManagerMovesOnlyOperatorsAndViewersBetweenThoseTwo() {
        #expect(MacTeam.roleChoices(role: "operator", isMe: false, myRole: "manager") == ["operator", "viewer"])
        #expect(MacTeam.roleChoices(role: "viewer", isMe: false, myRole: "manager") == ["operator", "viewer"])
        #expect(MacTeam.roleChoices(role: "manager", isMe: false, myRole: "manager").isEmpty)
        #expect(MacTeam.roleChoices(role: "owner", isMe: false, myRole: "manager").isEmpty)
        #expect(MacTeam.roleChoices(role: "manager", isMe: true, myRole: "manager").isEmpty)
        // Remove: operators and viewers only. A manager row had Remove before
        // this, and the cloud refused it every time (owner-only).
        #expect(MacTeam.mayRemove(role: "operator", isMe: false, myRole: "manager"))
        #expect(MacTeam.mayRemove(role: "viewer", isMe: false, myRole: "manager"))
        #expect(!MacTeam.mayRemove(role: "manager", isMe: false, myRole: "manager"))
        #expect(!MacTeam.mayRemove(role: "owner", isMe: false, myRole: "manager"))
    }

    @Test func operatorsViewersAndTheSignedOutChangeNothing() {
        for me in ["operator", "viewer", nil] as [String?] {
            for role in ["owner", "manager", "operator", "viewer"] {
                #expect(MacTeam.roleChoices(role: role, isMe: false, myRole: me).isEmpty)
                #expect(!MacTeam.mayRemove(role: role, isMe: false, myRole: me))
            }
        }
    }

    @Test func makingAManagerAlwaysAsksAndAViewerAsksWhenItTakesTheCameras() {
        #expect(MacTeam.ask(Self.m("operator"), to: "manager", myRole: "owner") == .manager)
        #expect(MacTeam.ask(Self.m("viewer", cameras: false), to: "manager", myRole: "owner") == .manager)
        // Operators and managers always watch the cameras; a viewer loses them.
        #expect(MacTeam.ask(Self.m("operator", cameras: true), to: "viewer", myRole: "owner") == .viewer)
        #expect(MacTeam.ask(Self.m("manager", cameras: true), to: "viewer", myRole: "owner") == .viewer)
        #expect(MacTeam.ask(Self.m("operator", cameras: true), to: "viewer", myRole: "manager") == .viewer)
        // Nothing to take away: a cloud older than the switch says nothing.
        #expect(MacTeam.ask(Self.m("operator"), to: "viewer", myRole: "owner") == nil)
        // Down from manager, or up to operator: at once.
        #expect(MacTeam.ask(Self.m("manager", cameras: true), to: "operator", myRole: "owner") == nil)
        #expect(MacTeam.ask(Self.m("viewer", cameras: false), to: "operator", myRole: "manager") == nil)
        // The same role again sends nothing.
        #expect(MacTeam.ask(Self.m("viewer", cameras: true), to: "viewer", myRole: "owner") == nil)
    }

    @Test func onlyAManagersMacSaysTheOwnerIsEmailed() {
        #expect(MacTeam.ownerIsTold("manager"))
        for r in ["owner", "operator", "viewer", nil] as [String?] { #expect(!MacTeam.ownerIsTold(r)) }
    }

    @Test func anyoneButTheOwnerMayLeave() {
        for r in ["manager", "operator", "viewer"] { #expect(MacTeam.mayLeave(r)) }
        #expect(!MacTeam.mayLeave("owner"))
        #expect(!MacTeam.mayLeave(nil))
    }

    @Test func refusalsAreChosenByReasonAndEveryKeyHasWords() {
        let words = Words()
        for (reason, key) in [("role", "mac.team_not_allowed"), ("owner-only", "mac.team_r_owner_only"),
                              ("owner", "mac.team_r_owner"), ("no-member", "mac.team_r_no_member"),
                              ("not-member", "mac.team_r_no_member"), ("bad-role", "mac.team_r_bad_role"),
                              ("changed", "mac.team_r_changed"), ("role-change", "mac.team_r_role_change")] {
            #expect(MacTeam.refusalKey(reason) == key, "\(reason)")
            #expect(words.callIt(key) != key, "\(key) has no words")
        }
        // A reason not known here: the cloud's own sentence.
        #expect(MacTeam.refusalKey("something-new") == nil)
    }

    @Test func leavingReadsTheReasonNotTheStatus() {
        typealias R = CloudTeam.Refusal
        #expect(MacTeam.left(nil) == .left)
        #expect(MacTeam.left(R(status: 403, error: "x", reason: "wrong-password")) == .refused(key: "mac.team_leave_wrong_password"))
        #expect(MacTeam.left(R(status: 409, error: "x", reason: "not-member")) == .notMember)
        #expect(MacTeam.left(R(status: 403, error: "x", reason: "no-account")) == .signedOut)
        #expect(MacTeam.left(R(status: 403, error: "x", reason: "web-token")) == .signedOut)
        #expect(MacTeam.left(R(status: 409, error: "x", reason: "owner")) == .refused(key: "mac.team_r_owner"))
        #expect(MacTeam.left(R(status: 429, error: "Too many", reason: "")) == .refused(key: "mac.team_leave_too_many"))
        #expect(MacTeam.left(R(status: 401, error: "", reason: "")) == .signedOut)
        // A 403 with no reason known is not taken for a wrong password.
        #expect(MacTeam.left(R(status: 403, error: "Nope.", reason: "")) == .other("Nope."))
        let words = Words()
        for key in ["mac.team_leave_wrong_password", "mac.team_leave_too_many", "mac.team_leave_signed_out",
                    "mac.team_leave_not_member", "mac.team_left", "mac.team_leave_title", "mac.team_leave_body",
                    "mac.team_leave", "mac.team_leave_button", "mac.team_owner_told", "mac.team_you",
                    "mac.team_make_viewer_title", "mac.team_make_manager_title"] {
            #expect(words.callIt(key) != key, "\(key) has no words")
        }
    }

    /// The password is typed into the sheet and sent in one request body;
    /// nothing in the Team screen writes or logs it.
    @Test func thePasswordIsNeverLoggedOrKept() throws {
        let src = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp/TeamSettings.swift")
        let text = try String(contentsOf: src, encoding: .utf8)
        for banned in ["print(", "NSLog", "Logger(", "os_log", "UserDefaults", "Keychain", "AppStorage"] {
            #expect(!text.contains(banned), "\(banned)")
        }
        #expect(text.contains(".textContentType(.password)"))
        #expect(text.contains("onDisappear { password = \"\" }"))
    }

    // MARK: - Can watch cameras (Figma 398:151)

    /// Every refusal the switch can give is said in the Mac's own words, in
    /// English and Arabic at least, never as a bare key.
    @Test func everyCameraRefusalHasWords() {
        let w = Words()
        for code in MemberCameras.Code.allCases {
            let key = MacTeam.cameraKey(code)
            #expect(key == "mac.mcam_err_" + code.rawValue)
            #expect(Words.mine(key, "en").map { !$0.isEmpty && $0 != key } == true, "\(key) en")
            #expect(Words.mine(key, "ar").map { $0 != Words.mine(key, "en") } == true, "\(key) ar")
            #expect(w.callIt(key) != key)
        }
        for key in ["mac.mcam_can", "mac.mcam_always", "mac.mcam_hint_owner", "mac.mcam_hint_not_owner"] {
            #expect(Words.mine(key, "en") != nil, "\(key)")
        }
    }

    /// The line under the team: only when a row carries a switch; the owner
    /// is told why it starts off, anyone else who moves it.
    @Test func theCameraHintFollowsTheSwitchesAndWhoIsLooking() {
        let team = [Self.m("owner", cameras: true), Self.m("manager", cameras: true), Self.m("viewer", cameras: false)]
        #expect(MacTeam.cameraHint(team, myRole: "owner") == "mac.mcam_hint_owner")
        #expect(MacTeam.cameraHint(team, myRole: "manager") == "mac.mcam_hint_not_owner")
        #expect(MacTeam.cameraHint(team, myRole: "viewer") == "mac.mcam_hint_not_owner")
        // No viewer, or a cloud that does not send canWatchCameras: no switch, no line.
        #expect(MacTeam.cameraHint(Array(team.prefix(2)), myRole: "owner") == nil)
        #expect(MacTeam.cameraHint([Self.m("owner"), Self.m("viewer")], myRole: "owner") == nil)
    }
}
