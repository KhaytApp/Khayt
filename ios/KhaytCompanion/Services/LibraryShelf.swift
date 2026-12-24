import Foundation
import KhaytCore
import UIKit

/// A library held on the phone, ready to be searched: every model decoded, in
/// the order the screen lists them, with its searched words already folded.
/// The rules are `GET /api/library`'s (`docs/LAN_API.md`); this is their one
/// implementation on the phone, for the copy and the sample shop alike.
struct LibraryIndex: Sendable {
    private struct Entry: Sendable {
        let item: LibraryItem
        /// Name, folder, tags and category, without case or diacritics.
        let words: String
        var folder: String { item.folder ?? "" }
    }

    private let entries: [Entry]
    /// Where each model stands among the newest, by its id (`newestFirst`).
    private let newness: [String: Int]

    init(_ items: [LibraryItem]) {
        LibraryWork.note(.index)
        // Favourites first, then by name. Sorted once: every page below only
        // leaves models out, so it keeps this order.
        entries = items.sorted { a, b in
            a.favorite != b.favorite ? a.favorite : a.name.localizedStandardCompare(b.name) == .orderedAscending
        }.map { item in
            Entry(item: item, words: Self.fold(([item.name, item.folder ?? "", item.category ?? ""] + item.tags).joined(separator: " ")))
        }
        // Newest first, favourites NOT put first (they would push the new
        // models off the page); no date last; equal ones by id, so a page
        // never skips or repeats one. `lib/lan-library.js` newestFirst.
        var place: [String: Int] = [:]
        place.reserveCapacity(items.count)
        for (i, item) in items.sorted(by: { a, b in
            if a.addedAt != b.addedAt { return (a.addedAt ?? -1) > (b.addedAt ?? -1) }
            return a.id.utf16.lexicographicallyPrecedes(b.id.utf16)
        }).enumerated() { place[item.id] = i }
        newness = place
    }

    private static func fold(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
    }

    private static func words(_ query: String) -> [String] {
        query.split(whereSeparator: \.isWhitespace).map { fold(String($0)) }
    }

    /// One page, as the Mac pages it, with the two menus answered and counted
    /// here (`LibraryFilter`), so a phone-held library always has them.
    func page(query: String, folder: String, offset: Int = 0, limit: Int = 50,
              filter: LibraryFilter = LibraryFilter(), sort: LibrarySort = .name, deep: Bool = false) -> LibraryPage {
        LibraryWork.note(.page)
        let (folders, found) = search(query: query, folder: folder, filter: filter)
        // The menus' reach: the search, or this folder and all under it.
        let reach = Self.words(query).isEmpty ? subtree(folder) : found
        // `deep` lists everything under the folder, not only what is filed in it.
        let listed = deep ? reach : found
        var kept = filter.isEmpty ? listed : listed.filter(filter.matches)
        if sort == .newest { kept.sort { (newness[$0.id] ?? .max) < (newness[$1.id] ?? .max) } }
        return LibraryPage(total: kept.count, offset: offset, folders: folders,
                           items: Array(kept.dropFirst(offset).prefix(limit)),
                           facets: filter.facets(reach), unfilteredTotal: reach.count,
                           matchedTotal: filter.isEmpty ? reach.count : reach.filter(filter.matches).count,
                           sort: sort, deep: deep)
    }

    /// The models filed in `folder` or any folder under it (`""` is all).
    private func subtree(_ folder: String) -> [LibraryItem] {
        guard !folder.isEmpty else { return entries.map(\.item) }
        return entries.filter { $0.folder == folder || $0.folder.hasPrefix(folder + "/") }.map(\.item)
    }

    /// Every word must appear in the name, folder, tags or category, ignoring
    /// case and diacritics. Without words: the models directly in `folder`,
    /// and its immediate sub-folders with how many models sit under each.
    /// The folders follow the two menus: each counts the models at or under
    /// it that pass them, and one with none is left out. `found` is NOT
    /// narrowed by the menus — the caller counts facets over it.
    func search(query: String, folder: String,
                filter: LibraryFilter = LibraryFilter()) -> ([LibraryFolder], [LibraryItem]) {
        let words = Self.words(query)
        if !words.isEmpty {
            return ([], entries.filter { e in words.allSatisfy { e.words.contains($0) } }.map(\.item))
        }
        let here = entries.filter { $0.folder == folder }.map(\.item)
        let prefix = folder.isEmpty ? "" : folder + "/"
        var counts: [String: Int] = [:]
        for e in entries where filter.isEmpty || filter.matches(e.item) {
            guard let f = e.item.folder, f.hasPrefix(prefix), f != folder else { continue }
            let child = f.dropFirst(prefix.count).split(separator: "/").first.map(String.init) ?? ""
            if !child.isEmpty { counts[prefix + child, default: 0] += 1 }
        }
        let folders = counts.map { LibraryFolder(path: $0.key, name: String($0.key.dropFirst(prefix.count)), count: $0.value) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        return (folders, here)
    }
}

/// The phone's library copy, kept ready while the library is in use.
///
/// Every search away from the shop read the whole copy off the disk again and
/// decoded every model twice, on the main thread: 11.7 MB and 18,562 models in
/// a real shop, for each letter typed (library review, Dec 23 2026). Now the
/// file is read once and searched in memory, on a queue of its own.
///
/// It holds nothing the file does not: the file's stamp is checked before
/// every answer, so a copy that was replaced is read again, and one that was
/// deleted (Sign out) is let go. Sign out also empties it at once, and so do
/// a memory warning and the app going to the background.
///
/// A dispatch queue, not an actor: the work is long and blocking, and would
/// hold one of the few threads all async work shares.
final class LibraryShelf: @unchecked Sendable {
    static let shared = LibraryShelf()

    /// Which write of which file: a replaced copy is a new file (atomic), so
    /// its number changes even when the size and the second do not.
    private struct Stamp: Equatable {
        let path: String
        let file: UInt64
        let size: Int64
        let seconds: Int
        let nanoseconds: Int

        init?(_ url: URL) {
            var s = stat()
            let path = url.path(percentEncoded: false)
            guard stat(path, &s) == 0 else { return nil }
            self.path = path
            file = UInt64(s.st_ino); size = Int64(s.st_size)
            seconds = s.st_mtimespec.tv_sec; nanoseconds = s.st_mtimespec.tv_nsec
        }
    }

    private let queue = DispatchQueue(label: "com.khaytapp.library-shelf", qos: .userInitiated)
    // Touched on `queue` only.
    private var held: (stamp: Stamp, index: LibraryIndex)?
    /// The whole records asked for by id (a price, a licence), and nil for an
    /// id the copy does not hold.
    private var asked: (stamp: Stamp, rows: [String: JSONValue?])?
    /// The models made of several files, and how many. Few, and read in one
    /// pass: a price asks about every model opened.
    private var several: (stamp: Stamp, files: [String: Int])?

    init() {
        for name in [UIApplication.didReceiveMemoryWarningNotification, UIApplication.didEnterBackgroundNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in self?.drop() }
        }
    }

    /// Let go of everything held. Queued, so a read already under way ends
    /// first and what it kept goes too.
    func drop() {
        queue.async { self.held = nil; self.asked = nil; self.several = nil }
    }

    #if DEBUG
    /// Tests: nothing of the shop's is kept in memory.
    var isEmptyForTesting: Bool { queue.sync { held == nil && asked == nil && several == nil } }
    #endif

    /// One page of the book's copy; nil when there is none to read. Throws
    /// `CancellationError` when the question was dropped, or the shop was
    /// signed out of, before the answer was ready.
    func page(of book: CompanionBook, query: String, folder: String, offset: Int, limit: Int,
              filter: LibraryFilter, sort: LibrarySort = .name, deep: Bool = false) async throws -> LibraryPage? {
        try await run {
            self.index(of: book)?.page(query: query, folder: folder, offset: offset, limit: limit, filter: filter,
                                       sort: sort, deep: deep)
        }
    }

    /// How many files the model is made of when that is several; 0 for one,
    /// and for a model this version's copy does not hold
    /// (`SeveralFiles.count`). The last version's copy lists no files.
    func severalFiles(_ id: String, of book: CompanionBook) async throws -> Int {
        try await run {
            guard book.hasLibrary, let stamp = Stamp(book.libraryURL) else { self.several = nil; return 0 }
            if self.several?.stamp != stamp {
                guard let rows = book.library() else { return 0 }
                self.noteSeveral(rows, stamp)
            }
            return self.several?.files[id] ?? 0
        }
    }

    private func noteSeveral(_ rows: [JSONValue], _ stamp: Stamp) {
        var files: [String: Int] = [:]
        for row in rows {
            let n = SeveralFiles.count(row)
            if n > 0, let id = LibraryCopy.id(row) { files[id] = n }
        }
        several = (stamp, files)
    }

    /// The whole records of these models, in the order asked.
    func rows(_ ids: [String], of book: CompanionBook) async throws -> [JSONValue] {
        guard !ids.isEmpty else { return [] }
        return try await run {
            guard let stamp = Stamp(book.readableLibraryURL) else { self.held = nil; self.asked = nil; return [] }
            var known = self.asked?.stamp == stamp ? (self.asked?.rows ?? [:]) : [:]
            let wanted = Set(ids.filter { known[$0] == nil })
            if !wanted.isEmpty {
                // A handful of records, never the library a second time.
                if known.count + wanted.count > 500 { known = known.filter { ids.contains($0.key) } }
                for id in wanted { known[id] = .some(nil) }
                for row in book.library() ?? [] {
                    if case .object(let o) = row, case .string(let id)? = o["id"], wanted.contains(id), known[id] == .some(nil) {
                        known[id] = .some(row)
                    }
                }
                self.asked = (stamp, known)
            }
            return ids.compactMap { known[$0] ?? nil }
        }
    }

    private func index(of book: CompanionBook) -> LibraryIndex? {
        // Before the read: a copy written meanwhile is a new stamp next time.
        guard let stamp = Stamp(book.readableLibraryURL) else { held = nil; asked = nil; return nil }
        if let held, held.stamp == stamp { return held.index }
        held = nil
        guard let rows = book.library() else { return nil }
        noteSeveral(rows, stamp)
        let index = LibraryIndex(LibraryCopy.items(rows))
        held = (stamp, index)
        return index
    }

    private final class Dropped: @unchecked Sendable {
        private let lock = NSLock()
        private var set = false
        var isSet: Bool { lock.lock(); defer { lock.unlock() }; return set }
        func mark() { lock.lock(); set = true; lock.unlock() }
    }

    /// On the queue. A search typed over while the copy was being read is
    /// skipped when its turn comes, not worked out for nobody.
    private func run<T: Sendable>(_ work: @escaping @Sendable () -> T) async throws -> T {
        let started = ShopGate.generation
        let dropped = Dropped()
        let value: T? = await withTaskCancellationHandler {
            await withCheckedContinuation { done in
                queue.async { done.resume(returning: dropped.isSet ? nil : work()) }
            }
        } onCancel: { dropped.mark() }
        guard let value, !Task.isCancelled, ShopGate.isCurrent(started) else { throw CancellationError() }
        return value
    }
}

/// What the library's heavy steps did and where, for the test that a search
/// neither reads the file again nor works on the main thread. Nothing outside
/// a debug build.
enum LibraryWork {
    enum Step: Sendable { case read, index, page }

    #if DEBUG
    nonisolated(unsafe) static var watch: (@Sendable (Step, _ onMain: Bool) -> Void)?
    #endif

    static func note(_ step: Step) {
        #if DEBUG
        watch?(step, Thread.isMainThread)
        #endif
    }
}
