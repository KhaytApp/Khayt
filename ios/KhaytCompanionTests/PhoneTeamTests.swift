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
                    "reason.wrong_password", "reason.too_many"]
            .map { "cloud.team." + $0 }
        for lang in languages {
            L10n.setLanguage(lang)
            for key in keys { XCTAssertNotEqual(L10n.tr(key), key, "\(lang.rawValue): \(key)") }
            for key in ["you", "remove_body", "invited", "invited_no_mail", "devices_since", "devices_last_used",
                        "reason.invite_recipient", "reason.invite_elsewhere"] {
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
        XCTAssertEqual(said(403, "owner-only"), "Only the shop’s owner can remove a manager.")
        XCTAssertEqual(said(403, "manager-device"), "Only the shop’s owner can sign out a manager’s device.")
        XCTAssertEqual(said(403, "wrong-password"), "That password isn’t right.")
        XCTAssertEqual(said(429, "invite-recipient"), "a@x.com has had too many invites for now. Try again later.")
        XCTAssertTrue(said(409, "invite-pending-elsewhere").hasPrefix("a@x.com already has an invite"))
        // A reason not known here: the cloud's own sentence.
        XCTAssertEqual(said(402, "seats", "Your plan has no free seats"), "Your plan has no free seats")
        // A bare 429 and a bare failure.
        XCTAssertEqual(said(429, "", ""), "Too many tries. Wait a few minutes and try again.")
        XCTAssertEqual(said(503, "", ""), PhoneTeam.words(.server))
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
}
