import Foundation
import KhaytCore

// ── SETTINGS › TEAM (Dec 19, frame 540:3) ─────────────────────────────────
//
// The shop's members on Khayt Cloud, for a phone signed in as owner, manager
// or operator, through the same `CloudTeam` the Mac's Team settings use.
// One thing can be changed here: a viewer's "Can watch cameras" (khayt-cloud
// #295), the owner's switch alone. What a row shows and what an answer means
// are `MemberCameras`, KhaytCore's port of the desktop's
// `lib/member-cameras.js`, held to the same vectors. Invite, remove and
// devices stay on the Mac.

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

    /// Whether Settings offers Team: signed in to the cloud, above a viewer,
    /// and not the sample shop. A viewer's own phone has no Team screen.
    static func shows(cloudRole: String?, sample: Bool) -> Bool {
        guard let cloudRole, !sample else { return false }
        return cloudRole != "viewer"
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

    func setCameras(email: String, allowed: Bool) async -> MemberCameras.Answer {
        guard let (connection, token) = teamConnection() else { return .refused(.signedOut) }
        return await CloudTeam.setCameras(email, allowed: allowed, connection, token: token,
                                          fetch: { try await CloudReader.session.data(for: $0) })
    }
}
