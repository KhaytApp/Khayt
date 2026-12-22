import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Settings › Team (frames 540:3, 542:3): who sees it, who may flip a viewer's
/// "Can watch cameras", remove, sign out and leave, the order of the list,
/// and what a refusal says.
final class PhoneTeamTests: XCTestCase {
    private let languages: [AppLanguage] = [.en, .ar, .de, .es, .fr, .ja, .ptBR, .tr, .zhHans]

    override func tearDown() {
        L10n.setLanguage(.system)
        super.tearDown()
    }

    func testTeamIsForEverySignedInPhone() {
        XCTAssertTrue(PhoneTeam.shows(cloudRole: "owner", sample: false))
        XCTAssertTrue(PhoneTeam.shows(cloudRole: "manager", sample: false))
        XCTAssertTrue(PhoneTeam.shows(cloudRole: "operator", sample: false))
        XCTAssertTrue(PhoneTeam.shows(cloudRole: "viewer", sample: false), "a viewer sees the team and may leave (542:3 D)")
        XCTAssertFalse(PhoneTeam.shows(cloudRole: nil, sample: false), "signed out")
        XCTAssertFalse(PhoneTeam.shows(cloudRole: "owner", sample: true), "the sample shop")
    }

    /// The Team and Payment link screens act on the cloud role capped at the
    /// phone's own: an operator's phone signed in as the owner manages nothing
    /// (week-52 review). Never raised above the cloud account either.
    func testTheCloudRoleIsCappedAtThePhonesOwn() {
        XCTAssertEqual(PhoneTeam.gateRole(cloudRole: "owner", acting: "operator"), "operator")
        XCTAssertFalse(PhoneTeam.manages(cloudRole: PhoneTeam.gateRole(cloudRole: "owner", acting: "operator")))
        XCTAssertFalse(PhoneTeam.mayEdit(cloudRole: PhoneTeam.gateRole(cloudRole: "owner", acting: "manager")))
        XCTAssertEqual(PhoneTeam.gateRole(cloudRole: "manager", acting: "owner"), "manager")
        XCTAssertEqual(PhoneTeam.gateRole(cloudRole: "owner", acting: "owner"), "owner")
        XCTAssertEqual(PhoneTeam.gateRole(cloudRole: "owner", acting: "nonsense"), "viewer", "an unknown acting role is a viewer")
        XCTAssertEqual(PhoneTeam.gateRole(cloudRole: "future", acting: "manager"), "manager")
        XCTAssertNil(PhoneTeam.gateRole(cloudRole: nil, acting: "owner"))
    }

    func testOnlyTheOwnerMayFlipTheSwitch() {
        XCTAssertTrue(PhoneTeam.mayEdit(cloudRole: "owner"))
        for role in ["manager", "operator", "viewer", nil] { XCTAssertFalse(PhoneTeam.mayEdit(cloudRole: role)) }
    }

    func testRowsByRoleThenAddressWithTheSharedCells() {
        let members = [
            CloudTeam.Member(email: "zed@x.com", role: "viewer", verified: true, canWatchCameras: true),
            CloudTeam.Member(email: "Amy@x.com", role: "viewer", verified: false, canWatchCameras: false),
            CloudTeam.Member(email: "floor@x.com", role: "operator", verified: true, canWatchCameras: false),
            CloudTeam.Member(email: "o@x.com", role: "owner", verified: true, canWatchCameras: true),
            CloudTeam.Member(email: "m@x.com", role: "manager", verified: nil, canWatchCameras: true),
        ]
        let rows = PhoneTeam.rows(members, me: "O@X.com", myRole: "owner")
        XCTAssertEqual(rows.map(\.email), ["o@x.com", "m@x.com", "floor@x.com", "Amy@x.com", "zed@x.com"])
        XCTAssertEqual(rows.map(\.cell), [.always, .always, .always,
                                           .toggle(on: false, editable: true), .toggle(on: true, editable: true)])
        XCTAssertEqual(rows.map(\.isMe), [true, false, false, false, false])
        XCTAssertEqual(rows.map(\.verified), [true, true, true, false, true])
        let manager = PhoneTeam.rows(members, me: "m@x.com", myRole: "manager")
        XCTAssertEqual(manager.last?.cell, .toggle(on: true, editable: false), "seen, not moved")
    }

    func testAnOlderCloudShowsNothingAboutCameras() {
        let rows = PhoneTeam.rows([CloudTeam.Member(email: "v@x.com", role: "viewer", verified: true),
                                   CloudTeam.Member(email: "o@x.com", role: "owner", verified: true)], me: nil, myRole: "owner")
        XCTAssertEqual(rows.map(\.cell), [.none, .none])
    }

    func testRefusalsInThePhonesWords() {
        L10n.setLanguage(.en)
        XCTAssertEqual(PhoneTeam.refused(status: 401).code, .signedOut)
        XCTAssertEqual(PhoneTeam.refused(status: 503).code, .server)
        XCTAssertEqual(PhoneTeam.words(.ownerOnly), "Only the owner can change who watches the cameras.")
        XCTAssertEqual(PhoneTeam.words(.unexpected), "Khayt Cloud didn't save that. Try again.")
        XCTAssertEqual(PhoneTeam.words(.noMember), "That person is no longer on the team.")
        for code in MemberCameras.Code.allCases { XCTAssertFalse(PhoneTeam.words(code).isEmpty, code.rawValue) }
    }

    func testEveryWordIsTranslated() {
        let keys = ["title", "sub", "cameras", "cameras_always", "you", "not_verified", "note", "owner_only", "gone", "failed",
                    "is_owner", "offline", "server",
                    "remove", "remove_title", "remove_body", "invite_title", "email", "invite", "invite_hint", "invited",
                    "invited_no_mail", "devices_title", "devices_explain", "devices_shop_key", "devices_since",
                    "devices_last_used", "devices_never_used", "devices_this_iphone", "sign_out", "sign_out_title",
                    "sign_out_body", "leave", "leave_title", "leave_body", "leave_action",
                    "reason.role", "reason.owner_only", "reason.manager_device", "reason.owner_device", "reason.owner",
                    "reason.self", "reason.email", "reason.not_member", "reason.shop_key", "reason.no_device",
                    "reason.invite_shop", "reason.invite_recipient", "reason.invite_elsewhere",
                    "reason.wrong_password", "reason.too_many",
                    "role_menu", "role_viewer_title", "role_viewer_body", "role_viewer_action", "role_manager_title",
                    "role_manager_body", "role_manager_action", "owner_told",
                    "reason.bad_role", "reason.changed", "reason.role_change"]
            .map { "cloud.team." + $0 }
        for lang in languages {
            L10n.setLanguage(lang)
            for key in keys { XCTAssertNotEqual(L10n.tr(key), key, "\(lang.rawValue): \(key)") }
            for key in ["you", "remove_body", "invited", "invited_no_mail", "devices_since", "devices_last_used",
                        "reason.invite_recipient", "reason.invite_elsewhere", "role_viewer_title", "role_manager_title"] {
                XCTAssertTrue(L10n.format("cloud.team." + key, "a@x.com").contains("a@x.com"), "\(lang.rawValue): \(key)")
            }
        }
    }

    private func row(_ role: String, me: Bool = false) -> PhoneTeam.Row {
        PhoneTeam.Row(email: role + "@x.com", role: role, verified: true, cell: .none, isMe: me)
    }

    private func device(_ id: String, role: String?, current: Bool = false) -> CloudTeam.Device {
        let json = #"{"id":"\#(id)","account":"a@x.com","role":\#(role.map { "\"\($0)\"" } ?? "null"),"current":\#(current)}"#
        return try! JSONDecoder().decode(CloudTeam.Device.self, from: Data(json.utf8))
    }

    /// M6: leaving with no Mac paired deletes the shop's book here, so it says
    /// so, with what is unsent. Paired with a Mac, the book stays and it doesn't.
    @MainActor
    func testLeaveSaysWhatItDeletes() {
        let short = L10n.tr("cloud.team.leave_body")
        XCTAssertEqual(SettingsTeamPage.leaveMessage(wipes: false, unsent: 3, held: 0), short)
        let none = SettingsTeamPage.leaveMessage(wipes: true, unsent: 0, held: 0)
        XCTAssertTrue(none.hasPrefix(short) && none.contains(L10n.tr("cloud.leave.message")))
        XCTAssertFalse(none.contains(L10n.tr("cloud.leave.unsent_unknown")))
        XCTAssertTrue(SettingsTeamPage.leaveMessage(wipes: true, unsent: 3, held: 0).contains(L10n.count("cloud.leave.unsent", 3)))
        XCTAssertTrue(SettingsTeamPage.leaveMessage(wipes: true, unsent: nil, held: 0).contains(L10n.tr("cloud.leave.unsent_unknown")))
    }

    func testWhoMayRemoveWhom() {
        // The owner: anyone but the owner and themself.
        for r in ["manager", "operator", "viewer"] { XCTAssertTrue(PhoneTeam.mayRemove(row(r), myRole: "owner"), r) }
        XCTAssertFalse(PhoneTeam.mayRemove(row("owner"), myRole: "owner"))
        // A manager: operators and viewers only (Cloud #298), never themself.
        XCTAssertTrue(PhoneTeam.mayRemove(row("operator"), myRole: "manager"))
        XCTAssertTrue(PhoneTeam.mayRemove(row("viewer"), myRole: "manager"))
        XCTAssertFalse(PhoneTeam.mayRemove(row("manager"), myRole: "manager"))
        XCTAssertFalse(PhoneTeam.mayRemove(row("owner"), myRole: "manager"))
        XCTAssertFalse(PhoneTeam.mayRemove(row("viewer", me: true), myRole: "manager"))
        // Everyone else: no one.
        for me in ["operator", "viewer", nil] as [String?] { XCTAssertFalse(PhoneTeam.mayRemove(row("viewer"), myRole: me)) }
    }

    func testWhoMaySignOutWhichDevice() {
        XCTAssertFalse(PhoneTeam.maySignOut(device("shop", role: "owner"), myRole: "owner"), "the shop's own key")
        XCTAssertFalse(PhoneTeam.maySignOut(device("a1", role: "viewer", current: true), myRole: "owner"), "this iPhone")
        XCTAssertTrue(PhoneTeam.maySignOut(device("a1", role: "manager"), myRole: "owner"))
        XCTAssertTrue(PhoneTeam.maySignOut(device("a1", role: "owner"), myRole: "owner"))
        XCTAssertTrue(PhoneTeam.maySignOut(device("a1", role: "viewer"), myRole: "manager"))
        XCTAssertFalse(PhoneTeam.maySignOut(device("a1", role: "manager"), myRole: "manager"), "manager-device")
        XCTAssertFalse(PhoneTeam.maySignOut(device("a1", role: nil), myRole: "manager"), "a token from before accounts is the owner's")
        XCTAssertFalse(PhoneTeam.maySignOut(device("a1", role: "viewer"), myRole: "operator"))
    }

    func testOnlyAMemberLeaves() {
        XCTAssertFalse(PhoneTeam.mayLeave(cloudRole: "owner"))
        XCTAssertFalse(PhoneTeam.mayLeave(cloudRole: nil))
        for r in ["manager", "operator", "viewer"] { XCTAssertTrue(PhoneTeam.mayLeave(cloudRole: r), r) }
    }

    func testARefusalReadsByItsReasonNeverByStatusAlone() {
        L10n.setLanguage(.en)
        func said(_ status: Int, _ reason: String, _ error: String = "cloud words") -> String {
            PhoneTeam.said(CloudTeam.Refusal(status: status, error: error, reason: reason), email: "a@x.com")
        }
        // The same 403, three different lines.
        XCTAssertEqual(said(403, "role"), "Only the shop’s owner or a manager can do that.")
        XCTAssertEqual(said(403, "owner-only"), "Only the shop’s owner can remove a manager, make someone a manager, or stop them being one.")
        XCTAssertEqual(said(403, "manager-device"), "Only the shop’s owner can sign out a manager’s device.")
        XCTAssertEqual(said(403, "wrong-password"), "That password isn’t right.")
        XCTAssertEqual(said(429, "invite-recipient"), "a@x.com has had too many invites for now. Try again later.")
        XCTAssertTrue(said(409, "invite-pending-elsewhere").hasPrefix("a@x.com already has an invite"))
        // A reason not known here: the cloud's own sentence.
        XCTAssertEqual(said(402, "seats", "Your plan has no free seats"), "Your plan has no free seats")
        // A bare 429 and a bare failure.
        XCTAssertEqual(said(429, "", ""), "Too many tries. Wait a few minutes and try again.")
        XCTAssertEqual(said(503, "", ""), PhoneTeam.words(.server))
        // The role route (Cloud #298).
        XCTAssertEqual(said(404, "no-member"), "They’re no longer on this shop’s team.")
        XCTAssertEqual(said(400, "bad-role"), "That role can’t be given here. A shop always keeps its one owner.")
        XCTAssertEqual(said(409, "changed"), "Someone else changed this member’s role just now. Here’s the team as it is.")
        XCTAssertEqual(said(429, "role-change"), "This shop has changed roles too many times for now. Try again later.")
        XCTAssertEqual(said(400, "owner"), "The shop’s owner can’t be removed, given another role, or leave the shop.")
        XCTAssertTrue(PhoneTeam.needsSignIn(CloudTeam.Refusal(status: 403, error: "", reason: "web-token")))
        XCTAssertFalse(PhoneTeam.needsSignIn(CloudTeam.Refusal(status: 403, error: "", reason: "wrong-password")))
    }

    func testADeviceLineIsGregorianAndSaysNeverUsed() {
        L10n.setLanguage(.en)
        let json = #"{"id":"a1","account":"v@x.com","role":"viewer","createdAt":"2026-09-25T10:00:00Z","lastUsedOn":null}"#
        let d = try! JSONDecoder().decode(CloudTeam.Device.self, from: Data(json.utf8))
        let line = PhoneTeam.deviceLine(d)
        XCTAssertTrue(line.hasPrefix("Viewer · since "), line)
        XCTAssertTrue(line.contains("2026"), line)
        XCTAssertTrue(line.hasSuffix("never used"), line)
        L10n.setLanguage(.ar)
        XCTAssertTrue(PhoneTeam.deviceLine(d).contains("2026"), "Gregorian, Latin digits in Arabic")
    }

    // MARK: - Roles (frame 546:5)

    func testWhoMayChangeWhichRole() {
        // The owner: any of the three, on every row but the owner's and their own.
        for r in ["manager", "operator", "viewer"] {
            XCTAssertEqual(PhoneTeam.roleChoices(for: row(r), myRole: "owner"), ["manager", "operator", "viewer"], r)
        }
        XCTAssertEqual(PhoneTeam.roleChoices(for: row("owner"), myRole: "owner"), [])
        XCTAssertEqual(PhoneTeam.roleChoices(for: row("manager", me: true), myRole: "owner"), [])
        // A manager: operator ↔ viewer only, never a manager's row, never their own.
        XCTAssertEqual(PhoneTeam.roleChoices(for: row("operator"), myRole: "manager"), ["operator", "viewer"])
        XCTAssertEqual(PhoneTeam.roleChoices(for: row("viewer"), myRole: "manager"), ["operator", "viewer"])
        XCTAssertEqual(PhoneTeam.roleChoices(for: row("manager"), myRole: "manager"), [])
        XCTAssertEqual(PhoneTeam.roleChoices(for: row("owner"), myRole: "manager"), [])
        XCTAssertEqual(PhoneTeam.roleChoices(for: row("viewer", me: true), myRole: "manager"), [])
        // Everyone else: none.
        for me in ["operator", "viewer", nil] as [String?] {
            XCTAssertEqual(PhoneTeam.roleChoices(for: row("viewer"), myRole: me), [], String(describing: me))
        }
    }

    func testWhatAsksFirst() {
        func r(_ role: String, _ cell: MemberCameras.Cell) -> PhoneTeam.Row {
            PhoneTeam.Row(email: "a@x.com", role: role, verified: true, cell: cell, isMe: false)
        }
        // Making a manager always asks.
        XCTAssertEqual(PhoneTeam.roleAsk(r("operator", .always), to: "manager"), .manager)
        XCTAssertEqual(PhoneTeam.roleAsk(r("viewer", .toggle(on: false, editable: true)), to: "manager"), .manager)
        // A viewer: asks only when the cameras are taken away.
        XCTAssertEqual(PhoneTeam.roleAsk(r("operator", .always), to: "viewer"), .viewer)
        XCTAssertEqual(PhoneTeam.roleAsk(r("manager", .always), to: "viewer"), .viewer)
        XCTAssertNil(PhoneTeam.roleAsk(r("operator", .none), to: "viewer"), "an older cloud: nothing to lose")
        // Taking power away, or the same role again: at once.
        XCTAssertNil(PhoneTeam.roleAsk(r("manager", .always), to: "operator"))
        XCTAssertNil(PhoneTeam.roleAsk(r("viewer", .toggle(on: true, editable: true)), to: "operator"))
        XCTAssertNil(PhoneTeam.roleAsk(r("operator", .always), to: "operator"))
    }

    func testOnlyAManagersPhoneSaysTheOwnerIsTold() {
        XCTAssertTrue(PhoneTeam.ownerIsTold(cloudRole: "manager"))
        for me in ["owner", "operator", "viewer", nil] as [String?] { XCTAssertFalse(PhoneTeam.ownerIsTold(cloudRole: me)) }
    }
}
