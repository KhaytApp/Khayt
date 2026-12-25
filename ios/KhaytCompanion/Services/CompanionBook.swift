import Foundation
import KhaytCore

/**
 * The shop's book, on the phone.
 *
 * `CompanionCache` beside this remembers the ANSWERS the desktop gave — one
 * file per endpoint, read-only by design, with writes refused rather than
 * queued. That was the right shape while the desktop was the only thing that
 * could compute anything. It is the wrong shape for a phone that has to work
 * when the desktop is not there: a screen fed by `/api/queue`'s reply can show
 * the queue and nothing else, and it cannot answer a question nobody thought
 * to cache.
 *
 * This is the other thing: the book itself, in the same shape the desktop keeps
 * it on disk — `khayt-store.json`. With it here and `KhaytEngine` linked, the
 * phone can work a figure out instead of asking for it.
 *
 * ── IT IS A WORKING SET, NOT THE WHOLE BOOK ────────────────────────────────
 *
 * `printLog` is half of a real shop's store and `printFiles` another quarter,
 * and none of that history has ever been on a companion screen. What travels is
 * `BookScope.workingSet` — declared in KhaytCore so this phone and the Mac
 * cannot hold different opinions about it — and what does not travel stays on
 * the Mac, where it already lives and is already backed up.
 *
 * Which means this book is PARTIAL, and it has to be able to say so. A partial
 * book that reads as a complete one is worse than no book: a screen would count
 * two hundred orders and report a three-year-old shop as having done two
 * hundred. `scope` beside the book is what it answers with, and it is kept in
 * its own file rather than inside the store — the store must stay a valid Khayt
 * store, because the engine and the sync rules read it as one.
 *
 * ── IT WRITES THROUGH THE MAC'S WRITER, NOT ITS OWN ────────────────────────
 *
 * `StoreWriter` moved into KhaytCore for this. Every rule it carries is a
 * failure somebody already had: the read happens INSIDE the write, so a second
 * caller cannot put back the state it saw before the first change; the swap is
 * atomic with an fsync before it, so a crash cannot leave a half-written book;
 * the old copy rolls to `.prev` first, which is the one generation of rollback
 * a corrupt primary is recovered from; and the size ceiling is the one every
 * backup on the desktop is built to hold. A phone that wrote its book with
 * `data.write(to:)` would have none of that, and would have to learn each rule
 * again the same way.
 *
 * ── WHY OWNERSHIP IS SIMPLY TRUE HERE ──────────────────────────────────────
 *
 * `StoreWriter` asks `owns()` before the read and again before the swap. On a
 * Mac that question is real: Electron may be running on the same machine,
 * holding the same file, and taking it mid-edit. An iPhone's container is not
 * shared with a second Khayt — the widget reads a snapshot, never the book —
 * so the answer is always yes, and saying `{ true }` in one place is honest
 * where inventing a lock to satisfy the signature would not be.
 */
struct CompanionBook {

    /// ── A VIEWER'S SIGN-IN EDITS NOTHING ─────────────────────────────────
    ///
    /// Signed in to Khayt Cloud as a viewer, with no Mac paired, an edit had
    /// nowhere to go: the cloud takes no writes from a viewer and there is no
    /// Mac to deliver to. It was saved here all the same, shown as done, and
    /// lost at the next pull. So while this is set — by `KhaytAPIClient`, which
    /// knows the role and the pairing — every edit below is refused with it as
    /// the reason. Pulls and folds (`replace`, `swap`) are not edits and pass.
    nonisolated(unsafe) static var editsRefused: String?

    private func refuseIfReadOnly() throws {
        if let why = Self.editsRefused { throw KhaytAPIError.server(why) }
    }

    /// Every change to the book itself goes through here: past the sign-out
    /// gate (`ShopGate`), and only into a book that is still there.
    ///
    /// `journal`: the person's edit this write is, kept in `EditJournal` from
    /// the book exactly as written (after the stamping and the tombstones), so
    /// it can be listed while it waits to send, and undone (B2).
    private func storeUpdate(recordingDeletes: Bool = true, journal: BookEdit? = nil,
                             _ change: (inout [String: JSONValue]) throws -> Void) throws {
        var entry: EditJournal.Entry?
        let keep = journal.flatMap { EditJournal.journals($0) ? $0 : nil }
        try ShopGate.write(requiring: url) {
            guard let edit = keep else {
                try StoreWriter.update(storeURL: url, owns: { true }, whoHasIt: { nil },
                                       recordingDeletes: recordingDeletes, mutate: { try Self.apply(change, for: journal, to: &$0) })
                return
            }
            try StoreWriter.updateNoting(storeURL: url, owns: { true }, whoHasIt: { nil },
                                         recordingDeletes: recordingDeletes,
                                         written: { before, after in
                                             entry = EditJournal.entry(for: edit, before: before, after: after,
                                                                       seq: EditJournal.nextSeq(self))
                                         },
                                         mutate: { try Self.apply(change, for: journal, to: &$0) })
            // After the book, and still inside the gate (release review,
            // Dec 18): a send that measures the book now also sees the entry,
            // so it is marked attempted and never offered for Undo once sent.
            // A kill between still leaves an edit with no entry, which is
            // listed with the earlier changes and never undone.
            if let entry { EditJournal.append(entry, to: self) }
        }
    }

    /// The change, and for a person's edit the customer's page it owes (`PortalMark`), in one write.
    private static func apply(_ change: (inout [String: JSONValue]) throws -> Void, for edit: BookEdit?,
                              to root: inout [String: JSONValue]) throws {
        guard let edit, PortalMark.owes(edit) else { return try change(&root) }
        let before = root
        try change(&root)
        PortalMark.mark(from: before, to: &root)
    }

    /// The folder this book lives in.
    ///
    /// Injectable for one reason: a write path whose only trial run was on a
    /// shop's live book has not been tested, it has been risked — the same
    /// sentence `StoreWriter` carries. The tests hand it a temp directory; the
    /// app asks for `inSharedContainer()`.
    let directory: URL

    /// Shared with the widget, not private to the app.
    ///
    /// The queue widget currently draws from a snapshot written by the app,
    /// which means it can only show what the app last saw while it was
    /// running. Putting the book where the extension can also reach it is what
    /// eventually lets the widget answer from the book itself.
    static let appGroupID = WidgetSnapshotStore.appGroupID

    enum Failure: Error, CustomStringConvertible {
        case noContainer
        case notYetPulled
        /// The book kept changing under a fold, three times running.
        case busy
        /// The baseline is there but cannot be read — a phone still locked
        /// since it started, typically. The pull waits for the next try.
        case baselineUnreadable
        /// The base-rev notes are there but cannot be read (sync audit P2-3).
        case baseRevsUnreadable
        /// The journal of waiting edits could not be marked before a send
        /// (#3376): nothing is sent until it can be.
        case journalUnwritable

        var description: String {
            switch self {
            case .journalUnwritable:
                return "This phone could not note which changes are going out, so nothing is sent "
                     + "until it can. Your changes are still here."
            case .noContainer:
                return "This build cannot reach its shared container, so there is nowhere to keep "
                     + "the shop's book. Check the App Group on both targets."
            case .notYetPulled:
                return "This phone has not been given the shop's book yet. Pair with the Mac, "
                     + "which is what fills it the first time."
            case .busy:
                // Both ways: changes arriving, and this phone's own going out
                // (#3127). In the person's language (review of #3127).
                return L10n.tr("sync.busy")
            case .baseRevsUnreadable:
                return "This phone cannot read its notes of what each unsent change was made from, "
                     + "so nothing is sent or folded until it can. Your changes are still here."
            case .baselineUnreadable:
                return "This phone cannot read its record of what was last synced right now. "
                     + "Unlock it; the sync will try again."
            }
        }
    }

    /// The real one, in the App Group container, creating the folder the
    /// first time.
    ///
    /// ── THE PROTECTION CLASS IS A REAL CHOICE, NOT A DEFAULT ──────────────
    ///
    /// `CompanionCache` uses `.complete`: unreadable whenever the phone is
    /// locked. For a cache that is free, because nothing reads it but a screen
    /// somebody is looking at.
    ///
    /// The book cannot have that. The whole point of it is that the phone keeps
    /// working on its own, and the two things that make that true — syncing
    /// with the Mac in the background, and a widget that is still right on the
    /// Home Screen — both run while the phone is locked in somebody's apron.
    /// `.complete` would fail those reads, and a sync that fails whenever the
    /// screen is off is not a sync.
    ///
    /// `.completeUntilFirstUserAuthentication` is the honest middle: the book
    /// is unreadable after a cold boot until the owner has unlocked the phone
    /// once, which is the case that matters for a device that is lost or taken.
    /// It is set on the DIRECTORY, so every file the writer's atomic swap
    /// creates inside it is born with the same class — including the `.prev`
    /// rollback copy, which holds exactly the same shop data as the book.
    static func inSharedContainer() throws -> CompanionBook {
        guard let container = FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: appGroupID) else {
            throw Failure.noContainer
        }
        let dir = container.appending(path: "Book", directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(
            at: dir, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        let book = CompanionBook(directory: dir)
        // A baseline written by an older build is still `.complete`. Moved to
        // the book's class here, at the next launch with the phone unlocked,
        // rather than waiting for a sync to rewrite it.
        try? FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: book.baselineURL.path)
        return book
    }

    /// The book's path. Named as the desktop names it, so anybody who has seen
    /// one shop's data knows what this file is.
    var url: URL { directory.appending(path: "khayt-store.json") }

    var exists: Bool { FileManager.default.fileExists(atPath: url.path) }

    /// The book exactly as the Mac last handed it over.
    ///
    /// ── WHY A SECOND COPY ────────────────────────────────────────────────
    ///
    /// To send the Mac what this phone changed, something has to know what
    /// "changed" means. `KhaytCloudOutbox.changesToSend` answers it by
    /// comparing two stores — and that is the shop's own rule, the one the
    /// desktop and the cloud already use, so the phone does not get a private
    /// theory about what a change is.
    ///
    /// The baseline is the second store in that comparison: written at the
    /// moment of a pull, when it is by definition identical to the book, and
    /// then left alone while the book moves. Everything that differs afterwards
    /// is this phone's doing.
    ///
    /// It costs a duplicate of the working set on disk, which is bounded — the
    /// set is capped at 200 finished orders plus the live ones. The alternative
    /// was a change log maintained by hand on the phone, which is a second
    /// implementation of the thing `sync.js` already does and gets wrong in its
    /// own way.
    var baselineURL: URL { directory.appending(path: "khayt-store.baseline.json") }

    /// What the Mac last gave this phone, or nil if it has never given it one
    /// — or if it cannot be read just now. A caller about to REPLACE something
    /// on the strength of that nil asks `readBaseline()` instead.
    func baseline() -> [String: JSONValue]? {
        if case .held(let store) = readBaseline() { return store }
        return nil
    }

    /// The baseline, with "not there" kept apart from "there, but unreadable".
    ///
    /// ── WHY THE TWO ARE NOT THE SAME NIL ─────────────────────────────────
    ///
    /// The baseline was written `.complete`, unreadable whenever the phone is
    /// locked, beside a book that stays readable. A background pull on a
    /// locked phone saw a book and no baseline, took it for a first pull and
    /// replaced the book — every edit not yet sent went with it. The class is
    /// the book's now (see `baselineProtection`), and a file that exists but
    /// will not open is `.unreadable`, which no caller treats as permission
    /// to replace anything. One that decodes to garbage is `.absent`: it will
    /// not get better by waiting.
    enum BaselineRead {
        case absent
        case unreadable
        case held([String: JSONValue])
    }

    func readBaseline() -> BaselineRead {
        guard FileManager.default.fileExists(atPath: baselineURL.path) else { return .absent }
        guard let data = try? Data(contentsOf: baselineURL) else { return .unreadable }
        guard let store = try? JSONDecoder().decode([String: JSONValue].self, from: data) else { return .absent }
        return .held(store)
    }

    /// The baseline holds what the book holds, and is read by the same
    /// background syncs, so it gets the book's protection class — see
    /// `inSharedContainer`. Spelled out on every write, not left to the
    /// folder, because a baseline that is unreadable when the book is not is
    /// exactly the bug `readBaseline` describes.
    static let baselineProtection: Data.WritingOptions = .completeFileProtectionUntilFirstUserAuthentication

    // MARK: - The rev each unsent edit started from

    /// For each record with an unsent edit, the `rev` of the copy this phone
    /// held BEFORE that edit: what `POST /api/store/deltas` sends as `baseRev`,
    /// so a Mac whose copy moved on meanwhile (a payment taken at the desk)
    /// keeps its own and tells the shop, instead of being replaced by an edit
    /// made from a stale copy.
    ///
    /// ── WHY NOT THE BASELINE'S REV AT SEND TIME ──────────────────────────
    ///
    /// A pull with edits still pending (`BookReader.adopt`) folds them onto
    /// the newer copy and moves the baseline up to it. Read at send time, the
    /// baseline then names the Mac's NEW rev, and the stale edit would look
    /// as if it had been made from it. So the rev is noted the first time an
    /// edit is measured, against the baseline of that moment, and kept until
    /// upstream takes the change (`markSynced`).
    ///
    /// Keyed "collection/id". Beside the book, never in it (see `scopeURL`).
    var baseRevsURL: URL { directory.appending(path: "book-base-revs.json") }

    /// Fail-closed (sync audit P2-3): no file is "nothing noted", but a file
    /// that is there and cannot be read is NOT. Read as empty, every edit's
    /// base would be taken from the baseline's newer rev, and a stale edit
    /// would pass the Mac's check and replace what the Mac changed. So it
    /// throws, and the send, pull or fold that asked stops instead, until
    /// `BookReader.healSyncNotes` puts a corrupt file right (a locked phone's
    /// file is left alone: it reads again once unlocked).
    func baseRevs() throws -> [String: Double] {
        switch baseRevsState {
        case .absent: return [:]
        case .held(let held): return held
        case .locked, .corrupt: throw Failure.baseRevsUnreadable
        }
    }

    enum BaseRevsState: Equatable {
        case absent, held([String: Double])
        /// There, but not readable now: a phone still locked since it started.
        case locked
        /// Read, but not notes: corrupt, and never readable again as it is.
        case corrupt
    }

    var baseRevsState: BaseRevsState {
        guard FileManager.default.fileExists(atPath: baseRevsURL.path) else { return .absent }
        guard let data = try? Data(contentsOf: baseRevsURL) else { return .locked }
        guard let held = try? JSONDecoder().decode([String: Double].self, from: data) else { return .corrupt }
        return .held(held)
    }

    /// Written or it throws: a note silently not written is a base lost.
    func writeBaseRevs(_ revs: [String: Double]) throws {
        if FileManager.default.fileExists(atPath: baseRevsURL.path), (try? baseRevs()) == revs { return }
        if revs.isEmpty {
            try ShopGate.write(requiring: url) {
                if FileManager.default.fileExists(atPath: baseRevsURL.path) { try FileManager.default.removeItem(at: baseRevsURL) }
            }
            return
        }
        let data = try JSONEncoder().encode(revs)
        try ShopGate.write(requiring: url) { try data.write(to: baseRevsURL, options: [.atomic, Self.baselineProtection]) }
    }

    /// Where the description of what this phone holds lives.
    ///
    /// Beside the book, not inside it. Anything added to the store itself is a
    /// key the engine, `store-validate` and the sync stamping would all have to
    /// know to ignore, and the first one that did not would either refuse the
    /// book or push a phantom record to the cloud.
    var scopeURL: URL { directory.appending(path: "book-scope.json") }

    /// What each machine has printed a month lately, as the Mac worked it out
    /// from its WHOLE history (`lib/depreciation.js recentMonthlyHours`, 90
    /// days): the phone's cut book cannot. Sent with a pull by a Mac new
    /// enough to (`/api/store`'s `recentMonthlyHours`); its absence is "this
    /// Mac does not say", and Profit then stays on the Mac.
    var macHoursURL: URL { directory.appending(path: "mac-machine-hours.json") }

    func macHours() -> [String: Double]? {
        guard let data = try? Data(contentsOf: macHoursURL) else { return nil }
        return try? JSONDecoder().decode([String: Double].self, from: data)
    }

    /// Kept from each pull from the Mac; nil (an older Mac) forgets it.
    func writeMacHours(_ hours: [String: Double]?) {
        guard let hours, let data = try? JSONEncoder().encode(hours) else {
            try? FileManager.default.removeItem(at: macHoursURL); return
        }
        _ = try? ShopGate.write(requiring: url) {
            try data.write(to: macHoursURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }

    /// What this phone was told it has — and, more usefully, has not.
    ///
    /// `nil` when no pull has recorded one. Callers must treat that as "I do not
    /// know what I am missing", never as "I have everything".
    func scope() -> BookScope.Taken? {
        guard let data = try? Data(contentsOf: scopeURL) else { return nil }
        return try? JSONDecoder().decode(BookScope.Taken.self, from: data)
    }

    /// May a screen total, count or report on this collection?
    ///
    /// The one question the rest of the app should ask before putting a number
    /// on screen. False when the phone holds a window of the records, or when it
    /// has no idea — both of which make a total a lie.
    func holdsAll(_ collection: String) -> Bool {
        scope()?.isWhole(collection) ?? false
    }

    /// The shop's library, cut down (`LibraryCopy.slim`), from what Khayt
    /// Cloud already sends. Beside the book rather than in it, for the reason
    /// `scopeURL` gives: the library is not part of the working set, and a
    /// collection in the store is one the sync would try to send back.
    ///
    /// The name carries the shape. `library.json` was cut before the copy kept
    /// a model's licence, and a change only brings the records it touches, so
    /// a phone holding it would never learn which models are not for sale.
    /// `library-2.json` was cut before it kept a print's files, so it can't
    /// tell a print of several from one, nor when a model was added.
    /// Without this file the next pull takes the whole book once
    /// (`CloudSync`), which writes it with every kept field.
    var libraryURL: URL { directory.appending(path: "library-3.json") }

    /// The copy before this one, read until the new one is written so the
    /// library away from the shop is never empty after an update.
    private var lastLibraryURL: URL { directory.appending(path: "library-2.json") }
    private var oldLibraryURL: URL { directory.appending(path: "library.json") }

    /// The copy there is to read: this version's, or until it is written the last one's.
    var readableLibraryURL: URL { hasLibrary ? libraryURL : lastLibraryURL }

    /// This version's copy, which cloud changes fold into. Without it the
    /// next pull is whole. For "is there one to show", `showsLibrary`.
    var hasLibrary: Bool { FileManager.default.fileExists(atPath: libraryURL.path) }
    var showsLibrary: Bool { FileManager.default.fileExists(atPath: readableLibraryURL.path) }

    /// Every version of the copy, for a sign-out and a change of shop.
    func removeLibrary() {
        for copy in [libraryURL, lastLibraryURL, oldLibraryURL] { try? FileManager.default.removeItem(at: copy) }
        noteLibrary(failedAt: nil)
    }

    /// A phone too full to write the library copy takes the whole book again
    /// only after this long, not on every round. Its other changes go on.
    static let libraryRetryAfter: TimeInterval = 60 * 60
    private static let libraryFailedKey = "khayt.library.writeFailedAt"

    /// When the copy could not be written, by book; nil once it was.
    func noteLibrary(failedAt at: Date?) {
        var all = UserDefaults.standard.dictionary(forKey: Self.libraryFailedKey) ?? [:]
        guard at != nil || all[directory.path] != nil else { return }
        all[directory.path] = at
        UserDefaults.standard.set(all, forKey: Self.libraryFailedKey)
    }

    func libraryWaits(at now: Date) -> Bool {
        guard let failed = UserDefaults.standard.dictionary(forKey: Self.libraryFailedKey)?[directory.path] as? Date else { return false }
        // Not for a clock that was put back.
        return now >= failed && now.timeIntervalSince(failed) < Self.libraryRetryAfter
    }

    static func isDiskFull(_ error: Error) -> Bool {
        let e = error as NSError
        if e.domain == NSCocoaErrorDomain, e.code == NSFileWriteOutOfSpaceError { return true }
        if e.domain == NSPOSIXErrorDomain, e.code == Int(ENOSPC) { return true }
        return (e.userInfo[NSUnderlyingErrorKey] as? Error).map(isDiskFull) ?? false
    }

    /// The whole copy, decoded: seconds of work for a large shop. A screen
    /// asks `LibraryShelf`, which reads it once and off the main thread.
    func library() -> [JSONValue]? {
        LibraryWork.note(.read)
        guard let data = try? Data(contentsOf: readableLibraryURL) else { return nil }
        return try? JSONDecoder().decode([JSONValue].self, from: data)
    }

    #if DEBUG
    nonisolated(unsafe) static var libraryWriteFailureForTesting: Error?
    #endif

    func replaceLibrary(_ rows: [JSONValue]) throws {
        let data = try JSONEncoder().encode(rows)
        #if DEBUG
        if let failure = Self.libraryWriteFailureForTesting { throw failure }
        #endif
        try ShopGate.write(requiring: url) { try data.write(to: libraryURL, options: .atomic) }
        // Only now that the new one is whole on disk.
        try? FileManager.default.removeItem(at: lastLibraryURL)
        try? FileManager.default.removeItem(at: oldLibraryURL)
    }

    /// The whole book, as the engine wants it.
    func read() throws -> [String: JSONValue] {
        guard let data = try? Data(contentsOf: url) else { throw Failure.notYetPulled }
        return try JSONDecoder().decode([String: JSONValue].self, from: data)
    }

    /// Replace the book wholesale — what a first pull from the Mac does.
    ///
    /// Deliberately routed through `StoreWriter.atomicWrite` rather than
    /// `Data.write`, so the very first book a phone receives lands the same way
    /// every later edit does: fsync, `.prev`, swap.
    func replace(with store: [String: JSONValue], scope: BookScope.Taken?) throws {
        let next = try JSONEncoder().encode(store)
        guard next.count <= StoreWriter.maxStoreBytes else {
            throw StoreWriter.Refusal.tooLarge(next.count)
        }
        // The one write that may create a book: a sync that started before a
        // Sign out must not bring the shop back (`ShopGate`).
        try ShopGate.write { try StoreWriter.atomicWrite(next, to: url) }
        // AFTER the book, and only if it landed. A scope written beside a book
        // that failed to write would describe records that are not there.
        if let scope, let described = try? JSONEncoder().encode(scope) {
            _ = try? ShopGate.write(requiring: url) { try described.write(to: scopeURL, options: [.atomic]) }
        }
        // The baseline is the same bytes, written at the one moment the two are
        // known to agree. NOT `try?` — a pull whose baseline did not land would
        // leave the phone unable to tell its own edits from the Mac's, and the
        // next outbox would either send nothing or send everything. Failing the
        // pull is the safe direction: a phone with no book asks for one again.
        try ShopGate.write(requiring: url) { try next.write(to: baselineURL, options: [.atomic, Self.baselineProtection]) }
        // A book taken whole has no edits of this phone's in it.
        try writeBaseRevs([:])
        // Nor any waiting edit to undo (B2): an entry kept from the book before
        // would be listed against this one's records, and undone into it.
        try? FileManager.default.removeItem(at: EditJournal.url(self))
        writeAlertIndex(store)
    }

    /// The few KB the notification extension reads instead of the book (job
    /// id → stage), rewritten whenever the book changes. See `AlertIndex`.
    func writeAlertIndex(_ store: [String: JSONValue]) {
        // The shop's internet switch follows the book (P8): told here, where
        // every change to the book already passes with the whole book in hand.
        PhoneOutbound.changed(store)
        var rows: [[String: Any]] = []
        if case .array(let log)? = store["printLog"] {
            for case .object(let o) in log {
                guard case .string(let id)? = o["id"], case .string(let status)? = o["status"] else { continue }
                var row: [String: Any] = ["id": id, "status": status]
                if let v = o["voidedAt"], v != .null { row["voidedAt"] = true }
                rows.append(row)
            }
        }
        _ = try? ShopGate.write(requiring: url) { AlertIndex.write(AlertIndex.build(from: rows), to: directory) }
        // The badge follows the book: worked out again on the main actor.
        NotificationCenter.default.post(name: .khaytBookChanged, object: directory)
    }

    /// Change the book in place, atomically: one person's edit (or a shop rule
    /// applying itself), said by `edit` — see `BookEdit`. The sync paths do not
    /// come through here; they `swap`.
    ///
    /// `owns` is `true` and `whoHasIt` is never consulted — see the note at the
    /// top about why that is honest on a phone rather than a stub.
    func edit(_ edit: BookEdit, _ mutate: (inout [String: JSONValue]) throws -> Void) throws {
        try refuseIfReadOnly()
        var after: [String: JSONValue]?
        try storeUpdate(journal: edit) { root in try mutate(&root); after = root }
        if let after { writeAlertIndex(after) }
    }

    /// Put a FOLDED book in place — but only if the book is still the one the
    /// fold started from. Returns false, and changes nothing, if it is not.
    ///
    /// ── WHY A FOLD NEEDS THIS AND AN EDIT DOES NOT ─────────────────────────
    ///
    /// A fold reads the book, hands it to the engine — which is async — and
    /// writes what comes back. A record added on this phone during that await
    /// is not in what comes back, so writing it would delete the record. And
    /// since `StoreWriter.update` began recording a tombstone for everything a
    /// write removes (#1609), that silent local loss became a delete that
    /// SYNCS, and takes the record off every device. Found by the Mac lane's
    /// review of that change.
    ///
    /// So the swap happens only while the book still equals `expected`; a
    /// caller that is told otherwise folds again from the book as it now is.
    /// And it passes `recordingDeletes: false`, as the Mac's own folds do: what
    /// a merge removes, it removes because of a tombstone it already carries.
    func swap(from expected: [String: JSONValue], to next: [String: JSONValue]) throws -> Bool {
        #if DEBUG
        // Tests: this swap loses, as to a write that keeps landing first.
        if Self.swapLosesForTesting?(next) == true { return false }
        #endif
        var current = true
        try storeUpdate(recordingDeletes: false) { root in
            guard root == expected else { current = false; return }
            root = next
        }
        if current { writeAlertIndex(next) }
        return current
    }

    /// The same swap, for a PERSON'S edit that has to be one: computed off the
    /// book (a void put back over the copy it wrote, a carried credit note
    /// numbered), then written only over the copy it read. Said by `edit`, as
    /// every edit is — see `BookEdit`. The sync paths use the swap above.
    func swap(from expected: [String: JSONValue], to next: [String: JSONValue], as edit: BookEdit) throws -> Bool {
        #if DEBUG
        if Self.swapLosesForTesting?(next) == true { return false }
        #endif
        var current = true
        try storeUpdate(recordingDeletes: false, journal: edit) { root in
            guard root == expected else { current = false; return }
            root = next
        }
        if current { writeAlertIndex(next) }
        return current
    }

    // ── Edits waiting to send, one by one (B2) ───────────────────────────

    /// The waiting edits as the Sync sheet lists them. Entries no longer
    /// waiting (sent, or put back by a pull) are dropped from the journal here.
    func waitingEdits(keeps: (JSONValue) -> String? = { _ in nil }) -> EditJournal.Listing {
        guard let local = try? read() else { return EditJournal.Listing() }
        let listing = EditJournal.listing(EditJournal.read(self), local: local, baseline: heldBaseline(),
                                          held: heldForOwner(), keeps: keeps)
        EditJournal.remove(listing.gone, from: self)
        return listing
    }

    /// The baseline, or nil when there is none or it cannot be read: then
    /// nothing is undone (fail closed, #3376 2b).
    private func heldBaseline() -> [String: JSONValue]? {
        if case .held(let store) = readBaseline() { return store }
        return nil
    }

    /// Keys handed to the owner (item 12): the Mac has them. Unreadable: the
    /// whole journal counts as held (no Undo).
    private func heldForOwner() -> Set<String> {
        guard let held = try? ImportHold.read(self) else {
            return EditJournal.read(self).reduce(into: Set<String>()) { $0.formUnion($1.keys) }
        }
        return ImportHold.heldKeys(held)
    }

    /// Drop the entries no longer waiting: after a send landed, after a pull.
    func pruneJournal() {
        guard FileManager.default.fileExists(atPath: EditJournal.url(self).path), let local = try? read() else { return }
        EditJournal.remove(EditJournal.listing(EditJournal.read(self), local: local, baseline: heldBaseline(),
                                               keeps: { _ in nil }).gone, from: self)
    }

    enum UndoRefused: Error, Equatable { case changed, sent, money, keeps }

    /// Put one waiting edit back: every record it touched exactly as it was,
    /// in one write. Checked again INSIDE the write: every record still as the
    /// edit wrote it, none of it sent. Not an edit itself — nothing is stamped
    /// and nothing tombstoned (a record it made leaves without a trace, as the
    /// Mac never had it), so the records end as the baseline has them and no
    /// longer wait. The caller holds the book's traffic (`KhaytAPIClient
    /// .undoWaitingEdit`): no send measures the book while this writes.
    ///
    /// Everything is judged here again, not taken from the screen (#3376 4):
    /// money, a send that carried it, keys held for the owner, the baseline
    /// still what the edit started from, and, for a job it created, the
    /// delete rule's verdict on that job as it is (`keeps`, asked before; nil:
    /// it may go; any words, an engine that could not answer included: kept).
    func undo(_ entry: EditJournal.Entry, keeps: (JSONValue) -> String?) throws {
        try refuseIfReadOnly()
        var after: [String: JSONValue]?
        try storeUpdate(recordingDeletes: false) { root in
            let journal = EditJournal.read(self)
            // The journal's own copy: a send may have marked it since the screen read it.
            // Gone from it: delivered (pruned after a send) or undone already.
            guard let current = journal.first(where: { $0.id == entry.id }) else { throw UndoRefused.sent }
            guard !current.isMoney else { throw UndoRefused.money }
            guard current.attempted != true else { throw UndoRefused.sent }
            guard EditJournal.untouched(current, in: root) else { throw UndoRefused.changed }
            guard current.keys.isDisjoint(with: heldForOwner()),
                  EditJournal.startedFrom(current, among: journal, baseline: heldBaseline()) else { throw UndoRefused.sent }
            let here = EditJournal.records(root)
            for key in current.created {
                guard let job = here[key]?.value else { throw UndoRefused.changed }
                if keeps(job) != nil { throw UndoRefused.keeps }
            }
            root = EditJournal.restoring(current, in: root)
            after = root
        }
        EditJournal.remove([entry.id], from: self)
        if let after { writeAlertIndex(after) }
    }

    #if DEBUG
    nonisolated(unsafe) static var swapLosesForTesting: (([String: JSONValue]) -> Bool)?
    #endif

    /// Record which part of the shop this book holds — after a swap that
    /// changed which part that is.
    func writeScope(_ scope: BookScope.Taken?) {
        if let scope, let described = try? JSONEncoder().encode(scope) {
            _ = try? ShopGate.write(requiring: url) { try described.write(to: scopeURL, options: [.atomic]) }
        }
    }

    /// Change one record of one collection, stamping `rev` and `updatedAt`.
    ///
    /// The stamping is what makes an edit made on this phone syncable at all:
    /// `lib/sync.js` decides what to send by comparing revisions, so an edit
    /// that did not bump one is an edit the Mac will never hear about.
    ///
    /// ── A CHANGE THAT CHANGED NOTHING IS NOT AN EDIT ──────────────────────
    ///
    /// Stamped regardless, a save that set a field to what it already was
    /// still bumped `rev` — and a phone whose copy was a sync behind then
    /// outranked a real edit made on the Mac, and put the old record back
    /// everywhere. So an unchanged record is neither stamped nor written. Done
    /// here rather than in `StoreWriter.updateRecord`, which the Mac shares.
    ///
    /// ── A RECORD THAT IS GONE IS SAID ─────────────────────────────────────
    ///
    /// Deleted on another device while a form was open, it used to be treated
    /// as a change that changed nothing: the form said "saved" and what was
    /// typed was lost. It throws `RecordGone`, nothing written.
    func updateRecord(_ edit: BookEdit, collection: String, id: String,
                      change: (inout [String: JSONValue]) -> Void) throws {
        try refuseIfReadOnly()
        struct Unchanged: Error {}
        do {
            try storeUpdate(journal: edit) { root in
                guard case .array(var rows)? = root[collection],
                      let index = rows.firstIndex(where: {
                          if case .object(let o) = $0, case .string(let rowId)? = o["id"] { return rowId == id }
                          return false
                      }),
                      case .object(var record) = rows[index] else { throw RecordGone(collection: collection) }
                let before = record
                change(&record)
                guard record != before else { throw Unchanged() }
                StoreWriter.stamp(&record)
                rows[index] = .object(record)
                root[collection] = .array(rows)
            }
        } catch is Unchanged {
            // Nothing to write — and no `.prev` rolled over for it.
        }
    }

    /// The record an edit was for is not in this book any more.
    ///
    /// Not a `BookWriter.Refusal`: that would send the edit on to the desktop,
    /// which away from the shop answers "no connection", not what happened.
    struct RecordGone: Error, LocalizedError, Equatable {
        let collection: String
        var errorDescription: String? {
            switch collection {
            case "printLog": return L10n.tr("alert.print.no_order")
            case "inventory": return L10n.tr("error.no_such_spool")
            case "waitingList": return L10n.tr("intake.remind.gone")
            default: return L10n.tr("connectors.error.no_record")
            }
        }
    }

    /// Put a new record in the book, stamped.
    ///
    /// The stamp is not what makes it travel — `changesToSend` sends any
    /// record the baseline has never seen, whatever its revision — but every
    /// record the desk writes carries one, and one written here without it is
    /// a record whose first edit anywhere is indistinguishable from its birth.
    ///
    /// An id already in the collection is refused rather than duplicated: two
    /// records with one id is a book the sync rules cannot reason about.
    func appendRecord(_ edit: BookEdit, collection: String, record: [String: JSONValue]) throws {
        try appendRecords(edit, collection: collection, records: [record])
    }

    /// Several at once, in ONE write: either every record lands or none does.
    /// Ten boxes booked in are not left as six when the fourth write fails.
    func appendRecords(_ edit: BookEdit, collection: String, records: [[String: JSONValue]]) throws {
        try refuseIfReadOnly()
        var ids = Set<String>()
        for record in records {
            guard case .string(let id)? = record["id"], !id.isEmpty else {
                throw BookWriter.Refusal.recordHasNoId
            }
            guard ids.insert(id).inserted else { throw BookWriter.Refusal.idTaken }
        }
        try storeUpdate(journal: edit) { root in
            var rows: [JSONValue] = []
            if case .array(let had)? = root[collection] { rows = had }
            let taken = rows.contains {
                if case .object(let o) = $0, case .string(let rowId)? = o["id"] { return ids.contains(rowId) }
                return false
            }
            guard !taken else { throw BookWriter.Refusal.idTaken }
            for record in records {
                var stamped = record
                StoreWriter.stamp(&stamped)
                rows.append(.object(stamped))
            }
            root[collection] = .array(rows)
        }
    }

    /// Put one new record in, built against the collection AS IT IS inside the
    /// write — for a field that counts its neighbours, like an order's
    /// `queuePos`, which a count taken before the write could get wrong.
    /// `check`, when given, reads the whole book INSIDE the write, before the
    /// record is made: a rule that depends on the settings (an expense in a
    /// filed VAT period) sees the same book the insert lands in, so a settings
    /// sync cannot slip in between the check and the write.
    func insertRecord(_ edit: BookEdit, collection: String, atFront: Bool,
                      check: (([String: JSONValue]) throws -> Void)? = nil,
                      make: ([JSONValue]) throws -> [String: JSONValue]) throws {
        try refuseIfReadOnly()
        try storeUpdate(journal: edit) { root in
            try check?(root)
            var rows: [JSONValue] = []
            if case .array(let had)? = root[collection] { rows = had }
            var record = try make(rows)
            guard case .string(let id)? = record["id"], !id.isEmpty else {
                throw BookWriter.Refusal.recordHasNoId
            }
            let taken = rows.contains {
                if case .object(let o) = $0, case .string(let rowId)? = o["id"] { return rowId == id }
                return false
            }
            guard !taken else { throw BookWriter.Refusal.idTaken }
            StoreWriter.stamp(&record)
            if atFront { rows.insert(.object(record), at: 0) } else { rows.append(.object(record)) }
            root[collection] = .array(rows)
        }
    }

    /// Set what this phone last agreed with upstream about, without touching the
    /// book — a cloud pull folds the cloud's changes into both, and a first
    /// cloud pull keeps local edits pending by making the baseline the cloud's
    /// copy alone. See `CloudSync`.
    func replaceBaseline(with store: [String: JSONValue]) throws {
        let data = try JSONEncoder().encode(store)
        try ShopGate.write(requiring: url) { try data.write(to: baselineURL, options: [.atomic, Self.baselineProtection]) }
    }

    /// Put the Mac's `settings` into the book AND the baseline, leaving every
    /// record and every other key as it is. Returns false, changing nothing,
    /// for an empty `settings` (never replace something with nothing) or a
    /// phone with no book yet.
    ///
    /// ── WHY BOTH, AND WHY WHOLE ──────────────────────────────────────────
    ///
    /// `settings` is one object the phone only reads: no outbox carries it
    /// (`changesToSend` covers revisioned records; its `settingsDiffer` is
    /// never sent), and nothing on the phone writes a key under it — a pull
    /// (`BookReader.adopt`) takes the upstream copy whole. So it is replaced
    /// whole here too, and written into the baseline as well, so the book
    /// and the baseline agree about it and nothing reads as pending.
    ///
    /// The book is swapped (`swap`), retried, like a cloud pull's fold: an
    /// edit made on another screen between the read and the write is kept,
    /// and stays pending against the baseline.
    @discardableResult
    func adoptSettings(_ settings: [String: JSONValue]) throws -> Bool {
        guard !settings.isEmpty, exists else { return false }
        // Checked before the book is touched: settings changed in the book but
        // not the baseline would be a difference nobody made.
        let baseline: [String: JSONValue]?
        switch readBaseline() {
        case .held(let held): baseline = held
        case .unreadable: throw Failure.baselineUnreadable
        case .absent: baseline = nil
        }
        var swapped = false
        for _ in 1...3 {
            let local = try read()
            if local["settings"] == .object(settings) { swapped = true; break }
            var next = local
            next["settings"] = .object(settings)
            if try swap(from: local, to: next) { swapped = true; break }
        }
        guard swapped else { throw Failure.busy }
        if var baseline {
            baseline["settings"] = .object(settings)
            try replaceBaseline(with: baseline)
        }
        return true
    }

    /// Upstream has taken everything in `sent` — the book as it was when the
    /// outbox was measured, NOT as it is now.
    ///
    /// Called only after a send upstream confirmed — see `sendPendingChanges`
    /// and `CloudSync.push`. It used to copy the book as it stood after the
    /// reply, so an edit made while the send was in flight (a payment
    /// recorded on another screen) counted as delivered, was never sent, and
    /// the next pull put the old record back. Measured from the snapshot, that
    /// edit still differs from the baseline, and stays pending.
    func markSynced(_ sent: [String: JSONValue], keepingNotesOf kept: Set<String> = []) throws {
        // Read first, fail-closed: an unreadable hold file must not erase
        // every note (Fable review #3), nor move the baseline.
        let held = try ImportHold.read(self)
        try replaceBaseline(with: sent)
        // Upstream has every edit measured so far. One still pending (made
        // during the send) is noted again from this baseline, which is the
        // copy upstream now holds. An edit held for the owner (item 12) was
        // not sent: its note stays.
        // Released requests' edits went up in this send.
        let frozen = ImportHold.frozen(try read(), held: held)
        try writeBaseRevs(try baseRevs().filter { frozen.contains($0.key) || kept.contains($0.key) })
        if held.contains(where: \.isReleased) { try ImportHold.write(held.filter { !$0.isReleased }, to: self) }
        // Sent edits leave the journal now, not only when the sheet opens.
        pruneJournal()
    }

    // ── ONE SHOP'S BOOK IN ANOTHER'S PLACE ───────────────────────────────

    /// Owed from just before the new shop's book is written until the last
    /// shop's traces are gone: closed in between, the app finishes at its
    /// next launch (#3547 F5). It names the NEW book, so a book that never
    /// landed, or one written since, is never cleared by it.
    private var replacingURL: URL { directory.appending(path: "replacing-last-shop.sha256") }

    func noteReplacing(with store: [String: JSONValue]) throws {
        try Data(EditJournal.fingerprint(.object(store)).utf8).write(to: replacingURL, options: [.atomic])
    }

    func doneReplacing() { try? FileManager.default.removeItem(at: replacingURL) }

    /// The new shop's book, when it landed and the clean-up did not run. A
    /// book that cannot be read yet (a locked phone) leaves it owed.
    func replacedButNotCleaned() -> [String: JSONValue]? {
        guard FileManager.default.fileExists(atPath: replacingURL.path) else { return nil }
        guard let noted = try? Data(contentsOf: replacingURL), !exists || (try? read()) != nil else { return nil }
        if exists, let store = try? read(), Data(EditJournal.fingerprint(.object(store)).utf8) == noted { return store }
        doneReplacing()
        return nil
    }

    /// The book as it was one write ago (`StoreWriter.atomicWrite`), when it was
    /// another shop's.
    func forgetRollback() {
        try? FileManager.default.removeItem(at: url.appendingPathExtension("prev"))
    }

    /// Forget the shop entirely. Unpairing must not leave a client list behind.
    func forget() {
        // Inside the gate: the generation moves on first, so a sync still in
        // flight cannot write any of this back (#3029 review, `ShopGate`).
        ShopGate.forget {
            PhoneOutbound.forgotten()
            LibraryShelf.shared.drop()
            // The baseline is a second full copy of the shop's records — same client
            // list, same prices. It goes with everything else.
            try? FileManager.default.removeItem(at: baselineURL)
            removeLibrary()
            try? FileManager.default.removeItem(at: scopeURL)
            try? FileManager.default.removeItem(at: macHoursURL)
            try? FileManager.default.removeItem(at: baseRevsURL)
            try? FileManager.default.removeItem(at: syncNotesRecoveredURL)
            try? FileManager.default.removeItem(at: adoptMarkerURL)
            for aside in (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
            where aside.lastPathComponent.hasPrefix("book-base-revs.unreadable-") {
                try? FileManager.default.removeItem(at: aside)
            }
            // Edits handed to the owner (item 12): Sign out and Unpair are
            // confirmed with them counted (`SettingsView`), so they go too.
            try? FileManager.default.removeItem(at: ImportHold.url(self))
            // Jobs a cloud pull's settle left for later (#3278 re-check).
            try? FileManager.default.removeItem(at: SettleRetry.url(self))
            // The edits waiting to send, with copies of what each replaced (B2).
            try? FileManager.default.removeItem(at: EditJournal.url(self))
            try? FileManager.default.removeItem(at: url)
            try? FileManager.default.removeItem(at: url.appendingPathExtension("prev"))
            doneReplacing()
            // The notification extension's index (job id → stage, up to 2,000
            // jobs) is written beside the book from it, and goes with it (privacy
            // audit Dec 2: it outlived Sign out until the app was deleted).
            try? FileManager.default.removeItem(at: AlertIndex.url(in: directory))
        }
    }
}

extension Notification.Name {
    /// Posted after every change to the book on disk (replace, edit, swap).
    static let khaytBookChanged = Notification.Name("khayt.bookChanged")
}
