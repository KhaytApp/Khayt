import CoreSpotlight
import Foundation
import UserNotifications
#if canImport(WidgetKit)
import WidgetKit
#endif

/// What a shop leaves on the phone OUTSIDE the book and the cache — and
/// what unpairing has to take with it.
///
/// `ConnectionSettings.unpair` deletes the PIN, the book, the cache and the
/// library's pictures. A phone unpaired that way still showed the shop's jobs
/// in Spotlight, its alerts in the feed and Notification Centre, its queue on
/// the Home Screen widget, and kept the invoices it had shared and the model
/// files it had quoted in its temporary folder. Each is the shop's, and each
/// outlived the pairing. They are gathered here, because each lives with a
/// different framework, and a list kept in one place is the one that gets
/// extended when the next one appears.
@MainActor
enum ShopTraces {
    /// The temporary folders the app writes a shop's papers into:
    /// `InvoicePage.pdfFile`, `QuotedFile.copy`, and the decrypted Vault and
    /// MakerRun downloads (`vaultDownload`, `PhoneMakerRun.save`).
    nonisolated static let tempPrefixes = ["khayt-paper-", "quote-", "vault-", "makerrun-"]

    #if DEBUG
    /// Tests: Spotlight as a stand-in they can read back.
    nonisolated(unsafe) static var spotlightForTesting: (any JobIndex)?
    #endif

    static func forget() {
        // Spotlight: every job, from this shop or the sample one.
        #if DEBUG
        if let fake = spotlightForTesting { JobSearch.forget(fake) } else { JobSearch.forget() }
        #else
        JobSearch.forget()
        #endif
        // The feed of what happened.
        ShopFeed.shared.clear()
        // The Home Screen widget's copy of the queue and the prints.
        WidgetSnapshotStore.clear()
        // Alerts already shown, and the ones scheduled to be.
        let centre = UNUserNotificationCenter.current()
        centre.removeAllDeliveredNotifications()
        centre.removeAllPendingNotificationRequests()
        // Shared invoices and quoted model files.
        removeTempCopies()
        // Cookies a shop's pages set (the Mac's web pages set one), and the
        // shared HTTP cache: what older builds kept of the shop's answers
        // (the Mac's, the cloud's), where nothing else here looks (#3029).
        // This build keeps none there (`ShopHTTP`, `urlCache = nil`).
        HTTPCookieStorage.shared.removeCookies(since: .distantPast)
        URLCache.shared.removeAllCachedResponses()
        // And by date: the call above can miss a response stored moments ago.
        URLCache.shared.removeCachedResponses(since: .distantPast)
    }

    /// Delete the shop's papers and quoted files from `dir`. Returns how many
    /// folders went. Anything else in the temporary folder is not ours to touch.
    @discardableResult
    nonisolated static func removeTempCopies(in dir: URL = FileManager.default.temporaryDirectory) -> Int {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path(percentEncoded: false))) ?? []
        var removed = 0
        for name in names where tempPrefixes.contains(where: { name.hasPrefix($0) }) {
            if (try? FileManager.default.removeItem(at: dir.appending(path: name))) != nil { removed += 1 }
        }
        return removed
    }

    /// Delete the folder of its own that a download was saved into, once its
    /// page is gone: a decrypted Vault file must not wait for Sign out or for
    /// iOS to empty the temporary folder. Only one of our own folders, directly
    /// in `dir`, is ever removed.
    nonisolated static func removeDownloadFolder(holding file: URL?, in dir: URL = FileManager.default.temporaryDirectory) {
        guard let folder = file?.deletingLastPathComponent().standardizedFileURL,
              folder.deletingLastPathComponent().path(percentEncoded: false) == dir.standardizedFileURL.path(percentEncoded: false),
              ["vault-", "makerrun-"].contains(where: { folder.lastPathComponent.hasPrefix($0) }) else { return }
        try? FileManager.default.removeItem(at: folder)
    }
}
