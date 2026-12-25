import Foundation
import KhaytCore

/// The shop's daily backup.
///
/// A shop running only this app had none at all. Khayt writes one a day into
/// `Application Support/<build>/backups/YYYY-MM-DD.json` and keeps the most
/// recent thirty; this writes the same file, in the same place, with the same
/// name and the same rotation, so the two apps keep one set of backups between
/// them rather than two that each know half the days.
///
/// THE FILE IS A COPY OF THE STORE, BYTE FOR BYTE.
///
/// Khayt builds its backup by re-encrypting the store it holds in memory,
/// because the renderer holds those thirty fields decrypted. This app never
/// decrypts anything — the secrets on disk are already `__enc__` — so copying
/// the file produces exactly the artifact Khayt's own restore expects, and
/// does it without ever holding a shop's credentials in memory.
@MainActor
enum Backups {

    /// Where the day's backups live, beside the store.
    static func directory(for build: StoreReader.Build) -> URL {
        build.storeURL.deletingLastPathComponent().appending(path: "backups")
    }

    /// The name Khayt gives a day's backup: the date, and nothing else, so the
    /// second launch of a day overwrites the first rather than making two.
    static func filename(for day: Date = Date()) -> String {
        Shop.today(day) + ".json"
    }

    /// The most recent dated backup, or nil when a shop has none.
    static func lastBackupDay(in directory: URL) -> String? {
        dated(in: directory).last.map { String($0.dropLast(5)) }
    }

    /// Every `YYYY-MM-DD.json` in the folder, oldest first.
    ///
    /// ONLY those. The folder also holds a shop's insurance — the copies taken
    /// before a schema migration or an app update — and they are not days. The
    /// first version of this returned every `.json`, so "when was the last
    /// backup" answered `pre-update-v3.7.0-beta.8-2026-08-27`.
    static func dated(in directory: URL) -> [String] {
        all(in: directory).filter {
            $0.dropLast(5).range(of: "^\\d{4}-\\d{2}-\\d{2}$", options: .regularExpression) != nil
        }
    }

    /// Every backup file, whatever kind. Rotation needs all of them, because
    /// which are protected is `lib/upgrade-backup.js`'s answer and not this
    /// app's — it knows about two prefixes, and knowing about one was a bug.
    static func all(in directory: URL) -> [String] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
        return names.filter { $0.hasSuffix(".json") }.sorted()
    }

    /// Write today's backup if there is not one, and rotate what is there.
    ///
    /// Returns the file written, or nil when today's already exists — a shop
    /// that opens the app four times in a day gets one backup, not four.
    /// Never writes for the sample shop: it is not a book anybody would want
    /// back.
    @discardableResult
    static func writeDaily(for build: StoreReader.Build, engine: KhaytEngine?,
                           now: Date = Date(), keep: Int = 30) async throws -> URL? {
        let directory = Self.directory(for: build)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)

        let name = filename(for: now)
        let target = directory.appending(path: name)
        // Today's is already there. Khayt's own writer overwrites; this leaves
        // it, because the earliest copy of a day is the one taken before
        // whatever the shop did next.
        if FileManager.default.fileExists(atPath: target.path) { return nil }

        let data = try Data(contentsOf: build.storeURL)
        // Straight to the file, not through a decode: a backup that cannot be
        // read back byte for byte is not a backup, and re-encoding would
        // reorder keys and re-format numbers for no gain.
        try data.write(to: target, options: .atomic)

        try await rotate(directory: directory, engine: engine, keep: keep)
        return target
    }

    /// Take a backup right now, whatever is already there for today.
    ///
    /// Named `YYYY-MM-DD-HHMM.json` rather than overwriting the day's file:
    /// the automatic copy was taken before whatever the shop did this morning,
    /// and a shop asking for one now wants to keep BOTH sides of that.
    @discardableResult
    static func writeNow(for build: StoreReader.Build, engine: KhaytEngine?,
                         now: Date = Date(), keep: Int = 30, except: [String] = []) async throws -> URL {
        let directory = Self.directory(for: build)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        // POSIX, or a Mac in Arabic names the file `…-٠٣٠٠.json`, which the
        // rotation rule (ASCII digits) never recognises as a backup.
        let stamp = DateFormatter()
        stamp.locale = Locale(identifier: "en_US_POSIX")
        stamp.calendar = .book
        stamp.dateFormat = "HHmm"
        var target = directory.appending(path: Shop.today(now) + "-" + stamp.string(from: now) + ".json")
        // TWO IN ONE MINUTE: the second used to overwrite the first — and a
        // restore's safety copy, taken the same minute as the backup being
        // restored, replaced that very backup with the book it was undoing.
        if FileManager.default.fileExists(atPath: target.path) {
            stamp.dateFormat = "HHmmss"
            let base = Shop.today(now) + "-" + stamp.string(from: now)
            target = directory.appending(path: base + ".json")
            var n = 2
            while FileManager.default.fileExists(atPath: target.path) {
                target = directory.appending(path: base + "-\(n).json"); n += 1
            }
        }
        try Data(contentsOf: build.storeURL).write(to: target, options: .atomic)
        try await rotate(directory: directory, engine: engine, keep: keep, except: except)
        return target
    }

    /// The backup could be written, and doesn't hold what it was written for.
    struct Unread: LocalizedError {
        let file: String
        var errorDescription: String? { file }
    }

    /// Jobs chosen for deleting that the book no longer holds: deleted on another device since.
    struct JobsGone: Error { let ids: Set<String> }

    /// `writeNow`, read back: the file opens as a book and holds every one of these jobs. Throws otherwise.
    @discardableResult
    static func writeChecked(for build: StoreReader.Build, engine: KhaytEngine?, holding ids: Set<String>,
                             now: Date = Date()) async throws -> URL {
        let file = try await writeNow(for: build, engine: engine, now: now)
        let missing: Set<String>? = await Task.detached {
            guard let data = try? Data(contentsOf: file),
                  let book = try? JSONDecoder().decode([String: JSONValue].self, from: data) else { return nil }
            return ids.subtracting(Shop.rows(book, "printLog").compactMap { Shop.recordId($0) })
        }.value
        guard let missing else { throw Unread(file: file.lastPathComponent) }
        // The copy is the book as it is now, so a job it lacks went since it was chosen.
        guard missing.isEmpty else { throw JobsGone(ids: missing) }
        return file
    }

    /// Delete the backups the shared rule says to: the dailies and the
    /// snapshots each keep their own newest set, so a day of cloud snapshots
    /// can no longer push the last month of daily backups out. Protected
    /// (pre-upgrade) backups and anything in `except` are never deleted.
    /// `lib/upgrade-backup.js backupsToDelete` decides, for both apps.
    static func rotate(directory: URL, engine: KhaytEngine?, keep: Int, except: [String] = []) async throws {
        // lock: system — the app's own backup rotation, keeping the newest on every save.
        guard let engine else { return }
        for name in try await engine.backupsToDelete(all(in: directory), except: except) {
            try? FileManager.default.removeItem(at: directory.appending(path: name))
        }
    }
}
