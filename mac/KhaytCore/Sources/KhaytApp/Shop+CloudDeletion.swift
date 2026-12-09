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
        guard let (connection, token) = await vaultSession() else { return words.callIt("mac.cloud_err_not_connected") }
        let export: CloudShopDeletion.Export
        do { export = try await CloudShopDeletion.export(connection, token: token, fetch: Self.deletionFetch) }
        catch { return deletionProblem(error) }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = export.filename
        panel.allowedContentTypes = [.json]
        panel.canCreateDirectories = true
        guard panel.runModal() == .OK, let url = panel.url else { return nil }
        do { try export.data.write(to: url, options: [.atomic]) }
        catch { return ErrorText.plain(error) }
        return nil
    }

    /// Ask for the shop to be deleted in 14 days. The answer, or the refusal in the shop's words.
    func requestCloudDeletion(password: String, shopName: String, confirmShopName: String) async
        -> Result<CloudShopDeletion.Requested, DeletionRefused> {
        guard cloudIsOwner else { return .failure(DeletionRefused(words.callIt("mac.cdel_err_owner_only"))) }
        guard let (connection, token) = await vaultSession() else {
            return .failure(DeletionRefused(words.callIt("mac.cloud_err_not_connected")))
        }
        do {
            let r = try await CloudShopDeletion.request(connection, token: token, password: password, shopName: shopName,
                                                        confirmShopName: confirmShopName, fetch: Self.deletionFetch)
            return .success(r)
        } catch {
            // A wrong password is a 401 with the reason "password": said here, never "sign in again".
            return .failure(DeletionRefused(deletionProblem(error)))
        }
    }

    /// Cancel a waiting deletion. Nil when cancelled; otherwise why not.
    func cancelCloudDeletion() async -> String? {
        guard cloudIsOwner else { return words.callIt("mac.cdel_err_owner_only") }
        guard let (connection, token) = await vaultSession() else { return words.callIt("mac.cloud_err_not_connected") }
        do { try await CloudShopDeletion.cancel(connection, token: token, fetch: Self.deletionFetch); return nil }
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
}
