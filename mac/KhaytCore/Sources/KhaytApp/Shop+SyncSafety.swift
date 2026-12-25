import Foundation
import AppKit
import KhaytCore

/// The sync paths' half of `SyncSafety.swift`: a restore held against the
/// cloud, a baseline the shared rule can measure edits against, and a copy of
/// everything a merge takes, with the window saying so.
extension Shop {

    // MARK: - The restore, held

    /// Make a pending restore win over what the cloud holds, before anything
    /// is sent or merged. Without this the whole-book merge deleted every
    /// restored record the cloud had tombstoned and replaced every one it held
    /// at a higher rev, and the delta outbox never sent a restored record the
    /// cloud had deleted. Returns whether a restore was pending.
    ///
    /// `recordingDeletes: false`: moving a restored record to a new id is not
    /// a delete of the old one — the cloud's tombstone already says that — and
    /// the stamping here is the restore's, not an edit's.
    ///
    /// Bounded three ways (pre-alpha.58 review): it prevails only over cloud
    /// copies at or below the rev it first saw (`RestoreGuard.hold`), every
    /// cloud copy it overrides is kept in `sync-conflicts/` and announced like
    /// any other sync loss, and a marker older than `RestoreGuard.lifetime` is
    /// dropped with a notice instead of overriding other devices for ever.
    @discardableResult
    func holdRestore(build: StoreReader.Build, cloud: [String: JSONValue], engine: KhaytEngine) async throws -> Bool {
        guard let marker = liveRestoreMarker(build) else { return false }
        let keepAt = SyncLosses.fileURL(for: build.storeURL)
        // lock: system — cloud sync's safety net, keeping what a merge would have dropped.
        // On the write chain: this runs inside an automatic sync. Its closure may run twice, so it starts from `marker`.
        var losses: [SyncLoss] = [], pending = marker
        try await StoreWriter.updateAsync(build, recordingDeletes: false) { root in
            var held = marker
            try await RestoreErased.heard(from: cloud, into: &root, engine: engine)
            let out = RestoreGuard.hold(root, over: cloud, pending: &held)
            try SyncLosses.keep(out.overridden, at: keepAt)
            root = out.book
            losses = out.overridden
            pending = held
        }
        try? RestoreGuard.save(pending, for: build.storeURL)
        announceSyncLosses(losses, file: keepAt)
        return true
    }

    /// The restore marker if it is still live; an expired one is dropped and
    /// the window says the restore is no longer being held.
    func liveRestoreMarker(_ build: StoreReader.Build) -> RestoreGuard.Pending? {
        let taken = RestoreGuard.take(for: build.storeURL)
        if taken.expired { restoreHoldNote = words.callIt("mac.restore_hold_expired") }
        return taken.pending
    }

    /// Nothing to send: the cloud already holds everything here, a pending
    /// restore included, so the restore is done and the baseline moves up.
    func cloudAgrees(build: StoreReader.Build, shopId: String, engine: KhaytEngine,
                     book: [String: JSONValue], cloud: [String: JSONValue], restored: Bool) async {
        if restored { RestoreGuard.clear(for: build.storeURL) }
        await noteSyncAgreement(build: build, shopId: shopId, engine: engine, book: book, cloud: cloud)
    }

    // MARK: - The shop a sync set out for

    /// The cloud was locked, or the book, the shop or the account changed, while a sync was on its way.
    struct LeftTheShop: Error {}

    /// STILL THE BOOK, THE SHOP AND THE UNLOCK THIS SYNC BEGAN WITH? A lock or a sign-out drops the key, and
    /// a sync already on its way holds its own: it went on to merge, to send, and to keep the decrypted cloud
    /// it had just been told to forget. Asked before and after every request, inside the write of a merge,
    /// and before the numbers.
    func stays(_ build: StoreReader.Build, _ connection: CloudReader.Connection, _ turn: Int) throws {
        guard source.build == build, cloudDek != nil, cloudTurn == turn, Self.cloudConnected(settingsDict),
              let now = try? CloudReader.connection(settingsDict),
              now.shopId == connection.shopId, now.url == connection.url else { throw LeftTheShop() }
    }

    /// The same, for a merge just worked out and not yet written. `mergeFromCloud` has kept what the merge
    /// would replace; left here, it replaces nothing, so that one file goes with it. Otherwise the banner
    /// offers a copy that was never taken, and the merge that does take it says nothing ("said once").
    func staysWithMerge(_ build: StoreReader.Build, _ connection: CloudReader.Connection, _ turn: Int,
                        keptAt: URL) async throws {
        // lock: system — takes away only the copies this same merge kept a moment ago and never used.
        #if DEBUG
        await mergeWorkedOutForTests?()
        #endif
        do { try stays(build, connection, turn) } catch {
            try? FileManager.default.removeItem(at: keptAt)
            throw error
        }
    }

    /// A sync that found it had been left: nothing is said, and nothing it read stays in memory.
    func leaveSync() {
        forgetCloud()
        // A reload between the merge's copies and their removal has shown them.
        if let shown = syncLossNotice, shown.files.contains(where: { !FileManager.default.fileExists(atPath: $0.path) }) {
            Task { await reloadSyncLosses(for: source.build) }
        }
        cloudSent = nil
        cloudCheck = nil
        syncWasLeft = true
    }

    // MARK: - The baseline

    /// Hand the shared rule what this Mac last agreed with the cloud on, so a
    /// merge can tell an edit made here from a copy that is simply older.
    func installSyncBaseline(build: StoreReader.Build, shopId: String, engine: KhaytEngine) async {
        let baseline = SyncBaseline.load(for: build.storeURL, shopId: shopId)
        _ = try? await engine.markSynced(baseline.revs)
    }

    /// After an exchange that succeeded: what the two copies now agree on.
    func noteSyncAgreement(build: StoreReader.Build, shopId: String, engine: KhaytEngine,
                           book: [String: JSONValue], cloud: [String: JSONValue]) async {
        // Of the book and the shop that are open: another shop's figures would pause this one's sync.
        guard source.build == build, cloudShopId == shopId else { return }
        let next = SyncBaseline.load(for: build.storeURL, shopId: shopId)
            .agreeing(book: book, cloud: cloud)
        next.save(for: build.storeURL)
        _ = try? await engine.markSynced(next.revs)
    }

    // MARK: - What a merge took

    /// Put the window's notice up, or add to the one already there.
    func announceSyncLosses(_ losses: [SyncLoss], file: URL) {
        let losses = losses.filter { $0.quiet != true }
        guard !losses.isEmpty else { return }
        syncLossNotice = (syncLossNotice ?? SyncLossNotice(files: [], losses: []))
            .adding(losses, file: file)
    }

    /// Put one kept record back in the book.
    func putBackSyncLoss(_ loss: SyncLoss) async {
        moveProblem = nil
        // A record of ANY collection comes back here — staff included — so it
        // asks the area that collection belongs to (the staff lock).
        guard permittedRestoring([loss.collection]) else { return }
        guard let build = source.build else { moveProblem = words.callIt("mac.move_sample"); return }
        do {
            try await StoreWriter.updateOffMain(build) { root in
                SyncLosses.putBack(loss, into: &root)
            }
            syncLossesPutBack.insert(loss.id)
            await load(source)
        } catch {
            moveProblem = words.callIt("mac.losses_put_back_failed") + " " + self.said(error)
        }
    }

    /// Show the kept copies on disk.
    func revealSyncLosses() {
        guard let build = source.build else { return }
        let files = syncLossNotice?.files ?? []
        if files.isEmpty {
            NSWorkspace.shared.activateFileViewerSelecting([SyncLosses.directory(for: build.storeURL)])
        } else {
            NSWorkspace.shared.activateFileViewerSelecting(files)
        }
    }

    func dismissSyncLosses() {
        syncLossNotice = nil
        syncLossesPutBack = []
        reviewingSyncLosses = false
    }
}
