import Foundation
import CoreSpotlight
import UniformTypeIdentifiers
import os

/// The shop's print library, in Spotlight.
///
/// ── WHY THIS IS THE FEATURE A MAC APP OWES A LIBRARY OF THIS SIZE ─────────
///
/// This shop has 209 models filed in 13 projects. Finding one means opening
/// Khayt, going to the library, and typing — which is fine when Khayt is
/// already open and is three steps too many when it is not. A Mac already has
/// a search box that is one keystroke away from anywhere, and an app that
/// keeps hundreds of things and puts none of them in it is asking to be opened
/// before it can be useful.
///
/// So every model is a Spotlight result: its name, its project, its material,
/// its tags, and its thumbnail. Choosing one opens Khayt on that model with it
/// selected — see `Shop.reveal`, which clears every filter that could hide it,
/// because a search result that opens an empty grid is worse than no result.
///
/// ── WHAT IS NOT INDEXED, AND WHY ──────────────────────────────────────────
///
/// **The sample book.** Khayt opens on invented data when a shop has none, and
/// putting "Benchy" and "Calibration cube" into someone's Mac-wide search
/// because they once looked at the demo would be a mess they did not ask for
/// and could not explain. Only a real book is indexed.
///
/// **Anything but the library.** Jobs carry customer names and prices. Putting
/// those into a system-wide index is a decision for a shop to make rather than
/// one to be surprised by, and a model name is not that: it is the name of a
/// file already sitting on the disk. So this is the library, and the toggle is
/// on by default; the rest of the book stays out until it is asked for.
///
/// The whole thing can be switched off in Settings, which also empties what has
/// already been indexed — switching a thing off has to undo it, or the switch
/// is decoration.
@MainActor
final class Spotlight {
    static let shared = Spotlight()
    private init() {}

    /// Everything this app indexes lives under one domain, so it can all be
    /// withdrawn in one call.
    nonisolated static let domain = "app.khayt.mac.library"
    /// Prefixed so a Spotlight identifier cannot be mistaken for a record id
    /// anywhere it is passed around.
    nonisolated static let prefix = "khayt.library."
    nonisolated static let defaultsKey = "mac.spotlight"

    /// Mac-local, like the menu bar item and for the same reason: whether this
    /// Mac's search knows about the library is not the shop's business and must
    /// not follow the book to another machine.
    nonisolated static var wanted: Bool {
        UserDefaults.standard.object(forKey: defaultsKey) as? Bool ?? true
    }

    /// The record a Spotlight result names, or nil if it names something else.
    static func recordId(forItem identifier: String) -> String? {
        guard identifier.hasPrefix(prefix) else { return nil }
        let id = String(identifier.dropFirst(prefix.count))
        return id.isEmpty ? nil : id
    }

    nonisolated static func itemId(for recordId: String) -> String { prefix + recordId }

    /// What one model looks like as a search result, as plain values.
    ///
    /// Separated from `CSSearchableItem` so the wording can be tested without
    /// an index: what a person reads under the name is the whole point, and
    /// `CSSearchableItemAttributeSet` is not something a test can assert about
    /// comfortably.
    struct Card: Equatable, Sendable {
        var itemId: String
        var title: String
        /// The line under the title. Empty when there is nothing true to say.
        var subtitle: String
        /// What a search has to match to find it, beyond the title.
        var keywords: [String]
    }

    /// One model's card.
    ///
    /// The subtitle answers "which one is this" and nothing else: the project
    /// it belongs to, what it is made of, and whether it has been printed. Not
    /// the file size, not the triangle count — a search result is read at a
    /// glance, and a figure nobody is looking for crowds out the two they are.
    nonisolated static func card(for file: LibraryFile, printedTimes: String? = nil) -> Card {
        var parts: [String] = []
        if let group = file.groupName, !group.isEmpty { parts.append(group) }
        if let material = file.material, !material.isEmpty { parts.append(material) }
        if let category = file.category, !category.isEmpty { parts.append(category) }
        if let printedTimes, !printedTimes.isEmpty { parts.append(printedTimes) }

        // Keywords are matched, not read, so they can hold what the subtitle
        // has no room for — including the name the file had when it arrived,
        // which is often what somebody remembers it as.
        var keywords: [String] = ["Khayt"]
        keywords += file.tags ?? []
        for value in [file.material, file.category, file.groupName, file.originalName] {
            if let value, !value.isEmpty { keywords.append(value) }
        }
        // The extension, because "the stl one" is a thing people search for.
        if let ext = (file.sourceFile?.filename).map({ ($0 as NSString).pathExtension }),
           !ext.isEmpty {
            keywords.append(ext.lowercased())
        }
        // Distinct, order preserved: Spotlight does not care, and a duplicated
        // keyword in a test failure is noise that hides the real difference.
        var seen = Set<String>()
        keywords = keywords.filter { seen.insert($0.lowercased()).inserted }

        return Card(itemId: itemId(for: file.id),
                    title: file.title,
                    subtitle: parts.joined(separator: " · "),
                    keywords: keywords)
    }

    // MARK: - Keeping the index up to date

    /// What was last handed to Spotlight, record by record: each item's
    /// identifier and the signature of the record it was made from. A book
    /// that reloads unchanged — which is most reloads — does no work at all,
    /// and one that changed re-describes only what changed. Nil when the index
    /// is in an unknown state (never filled, emptied, or a write failed), and
    /// then the next pass withdraws everything and starts again.
    ///
    /// Read and written ONLY on `queue`, where the passes run in order — so
    /// the diff is always against what the pass before it handed over.
    private final class Ledger: @unchecked Sendable {
        var indexed: [String: String]?
        /// The ledger saved by the last run has been read (or found unusable).
        var loaded = false
    }
    private nonisolated static let ledger = Ledger()

    /// One pass's worth of work, decided on `queue` from plain values.
    struct Plan: Equatable, Sendable {
        /// Every record now in the index, by item identifier.
        var now: [String: String]
        /// The records to (re)describe — new, or changed in a way a card shows.
        var changed: [LibraryFile]
        /// Item identifiers to withdraw: records no longer in the book.
        var removed: [String]
        /// Withdraw the whole domain first: nothing is known about what is there.
        var everything: Bool
        var isEmpty: Bool { changed.isEmpty && removed.isEmpty && !everything }
    }

    /// What has to change in the index to go from `before` to `files`.
    ///
    /// ONLY WHAT CHANGED, because this ran after every library write and
    /// re-described all ten thousand of one shop's models each time, on the
    /// main actor — 127 ms of frozen window per edit on a local disk, base64
    /// photo decoding included, and more on a NAS (measured Oct 2026). A
    /// deleted record is withdrawn BY IDENTIFIER, so the index still loses
    /// what the book lost.
    nonisolated static func plan(before: [String: String]?, files: [LibraryFile]) -> Plan {
        var now: [String: String] = [:]
        now.reserveCapacity(files.count)
        var changed: [LibraryFile] = []
        for file in files {
            let id = itemId(for: file.id)
            let signature = recordSignature(file)
            // Two records with one id are both handed over, and the later
            // replaces the earlier in the index — as when the whole list went.
            if before?[id] != signature { changed.append(file) }
            now[id] = signature
        }
        guard let before else {
            return Plan(now: now, changed: changed, removed: [], everything: true)
        }
        let removed = before.keys.filter { now[$0] == nil }.sorted()
        return Plan(now: now, changed: changed, removed: removed, everything: false)
    }

    /// Re-describe the library to Spotlight.
    ///
    /// Safe to call on every load: it compares first, off the main actor, and
    /// an unchanged library costs one signature per record there.
    /// What belongs in the index for this book, or nil for "nothing, and take
    /// out whatever is there".
    ///
    /// Pure, and separate from the indexing, because the two decisions it makes
    /// are the ones that matter and neither can be checked by looking at a
    /// Spotlight index: the sample book is never indexed, and switching the
    /// feature off is an instruction to EMPTY rather than to stop adding.
    ///
    /// Archived models are left out. A superseded model is still in the book
    /// and still on disk, but it is not one of the things the shop is choosing
    /// between — and `Shop.reveal` can still show one, for the case where
    /// somebody finds it another way.
    ///
    /// AND NOTHING WHILE THE STAFF LOCK IS ON: Spotlight answers anybody at
    /// the Mac, signed in or not, so the library's names in it were the book
    /// behind the lock. nil also EMPTIES the index, so switching the lock on
    /// takes out what was there (alpha.62 re-check, round 3).
    nonisolated static func indexable(source: Shop.Source, files: [LibraryFile],
                          wanted: Bool = Spotlight.wanted,
                          lockOn: Bool = false) -> [LibraryFile]? {
        guard wanted, source.isReal, !lockOn else { return nil }
        return files.filter { !$0.isArchived }
    }


    /// Where the index is written. One SERIAL queue, so passes reach
    /// Spotlight in the order they were decided — an incremental pass must
    /// never land before the full rebuild it was diffed against — and a
    /// dispatch queue rather than a task, because what runs on it blocks
    /// (thumbnail stats, photo decoding, waiting on the index): blocking work
    /// on the cooperative pool starves it (see `PinWork`).
    private nonisolated static let queue = DispatchQueue(label: "app.khayt.mac.spotlight",
                                                         qos: .utility)

    func reindex(shop: Shop) {
        // Only plain values are read here. Choosing what is indexable walks
        // the whole library, so even that is done on the queue.
        let gate = (source: shop.source, lockOn: shop.lockSwitchedOn, wanted: Self.wanted)
        let all = shop.files
        // The same phrase the tile in the library prints under the same
        // model, so a result and the thing it opens agree. Worded here, once
        // per distinct count, because `Words` lives on the main actor.
        var printed: [Int: String] = [:]
        if gate.wanted, gate.source.isReal {
            for file in all where file.printCount > 0 && printed[file.printCount] == nil {
                printed[file.printCount] = shop.words.counting(file.printCount, "mac.printed_n")
            }
        }
        let roots = shop.libraryRoots?.roots
        let wording = printed
        let book = shop.source.build?.rawValue ?? ""
        lastShop = shop
        Self.queue.async {
            Self.moveOffDefaultOnce()
            Self.restoreLedger(book: book)
            guard let files = Self.indexable(source: gate.source, files: all,
                                             wanted: gate.wanted, lockOn: gate.lockOn) else {
                // Not an early return with nothing done: a book that WAS
                // indexed and is now the sample must stop being findable, or
                // a shop that closed its book still has it in Spotlight.
                Self.withdrawAll()
                return
            }
            guard let failed = Self.pass(files: files, book: book, printed: wording, roots: roots) else { return }
            Task { @MainActor in
                Spotlight.shared.problem = failed
            }
        }
    }

    /// One pass, on `queue` (or a test's thread): the plan against what is
    /// known, handed to the index. Why it failed, or nil.
    nonisolated static func pass(files: [LibraryFile], book: String, printed: [Int: String],
                                 roots: [String]?) -> String? {
        let plan = Self.plan(before: Self.ledger.indexed, files: files)
        guard !plan.isEmpty else { return nil }
        Self.ledger.indexed = plan.now
        let failed = Self.write(plan, printed: printed, roots: roots, book: book)
        // Spotlight declining is not worth a banner — nobody asked for
        // this, it happens in the background, and the app is entirely
        // usable without it. But what was indexed must be forgotten, or
        // the failure is remembered as a success and the library stays
        // out of search until something else changes.
        if failed != nil { Self.ledger.indexed = nil }
        return failed
    }

    /// TESTS ONLY: run `body` with Spotlight's own queue held — what is running
    /// on it finishes first, what arrives meanwhile waits until after.
    ///
    /// The index, the ledger and its file are process-wide, and a test that
    /// swaps them for fakes shares the process with every other suite. Any of
    /// those loading the sample shop asks `update`, which withdraws the
    /// domain on this queue (the sample is never indexed), and that landed on
    /// the ledger tests' fake: `["deleteDomain", "deleteDomain", "begin", …]`
    /// on #2786's queue run (Nov 30). The app withdraws once; the second was
    /// another test's. `body` must not itself wait on the queue.
    nonisolated static func withQueueHeldForTests<T>(_ body: () throws -> T) rethrows -> T {
        // Suspended FROM a block of its own: nothing else is running then, and
        // nothing after it starts until the resume.
        queue.sync { queue.suspend() }
        defer { queue.resume() }
        return try body()
    }

    /// TESTS ONLY: as if the app had just launched (nothing known in memory).
    nonisolated static func relaunchForTests() {
        ledger.indexed = nil
        ledger.loaded = false
    }

    /// The plan, handed to the index, on `queue`. Returns why it failed, or
    /// nil.
    ///
    /// Everything here touches the disk or the index, which is why it is not
    /// on the main actor: a thumbnail on a NAS is a round trip, and an inline
    /// photo is a base64 decode of up to a few hundred kilobytes.
    private nonisolated static func write(_ plan: Plan, printed: [Int: String],
                                          roots: [String]?, book: String) -> String? {
        let items = plan.changed.map {
            item(for: $0, printedTimes: printed[$0.printCount], roots: roots)
        }
        // The ledger on disk is no longer true from here until the batch ends.
        // lock: system — Spotlight's own ledger cache of this Mac's index, never the book or the shop's files.
        try? FileManager.default.removeItem(at: ledgerURL)
        // Withdraw first, so a model deleted from the book leaves the index.
        // A domain delete is not one of the calls a batch takes (the header:
        // "Batching is supported for indexSearchableItems
        // deleteSearchableItemsWithIdentifiers"), so it goes before the batch.
        if plan.everything, let error = index.deleteDomain(domain) { return error }
        let token = UUID().uuidString
        index.beginBatch()
        var failed: String?
        if !plan.everything, !plan.removed.isEmpty { failed = index.delete(identifiers: plan.removed) }
        if failed == nil, !items.isEmpty { failed = index.add(items) }
        // Ended always, so the index is never left inside a batch; the token is
        // what proves the ledger below still describes it (`restoreLedger`).
        let ended = index.endBatch(clientState: Data(token.utf8))
        if let failed = failed ?? ended { return failed }
        saveLedger(SavedLedger(token: token, book: book, indexed: plan.now))
        return nil
    }

    // MARK: - The ledger, kept across launches (hang plan, Nov 29)
    //
    // It lived in memory only, so every launch began with nothing known: the
    // first pass withdrew the whole domain and re-described every model —
    // ~16,000 cards, thumbnails and inline photos — while the launch scan and
    // the first sync ran (hang samples, 17:26). Now the ledger is saved, and
    // trusted at launch only when the index itself proves it is current: the
    // index keeps a client state (a token, < 250 bytes) that each pass ends
    // its batch with, and loses it whenever it is emptied — Spotlight reset,
    // rebuilt, or the domain withdrawn. Matching token: start from the saved
    // ledger. Anything else: a full pass, as before. Test builds and the app
    // in /Applications share a bundle identifier, so they share the index and
    // its token: switching between them is a full pass, never a wrong one.

    struct SavedLedger: Codable, Equatable {
        var token: String
        /// The book it describes (`StoreReader.Build.rawValue`).
        var book: String
        var indexed: [String: String]
    }

    /// Where the ledger is kept: this Mac's caches, never the book.
    nonisolated(unsafe) static var ledgerURL: URL = {
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return caches.appending(path: Bundle.main.bundleIdentifier ?? "app.khayt.mac")
            .appending(path: "spotlight-ledger.json")
    }()

    nonisolated static func saveLedger(_ saved: SavedLedger) {
        // lock: system — Spotlight's own ledger cache of this Mac's index, never the book or the shop's files.
        try? FileManager.default.createDirectory(at: ledgerURL.deletingLastPathComponent(),
                                                 withIntermediateDirectories: true)
        try? JSONEncoder().encode(saved).write(to: ledgerURL, options: .atomic)
    }

    /// Once per run, on `queue`: the saved ledger, if the index's own client
    /// state proves it current and it describes this book; else nothing known.
    nonisolated static func restoreLedger(book: String) {
        guard !ledger.loaded else { return }
        ledger.loaded = true
        guard let data = try? Data(contentsOf: ledgerURL),
              let saved = try? JSONDecoder().decode(SavedLedger.self, from: data),
              saved.book == book, !book.isEmpty,
              let state = index.lastClientState(), state == Data(saved.token.utf8) else {
            log.notice("spotlight: no ledger the index vouches for; a full pass")
            return
        }
        ledger.indexed = saved.indexed
        log.notice("spotlight: ledger restored, \(saved.indexed.count, privacy: .public) items; an incremental pass")
    }

    nonisolated static let log = Logger(subsystem: "app.khayt.mac", category: "spotlight")

    // MARK: - The index

    /// What this file asks of the index. A protocol so the tests use a fake
    /// one: no test writes into a real Mac's Spotlight.
    protocol Index: AnyObject, Sendable {
        func deleteDomain(_ domain: String) -> String?
        func delete(identifiers: [String]) -> String?
        func add(_ items: [CSSearchableItem]) -> String?
        func beginBatch()
        func endBatch(clientState: Data) -> String?
        func lastClientState() -> Data?
    }

    /// The index this library lives in. NAMED, because batching and the client
    /// state are unsupported on the default index (CSSearchableIndex.h:
    /// "Batching is unsupported for the CSSearchableIndex returned by the
    /// defaultSearchableIndex method").
    nonisolated(unsafe) static var index: Index = NamedIndex(name: "app.khayt.mac.library")

    final class NamedIndex: Index, @unchecked Sendable {
        let index: CSSearchableIndex
        /// Strong: the index holds its delegate weakly.
        let delegate = Reindexer()
        init(name: String) {
            index = CSSearchableIndex(name: name)
            index.indexDelegate = delegate
        }
        private func wait(_ call: (@escaping @Sendable (Error?) -> Void) -> Void) -> String? {
            let done = DispatchSemaphore(value: 0)
            let outcome = Outcome()
            call { error in
                if let error { outcome.error = String(describing: error) }
                done.signal()
            }
            done.wait()
            return outcome.error
        }
        func deleteDomain(_ domain: String) -> String? {
            wait { index.deleteSearchableItems(withDomainIdentifiers: [domain], completionHandler: $0) }
        }
        func delete(identifiers: [String]) -> String? {
            wait { index.deleteSearchableItems(withIdentifiers: identifiers, completionHandler: $0) }
        }
        func add(_ items: [CSSearchableItem]) -> String? {
            wait { index.indexSearchableItems(items, completionHandler: $0) }
        }
        func beginBatch() { index.beginBatch() }
        func endBatch(clientState: Data) -> String? {
            wait { index.endBatch(withClientState: clientState, completionHandler: $0) }
        }
        func lastClientState() -> Data? {
            let done = DispatchSemaphore(value: 0)
            let box = StateBox()
            index.fetchLastClientState { data, _ in box.data = data; done.signal() }
            done.wait()
            return box.data
        }
        private final class StateBox: @unchecked Sendable { var data: Data? }
    }

    /// When Spotlight asks for its data again (its index was lost, or some
    /// items could not be indexed): the ledger is forgotten — what it said is
    /// no longer true — and the library is put in again. Acknowledged at once,
    /// as the header allows for a client that keeps its state in batches.
    final class Reindexer: NSObject, CSSearchableIndexDelegate, @unchecked Sendable {
        func searchableIndex(_ searchableIndex: CSSearchableIndex,
                             reindexAllSearchableItemsWithAcknowledgementHandler acknowledgementHandler: @escaping () -> Void) {
            Spotlight.queue.async {
                Spotlight.ledger.indexed = nil
                // lock: system — Spotlight's own ledger cache of this Mac's index, never the book or the shop's files.
                try? FileManager.default.removeItem(at: Spotlight.ledgerURL)
            }
            Task { @MainActor in Spotlight.shared.reindexAgain() }
            acknowledgementHandler()
        }

        func searchableIndex(_ searchableIndex: CSSearchableIndex,
                             reindexSearchableItemsWithIdentifiers identifiers: [String],
                             acknowledgementHandler: @escaping () -> Void) {
            Spotlight.queue.async {
                for id in identifiers { Spotlight.ledger.indexed?[id] = nil }
                // lock: system — Spotlight's own ledger cache of this Mac's index, never the book or the shop's files.
                try? FileManager.default.removeItem(at: Spotlight.ledgerURL)
            }
            Task { @MainActor in Spotlight.shared.reindexAgain() }
            acknowledgementHandler()
        }
    }

    /// The shop last indexed, for a reindex Spotlight asks for.
    private weak var lastShop: Shop?
    func reindexAgain() { if let lastShop { reindex(shop: lastShop) } }

    /// Once ever on this Mac: this library out of the DEFAULT index, where it
    /// lived before it had a named one of its own. Only this app's domain is
    /// withdrawn, nothing else of anyone's. Marked done only when it worked,
    /// so it is tried again until it does; doing it twice withdraws nothing.
    nonisolated static let movedKey = "mac.spotlight.namedIndex"
    nonisolated static func moveOffDefaultOnce() {
        guard !UserDefaults.standard.bool(forKey: movedKey) else { return }
        let done = DispatchSemaphore(value: 0)
        let outcome = Outcome()
        CSSearchableIndex.default().deleteSearchableItems(withDomainIdentifiers: [domain]) { error in
            if let error { outcome.error = String(describing: error) }
            done.signal()
        }
        done.wait()
        if let failed = outcome.error {
            log.error("spotlight: withdrawing \(domain, privacy: .public) from the default index failed: \(failed, privacy: .public)")
            return
        }
        UserDefaults.standard.set(true, forKey: movedKey)
        log.notice("spotlight: \(domain, privacy: .public) withdrawn from the default index (once)")
    }

    /// Where a completion handler leaves its error for the queue that is
    /// waiting on it. Written before the semaphore is signalled and read after
    /// it is waited on, so the semaphore orders every access.
    private final class Outcome: @unchecked Sendable {
        var error: String?
    }

    nonisolated static func item(for file: LibraryFile, printedTimes: String?,
                                 roots: [String]?) -> CSSearchableItem {
        let card = card(for: file, printedTimes: printedTimes)
        let attributes = CSSearchableItemAttributeSet(contentType: .content)
        attributes.title = card.title
        attributes.displayName = card.title
        attributes.contentDescription = card.subtitle
        attributes.keywords = card.keywords
        attributes.contentModificationDate = file.updatedAtDate
        // A picture, because a library is recognised by sight. Given as a
        // URL wherever the thumbnail is a file on disk — handing over 209
        // decoded images would be megabytes held for no reason — and as
        // data only for the inline `data:` photographs a shop took itself.
        // The same choice `Shop.thumbnail(for:)` makes, read without its
        // main-actor memo.
        if let photo = file.userPhoto, photo.hasPrefix("data:") {
            attributes.thumbnailData = bytes(ofDataURI: photo)
        } else if case .file(let url)? = Shop.thumbnailOnDisk(file, roots: roots) {
            attributes.thumbnailURL = url
        }
        return CSSearchableItem(uniqueIdentifier: card.itemId,
                                domainIdentifier: domain,
                                attributeSet: attributes)
    }

    /// Why the last attempt did not work, for the one place that asks: nothing
    /// on screen, but a test can tell "did nothing because it matched" from
    /// "did nothing because it failed".
    private(set) var problem: String?

    /// Take the library out of Spotlight — switched off, or the book closed.
    /// On the same queue as the writes, so it lands after any still waiting.
    func forget() {
        Self.queue.async { Self.withdrawAll() }
    }

    /// Everything out, on `queue`.
    private nonisolated static func withdrawAll() {
        // lock: system — Spotlight's own ledger cache of this Mac's index, never the book or the shop's files.
        ledger.indexed = nil
        try? FileManager.default.removeItem(at: ledgerURL)
        moveOffDefaultOnce()
        _ = index.deleteDomain(domain)
    }

    /// Everything that would change what a result says, and nothing else.
    ///
    /// Not the whole record: a field the card does not read cannot change the
    /// card, and including it would re-index the library every time a print
    /// finished.
    static func signature(of files: [LibraryFile]) -> String {
        files.map(recordSignature).joined(separator: "\u{1E}")
    }

    /// One record's part of `signature(of:)`.
    nonisolated static func recordSignature(_ file: LibraryFile) -> String {
        [file.id, file.title, file.groupName ?? "", file.material ?? "",
         file.category ?? "", (file.tags ?? []).joined(separator: ","),
         file.originalName ?? "", file.thumbFile ?? "",
         String(file.printCount), file.updatedAt ?? ""].joined(separator: "\u{1F}")
    }

    /// The bytes inside a `data:` URI, or nil if it is not one.
    nonisolated static func bytes(ofDataURI uri: String) -> Data? {
        guard uri.hasPrefix("data:"), let comma = uri.firstIndex(of: ",") else { return nil }
        let header = uri[uri.startIndex..<comma]
        let body = String(uri[uri.index(after: comma)...])
        guard header.contains(";base64") else { return nil }
        return Data(base64Encoded: body, options: .ignoreUnknownCharacters)
    }
}
