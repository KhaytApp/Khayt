import XCTest
import SwiftUI
import KhaytCore
@testable import KhaytCompanion

/// Settings › Team, rendered with stub members, to put beside Figma 540:3.
/// There's no test owner account on Khayt Cloud, so the screen is drawn
/// here, in a window so the switch is the real one. Run with `TEST_RUNNER_KHAYT_SHOTS=<dir>` to write the PNGs: the
/// owner's phone (A) and a manager's phone (B), in English and Arabic, light
/// and dark. Without it, the test only checks that every render draws.
@MainActor
final class TeamScreenLookTests: XCTestCase {

    /// Owner, then two viewers: one on a cloud that sends the flag (on),
    /// and one from an older cloud that sends no flag.
    private let members: [CloudTeam.Member] = [
        .init(email: "guest@sample.shop", role: "viewer", verified: true, canWatchCameras: true),
        .init(email: "owner@sample.shop", role: "owner", verified: true, canWatchCameras: true),
        .init(email: "family@sample.shop", role: "viewer", verified: false, canWatchCameras: nil),
    ]

    private func screen(myRole: String, me: String) -> some View {
        let rows = PhoneTeam.rows(members, me: me, myRole: myRole)
        return VStack(alignment: .leading, spacing: 0) {
            SettingsPieces.eyebrow(L10n.tr("cloud.team.title"))
            SettingsTeamCard(rows: rows, mayEdit: PhoneTeam.mayEdit(cloudRole: myRole))
        }
        .padding(.horizontal, 16).padding(.bottom, 20)
        .background(KhaytDesign.ground)
    }

    func testTheTeamScreenDrawsForTheOwnerAndAManager() throws {
        let out = ProcessInfo.processInfo.environment["KHAYT_SHOTS"].map { URL(filePath: $0) }
        let before = L10n.currentLanguage
        defer { L10n.setLanguage(before) }
        let phones = [("A-owner", "owner", "owner@sample.shop"), ("B-manager", "manager", "sara@sample.shop")]
        for (name, role, me) in phones {
            for lang in ["en", "ar"] {
                L10n.setLanguage(lang == "ar" ? .ar : .en)
                for dark in [false, true] {
                    let view = screen(myRole: role, me: me)
                        .environment(\.locale, Locale(identifier: lang))
                        .environment(\.layoutDirection, lang == "ar" ? .rightToLeft : .leftToRight)
                        .environment(\.colorScheme, dark ? .dark : .light)
                    // Drawn in a window, not by ImageRenderer alone, which
                    // paints a UIKit-backed Toggle as a placeholder.
                    let image = try PrintedOutsideTests.hosted(view, dark: dark)
                    XCTAssertGreaterThan(image.size.height, 150)
                    XCTAssertGreaterThan(PrintedOutsideTests.ink(image), 0.02, "\(name) \(lang) drew nothing")
                    if let out, let png = image.pngData() {
                        try png.write(to: out.appending(path: "team-\(name)-\(lang)-\(dark ? "dark" : "light").png"))
                    }
                }
            }
        }
    }
}
