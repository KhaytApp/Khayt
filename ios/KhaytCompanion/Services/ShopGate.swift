import Foundation
import KhaytCore

/// What stops a sync still in flight from writing the shop back after Sign out
/// (#3029 review, blocker 1).
///
/// A cloud round or a pull from the Mac reads the book, awaits the network,
/// and writes. Sign out could land during that await: the wipe ran, then the
/// round came back and wrote the WHOLE shop into a fresh book (a cloud pull
/// adopts everything when there is no book), and the session with it. The
/// phone was signed in again with the shop on it.
///
/// So the book's files are written only through `write`, under one lock that
/// `forget` also takes, and a sync tags its writes with the generation it
/// started under (`startedUnder`, a task-local, so it follows the work through
/// actors and `OffMain`). Sign out moves the generation on, inside the lock,
/// before it deletes anything. A write is then either BEFORE the wipe (and the
/// wipe deletes it) or AFTER it with an old generation (and is refused): there
/// is no third order.
///
/// A write with no tag (an edit made on a screen, a first pairing) is not a
/// sync coming back late, and passes; an edit to a book that is no longer there
/// is refused by `requiring:` instead.
/// The session the cloud sync and the live channel use: nothing kept on the
/// phone beside the book (no HTTP cache, no cookies), so Sign out has nothing
/// of theirs to find (#3029 review). `URLSession.shared` kept both.
///
/// It carries the cloud's `Authorization: Bearer` (the sign-in's token), so a
/// redirect is followed only to the same scheme, host and port, as
/// `CloudReader.session` does (`SameHostRedirects`): a 30x pointing elsewhere
/// comes back as the answer instead of taking the token with it (security
/// review, Dec 9, LOW 4).
enum ShopHTTP {
    static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        return URLSession(configuration: config, delegate: SameHostRedirects(), delegateQueue: nil)
    }()
}

extension Notification.Name {
    /// Posted as the phone signs out of a shop or of Khayt Cloud: the pollers
    /// and the live channel drop what they have under way.
    static let khaytSignedOut = Notification.Name("khayt.signedOut")
}

enum ShopGate {
    enum Refusal: Error, Equatable {
        /// The shop this work was started for has been signed out of.
        case signedOut
    }

    private static let lock = NSRecursiveLock()
    nonisolated(unsafe) private static var current = 0

    /// The generation a sync started under; nil for work that is not a sync.
    @TaskLocal static var startedUnder: Int?

    /// Now. A sync reads it as it starts.
    static var generation: Int {
        lock.lock(); defer { lock.unlock() }
        return current
    }

    /// Whether work started under `generation` may still write.
    static func isCurrent(_ generation: Int) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return generation == current
    }

    /// For a writer on the main actor (the widget, the feed, an alert): may
    /// the work running now still write? Work with no tag may; work tagged
    /// with a generation Sign out has moved past may not. Checked and written
    /// in one main-actor turn, it cannot interleave with Sign out.
    static var mayWrite: Bool {
        guard let started = startedUnder else { return true }
        return isCurrent(started)
    }

    /// Write one of the shop's files, unless the sync it belongs to started
    /// before a Sign out — or, with `requiring`, unless that file is gone.
    static func write<T>(requiring file: URL? = nil, _ body: () throws -> T) throws -> T {
        lock.lock(); defer { lock.unlock() }
        if let started = startedUnder, started != current { throw Refusal.signedOut }
        if let file, !FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) {
            throw Refusal.signedOut
        }
        return try body()
    }

    /// Khayt Cloud's own count, moved by signing out of the cloud alone. A
    /// phone paired with a Mac keeps its book then, and the Mac's work on it
    /// goes on: so it does not move `generation`, which would refuse a fold
    /// half-way (the book written, its baseline not) and leave the cloud's
    /// changes reading as this phone's own (#3029 review). A cloud round
    /// checks it only before it keeps its session.
    nonisolated(unsafe) private static var cloud = 0
    static var cloudGeneration: Int {
        lock.lock(); defer { lock.unlock() }
        return cloud
    }
    static func cloudIsCurrent(_ generation: Int) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return generation == cloud
    }
    static func signedOutOfCloud() {
        lock.lock(); defer { lock.unlock() }
        cloud += 1
    }

    /// Sign out: the generation moves on, then `wipe` runs, both inside the
    /// lock, so no write is half-way through either.
    static func forget(_ wipe: () -> Void) {
        lock.lock(); defer { lock.unlock() }
        current += 1
        wipe()
    }
}
