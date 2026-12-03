import Foundation
import KhaytCore
import os

/// What a duplicates merge did, for its Undo: the rule's own record of every
/// model and link it changed (`lib/library-dedupe.js apply`), and where each
/// deleted copy's files went in the Trash.
struct LibraryMerge: Sendable {
    let keepId: String
    let deleted: [String]
    let applied: JSONValue
    /// (where it was, where the Trash put it)
    var trashed: [(from: URL, to: URL)]
    /// Files the Trash would not take: they stay where they were.
    var leftBehind: Int
}

/// ── LIBRARY DUPLICATES: KEEP ONE, DELETE THE REST (Turki, Dec 3) ─────────
///
/// The compare's Apply. ONE locked write: every job, quote, product and
/// superseded link that pointed at a deleted copy points at the kept one,
/// what the shop chose to bring across lands on it, and the deleted copies
/// leave the library — `lib/library-dedupe.js`, the rule the desktop and the
/// phone run too. Then, and only for copies the write took out, their files
/// go to the Trash (never removed for good), remembered for Undo.
///
/// The book first, then the Trash, for `deleteLibraryFiles`' reason: a write
/// refused leaves every file where it was.
extension Shop {

    nonisolated static let dedupeLog = Logger(subsystem: "app.khayt.mac", category: "library-dedupe")

    /// Why a merge did not happen, in the rule's own code.
    struct MergeRefused: Error, Equatable {
        let code: String
        var ids: [String] = []
    }

    /// Merge one group: keep `keep`, delete `delete`. Nil when it happened;
    /// otherwise the refusal (nothing was written and nothing moved).
    @discardableResult
    func mergeDuplicates(keep: String, delete: [String], bringAcross: Bool = true) async -> MergeRefused? {
        guard permitted("inventory", "delete") else { return MergeRefused(code: "not_permitted") }
        guard let build = source.build, let engine else { return MergeRefused(code: "no_book") }
        clearLastOutcome()
        // Another computer's linked copies are never deleted from here (#2865):
        // the rule refuses them by id, from this Mac's own reading.
        let chosen = files.filter { delete.contains($0.id) }
        let own = Set(ownModels(chosen).map(\.id))
        let elsewhere = chosen.map(\.id).filter { !own.contains($0) }
        let roots = libraryRoots?.roots ?? []
        var applied: JSONValue = .null
        do {
            try await StoreWriter.updateAsync(build) { root in
                applied = .null
                var book: [String: JSONValue] = [:]
                for key in KhaytEngine.libraryDedupeKeys {
                    book[key] = root[key] ?? (key == "settings" ? .object([:]) : .array([]))
                }
                let out = try await engine.libraryDedupeApply(store: book, keepId: keep, deleteIds: delete,
                                                              bringAcross: bringAcross, linkedElsewhere: elsewhere)
                guard case .object(let o) = out, o["ok"] == .bool(true), case .object(let next)? = o["store"] else {
                    var code = "refused", ids: [String] = []
                    if case .object(let o) = out {
                        if case .string(let c)? = o["code"] { code = c }
                        if case .array(let a)? = o["ids"] { ids = a.compactMap { if case .string(let s) = $0 { return s }; return nil } }
                    }
                    throw MergeRefused(code: code, ids: ids)
                }
                for key in KhaytEngine.libraryDedupeKeys { if let v = next[key] { root[key] = v } }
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

        // The deleted copies' files to the Trash, off the main thread: the
        // library folder's own copy, and a copy kept outside it (the compare
        // asked about that one twice).
        var removed: [(id: String, external: String?)] = []
        if case .object(let o) = applied, case .array(let rows)? = o["removed"] {
            for case .object(let r) in rows {
                guard case .string(let id)? = r["id"] else { continue }
                var external: String?
                if case .string(let p)? = r["externalPath"], p.hasPrefix("/") { external = p }
                removed.append((id, external))
            }
        }
        let toMove = removed
        let moved = await BookWork.run { () -> (trashed: [(from: URL, to: URL)], left: Int) in
            var trashed: [(from: URL, to: URL)] = []
            var left = 0
            func toTrash(_ url: URL) {
                // lock: callers — mergeDuplicates
                guard FileManager.default.fileExists(atPath: url.path) else { return }
                var landed: NSURL?
                do {
                    try FileManager.default.trashItem(at: url, resultingItemURL: &landed)
                    if let to = landed as URL? { trashed.append((url, to)) }
                } catch {
                    left += 1
                    Self.dedupeLog.error("merged \(url.lastPathComponent, privacy: .private); its file stays: \(error.localizedDescription, privacy: .public)")
                }
            }
            for one in toMove {
                if let dir = LibraryLocation.directory(for: one.id, roots: roots) { toTrash(dir) }
                if let external = one.external { toTrash(URL(fileURLWithPath: external)) }
            }
            return (trashed, left)
        }
        lastLibraryMerge = LibraryMerge(keepId: keep, deleted: removed.map(\.id), applied: applied,
                                        trashed: moved.trashed, leftBehind: moved.left)
        if moved.left > 0 { importProblem = words.callIt("plib.delete_partial") }
        return nil
    }

    /// Undo the last merge: the files come back out of the Trash first, then
    /// every model and link the merge changed is put back in one write. A
    /// file the Trash no longer has (emptied) stays gone, and its model
    /// comes back as missing — Library Health says so.
    @discardableResult
    func undoLibraryMerge() async -> Bool {
        guard let merge = lastLibraryMerge, let build = source.build, let engine else { return false }
        guard permitted("inventory", "delete") else { return false }
        let back = await BookWork.run { () -> Int in
            var missed = 0
            for one in merge.trashed {
                do {
                    try FileManager.default.createDirectory(at: one.from.deletingLastPathComponent(),
                                                            withIntermediateDirectories: true)
                    try FileManager.default.moveItem(at: one.to, to: one.from)
                } catch {
                    missed += 1
                    Self.dedupeLog.error("undo: \(one.from.lastPathComponent, privacy: .private) not back: \(error.localizedDescription, privacy: .public)")
                }
            }
            return missed
        }
        do {
            try await StoreWriter.updateAsync(build) { root in
                var book: [String: JSONValue] = [:]
                for key in KhaytEngine.libraryDedupeKeys {
                    book[key] = root[key] ?? (key == "settings" ? .object([:]) : .array([]))
                }
                guard case .object(let next) = try await engine.libraryDedupeRestore(store: book, applied: merge.applied) else { return }
                for key in KhaytEngine.libraryDedupeKeys { if let v = next[key] { root[key] = v } }
            }
        } catch {
            importProblem = said(error)
            await load(source)
            return false
        }
        lastLibraryMerge = nil
        await load(source)
        if back > 0 { importProblem = words.callIt("plib.delete_partial") }
        return true
    }
}
