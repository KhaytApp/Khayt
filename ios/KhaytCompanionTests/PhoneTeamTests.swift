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

    func testRowsByRoleThenAddressWithTheSwitchOnViewersOnly() {
        let members = [
            CloudTeam.Member(email: "zed@x.com", role: "viewer", verified: true, canWatchCameras: true),
            CloudTeam.Member(email: "Amy@x.com", role: "viewer", verified: false, canWatchCameras: nil),
            CloudTeam.Member(email: "floor@x.com", role: "operator", verified: true, canWatchCameras: true),
            CloudTeam.Member(email: "o@x.com", role: "owner", verified: true, canWatchCameras: true),
            CloudTeam.Member(email: "m@x.com", role: "manager", verified: nil, canWatchCameras: true),
        ]
        let rows = PhoneTeam.rows(members, me: "O@X.com")
        XCTAssertEqual(rows.map(\.email), ["o@x.com", "m@x.com", "floor@x.com", "Amy@x.com", "zed@x.com"])
        XCTAssertEqual(rows.map(\.cameras), [nil, nil, nil, false, true], "an older cloud's missing flag reads as off")
        XCTAssertEqual(rows.map(\.isMe), [true, false, false, false, false])
        XCTAssertEqual(rows.map(\.verified), [true, true, true, false, true])
    }

    func testTheRowFollowsWhatTheCloudStored() {
        let rows = PhoneTeam.rows([CloudTeam.Member(email: "v@x.com", role: "viewer", verified: true, canWatchCameras: false),
                                   CloudTeam.Member(email: "o@x.com", role: "owner", verified: true)], me: nil)
        let after = PhoneTeam.applying(CloudTeam.CamerasAnswer(email: "V@x.com", role: "viewer", allowed: true), to: rows)
        XCTAssertEqual(after.map(\.cameras), [nil, true])
        let untouched = PhoneTeam.applying(CloudTeam.CamerasAnswer(email: "o@x.com", role: "owner", allowed: false), to: rows)
        XCTAssertEqual(untouched, rows, "the owner's row has no switch to set")
    }

    func testRefusalsInThePhonesWords() {
        L10n.setLanguage(.en)
        XCTAssertEqual(PhoneTeam.failure(status: 401), .signInAgain)
        XCTAssertEqual(PhoneTeam.failure(status: 404), .gone)
        XCTAssertEqual(PhoneTeam.words(PhoneTeam.failure(status: 403)), "Only the owner can change who watches the cameras.")
        XCTAssertEqual(PhoneTeam.words(PhoneTeam.failure(status: 400)), "Khayt Cloud didn't save that. Try again.")
        XCTAssertEqual(PhoneTeam.words(.gone), "That person is no longer on the team.")
    }

    func testEveryWordIsTranslated() {
        let keys = ["title", "sub", "cameras", "cameras_always", "you", "not_verified", "note", "owner_only", "gone", "failed"]
            .map { "cloud.team." + $0 }
        for lang in languages {
            L10n.setLanguage(lang)
            for key in keys { XCTAssertNotEqual(L10n.tr(key), key, "\(lang.rawValue): \(key)") }
            XCTAssertTrue(L10n.format("cloud.team.you", "a@x.com").contains("a@x.com"), lang.rawValue)
        }
    }
}
