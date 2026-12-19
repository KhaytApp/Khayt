import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Settings › Team (frame 540:3): who sees it, who may flip a viewer's
/// "Can watch cameras", the order of the list, and what a refusal says.
final class PhoneTeamTests: XCTestCase {
    private let languages: [AppLanguage] = [.en, .ar, .de, .es, .fr, .ja, .ptBR, .tr, .zhHans]

    override func tearDown() {
        L10n.setLanguage(.system)
        super.tearDown()
    }

    func testTeamIsForASignedInPhoneAboveAViewer() {
        XCTAssertTrue(PhoneTeam.shows(cloudRole: "owner", sample: false))
        XCTAssertTrue(PhoneTeam.shows(cloudRole: "manager", sample: false))
        XCTAssertTrue(PhoneTeam.shows(cloudRole: "operator", sample: false))
        XCTAssertFalse(PhoneTeam.shows(cloudRole: "viewer", sample: false), "a viewer's phone has no Team screen")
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
                    "is_owner", "offline", "server"]
            .map { "cloud.team." + $0 }
        for lang in languages {
            L10n.setLanguage(lang)
            for key in keys { XCTAssertNotEqual(L10n.tr(key), key, "\(lang.rawValue): \(key)") }
            XCTAssertTrue(L10n.format("cloud.team.you", "a@x.com").contains("a@x.com"), lang.rawValue)
        }
    }
}
