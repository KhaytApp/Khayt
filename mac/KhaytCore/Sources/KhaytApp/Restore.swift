import Foundation
import KhaytCore

/// Putting a backup back.
///
/// The other half of `Backups`. A shop that can take a copy of its book but
/// cannot put one back is only half protected, and the half it is missing is
/// the one it needs on the worst day.
///
/// Restoring REPLACES a shop's entire book, so almost all of this file is the
/// refusals. Three of them are lessons this codebase has already paid for.
///
/// **It validates before it destroys.** `renderer/app-state.js` used to zero
/// all thirty-one collections and only then hand the snapshot to a function
/// that early-returns on a bad one — so picking the wrong `.json` wiped the
/// shop's database and toasted "restored successfully". The check that catches
/// that is `looksLikeStore`, and it is asked here through the same module, not
/// a Swift opinion about what a store looks like.
///
/// **A backup does not carry everything the store holds.** Khayt builds its
/// daily backup out of the renderer's export payload, and two kinds of field
/// never reach the renderer at all:
///
/// - the shop's CREDENTIALS, which arrive masked as `__KHAYT_MASKED__` —
///   printer API keys, LAN access codes, the Telegram token, the cloud token,
///   the Drive refresh token;
/// - `printerCompletions`, the printer poll's completion history, which the
///   main process owns and `normalizeStoreSnapshot` drops.
///
/// Electron survives that because every save runs `mergeStoreSecretsFromDisk`
/// on the way to disk. A plain copy here would not: it would write the mask
/// over every credential the shop has and delete the completion history, and
/// the only symptom would be printers that stopped answering. So the restore
/// MERGES — the backup's records, the current book's secrets and main-owned
/// keys — exactly as Electron's save path does.
///
/// **The cloud must be told to forget what it thinks the server has.** A
/// restore moves local state backwards. `lib/cloud-backend.js` §7 spells out
/// what happens next if the retained server view survives it: the next push
/// ships every rolled-back record as a delta, or worse pushes a full blob the
/// server accepts, and every other device pulls the older store down. Nothing
/// says anything. The view outlives the process in `cloud-cache/`, so the file
/// goes with the restore — a missing cache means a cold pull, which is always
/// correct and merely dearer.
@MainActor
enum Restore {

    /// Why a restore did not happen. Every one of these leaves the book alone.
    enum Refusal: Error, CustomStringConvertible {
        case notOurs(String)
        case noSuchBackup(String)
        case unreadable(String)
        case notAKhaytStore(String)
        case damaged(String, [String])
        case couldNotProtectTheBook(String)

        var description: String {
            switch self {
            case .notOurs(let who):
                return "\(who). Nothing was changed — only the app that owns the book may replace it."
            case .noSuchBackup(let name):
                return "There is no backup called \(name)."
            case .unreadable(let why):
                return "That backup could not be read: \(why). The book was not touched."
            case .notAKhaytStore(let name):
                return "\(name) is not a Khayt backup. The book was not touched."
            case .damaged(let name, let errors):
                return "\(name) is damaged — \(errors.joined(separator: "; ")). The book was not touched."
            case .couldNotProtectTheBook(let why):
                return "Could not copy the current book before replacing it: \(why). "
                     + "Nothing was restored, because a restore you cannot undo is not one."
            }
        }
    }

    /// One backup, as a shop chooses between them.
    struct Candidate: Identifiable, Hashable, Sendable {
        var id: String { filename }
        let filename: String
        /// When the file was written, which is what a shop actually recognises
        /// — the name is the day the book was FOR, and a pre-update copy's name
        /// is a version number.
        let written: Date
        let bytes: Int
        /// Taken before an app update or a schema change rather than by the
        /// clock. Worth saying: it is the copy from just before something
        /// changed, which is usually the one a shop is looking for.
        var isInsurance: Bool { insurance != nil }
        /// WHY it was taken, when it was not taken by the clock — the
        /// protected prefixes of `lib/upgrade-backup.js isProtectedBackup`.
        let insurance: Insurance?
    }

    enum Insurance: Hashable, Sendable {
        /// `pre-update-` / `pre-upgrade-`: before an app update.
        case update
        /// `pre-wipe-`: before the other app's "reset everything" (Sep 2026).
        case wipe

        static func of(_ filename: String) -> Insurance? {
            if filename.hasPrefix("pre-wipe-") { return .wipe }
            if filename.hasPrefix("pre-update-") || filename.hasPrefix("pre-upgrade-") { return .update }
            return nil
        }
    }

    /// The file a name refers to, inside the backups folder and nowhere else.
    ///
    /// `lastPathComponent` and not the string given: a filename is the only
    /// thing a restore takes, and one carrying `../` names a file outside the
    /// folder. Khayt's own handler does the same with `path.basename`.
    static func backupURL(named filename: String, in directory: URL) -> URL {
        directory.appending(path: URL(fileURLWithPath: filename).lastPathComponent)
    }

    /// Every backup on the shelf, newest first.
    static func list(in directory: URL) -> [Candidate] {
        let fm = FileManager.default
        return Backups.all(in: directory).compactMap { name -> Candidate? in
            let url = directory.appending(path: name)
            guard let attrs = try? fm.attributesOfItem(atPath: url.path) else { return nil }
            let size = (attrs[.size] as? NSNumber)?.intValue ?? 0
            // An empty file is not a choice worth offering; it is a failed write.
            guard size > 0 else { return nil }
            return Candidate(filename: name,
                             written: (attrs[.modificationDate] as? Date) ?? .distantPast,
                             bytes: size,
                             insurance: Insurance.of(name))
        }.sorted { $0.written > $1.written }
    }

    /// Put a backup back, or refuse and leave the book exactly as it is.
    ///
    /// Returns the safety copy taken of the book being replaced, when there was
    /// a book to copy.
    @discardableResult
    static func restore(_ filename: String, for build: StoreReader.Build,
                        engine: KhaytEngine?, now: Date = Date(), owner: OwnerProof? = nil,
                        people: (Bool) -> Void = { _ in }) async throws -> URL? {
        let directory = Backups.directory(for: build)
        let source = backupURL(named: filename, in: directory)
        guard FileManager.default.fileExists(atPath: source.path) else {
            throw Refusal.noSuchBackup(source.lastPathComponent)
        }
        return try await restore(backup: source, for: build, engine: engine, now: now, owner: owner, people: people)
    }

    /// Put back a backup that is not on the shelf — one brought down from
    /// off-site storage and decrypted into a temporary file. The same checks,
    /// the same safety copy, the same carrying forward: there is one restore.
    @discardableResult
    static func restore(backup source: URL, for build: StoreReader.Build,
                        engine: KhaytEngine?, now: Date = Date(), owner: OwnerProof? = nil,
                        people: (Bool) -> Void = { _ in }) async throws -> URL? {
        try await restore(backup: source, storeURL: build.storeURL,
                                 owns: { StoreLock.weOwnIt(build) },
                                 whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) },
                                 protect: {
                                     // Never the backup being restored: it is the oldest one
                                     // more often than not, and rotation used to delete it.
                                     _ = try await Backups.writeNow(for: build, engine: engine, now: now,
                                                                    except: [source.lastPathComponent])
                                 },
                                 forgetCloudView: { forgetCloudView(for: build) },
                                 engine: engine, owner: owner, people: people)
    }

    /// The backup in `source`, or the refusal it deserves. Asked before the shop is asked anything about it, too:
    /// a file nobody can read would otherwise be asked about as an empty book.
    static func opened(_ source: URL, engine: KhaytEngine?) async throws -> [String: JSONValue] {
        let data: Data
        do { data = try await BookWork.run { try Data(contentsOf: source) } } catch {
            throw Refusal.unreadable(error.localizedDescription)
        }
        return try await opened(data, named: source.lastPathComponent, engine: engine)
    }

    static func opened(_ data: Data, named name: String, engine: KhaytEngine?) async throws -> [String: JSONValue] {
        guard let book = await BookWork.run({ try? JSONValue.decode([String: JSONValue].self, from: data) }) else {
            throw Refusal.unreadable("\(name) is not JSON")
        }
        // ASKED OF THE SHARED MODULE, not answered here. See the note above.
        // No engine is not permission to skip the check — it is a reason to
        // refuse. A restore is the one thing in this app that cannot be
        // done on a best-effort basis.
        guard let engine else { throw Refusal.unreadable("the shared validator is not loaded") }
        let verdict = try await engine.storeIsRestorable(book)
        guard verdict.ours else { throw Refusal.notAKhaytStore(name) }
        guard verdict.ok else { throw Refusal.damaged(name, verdict.errors) }
        return book
    }

    /// The same, addressed by path — the seam the tests use, so that no test of
    /// this ever runs against a shop's live book.
    @discardableResult
    static func restore(backup source: URL, storeURL: URL,
        // lock: callers — restore, restoreOffsite
                        owns: () -> Bool, whoHasIt: () -> String?,
                        protect: () async throws -> Void,
                        forgetCloudView: () -> Void,
                        engine: KhaytEngine?, owner: OwnerProof? = nil,
                        people: (Bool) -> Void = { _ in }) async throws -> URL? {
        guard owns() else { throw Refusal.notOurs(whoHasIt() ?? "Another app owns this book") }

        var snapshot = try await opened(source, engine: engine)

        // The book as it stands, for the fields a backup does not carry. Read
        // here rather than passed in, and read INSIDE the restore, for the same
        // reason every other write in this app does it.
        //
        // ── A BOOK THAT WILL NOT PARSE STILL HAS ITS SECRETS IN `.prev` ──────
        //
        // This read was `try? decode` of the book alone, so a book that existed
        // but would not parse read as NO book: nothing was carried forward, and
        // the backup's `__KHAYT_MASKED__` placeholders were written into the
        // book as the shop's API keys, tokens and printer access codes (Nov 30,
        // the Mac half of the desktop's #2794). It now reads the way every
        // other write does — falling back to the rollback the reader showed —
        // and only a book that is missing, or whose rollback is unreadable
        // too, is no book. Even then the restore goes ahead: it is the remedy
        // for an unreadable book. `dropMasks` below keeps that case from
        // writing a mask.
        let current = try? StoreWriter.readBookNoting(storeURL).root

        if let current {
            // Copy the book before replacing it. If that fails, stop: a restore
            // that cannot be undone is a second way to lose a shop's data.
            do { try await protect() }
            catch { throw Refusal.couldNotProtectTheBook(ErrorText.plain(error)) }
            snapshot = carryForward(into: snapshot, from: current, paths: try await engine?.secretPaths() ?? [])
        }
        // WHAT RUNS ON THIS MAC STAYS THIS MAC'S. A backup's slicer settings
        // are a program and its arguments, and a restored book choosing them
        // could run any command through a genuine slicer. Kept from the book
        // here — or dropped when this Mac has none. The shop's decision, Sep
        // 24 2026. Refused outright if the rule cannot run: a restore that
        // might carry another computer's slicer is not one to make quietly.
        if let engine {
            snapshot = try await engine.keepMachineLocal(local: current ?? [:], incoming: snapshot)
        }

        snapshot = keepCustomerRecordsSwitch(snapshot, from: current)

        // THE PEOPLE COME BACK ONLY WITH AN OWNER'S PIN (`PeopleOwner`), asked of the book as it is now: they go to
        // every device of the shop. `owner` nil: everything else is restored, and `people` hears that they stayed.
        let took = PeopleOwner.restore(snapshot, over: current, proven: owner != nil)
        snapshot = took.book
        if let owner, let current { snapshot = keepPins(of: owner.people, in: snapshot, from: current) }

        // NO NUMBER IS GIVEN TWICE. The counters come with the backup's settings, so they went back too.
        if let current {
            snapshot = NumberCounters.afterRestore(snapshot, over: current, year: Calendar.book.component(.year, from: Date()))
        }

        // ERASED STAYS ERASED, before anything of the backup is written. Refused outright if the rule cannot run.
        if let engine, let current { try await RestoreErased.apply(to: &snapshot, book: current, engine: engine) }

        // NO MASK IS EVER WRITTEN. Whatever the carrying forward could not
        // fill — no book to carry from, or a secret the book never had — is
        // blanked to "", as the desktop does (#2797): an empty setting asks the
        // shop to set it again, while a mask is used as the key and fails silently.
        snapshot = Self.dropMasks(snapshot).snapshot

        // ── A RESTORE THE NEXT SYNC CANNOT UNDO ───────────────────────────
        //
        // The bytes alone lost to the next merge: a delete made after the
        // backup left a tombstone, and a tombstone removes a record of that id
        // whatever its rev — so the record a shop restored to get back was
        // deleted again within minutes. A record edited since the backup sat
        // at a higher rev elsewhere and replaced the restored one the same way.
        // So the restored book is made to WIN over the one it replaces, and a
        // marker makes every sync do the same against the cloud's copy until
        // one push has carried it up. See `RestoreGuard`.
        let restored = BookRecords.keys(snapshot)
        if let current {
            snapshot = RestoreGuard.prevail(snapshot, over: current, restored: restored)
            snapshot = RestoreGuard.carryTombstones(into: snapshot, from: current)
            if Shop.cloudConnected(Shop.settings(current)) { snapshot = RestoreGuard.keepAdded(in: snapshot, from: current) }
        }

        let next = try JSONValue.encode(snapshot)
        guard next.count <= StoreWriter.maxStoreBytes else {
            throw StoreWriter.Refusal.tooLarge(next.count)
        }
        // Asked again, as late as it can be — the validation and the safety copy
        // both took time, and Electron takes the book on startup whatever it finds.
        guard owns() else { throw Refusal.notOurs(whoHasIt() ?? "Another app took the book") }
        // The marker BEFORE the book: a restored book with no marker is one
        // the next sync can undo, and a marker with the old book still in
        // place only makes records the cloud already agrees with win again.
        //
        // ONLY WHAT THE RESTORE CHANGED. Marking every record made this Mac
        // override, on every pull until a push got through, other devices'
        // later edits to records the restore never touched.
        try RestoreGuard.markPending(RestoreGuard.changedKeys(restored: snapshot, replaced: current),
                                     for: storeURL)
        // On the write chain, so a write already running off the main
        // thread cannot read the old book and swap it back over this one.
        do { try StoreWriter.serialised { try StoreWriter.atomicWrite(next, to: storeURL) } }
        catch { RestoreGuard.clear(for: storeURL); throw error }

        forgetCloudView()
        people(took.kept)
        return current == nil ? nil : storeURL
    }

    // MARK: - What a backup does not carry

    /// Keys the main process owns and the renderer never sees, so an Electron
    /// backup — built from the renderer's export payload — does not contain
    /// them. `MAIN_OWNED_KEYS` in lib/store-io.js, pinned by
    /// test/mac-core-is-not-a-fork.test.js.
    static let mainOwnedKeys = ["printerCompletions"]
    nonisolated static func mainOwned(_ key: String) -> Bool { key == "printerCompletions" }

    /// The owner who just gave their PIN keeps it: the backup's may be one they have forgotten, and with the lock on
    /// it would be the only way in. They stay on the list too, if the backup is from before they were on it.
    static func keepPins(of owners: [String], in snapshot: [String: JSONValue],
                         from current: [String: JSONValue]) -> [String: JSONValue] {
        guard !owners.isEmpty else { return snapshot }
        var rows = Shop.rows(snapshot, "operators")
        for case .object(let now) in Shop.rows(current, "operators") {
            guard case .string(let id)? = now["id"], owners.contains(id), let pin = now["pinHash"] else { continue }
            if let i = rows.firstIndex(where: { Shop.recordId($0) == id }), case .object(var o) = rows[i] {
                o["pinHash"] = pin
                rows[i] = .object(o)
            } else {
                rows.append(.object(now))
            }
        }
        var out = snapshot
        out["operators"] = .array(rows)
        return out
    }

    /// The mask the renderer holds in place of every credential.
    /// `STORE_SECRET_MASK` in lib/store-io.js, pinned by the same test.
    static let secretMask = "__KHAYT_MASKED__"

    /// Fill in what the backup could not have: main-owned keys, and every
    /// credential that reaches a backup as a mask.
    ///
    /// This is `mergeStoreSecretsFromDisk` for a restore. It takes nothing the
    /// backup genuinely has — a Mac-written backup is a byte copy of the store
    /// and carries its own `__enc__` secrets, and those are the ones restored.
    /// The customer-records switch stays as the book being replaced has it.
    ///
    /// It decides whether customers' names, emails and phones are uploaded,
    /// in the clear, to Khayt Cloud. A backup taken while it was on would turn
    /// it back on, and the upload would start within ten minutes, with nobody
    /// having pressed anything: the copy the shop deleted by turning it off,
    /// back. No book here, or none with the switch, is off.
    static func keepCustomerRecordsSwitch(_ snapshot: [String: JSONValue],
                                          from current: [String: JSONValue]?) -> [String: JSONValue] {
        var out = snapshot
        guard case .object(var settings)? = out["settings"] else { return out }
        if case .object(let now)? = current?["settings"], let kept = now["customerRecords"] {
            settings["customerRecords"] = kept
        } else {
            settings.removeValue(forKey: "customerRecords")
        }
        out["settings"] = .object(settings)
        return out
    }

    /// Blank every `__KHAYT_MASKED__` left in a book, anywhere, and say where
    /// each was: `settings.bnpl.tabby.apiKey`, or `machines[M-1].printerApi.accessCode`
    /// (array elements named by their `id`, else their index). The mask is
    /// never a real value, so nothing else is touched. A person's PIN stays
    /// masked: blank, they would be somebody without one, free to be picked.
    static func dropMasks(_ snapshot: [String: JSONValue]) -> (snapshot: [String: JSONValue], dropped: [String]) {
        var dropped: [String] = []
        func clean(_ value: JSONValue, _ path: String) -> JSONValue? {
            switch value {
            case .string(let s) where s == secretMask:
                dropped.append(path)
                return .string("")
            case .object(let o):
                var out: [String: JSONValue] = [:]
                for key in o.keys.sorted() {
                    if key == "pinHash", path.hasPrefix("operators[") { out[key] = o[key]; continue }
                    if let kept = clean(o[key]!, path.isEmpty ? key : path + "." + key) { out[key] = kept }
                }
                return .object(out)
            case .array(let a):
                return .array(a.enumerated().map { i, element in
                    var name = String(i)
                    if case .object(let o) = element, case .string(let id)? = o["id"] { name = id }
                    return clean(element, "\(path)[\(name)]") ?? .string("")
                })
            default:
                return value
            }
        }
        guard case .object(let out)? = clean(.object(snapshot), "") else { return (snapshot, []) }
        return (out, dropped)
    }

    static func carryForward(into snapshot: [String: JSONValue],
                             from current: [String: JSONValue],
                             paths: [String]) -> [String: JSONValue] {
        var out = snapshot
        for key in mainOwnedKeys where out[key] == nil {
            if let held = current[key] { out[key] = held }
        }
        for path in paths {
            if let split = path.range(of: "[].") {
                // The only array with credentials in it is `machines`, and its
                // elements are matched BY ID. By index would hand one printer's
                // access code to another the moment a machine was added or the
                // list reordered — which is worse than losing it.
                let collection = String(path[path.startIndex..<split.lowerBound])
                let field = String(path[split.upperBound...]).split(separator: ".").map(String.init)
                out = carryForwardInCollection(collection, field: field, into: out, from: current)
            } else {
                let keys = path.split(separator: ".").map(String.init)
                if isEmptyOrMasked(value(at: keys, in: out)), let held = value(at: keys, in: current) {
                    out = setting(keys, to: held, in: out)
                }
            }
        }
        return out
    }

    private static func carryForwardInCollection(_ collection: String, field: [String],
                                                 into out: [String: JSONValue],
                                                 from current: [String: JSONValue]) -> [String: JSONValue] {
        guard case .array(let incoming)? = out[collection],
              case .array(let held)? = current[collection] else { return out }
        var byId: [String: [String: JSONValue]] = [:]
        for row in held {
            guard case .object(let o) = row, case .string(let id)? = o["id"] else { continue }
            byId[id] = o
        }
        var rows = incoming
        for i in rows.indices {
            guard case .object(let row) = rows[i], case .string(let id)? = row["id"],
                  let mine = byId[id] else { continue }
            guard isEmptyOrMasked(value(at: field, in: row)),
                  let heldValue = value(at: field, in: mine) else { continue }
            rows[i] = .object(setting(field, to: heldValue, in: row))
        }
        var next = out
        next[collection] = .array(rows)
        return next
    }

    /// A value that is absent, empty, or the renderer's mask — the three things
    /// that mean "the backup does not really have this".
    static func isEmptyOrMasked(_ value: JSONValue?) -> Bool {
        switch value {
        case .none, .null: return true
        case .string(let s): return s.isEmpty || s == secretMask
        default: return false
        }
    }

    static func value(at keys: [String], in object: [String: JSONValue]) -> JSONValue? {
        var cursor: JSONValue = .object(object)
        for key in keys {
            guard case .object(let o) = cursor, let next = o[key] else { return nil }
            cursor = next
        }
        return cursor
    }

    /// Write a value at a dotted path, creating the objects on the way.
    ///
    /// Only ever called when the CURRENT book has a value there, so a store
    /// with no `settings.bnpl` never grows one just because it was walked.
    static func setting(_ keys: [String], to value: JSONValue,
                        in object: [String: JSONValue]) -> [String: JSONValue] {
        guard let head = keys.first else { return object }
        var out = object
        if keys.count == 1 {
            out[head] = value
            return out
        }
        var child: [String: JSONValue] = [:]
        if case .object(let existing)? = out[head] { child = existing }
        out[head] = .object(setting(Array(keys.dropFirst()), to: value, in: child))
        return out
    }

    // MARK: - The cloud

    /// Delete the retained server view, so the next sync is a cold pull.
    ///
    /// `forgetServerView()` is Electron's version of this and runs in a process
    /// that is not going to be the one restoring. What outlives the process is
    /// the file, and without it the backend starts with no view, rev 0 and no
    /// pushed revs — which is exactly the state `forgetServerView` engineers,
    /// and which makes the next push a blob the server refuses with a 409:
    /// pull, merge, re-push, and the merge keeps the higher rev.
    static func forgetCloudView(for build: StoreReader.Build) {
        // What this Mac saw of the linked files was said of the book that went.
        LinkedSeen.forget(beside: build.storeURL)
        forgetCloudViewFiles(in: build.storeURL.deletingLastPathComponent().appending(path: "cloud-cache"))
    }

    /// The same, by path. Only `cloud-view-*.json` goes: the folder is the
    /// app's cache directory and nothing else in it is this restore's to delete.
    static func forgetCloudViewFiles(in directory: URL) {
        // lock: system — drops the app's own cached cloud views, never the book.
        let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
        for name in names where name.hasPrefix("cloud-view-") && name.hasSuffix(".json") {
            try? FileManager.default.removeItem(at: directory.appending(path: name))
        }
    }
}
