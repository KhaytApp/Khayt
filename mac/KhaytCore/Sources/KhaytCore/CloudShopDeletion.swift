import Foundation

/// Khayt Cloud's "your shop's data" and "delete the shop": khayt-cloud `docs/api-contract.md`
/// (#267 export, #268 delete with 14 days' grace, #276 the buyer hold). The Mac's half of the screens
/// in Settings ▸ Khayt Cloud (Figma page 45, node 360:235; words and rules in
/// ~/Khayt-proposals/cloud-export-delete-mac.md).
///
/// In KhaytCore, so the phone can ask the same way.
///
/// ── WHAT IS NEVER DONE HERE ─────────────────────────────────────────────────
///
/// Nothing on this Mac is ever cleared because the cloud said "deleted": the book is the shop's, and it
/// stays. A wrong password on the delete request answers 401 with the reason `password`. That is NOT
/// "sign in again": the caller reads `Refusal.reason` before any general 401 handling.
public enum CloudShopDeletion {

    /// `GET /v1/account/delete-shop?shopId=`: whether a deletion waits. `deleteAfter` is the date to
    /// show: it can move later while buyers are still being told (#276), so this beats a 423's date.
    public struct Status: Decodable, Sendable, Equatable {
        public let pending: Bool
        public let shopName: String?
        public let requestedAt: String?
        public let deleteAfter: String?
        /// The owner's alone (`role === 'owner'`).
        public let canCancel: Bool

        public init(pending: Bool, shopName: String? = nil, requestedAt: String? = nil,
                    deleteAfter: String? = nil, canCancel: Bool = false) {
            self.pending = pending; self.shopName = shopName; self.requestedAt = requestedAt
            self.deleteAfter = deleteAfter; self.canCancel = canCancel
        }

        enum CodingKeys: String, CodingKey { case pending, shopName, requestedAt, deleteAfter, canCancel }
        public init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            pending = (try? c.decodeIfPresent(Bool.self, forKey: .pending)) ?? nil ?? false
            shopName = (try? c.decodeIfPresent(String.self, forKey: .shopName)) ?? nil
            requestedAt = (try? c.decodeIfPresent(String.self, forKey: .requestedAt)) ?? nil
            deleteAfter = (try? c.decodeIfPresent(String.self, forKey: .deleteAfter)) ?? nil
            canCancel = (try? c.decodeIfPresent(Bool.self, forKey: .canCancel)) ?? nil ?? false
        }

        /// The date to show, read as an instant; nil when there is none or it can't be read.
        public var deletesOn: Date? { deleteAfter.flatMap(Calendar.instant) }
    }

    /// The answer to a delete request: when, and whether the cancel email could go.
    public struct Requested: Decodable, Sendable, Equatable {
        public let deleteAfter: String?
        public let emailConfigured: Bool?
        public var deletesOn: Date? { deleteAfter.flatMap(Calendar.instant) }
    }

    /// The export: the file's bytes and the name the cloud gives it
    /// (`khayt-cloud-<scope>-<day>.json`).
    public struct Export: Sendable, Equatable {
        public let data: Data
        public let filename: String
    }

    // MARK: - Requests

    /// `GET /v1/account/export?shopId=`: any role. The owner gets the shop's data, a member their own
    /// account's. Plain JSON, not encrypted: the caller saves it where the shop chooses and never
    /// caches or logs it.
    public static func export(_ connection: CloudReader.Connection, token: String,
                              fetch: S3.Fetch) async throws -> Export {
        var request = try CloudPlans.plain(connection.url, "/v1/account/export?shopId=" + connection.shopId.uriComponent)
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        let (data, response) = try await fetch(request)
        try CloudPlans.check(S3.status(response), data)
        return Export(data: data, filename: filename(from: response))
    }

    public static func status(_ connection: CloudReader.Connection, token: String,
                              fetch: S3.Fetch) async throws -> Status {
        var request = try CloudPlans.plain(connection.url, "/v1/account/delete-shop?shopId=" + connection.shopId.uriComponent)
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        let (data, response) = try await fetch(request)
        try CloudPlans.check(S3.status(response), data)
        return try CloudPlans.decode(Status.self, data)
    }

    /// The same GET as the check a 401 asks for (`CloudShopDeletionRule.afterCheck`): the answer raw, so
    /// a 401 stays a 401. Nil when nothing answered at all, which is not proof of anything.
    public static func checkAnswer(_ connection: CloudReader.Connection, token: String,
                                   fetch: S3.Fetch) async -> CloudShopDeletionRule.Answer? {
        guard var request = try? CloudPlans.plain(connection.url, "/v1/account/delete-shop?shopId=" + connection.shopId.uriComponent)
        else { return nil }
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await fetch(request) else { return nil }
        return CloudShopDeletionRule.Answer(status: S3.status(response), data: data)
    }

    /// `POST /v1/account/delete-shop`: the owner, with the password and the shop's name typed twice.
    /// Refusals come back as `CloudPlans.Refusal` with the cloud's reason: `shop-name`,
    /// `confirm-name`, `password` (a 401 that is NOT sign-in-again), `owner-only`,
    /// `account-required`, `already-pending`, `payment-open`, `shop-delete-rate`.
    public static func request(_ connection: CloudReader.Connection, token: String, password: String,
                               shopName: String, confirmShopName: String,
                               fetch: S3.Fetch) async throws -> Requested {
        var request = try CloudPlans.plain(connection.url, "/v1/account/delete-shop")
        request.httpMethod = "POST"
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "shopId": connection.shopId, "password": password,
            "shopName": shopName, "confirmShopName": confirmShopName,
        ])
        let (data, response) = try await fetch(request)
        try CloudPlans.check(S3.status(response), data)
        return try CloudPlans.decode(Requested.self, data)
    }

    /// `DELETE /v1/account/delete-shop?shopId=`: the owner. `not-pending` (404), `deleting-now` (409).
    public static func cancel(_ connection: CloudReader.Connection, token: String,
                              fetch: S3.Fetch) async throws {
        var request = try CloudPlans.plain(connection.url, "/v1/account/delete-shop?shopId=" + connection.shopId.uriComponent)
        request.httpMethod = "DELETE"
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        let (data, response) = try await fetch(request)
        try CloudPlans.check(S3.status(response), data)
    }

    // MARK: - Reading answers

    /// A 423 body: `{ error, reason: "shop-deleting", deleteAfter }`. The date it gives, or nil when
    /// the answer is not that refusal.
    public static func deletingSince(status: Int, body: Data) -> (deleteAfter: String?, isDeleting: Bool) {
        guard status == 423,
              let o = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
              (o["reason"] as? String) == "shop-deleting" else { return (nil, false) }
        return (o["deleteAfter"] as? String, true)
    }

    /// The filename from `content-disposition: attachment; filename="…"`, kept to a plain name (no
    /// folders, no dots up front); a dated default when the header is missing or odd.
    public static func filename(from response: URLResponse, now: Date = Date()) -> String {
        let fallback = "khayt-cloud-export-" + DateRange.localDay(now) + ".json"
        guard let http = response as? HTTPURLResponse,
              let header = http.value(forHTTPHeaderField: "Content-Disposition"),
              let r = header.range(of: "filename=") else { return fallback }
        var name = String(header[r.upperBound...])
        if let semi = name.firstIndex(of: ";") { name = String(name[..<semi]) }
        name = name.trimmingCharacters(in: CharacterSet(charactersIn: "\" ")).replacingOccurrences(of: "/", with: "-")
        while name.hasPrefix(".") { name.removeFirst() }
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_."))
        guard !name.isEmpty, name.count <= 120, name.unicodeScalars.allSatisfy(allowed.contains),
              name.lowercased().hasSuffix(".json") else { return fallback }
        return name
    }
}
