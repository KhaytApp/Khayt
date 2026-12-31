import Foundation
import KhaytCore
import os

/// What a duplicates merge did, for its Undo: the rule's journal of the
/// fields it changed (`lib/library-dedupe.js apply`), the `notAdopted`
/// entries this Mac added, and where each deleted copy's folder went in the
/// Trash.
struct LibraryMerge: Sendable {
    /// The book the merge was made in (its file): Undo runs only there (#2952 review).
    let book: String
    let keepId: String
    let deleted: [String]
    let applied: JSONValue
    /// (the record it was, the library root it was in, where the Trash put it)
    var trashed: [(id: String, root: URL, to: URL)]
    /// Paths this merge told the library never to take in again.
    var notAdopted: [String]
    /// Files the Trash would not take: they stay where they were.
    var leftBehind: Int
    let at: Date

    /// Undo is offered for a short while only (#2952 read, H2): the journal
    /// reverses field by field, but the longer the shop works on, the less
    /// "put it back" means what it meant.
    static let undoWindow: TimeInterval = 10 * 60
    func undoable(at now: Date = Date()) -> Bool { now.timeIntervalSince(at) < Self.undoWindow }
}

/// ── LIBRARY DUPLICATES: KEEP ONE, DELETE THE REST (Turki, Dec 3) ─────────
///
/// The compare's Apply. ONE locked write: every job, quote, product and
/// superseded link that pointed at a deleted copy points at the kept one,
/// what the shop chose to bring across lands on it, and the deleted copies
/// leave the library — `lib/library-dedupe.js`, the rule the desktop and the
/// phone run too.
///
/// What happens to each deleted copy's FILE is what Delete already does
/// (#2952 read):
///   * in the library's own folder: the record's folder goes to the Trash,
///     remembered for Undo;
///   * kept where the shop keeps it — a linked folder, adopted in place, a
///     member of a ZIP: NEVER touched (an archive holds other models). The
///     path goes on `notAdopted`, so the next scan does not take it in again,
///     and only after a second, explicit yes (`confirmedOutside`);
///   * online backups: NEVER deleted by a merge (#2952 review, Dev Hub). They
///     stay where they are, and ordinary backup pruning handles them. A copy
///     that is ONLY online is refused: with no file here, Undo could not bring
///     it back.
extension Shop {

    nonisolated static let dedupeLog = Logger(subsystem: "app.khayt.mac", category: "library-dedupe")

    /// Where a merged copy's folder goes, and where it landed: the Trash. A
    /// test points this at a scratch folder — a test must never fill the
    /// shop's real Trash.
    nonisolated(unsafe) static var mergeTrash: @Sendable (URL) throws -> URL = trashMerged

    nonisolated static func trashMerged(_ url: URL) throws -> URL {
        // lock: system — reached only through mergeTrash, from mergeDuplicates after it asked permitted and wrote the book
        var landed: NSURL?
        try FileManager.default.trashItem(at: url, resultingItemURL: &landed)
        guard let to = landed as URL? else { throw CocoaError(.fileNoSuchFile) }
        return to
    }

    /// Why a merge did not happen, in the rule's own code.
    struct MergeRefused: Error, Equatable {
        let code: String
        var ids: [String] = []
    }

    /// A copy whose file is not the library's own: linked, adopted in place,
    /// or a member of a compressed file.
    nonisolated static func keptOutside(_ file: LibraryFile) -> Bool {
        file.isLinked || file.archivePath != nil || !(file.externalPath ?? "").isEmpty
    }

    /// Merge one group: keep `keep`, delete `delete`. Nil when it happened;
    /// otherwise the refusal (nothing was written and no file moved).
    ///
    /// `confirmedOutside` is the second yes the compare asks for when a copy
    /// to delete is kept outside the library folder; without it such a merge
    /// is refused (`outside_needs_confirm`).
    @discardableResult
    func mergeDuplicates(keep: String, delete: [String], bringAcross: Bool = true,
                         confirmedOutside: Bool = false) async -> MergeRefused? {
        guard permitted("inventory", "delete") else { return MergeRefused(code: "not_permitted") }
        guard let build = source.build, let engine else { return MergeRefused(code: "no_book") }
        clearLastOutcome()
        // Another computer's linked copies are never deleted from here (#2865):
        // the rule refuses them by id, from this Mac's own reading.
        let chosen = files.filter { delete.contains($0.id) }
        let own = Set(ownModels(chosen).map(\.id))
        let elsewhere = chosen.map(\.id).filter { !own.contains($0) }
        // A linked copy stays in a shop that syncs (`sharesLibrary`), and a
        // merge that leaves one behind merged nothing.
        if sharesLibrary, chosen.contains(where: \.isLinked) { return MergeRefused(code: "linked_shared") }
        let outside = chosen.filter(Self.keptOutside).map(\.id)
        if !outside.isEmpty, !confirmedOutside { return MergeRefused(code: "outside_needs_confirm", ids: outside) }
        let roots = libraryRoots?.roots ?? []
        let remembering = roots + linkedFolders

        // A copy that is only online is refused: Undo could not bring it back.
        // The plan only ASKS; a merge deletes no online backup (#2952 review).
        let r = await deleteRemotes()
        if r.remote != nil || r.bucket != nil {
            let mine = chosen.filter { own.contains($0.id) }
            let plan = await Self.planDelete(mine, roots: roots, remote: r.remote, prefix: r.prefix,
                                             remoteTag: r.tag, engine: engine, fetch: CloudLibrary.fetch,
                                             modelFile: { [roots] in Shop.modelFile(for: $0, roots: roots) })
            if !plan.cloudOnly.isEmpty { return MergeRefused(code: "online_only", ids: plan.cloudOnly) }
        }
        let bookPath = build.storeURL.path

        var applied: JSONValue = .null
        var addedNotAdopted: [String] = []
        do {
            try await StoreWriter.updateAsync(build) { root in
                applied = .null
                addedNotAdopted = []
                var book: [String: JSONValue] = [:]
                for key in KhaytEngine.libraryDedupeKeys {
                    book[key] = root[key] ?? (key == "settings" ? .object([:]) : .array([]))
                }
                let out = try KhaytEngine.libraryDedupeApply(store: book, keepId: keep, deleteIds: delete,
                                                              bringAcross: bringAcross, linkedElsewhere: elsewhere,
                                                              bookId: bookPath)
                guard case .object(let o) = out, o["ok"] == .bool(true), case .object(let next)? = o["store"] else {
                    throw Self.refusal(out)
                }
                for key in KhaytEngine.libraryDedupeKeys { if let v = next[key] { root[key] = v } }
                // A copy kept where the shop keeps it is remembered, as Delete
                // remembers it, or the next scan takes it in again.
                var settings = Self.settings(root)
                var library: [String: JSONValue] = [:]
                if case .object(let l)? = settings["printLibrary"] { library = l }
                var already: [JSONValue] = []
                if case .array(let a)? = library["notAdopted"] { already = a }
                let next2 = Self.notAdoptedAfterDeleting(chosen, roots: remembering, already: already)
                let had = Set(already.compactMap { if case .string(let s) = $0 { s } else { nil } })
                addedNotAdopted = next2.compactMap { if case .string(let s) = $0, !had.contains(s) { s } else { nil } }
                if !addedNotAdopted.isEmpty {
                    library["notAdopted"] = .array(next2)
                    settings["printLibrary"] = .object(library)
                    root["settings"] = .object(settings)
                }
                applied = out
            }
        } catch let refused as MergeRefused {
            return refused
        } catch {
            importProblem = said(error)
            await load(source)
            return MergeRefused(code: "write_failed")
        }
        await load(source)
        Telemetry.feature(.libraryDelete, in: self)

        // The library's OWN folders of the copies the write took out, to the
        // Trash. Never a file kept outside it, and never an archive (H3).
        var removed: [String] = []
        if case .object(let o) = applied, case .array(let rows)? = o["removed"] {
            for case .object(let r) in rows { if case .string(let id)? = r["id"] { removed.append(id) } }
        }
        let inside = removed.filter { id in !chosen.contains { $0.id == id && Self.keptOutside($0) } }
        let moved = await BookWork.run { () -> (trashed: [(id: String, root: URL, to: URL)], left: Int) in
            // lock: callers — mergeDuplicates
            var trashed: [(id: String, root: URL, to: URL)] = []
            var left = 0
            for id in inside {
                guard let dir = LibraryLocation.directory(for: id, roots: roots) else { continue }
                do {
                    let to = try Self.mergeTrash(dir)
                    trashed.append((id, dir.deletingLastPathComponent(), to))
                } catch {
                    left += 1
                    Self.dedupeLog.error("merged \(id, privacy: .public); its folder stays: \(error.localizedDescription, privacy: .public)")
                }
            }
            return (trashed, left)
        }
        lastLibraryMerge = LibraryMerge(book: bookPath, keepId: keep, deleted: removed, applied: applied, trashed: moved.trashed,
                                        notAdopted: addedNotAdopted, leftBehind: moved.left, at: Date())
        if moved.left > 0 { importProblem = words.callIt("plib.delete_partial") }

        return nil
    }

    /// An online delete an EARLIER build of this Mac owed (before #2952's
    /// review). Read only so it can be dropped: a merge no longer deletes
    /// online backups, so nothing on such a list is ever deleted now.
    struct OwedOnlineDelete: Codable, Equatable, Sendable {
        let id: String
        let keys: [String]
        let markerBuckets: [String: String]
    }

    /// Per book: one shop's list is never mixed with another's.
    private var owedOnlineKey: String? {
        source.build.map { "library.dedupeOnlineOwed." + $0.storeURL.path }
    }

    func owedOnlineDeletes() -> [OwedOnlineDelete] {
        guard let key = owedOnlineKey, let data = UserDefaults.standard.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([OwedOnlineDelete].self, from: data)) ?? []
    }

    /// Drop an owed list an earlier build left, deleting NOTHING (#2952
    /// review: online backups stay, and backup pruning handles them).
    func dropOwedOnlineDeletes() {
        // lock: system — forgets this Mac's own preference entry; the book and every backup are untouched
        guard let key = owedOnlineKey else { return }
        UserDefaults.standard.removeObject(forKey: key)
    }

    nonisolated static func refusal(_ out: JSONValue) -> MergeRefused {
        var code = "refused", ids: [String] = []
        if case .object(let o) = out {
            if case .string(let c)? = o["code"] { code = c }
            if case .array(let a)? = o["ids"] { ids = a.compactMap { if case .string(let s) = $0 { return s }; return nil } }
        }
        return MergeRefused(code: code, ids: ids)
    }

    /// Undo the last merge, while it is still offered.
    ///
    /// The BOOK first: only what the merge changed is put back, and only
    /// where the book still holds what the merge wrote (H2). Each deleted copy
    /// comes back under a NEW id minted here — its old id has a tombstone and
    /// the next sync would delete it again — and every link it gets back names
    /// the new one. Then, only once that write has succeeded (LOW), each
    /// folder comes out of the Trash to the NEW id's folder, so the record
    /// and its files agree (H1). A folder the Trash no longer has stays gone,
    /// and Library Health shows that model as missing.
    @discardableResult
    func undoLibraryMerge(now: Date = Date()) async -> Bool {
        guard let merge = lastLibraryMerge, let build = source.build, engine != nil else { return false }
        guard permitted("inventory", "delete") else { return false }
        guard merge.undoable(at: now) else { lastLibraryMerge = nil; return false }
        // Only in the book it was made in (#2952 review): a book switch clears it
        // too, but an Undo must never write one book's copies into another.
        guard merge.book == build.storeURL.path else { lastLibraryMerge = nil; return false }
        // TAKEN before the write is awaited (#2952 review): a second press finds
        // nothing to replay. It comes back only if the write fails, so the shop
        // can try again.
        lastLibraryMerge = nil
        var fresh: [String: String] = [:]
        for id in merge.deleted { fresh[id] = StoreWriter.freshId(like: id) }
        let ids = fresh
        let dropNotAdopted = Set(merge.notAdopted)
        var listingStayed = false
        var alreadyUndone = false
        do {
            try await StoreWriter.updateAsync(build) { root in
                var book: [String: JSONValue] = [:]
                for key in KhaytEngine.libraryDedupeKeys {
                    book[key] = root[key] ?? (key == "settings" ? .object([:]) : .array([]))
                }
                guard case .object(let o) = try KhaytEngine.libraryDedupeRestore(store: book, applied: merge.applied, ids: ids,
                                                                                    bookId: merge.book),
                      case .object(let next)? = o["store"] else { throw MergeRefused(code: "restore_failed") }
                if case .string(let why)? = o["refused"] { throw MergeRefused(code: why) }
                // Undone already (another device's Undo has synced): nothing to
                // write, and no folder comes out of the Trash.
                if o["alreadyUndone"] == .bool(true) { alreadyUndone = true; return }
                listingStayed = o["listingStayed"] == .bool(true)
                for key in KhaytEngine.libraryDedupeKeys { if let v = next[key] { root[key] = v } }
                // Only the entries THIS merge added; anything else on the list stays.
                guard !dropNotAdopted.isEmpty else { return }
                var settings = Self.settings(root)
                guard case .object(var library)? = settings["printLibrary"],
                      case .array(let list)? = library["notAdopted"] else { return }
                library["notAdopted"] = .array(list.filter { if case .string(let s) = $0 { !dropNotAdopted.contains(s) } else { true } })
                settings["printLibrary"] = .object(library)
                root["settings"] = .object(settings)
            }
        } catch {
            importProblem = said(error)
            // Given back so the shop can try again, unless something newer took its place.
            if lastLibraryMerge == nil, source.build?.storeURL.path == merge.book { lastLibraryMerge = merge }
            await load(source)
            return false
        }
        if alreadyUndone {
            importNote = words.callIt("mac.dup_already_undone")
            await load(source)
            return false
        }
        let missed = await BookWork.run { () -> Int in
            // lock: callers — undoLibraryMerge
            var missed = 0
            for one in merge.trashed {
                guard let newId = ids[one.id] else { missed += 1; continue }
                let target = one.root.appending(path: LibraryLocation.itemDirName(newId))
                do {
                    try FileManager.default.createDirectory(at: one.root, withIntermediateDirectories: true)
                    try FileManager.default.moveItem(at: one.to, to: target)
                } catch {
                    missed += 1
                    Self.dedupeLog.error("undo: \(one.id, privacy: .public) not back: \(error.localizedDescription, privacy: .public)")
                }
            }
            return missed
        }
        await load(source)
        if missed > 0 { importProblem = words.callIt("plib.delete_partial") }
        // A MakerRun listing the shop changed since the merge stayed on the
        // kept copy (the restored one would otherwise carry its old self).
        if listingStayed { importNote = words.callIt("mac.dup_listing_stayed") }
        // The restored copies have no online backup under their new ids:
        // backed up now, as an import is, when backing up is on.
        Task { [weak self, back = Array(ids.values)] in await self?.backUpToCloud(ids: back) }
        return true
    }
}
