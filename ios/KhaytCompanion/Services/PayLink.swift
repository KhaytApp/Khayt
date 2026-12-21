import Foundation
import KhaytCore

// The shop's payment link on Khayt Cloud (iPhone parity phase 2; the Mac's
// `PayLinkSettings`), through `CloudPayLink`, which KhaytCore shares.

extension KhaytAPIClient {

    // MARK: - The shop's payment link (Khayt Cloud)

    enum PayLinkAccess: Equatable {
        case signedOut
        case readOnly
        case canEdit
    }

    /// The Mac's rule (`cloudCanManageEmbed`): the owner or a manager edits,
    /// anyone signed in reads, and the cloud checks either way. The cloud
    /// role is capped at this phone's own (`PhoneTeam.gateRole`).
    var payLinkAccess: PayLinkAccess {
        guard let cloud else { return .signedOut }
        let role = PhoneTeam.gateRole(cloudRole: cloud.role, acting: settings.effectiveRole)
        return ["owner", "manager"].contains(role ?? "") ? .canEdit : .readOnly
    }

    private func payLinkCall<T>(_ body: (CloudReader.Connection, String, @escaping S3.Fetch) async throws -> T) async throws -> T {
        guard let cloud else { throw KhaytAPIError.server(L10n.tr("cloud.signed_out")) }
        let connection = CloudReader.Connection(url: cloud.url, shopId: cloud.shopId, storedToken: "")
        do {
            return try await body(connection, cloud.token, { try await CloudReader.session.data(for: $0) })
        } catch let refusal as CloudPayLink.Refusal {
            throw Self.payLinkError(status: refusal.status, reason: refusal.reason, error: refusal.error)
        }
    }

    /// The cloud no longer takes this phone's sign-in (401): signed out from
    /// the shop's device list, most likely. "Try again" would never work, so
    /// the page offers Sign in again (#2855 review).
    struct PayLinkSignInAgain: LocalizedError, Equatable {
        var errorDescription: String? { L10n.tr("cloud.signed_out") }
    }

    nonisolated static func payLinkError(status: Int, reason: String, error: String) -> Error {
        if status == 401 { return PayLinkSignInAgain() }
        return KhaytAPIError.server(payLinkWords(status: status, reason: reason, error: error))
    }

    /// The cloud's own sentence for a link it will not take; a role refusal
    /// in the phone's words; anything else one plain line.
    nonisolated static func payLinkWords(status: Int, reason: String, error: String) -> String {
        if reason == "bad-pay-link", !error.isEmpty { return error }
        if reason == "role" || status == 403 { return L10n.tr("paylink.role") }
        return L10n.tr("paylink.failed")
    }

    func payLink() async throws -> CloudPayLink.Link? {
        try await payLinkCall { try await CloudPayLink.get($0, token: $1, fetch: $2) }
    }

    @discardableResult
    func savePayLink(url: String, label: String) async throws -> CloudPayLink.Link? {
        try await payLinkCall { try await CloudPayLink.put(url: url, label: label, $0, token: $1, fetch: $2) }
    }

    func removePayLink() async throws {
        try await payLinkCall { try await CloudPayLink.remove($0, token: $1, fetch: $2) }
    }
}
