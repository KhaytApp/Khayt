import AppKit
import Foundation
import KhaytCore
import UniformTypeIdentifiers

/// Settings ▸ Khayt Cloud: "Your shop's data" and "Delete this shop" (cloud #267/#268; Figma page 45,
/// node 360:235, signed off Dec 9). The client is `KhaytCore.CloudShopDeletion`; this is what the pane
/// asks for and says.
///
/// Nothing here clears the book: deleting the shop deletes what Khayt Cloud holds, and the book stays
/// on this Mac.
extension Shop {

    nonisolated(unsafe) static var deletionFetch: S3.Fetch = { r in try await CloudReader.session.data(for: r) }

    // The owner, as the sign-in recorded it: `cloudIsOwner` (Shop+CloudPlans). Only the owner may
    // delete or cancel; the cloud still decides.

    /// Whether a deletion waits, as the cloud says now; nil when it couldn't be asked.
    func cloudDeletionStatus() async -> CloudShopDeletion.Status? {
        guard let (connection, token) = await vaultSession() else { return nil }
        return try? await CloudShopDeletion.status(connection, token: token, fetch: Self.deletionFetch)
    }

    /// Download what Khayt Cloud holds, and save it where the shop chooses. Nil when saved or the shop
    /// cancelled the save panel; otherwise what went wrong, in the shop's words. The file is plain JSON
    /// with buyers' emails: written once, where asked, never cached or logged.
    func exportCloudData() async -> String? {
        // The staff lock (Mac audit M2, Dec 9): the export holds every buyer's email; whoever is at this
        // Mac must be allowed to edit Khayt Cloud, as for every other cloud action here.
        guard permitted("cloud", "edit") else { return moveProblem ?? words.callIt("mac.lock_not_allowed") }
        guard let (connection, token) = await vaultSession() else { return words.callIt("mac.cloud_err_not_connected") }
        let export: CloudShopDeletion.Export
        do { export = try await CloudShopDeletion.export(connection, token: token, fetch: Self.deletionFetch) }
        catch { return deletionProblem(error) }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = export.filename
        panel.allowedContentTypes = [.json]
        panel.canCreateDirectories = true
        guard panel.runModal() == .OK, let url = panel.url else { return nil }
        do { try Self.writePrivately(export.data, to: url) }
        catch { return ErrorText.plain(error) }
        return nil
    }

    /// Owner-only (0600) FROM ITS FIRST BYTE (Mac audit M1, Dec 9): the export is unencrypted and holds
    /// buyers' email addresses. It was written 0644 and then chmodded, so for a moment every account on
    /// this Mac could open it. Now a fresh temporary file is created beside the destination with
    /// O_CREAT|O_EXCL at 0600 (never an existing file, never a link followed), written and synced, then
    /// renamed over the destination: the name the shop picked only ever points at a private, whole file.
    /// Anything that fails removes the temporary file; the destination is left as it was.
    nonisolated static func writePrivately(_ data: Data, to url: URL) throws {
        // lock: callers — exportCloudData
        let dir = url.deletingLastPathComponent()
        let temp = dir.appending(path: ".\(url.lastPathComponent).\(UUID().uuidString).part")
        let fd = Darwin.open(temp.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        var isOpen = true
        do {
            // The umask can only take bits away, never add them: still, say 0600 outright.
            guard fchmod(fd, 0o600) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
            try data.withUnsafeBytes { raw in
                var offset = 0
                while offset < raw.count {
                    let n = Darwin.write(fd, raw.baseAddress! + offset, raw.count - offset)
                    if n < 0 {
                        if errno == EINTR { continue }
                        throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
                    }
                    offset += n
                }
            }
            guard fsync(fd) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
            isOpen = false
            guard Darwin.close(fd) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
            guard Darwin.rename(temp.path, url.path) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        } catch {
            // Closed once only: a second close could close a descriptor opened elsewhere since.
            if isOpen { Darwin.close(fd) }
            Darwin.unlink(temp.path)
            throw error
        }
    }

    /// Ask for the shop to be deleted in 14 days. The answer, or the refusal in the shop's words.
    func requestCloudDeletion(password: String, shopName: String, confirmShopName: String) async
        -> Result<CloudShopDeletion.Requested, DeletionRefused> {
        guard cloudIsOwner else { return .failure(DeletionRefused(words.callIt("mac.cdel_err_owner_only"))) }
        // The staff lock as well as the cloud's owner check (Mac audit M2).
        guard permitted("cloud", "edit") else {
            return .failure(DeletionRefused(moveProblem ?? words.callIt("mac.lock_not_allowed")))
        }
        guard let (connection, token) = await vaultSession() else {
            return .failure(DeletionRefused(words.callIt("mac.cloud_err_not_connected")))
        }
        do {
            let r = try await CloudShopDeletion.request(connection, token: token, password: password, shopName: shopName,
                                                        confirmShopName: confirmShopName, fetch: Self.deletionFetch)
            if let d = r.deleteAfter {
                cloudDeletionMemo = CloudShopDeletionRule.fromStatus(cloudDeletionMemo,
                                                                     body: ["pending": .bool(true), "deleteAfter": .string(d)])
            }
            return .success(r)
        } catch {
            // A wrong password is a 401 with the reason "password": said here, never "sign in again".
            return .failure(DeletionRefused(deletionProblem(error)))
        }
    }

    /// Cancel a waiting deletion. Nil when cancelled; otherwise why not.
    func cancelCloudDeletion() async -> String? {
        guard cloudIsOwner else { return words.callIt("mac.cdel_err_owner_only") }
        // The staff lock as well as the cloud's owner check (Mac audit M2).
        guard permitted("cloud", "edit") else { return moveProblem ?? words.callIt("mac.lock_not_allowed") }
        guard let (connection, token) = await vaultSession() else { return words.callIt("mac.cloud_err_not_connected") }
        do {
            try await CloudShopDeletion.cancel(connection, token: token, fetch: Self.deletionFetch)
            cloudDeletionMemo = .blank
            return nil
        }
        catch { return deletionProblem(error) }
    }

    struct DeletionRefused: Error, Equatable {
        let message: String
        init(_ message: String) { self.message = message }
    }

    /// The cloud's refusal in the shop's language (the #272 words).
    func deletionProblem(_ error: Error) -> String {
        guard let r = error as? CloudPlans.Refusal else { return ErrorText.plain(error) }
        switch r.reason {
        case "shop-name", "confirm-name": return words.callIt("mac.cdel_err_names")
        case "password": return words.callIt("mac.cdel_err_password")
        case "owner-only": return words.callIt("mac.cdel_err_owner_only")
        case "account-required": return words.callIt("mac.cdel_err_account_required")
        case "already-pending": return words.callIt("mac.cdel_err_already_pending")
        case "payment-open": return words.callIt("mac.cdel_err_payment_open")
        case "shop-delete-rate": return words.callIt("mac.cdel_err_rate")
        case "deleting-now": return words.callIt("mac.cdel_err_deleting_now")
        case "not-pending": return words.callIt("mac.cdel_err_not_pending")
        default: return r.description
        }
    }

    /// The date for the shop, in its own language and the book's calendar.
    func deletionDay(_ date: Date) -> String {
        words.say(date, Date.FormatStyle(date: .abbreviated, time: .omitted))
    }

    // MARK: - The sync path (lib/cloud-shop-deletion.js, natively: CloudShopDeletionRule)

    /// Where this Mac remembers what it was told about a deletion: per cloud shop (its server and id),
    /// in this Mac's preferences. Never in the book (it describes this device's account, not the shop's
    /// records), and never by the book's path: a moved book kept its shop, and another book at that path
    /// is another shop.
    private var deletionMemoKey: String? {
        guard let c = try? CloudReader.connection(settingsDict), !c.shopId.isEmpty else { return nil }
        return Self.deletionMemoKey(url: c.url, shopId: c.shopId)
    }
    static func deletionMemoKey(url: String, shopId: String) -> String {
        let host = URLComponents(string: url)?.host?.lowercased() ?? url.lowercased()
        return "cloud.shopDeletion." + host + "|" + shopId
    }
    private var deletionAskedKey: String? { deletionMemoKey.map { $0 + ".asked" } }

    var cloudDeletionMemo: CloudShopDeletionRule.Memo {
        get {
            guard let key = deletionMemoKey, let data = UserDefaults.standard.data(forKey: key),
                  let json = try? JSONDecoder().decode(JSONValue.self, from: data) else { return .blank }
            return CloudShopDeletionRule.Memo(json: json)
        }
        set {
            // lock: system — this Mac's own memo of what the cloud said; the book is untouched
            guard let key = deletionMemoKey else { return }
            if newValue == .blank { UserDefaults.standard.removeObject(forKey: key) }
            else if let data = try? JSONEncoder().encode(newValue.json) { UserDefaults.standard.set(data, forKey: key) }
            cloudShopReadOnly = newValue.readOnly
        }
    }

    /// Before a push: are pushes paused (a 423 and its date, or its hold)? While paused the shop is
    /// told it is read-only and nothing is sent; the deletion is re-asked at most every 30 minutes, so
    /// a cancel elsewhere (the web, the emailed link) resumes syncing without waiting for the date.
    func cloudPushesPaused(now: Date = Date()) async -> Bool {
        var memo = cloudDeletionMemo
        cloudShopReadOnly = memo.readOnly
        guard CloudShopDeletionRule.pushesPaused(memo, now: now) else { return false }
        let asked = deletionAskedKey.map { UserDefaults.standard.double(forKey: $0) } ?? 0
        if now.timeIntervalSince1970 - asked >= CloudShopDeletionRule.recheck {
            if let key = deletionAskedKey { UserDefaults.standard.set(now.timeIntervalSince1970, forKey: key) }
            if let status = await cloudDeletionStatus() {
                memo = CloudShopDeletionRule.fromStatus(memo, body: Self.statusBody(status))
                cloudDeletionMemo = memo
            }
        }
        let paused = CloudShopDeletionRule.pushesPaused(memo, now: now)
        if paused { cloudProblem = words.callIt("mac.cdel_read_only") }
        return paused
    }

    /// A push refused with 423 shop-deleting: remember it, say read-only, and when it came at or
    /// after its own date ask the cloud for the date the shop is held to.
    func noteShopDeleting(deleteAfter: String?, now: Date = Date()) async {
        let out = CloudShopDeletionRule.classify(
            cloudDeletionMemo,
            .init(status: 423, body: ["reason": .string(CloudShopDeletionRule.reasonDeleting),
                                      "deleteAfter": deleteAfter.map(JSONValue.string) ?? .null]),
            now: now)
        cloudDeletionMemo = out.memo
        if out.memo.heldUntil != nil, let status = await cloudDeletionStatus() {
            cloudDeletionMemo = CloudShopDeletionRule.fromStatus(cloudDeletionMemo, body: Self.statusBody(status))
        }
        cloudNeedsSignIn = false
        cloudProblem = words.callIt("mac.cdel_read_only")
    }

    /// A call the cloud refused with 401: "sign in again", unless the remembered date has passed and
    /// the deletion check is refused too, which reads as "seems to have been deleted" (still offering
    /// Sign in again first). Nothing local is ever cleared.
    func noteCloudRefused(now: Date = Date()) async {
        let memo = cloudDeletionMemo
        let out = CloudShopDeletionRule.classify(memo, .init(status: 401), now: now)
        guard out.kind == .check else {
            cloudNeedsSignIn = true
            cloudProblem = words.callIt("mac.cloud_sign_in_again")
            return
        }
        let answer = await cloudDeletionCheckAnswer()
        let after = CloudShopDeletionRule.afterCheck(memo, answer, now: now)
        cloudDeletionMemo = after.memo
        cloudNeedsSignIn = true
        if after.kind == .deleted {
            cloudShopSeemsDeleted = true
            cloudProblem = words.callIt("mac.cdel_seems_deleted")
        } else {
            cloudProblem = words.callIt("mac.cloud_sign_in_again")
        }
    }

    /// The pane's GET (contract rule 2): its date is remembered; pending:false forgets everything.
    func noteDeletionStatus(_ status: CloudShopDeletion.Status) {
        cloudDeletionMemo = CloudShopDeletionRule.fromStatus(cloudDeletionMemo, body: Self.statusBody(status))
    }

    /// A READ the cloud accepted: the token works, so "seems deleted" was wrong. The remembered date
    /// stands: a shop waiting to be deleted still answers reads.
    func noteCloudReadAccepted() {
        cloudShopSeemsDeleted = false
    }

    /// Sign-out: what this Mac remembered about the shop's deletion goes with it.
    func forgetDeletionMemo() {
        if let key = deletionMemoKey {
            UserDefaults.standard.removeObject(forKey: key)
            UserDefaults.standard.removeObject(forKey: key + ".asked")
        }
        cloudShopReadOnly = false
        cloudShopSeemsDeleted = false
    }

    /// A WRITE the cloud accepted: nothing remembered about a deletion stands.
    func noteCloudAccepted() {
        guard cloudDeletionMemo != .blank || cloudShopSeemsDeleted || cloudShopReadOnly else { return }
        cloudDeletionMemo = CloudShopDeletionRule.accepted(cloudDeletionMemo)
        cloudShopSeemsDeleted = false
    }

    /// The check asked after a 401: the deletion status, as a raw answer (401 stays 401).
    private func cloudDeletionCheckAnswer() async -> CloudShopDeletionRule.Answer? {
        guard let (connection, token) = await vaultSession() else { return nil }
        return await CloudShopDeletion.checkAnswer(connection, token: token, fetch: Self.deletionFetch)
    }

    static func statusBody(_ s: CloudShopDeletion.Status) -> [String: JSONValue] {
        var b: [String: JSONValue] = ["pending": .bool(s.pending), "canCancel": .bool(s.canCancel)]
        if let d = s.deleteAfter { b["deleteAfter"] = .string(d) }
        return b
    }

    /// Disconnect from Khayt Cloud after the shop seems deleted: this Mac's cloud settings go, the book
    /// stays. No confirmation (the sign-out text, "the cloud copy stays", would not be true here).
    func disconnectDeletedCloud() async {
        await signOutOfCloud()
    }
}
