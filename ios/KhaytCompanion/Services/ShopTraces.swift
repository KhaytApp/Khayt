import CoreSpotlight
import Foundation
import OSLog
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

    @discardableResult
    static func forget() -> Removal {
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
        var removal = removeTempCopies()
        // Cookies a shop's pages set (the Mac's web pages set one), and the
        // shared HTTP cache: what older builds kept of the shop's answers
        // (the Mac's, the cloud's), where nothing else here looks (#3029).
        // This build keeps none there (`ShopHTTP`, `urlCache = nil`).
        HTTPCookieStorage.shared.removeCookies(since: .distantPast)
        // And its file: removeCookies empties memory only. The store writes
        // its file about 2 s after a cookie is set, and did not rewrite it in
        // 45 s after the removal (probe, Dec 10), so a phone killed after Sign
        // out read the shop's cookie back at its next launch.
        let cookies = removeCookieFiles()
        removal.removed += cookies.removed
        removal.failed += cookies.failed
        URLCache.shared.removeAllCachedResponses()
        // And by date: the call above can miss a response stored moments ago.
        URLCache.shared.removeCachedResponses(since: .distantPast)
        // And the files an older build's cache left (Dec 14). This build never opens them
        // (`keepHTTPCacheInMemory`), so they are deleted with no SQLite handle on them.
        let cache = removeHTTPCacheFiles()
        removal.removed += cache.removed
        removal.failed += cache.failed
        lastForget = removal
        owesRetry = !removal.failed.isEmpty
        lastForgetAt = Date()
        return removal
    }

    /// At launch, first, before anything touches the shared HTTP cache: it keeps answers in memory
    /// only, and the store an older build kept on disk is deleted unopened (Dec 15). No session of
    /// this build reads the shared cache (each sets `urlCache = nil`), so nothing it might cache
    /// reaches the disk. The disk store had to go: an answer stored a moment before Sign out reached
    /// its `Cache.db-wal` after it (Dec 14), and deleting the store's files under the live cache
    /// broke its SQLite handle; its retries held CFNetwork for 10 s, which delayed Sign out's
    /// cancel of a request still out to the Mac (merge-group run 49391528549).
    nonisolated static func keepHTTPCacheInMemory() {
        let left = removeHTTPCacheFiles(during: "launch")
        if !left.failed.isEmpty { owesRetry = true }
        URLCache.shared = URLCache(memoryCapacity: 4 * 1024 * 1024, diskCapacity: 0, directory: memoryOnlyHTTPCacheDirectory)
    }

    /// Where the memory-only cache is pointed: a folder of its own, so it never opens the old store.
    nonisolated static var memoryOnlyHTTPCacheDirectory: URL? {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appending(path: "khayt-http-memory-only", directoryHint: .isDirectory)
    }

    /// The shared HTTP cache's folder: `Library/Caches/<bundle id>`, which holds its SQLite store
    /// (`Cache.db`, `-wal`, `-shm`) and `fsCachedData/`.
    nonisolated static var httpCacheDirectory: URL? {
        guard let id = Bundle.main.bundleIdentifier,
              let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else { return nil }
        return caches.appending(path: id, directoryHint: .isDirectory)
    }

    /// When the last `forget` ran: a test failure says whether a file it finds was written after.
    private(set) static var lastForgetAt: Date?

    /// AT LAUNCH, on a phone signed out of everything (no Mac, no Khayt Cloud): delete any cookie
    /// file left behind. Sign out deletes it before it returns (probe, Dec 10: gone 20/20, never
    /// back), so this is the guard for the case nobody has seen: an app killed at the wrong moment
    /// still never starts with a shop's cookie. Called first in the app's init, before anything
    /// touches the cookie store, which reads the file the first time it is asked.
    ///
    /// SAFE EVEN WHEN IT READS WRONG (#3240 review): before the phone's first unlock after a restart
    /// the Keychain cannot be read, so a paired phone reads "signed out" here too. Deleting its cookie
    /// file then costs nothing: nothing in the app reads the shared cookie store (every session it
    /// makes sets `httpCookieStorage = nil`; `testNoSessionOfTheAppKeepsCookies`).
    @discardableResult
    nonisolated static func forgetLeftCookies(
        signedOut: Bool,
        in dir: URL = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true).appending(path: "Library/Cookies")
    ) -> Removal {
        guard signedOut else { return Removal() }
        return removeCookieFiles(in: dir, during: "launch")
    }

    /// Signed out of everything: not paired with a Mac and no Khayt Cloud sign-in, read from storage.
    static var signedOutOfEverything: Bool {
        !ConnectionSettings.storedIsPaired && CloudSession.load() == nil
    }

    /// The last `forget`'s files: what went, and what could not. Read by the
    /// tests; nothing is shown for it. A delete that failed is logged, and
    /// tried again at the next launch (`retryOwedRemovals`), which is what
    /// actually clears it: the shop could do nothing about it on screen
    /// (Dev Hub, Dec 10).
    private(set) static var lastForget = Removal()

    /// Set when a `forget` could not delete everything; cleared once a retry
    /// gets it all. A plain flag, nothing of the shop's.
    nonisolated static let retryKey = "khayt.signout.retryRemovals"
    nonisolated static var owesRetry: Bool {
        get { UserDefaults.standard.bool(forKey: retryKey) }
        set { if newValue { UserDefaults.standard.set(true, forKey: retryKey) } else { UserDefaults.standard.removeObject(forKey: retryKey) } }
    }

    /// At launch, before anything writes a temporary file: the deletes a
    /// Sign out could not do, tried again (the cookie store's files and the
    /// shop's papers). Nil when none were owed.
    @discardableResult
    nonisolated static func retryOwedRemovals(
        cookies: URL = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true).appending(path: "Library/Cookies"),
        temp: URL = FileManager.default.temporaryDirectory
    ) -> Removal? {
        guard owesRetry else { return nil }
        var removal = removeTempCopies(in: temp)
        let more = removeCookieFiles(in: cookies)
        removal.removed += more.removed
        removal.failed += more.failed
        let cache = removeHTTPCacheFiles(during: "launch")
        removal.removed += cache.removed
        removal.failed += cache.failed
        if removal.failed.isEmpty { owesRetry = false }
        else { log.error("Sign out's deletes still failed at launch: \(removal.failed.count, privacy: .public)") }
        return removal
    }

    /// What a delete in `forget` could not do: a file it found and could not
    /// remove, or a folder it could not list. Never silent (Dec 10 review):
    /// logged, counted in `lastForget`, and tried again at the next launch.
    struct Removal: Equatable, Sendable {
        var removed = 0
        var failed: [String] = []
    }

    /// The cookie store's files under `Library/Cookies` (`<bundle id>.binarycookies`).
    /// Only after the store's memory is emptied: its next save writes an empty
    /// store. A missing folder is nothing to remove, not a failure.
    nonisolated static func removeCookieFiles(
        in dir: URL = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true).appending(path: "Library/Cookies"),
        during: String = "Sign out"
    ) -> Removal {
        remove(in: dir, label: "cookies", during: during) { $0.hasSuffix(".binarycookies") }
    }

    /// The shared HTTP cache's files: its SQLite store (`Cache.db`, `-wal`, `-shm`) and the bodies it
    /// keeps beside it (`fsCachedData`). Nothing else in that folder is touched.
    nonisolated static func removeHTTPCacheFiles(in dir: URL? = httpCacheDirectory,
                                                 during: String = "Sign out") -> Removal {
        guard let dir else { return Removal() }
        return remove(in: dir, label: "HTTP cache", during: during) { $0.hasPrefix("Cache.db") || $0 == "fsCachedData" }
    }

    /// Delete the shop's papers and quoted files from `dir`. Anything else in
    /// the temporary folder is not ours to touch.
    nonisolated static func removeTempCopies(in dir: URL = FileManager.default.temporaryDirectory) -> Removal {
        remove(in: dir, label: "temp") { name in tempPrefixes.contains(where: { name.hasPrefix($0) }) }
    }

    /// `during`: what the log says was deleting ("Sign out", or "launch" for the launch guard).
    nonisolated private static func remove(in dir: URL, label: String, during: String = "Sign out",
                                           where match: (String) -> Bool) -> Removal {
        var out = Removal()
        let fm = FileManager.default
        let path = dir.path(percentEncoded: false)
        guard fm.fileExists(atPath: path) else { return out }
        let names: [String]
        do { names = try fm.contentsOfDirectory(atPath: path) } catch {
            log.error("\(during, privacy: .public) could not list \(label, privacy: .public): \(error.localizedDescription, privacy: .public)")
            out.failed.append(label)
            return out
        }
        for name in names where match(name) {
            do { try fm.removeItem(at: dir.appending(path: name)); out.removed += 1 } catch {
                log.error("\(during, privacy: .public) could not delete a \(label, privacy: .public) file: \(error.localizedDescription, privacy: .public)")
                out.failed.append(label)
            }
        }
        return out
    }

    nonisolated private static let log = Logger(subsystem: "com.khaytapp.companion", category: "signout")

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
