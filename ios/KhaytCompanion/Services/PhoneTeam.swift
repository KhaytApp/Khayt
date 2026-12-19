import Foundation
import KhaytCore

// ── SETTINGS › TEAM (Dec 19, frame 540:3) ─────────────────────────────────
//
// The shop's members on Khayt Cloud, for a phone signed in as owner, manager
// or operator, through the same `CloudTeam` the Mac's Team settings use.
// One thing can be changed here: a viewer's "Can watch cameras" (khayt-cloud
// #295), the owner's switch alone. Everyone else sees it read-only, and the
// cloud refuses them anyway. Invite, remove and devices stay on the Mac.

enum PhoneTeam {

    /// One row of the list.
    struct Row: Equatable, Identifiable {
        let email: String
        let role: String
        let verified: Bool
        /// A viewer's switch; nil for owner, manager and operator, who can
        /// always watch.
        var cameras: Bool?
        let isMe: Bool
        var id: String { email }
    }

    /// Whether Settings offers Team: signed in to the cloud, above a viewer,
    /// and not the sample shop. A viewer's own phone has no Team screen.
    static func shows(cloudRole: String?, sample: Bool) -> Bool {
        guard let cloudRole, !sample else { return false }
        return cloudRole != "viewer"
    }

    /// Only the owner's sign-in may flip the switch.
    static func mayEdit(cloudRole: String?) -> Bool { cloudRole == "owner" }

    static let order = ["owner", "manager", "operator", "viewer"]

    /// Owner first, then manager, operator and viewer, each by address.
    static func rows(_ members: [CloudTeam.Member], me: String?) -> [Row] {
        let mine = me?.lowercased()
        return members
            .map { m in
                let viewer = m.role == "viewer"
                return Row(email: m.email, role: m.role, verified: m.verified ?? true,
                           cameras: viewer ? (m.canWatchCameras ?? false) : nil,
                           isMe: mine != nil && m.email.lowercased() == mine)
            }
            .sorted { a, b in
                let ra = order.firstIndex(of: a.role) ?? order.count, rb = order.firstIndex(of: b.role) ?? order.count
                return ra != rb ? ra < rb : a.email.localizedCaseInsensitiveCompare(b.email) == .orderedAscending
            }
    }

    /// The row after the cloud's answer: what it stored, not what was asked.
    static func applying(_ answer: CloudTeam.CamerasAnswer, to rows: [Row]) -> [Row] {
        rows.map { r in
            guard r.email.lowercased() == answer.email.lowercased(), r.cameras != nil else { return r }
            var r = r; r.cameras = answer.allowed; return r
        }
    }

    /// A refusal in the phone's words. 404: the member left or was removed,
    /// so the list is read again.
    enum Failure: Error, Equatable {
        case signInAgain
        case gone
        case said(String)
    }

    nonisolated static func failure(status: Int) -> Failure {
        switch status {
        case 401: return .signInAgain
        case 403: return .said(L10n.tr("cloud.team.owner_only"))
        case 404: return .gone
        default: return .said(L10n.tr("cloud.team.failed"))
        }
    }

    static func words(_ f: Failure) -> String {
        switch f {
        case .signInAgain: return L10n.tr("cloud.signed_out")
        case .gone: return L10n.tr("cloud.team.gone")
        case .said(let s): return s
        }
    }
}

extension KhaytAPIClient {

    var showsTeam: Bool { PhoneTeam.shows(cloudRole: cloud?.role, sample: isSampleShop) }

    private func teamCall<T>(_ body: (CloudReader.Connection, String, @escaping S3.Fetch) async throws -> T) async throws -> T {
        guard let cloud else { throw PhoneTeam.Failure.signInAgain }
        let connection = CloudReader.Connection(url: cloud.url, shopId: cloud.shopId, storedToken: "")
        do {
            return try await body(connection, cloud.token, { try await CloudReader.session.data(for: $0) })
        } catch let refusal as CloudTeam.Refusal {
            throw PhoneTeam.failure(status: refusal.status)
        }
    }

    func teamRows() async throws -> [PhoneTeam.Row] {
        let members = try await teamCall { try await CloudTeam.members($0, token: $1, fetch: $2) }
        return PhoneTeam.rows(members, me: CloudSession.signedInEmail())
    }

    func setCameras(email: String, allowed: Bool) async throws -> CloudTeam.CamerasAnswer {
        try await teamCall { try await CloudTeam.setCameras(email, allowed: allowed, $0, token: $1, fetch: $2) }
    }
}
