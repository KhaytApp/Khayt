import Foundation

/// The shop's team and signed-in devices on Khayt Cloud — khayt-cloud
/// `docs/api-contract.md` "members/invite", "members", "devices".
///
/// What it is for, beyond tidiness: after a leak, the owner has to see which
/// tokens are still being used (`lastUsedOn`), sign one out, and issue a
/// replacement account — from the app the shop actually works in.
///
/// Every call goes through `CloudReader.request`, for the Bearer token and the
/// `x-delta-capable` header (a call without it would shut the delta gate).
public enum CloudTeam {

    public struct Member: Decodable, Sendable, Equatable, Identifiable {
        public let email: String
        public let role: String
        public let verified: Bool?
        /// Whether this member may watch the printers' cameras away from the
        /// shop (khayt-cloud #295). Always true for owner, manager and
        /// operator; for a viewer it is the owner's switch, off by default.
        /// Nil from a cloud older than the switch.
        public var canWatchCameras: Bool?
        public var id: String { email }
        public init(email: String, role: String, verified: Bool?, canWatchCameras: Bool? = nil) {
            self.email = email; self.role = role; self.verified = verified; self.canWatchCameras = canWatchCameras
        }
        private enum Keys: String, CodingKey { case email, role, verified, canWatchCameras }
        /// A flag that is not a JSON boolean reads as absent, like the
        /// desktop's `cell` (member-cameras vectors), instead of failing
        /// the whole list.
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            email = try c.decode(String.self, forKey: .email)
            role = try c.decode(String.self, forKey: .role)
            verified = try? c.decodeIfPresent(Bool.self, forKey: .verified)
            canWatchCameras = try? c.decodeIfPresent(Bool.self, forKey: .canWatchCameras)
        }
    }

    public struct Device: Decodable, Sendable, Equatable, Identifiable {
        /// The first 12 hex digits of the token's locator, or `shop` for the
        /// shop's own registration token (which cannot be signed out here).
        public let id: String
        /// The email it was issued to; nil for the shop's own token.
        public let account: String?
        public let role: String?
        public let createdAt: String?
        /// `YYYY-MM-DD` (UTC), or nil when it has never been used.
        public let lastUsedOn: String?
        /// This is the token this app is using.
        public let current: Bool?
        public var isShopKey: Bool { id == "shop" }
    }

    /// The roles an invite can give. `owner` is not one: the cloud stores
    /// anything else as `operator`.
    public static let invitableRoles = ["manager", "operator", "viewer"]

    public struct Refusal: Error, Equatable, CustomStringConvertible {
        public let status: Int
        /// The cloud's own sentence (these routes answer `{error}`).
        public let error: String
        /// A machine-readable reason, where the route gives one: `POST
        /// /members/invite` answers 409 `invite-pending-elsewhere` when the
        /// address already has a live invite from another shop (khayt-cloud,
        /// Nov 2026). It used to cancel that shop's invite without a word.
        public var reason: String = ""
        public init(status: Int, error: String, reason: String = "") {
            self.status = status; self.error = error; self.reason = reason
        }
        public var description: String { "Khayt Cloud refused (\(status))" + (error.isEmpty ? "" : ": \(error)") }
    }

    public static func members(_ connection: CloudReader.Connection, token: String,
                               fetch: S3.Fetch) async throws -> [Member] {
        struct List: Decodable { let members: [Member] }
        return try decode(List.self, try await send(connection, token, "GET", "/members", fetch: fetch)).members
    }

    /// Invite `email` as `role`. Answers whether the cloud could email the code
    /// (it lasts 7 days); when it could not, the owner has to pass it on.
    public static func invite(_ email: String, role: String, _ connection: CloudReader.Connection,
                              token: String, fetch: S3.Fetch) async throws -> Bool {
        let address = email.trimmingCharacters(in: .whitespacesAndNewlines)
        let role = invitableRoles.contains(role) ? role : "operator"
        let data = try await send(connection, token, "POST", "/members/invite",
                                  body: ["email": address, "role": role], fetch: fetch)
        let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        return (o?["emailConfigured"] as? Bool) ?? true
    }

    /// Remove a member. Their device tokens are revoked at once.
    public static func remove(_ email: String, _ connection: CloudReader.Connection, token: String,
                              fetch: S3.Fetch) async throws {
        _ = try await send(connection, token, "DELETE", "/members/" + email.uriComponent, fetch: fetch)
    }

    /// What `PUT /members/{email}/role` answers (khayt-cloud #298).
    public struct RoleChange: Decodable, Sendable, Equatable {
        public let email: String
        public let role: String
        /// The role before; equal to `role` when nothing changed.
        public let previous: String?
        /// False when the member already had that role (a no-op 200).
        public let changed: Bool?
    }

    /// Give a member another role (khayt-cloud #298): the owner any of
    /// `invitableRoles`, a manager only operator ↔ viewer. The cloud decides;
    /// refusals keep its reason (`owner-only`, `owner`, `no-member`,
    /// `bad-role`, `changed`, `role`, 429 `role-change`). Becoming a viewer
    /// turns "Can watch cameras" off, so the caller reads the members again.
    public static func setRole(_ email: String, role: String, _ connection: CloudReader.Connection,
                               token: String, fetch: S3.Fetch) async throws -> RoleChange {
        let data = try await send(connection, token, "PUT", "/members/" + email.uriComponent + "/role",
                                  body: ["role": role], fetch: fetch)
        return try decode(RoleChange.self, data)
    }

    /// The owner turns a viewer's "Can watch cameras" on or off. Turning it
    /// off ends that viewer's camera leases at once. Owner sign-in only.
    /// Never throws: every outcome, a lost connection included, is an
    /// answer the row reads (`MemberCameras.answer`).
    public static func setCameras(_ email: String, allowed: Bool, _ connection: CloudReader.Connection,
                                  token: String, fetch: S3.Fetch) async -> MemberCameras.Answer {
        guard var request = try? CloudReader.request(connection, token: token, method: "PUT",
                                                     tail: "/members/" + email.uriComponent + "/cameras"),
              let body = try? JSONSerialization.data(withJSONObject: MemberCameras.body(allowed) ?? [:]) else {
            return .refused(.unexpected)
        }
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        guard let (data, response) = try? await fetch(request) else {
            return MemberCameras.answer(status: nil, body: nil, sentEmail: email)
        }
        return MemberCameras.answer(status: S3.status(response), body: data, sentEmail: email)
    }

    public static func devices(_ connection: CloudReader.Connection, token: String,
                               fetch: S3.Fetch) async throws -> [Device] {
        struct List: Decodable { let devices: [Device] }
        return try decode(List.self, try await send(connection, token, "GET", "/devices", fetch: fetch)).devices
    }

    /// Sign one device out: its next request is refused.
    public static func signOut(device id: String, _ connection: CloudReader.Connection, token: String,
                               fetch: S3.Fetch) async throws {
        _ = try await send(connection, token, "DELETE", "/devices/" + id.uriComponent, fetch: fetch)
    }

    /// `POST /v1/account/leave` (khayt-cloud, since 2026-12-09): a member leaves the shop's team
    /// themselves, with their OWN password. Not under `/v1/shops/`, so it is built here rather than
    /// by `CloudReader.request`. The cloud deletes the account and revokes every one of its device
    /// tokens, this one included, so the caller signs out after a 200. The password goes in this one
    /// body and nowhere else. Refusals keep the cloud's reason: `wrong-password` (403), `owner` and
    /// `not-member` (409), `no-account` and `web-token` (403), and a 429 for too many tries.
    public static func leave(password: String, _ connection: CloudReader.Connection, token: String,
                             fetch: S3.Fetch) async throws {
        var request = try CloudPlans.plain(connection.url, "/v1/account/leave")
        request.httpMethod = "POST"
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["shopId": connection.shopId, "password": password])
        let (data, response) = try await fetch(request)
        let code = S3.status(response)
        guard (200..<300).contains(code) else { throw refusal(code, data) }
    }

    // MARK: - Plumbing

    static func send(_ connection: CloudReader.Connection, _ token: String, _ method: String, _ tail: String,
                     body: [String: String]? = nil, fetch: S3.Fetch) async throws -> Data {
        var request = try CloudReader.request(connection, token: token, method: method, tail: tail)
        if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await fetch(request)
        let code = S3.status(response)
        guard (200..<300).contains(code) else { throw refusal(code, data) }
        return data
    }

    /// A refused answer: the cloud's sentence and, where the route gives one, its reason.
    static func refusal(_ code: Int, _ data: Data) -> Refusal {
        let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        return Refusal(status: code, error: (o?["error"] as? String) ?? "", reason: (o?["reason"] as? String) ?? "")
    }

    static func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        do { return try JSONDecoder().decode(T.self, from: data) }
        catch { throw VaultClient.Failure.badReply("team") }
    }
}
