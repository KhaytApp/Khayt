import XCTest
import SwiftUI
import KhaytCore
@testable import KhaytCompanion

/// Settings › Team, rendered with stub members, to put beside Figma 540:3
/// and 542:3 (invite, a row swiped to Remove, devices, Leave), and 546:5
/// (the role menus, and the owner-told footer on a manager's phone).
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
        .init(email: "sara@sample.shop", role: "manager", verified: true, canWatchCameras: true),
        .init(email: "floor@sample.shop", role: "operator", verified: true, canWatchCameras: true),
        .init(email: "family@sample.shop", role: "viewer", verified: false, canWatchCameras: nil),
    ]

    /// The shop's key, the owner's iPhone (this one), and a viewer's device.
    private var devices: [CloudTeam.Device] {
        let json = #"""
        {"devices":[{"id":"shop","account":null,"role":"owner","createdAt":"2026-09-25T10:00:00Z","lastUsedOn":"2026-12-19"},
          {"id":"a1b2c3d4e5f6","account":"owner@sample.shop","role":"owner","createdAt":"2026-10-02T08:00:00Z","lastUsedOn":"2026-12-19","current":true},
          {"id":"0f9e8d7c6b5a","account":"guest@sample.shop","role":"viewer","createdAt":"2026-11-14T08:00:00Z","lastUsedOn":null}]}
        """#
        struct List: Decodable { let devices: [CloudTeam.Device] }
        return try! JSONDecoder().decode(List.self, from: Data(json.utf8)).devices
    }

    private func screen(myRole: String, me: String) -> some View {
        let rows = PhoneTeam.rows(members, me: me, myRole: myRole)
        let manages = PhoneTeam.manages(cloudRole: myRole)
        return VStack(alignment: .leading, spacing: 0) {
            SettingsPieces.eyebrow(L10n.tr("cloud.team.title"))
            SettingsTeamCard(rows: rows, mayEdit: PhoneTeam.mayEdit(cloudRole: myRole),
                             canRemove: { PhoneTeam.mayRemove($0, myRole: myRole) },
                             openRow: manages ? "family@sample.shop" : nil,
                             roleChoices: { PhoneTeam.roleChoices(for: $0, myRole: myRole) },
                             ownerTold: PhoneTeam.ownerIsTold(cloudRole: myRole))
            if manages {
                SettingsTeamInviteCard(email: .constant(""), role: .constant("operator")) {}
                    .padding(.top, 20)
                SettingsPieces.eyebrow(L10n.tr("cloud.team.devices_title")).padding(.top, 20)
                SettingsTeamDevicesCard(devices: devices, canSignOut: { PhoneTeam.maySignOut($0, myRole: myRole) })
            }
            if PhoneTeam.mayLeave(cloudRole: myRole) {
                Text(L10n.tr("cloud.team.leave")).font(.khayt(15, .semibold, relativeTo: .body))
                    .foregroundStyle(KhaytDesign.late)
                    .padding(.horizontal, 16)
                    .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                    .card()
                    .padding(.top, 20)
            }
        }
        .padding(.horizontal, 16).padding(.bottom, 20)
        .background(KhaytDesign.ground)
    }

    func testTheTeamScreenDrawsForTheOwnerAManagerAndAViewer() throws {
        let out = ProcessInfo.processInfo.environment["KHAYT_SHOTS"].map { URL(filePath: $0) }
        let before = L10n.currentLanguage
        defer { L10n.setLanguage(before) }
        let phones = [("A-owner", "owner", "owner@sample.shop"), ("B-manager", "manager", "sara@sample.shop"),
                      ("D-viewer", "viewer", "guest@sample.shop")]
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
