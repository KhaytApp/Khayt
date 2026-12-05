import Foundation
import KhaytCore

/// Models arriving inside a zip.
///
/// ── WHY THIS IS NOT JUST AN UNZIP ─────────────────────────────────────────
///
/// A shop downloads a model as a zip, because that is how every model site
/// hands one over. Dropping it on the library did nothing at all: the import
/// walks for `stl`, `3mf`, `obj` and gcode, and a `.zip` is none of those, so
/// the file was silently ignored — no error, no model, nothing to explain it.
///
/// Expanding one is writing a stranger's bytes onto the shop's own disk, which
/// is the moment a member called `../../Library/LaunchAgents/x.plist` stops
/// being a curiosity. The rules for that already exist and are shared with the
/// customer-upload path: `lib/upload-scan.js` refuses a traversal, an archive
/// that expands to far more than it weighs, one with too many members, and one
/// that is not the kind of file its name claims. A shop's own download is more
/// trusted than a stranger's upload, but it is not a different rule — and the
/// zip a shop downloaded came from a stranger anyway.
///
/// So: scan first, expand second, and expand ONLY the members that are models.
/// A zip full of readmes and preview renders contributes its models and leaves
/// the rest on disk where it was.
@MainActor
enum ArchiveImport {

    /// Extensions this expands. Kept beside `LibraryImport.kinds`, which is
    /// what it expands them FOR.
    ///
    /// `zip` goes through this app's own reader, which lists the members and
    /// has them checked BEFORE anything is written. The rest go through
    /// libarchive — `bsdtar`, which macOS ships — because nothing here can
    /// read a RAR or a 7-Zip directory and a model pack arrives as one about
    /// as often as it arrives as a zip.
    nonisolated static let kinds: Set<String> = ["zip", "rar", "7z", "tgz", "gz"]

    /// What comes out of a pack that is worth keeping and is not a model.
    ///
    /// A short list on purpose. A PDF is the assembly instructions or the
    /// colour guide; the rest of what a creator pack holds — licence text,
    /// gallery images the thumbnailer has already taken its own copy of, a
    /// slicer's config leavings — is not something a shop opens beside a
    /// print, and keeping it would be hoarding rather than filing.
    nonisolated static let documentKinds: Set<String> = ["pdf"]

    /// What else a pack carries that the import plan reads beside its models:
    /// the creator's renders (a model's photos) and short notes (a print's
    /// settings, the readme). The plan decides what each is for, exactly as it
    /// does for the same files in a folder (#3043 review).
    nonisolated static let pictureKinds: Set<String> = ["png", "jpg", "jpeg", "webp", "gif", "heic"]
    nonisolated static let noteKinds: Set<String> = ["txt", "md"]

    /// The most all the archives of ONE import may unpack to, together. Each is
    /// held to `unpackedBudget`; a folder of forty packs is held to this.
    nonisolated static let importBudget = 2 * 1024 * 1024 * 1024

    /// Formats opened by libarchive rather than by the zip reader.
    static let byLibarchive: Set<String> = ["rar", "7z", "tgz", "gz"]

    /// What a LOCAL import may be.
    ///
    /// The shared rule's own cap is the intake route's — thirty-two megabytes,
    /// sized for a stranger posting a file over HTTP. A pack the shop already
    /// has on its disk is not that: they run to hundreds of megabytes, and
    /// refusing one as "too large" when it is sitting in Downloads reads as
    /// the app being broken. A gigabyte is the read budget the library already
    /// works to elsewhere.
    static let localBudget = 1024 * 1024 * 1024

    /// The most an archive may become once opened.
    ///
    /// Checked AS IT UNPACKS rather than from a declared size, because nothing
    /// here can read these directories to be told one — and because a bomb
    /// lies in its own headers anyway. The same figure `lib/upload-scan.js`
    /// uses for the archives it can list.
    nonisolated static let unpackedBudget = 512 * 1024 * 1024

    enum Failure: Error, CustomStringConvertible {
        case refused(String, reason: String)
        case unreadable(String, any Error)
        case noModels(String)

        var description: String {
            switch self {
            case .refused(let name, let reason):
                // The reason is the shared rule's own word for it, said plainly.
                let said: String
                switch reason {
                case "unsafe-path":      said = "it names a file outside itself"
                case "expands-too-far":  said = "it expands to far more than it weighs"
                case "too-many-parts":   said = "it holds more files than an archive of models should"
                case "too-large":        said = "it is larger than this will open"
                case "not-what-it-says": said = "it is not actually a zip"
                case "empty":            said = "it is empty"
                default:                 said = reason
                }
                return "\(name) was not opened: \(said)."
            case .unreadable(let name, let why):
                return "Could not read \(name): \(why)"
            case .noModels(let name):
                return "\(name) holds no models Khayt can read."
            }
        }
    }

    /// What came out, and where it went.
    struct Expanded {
        /// The models, in a scratch directory the caller is expected to consume.
        let models: [URL]
        /// ── THE GUIDES, WHICH USED TO BE THROWN AWAY ──────────────────────
        ///
        /// This walked the extracted archive keeping only files whose
        /// extension is in `LibraryImport.kinds`, and then deleted the
        /// scratch. So a creator pack's assembly instructions and its colour
        /// guide — the two pieces of paper a shop actually needs beside the
        /// print — were extracted, ignored and deleted, silently, on every
        /// import. Nothing said so and nothing was left to find.
        ///
        /// Documents only. Not "everything that is not a model": an archive
        /// also holds licence text, thumbnails and a slicer's own leavings,
        /// and hoarding those would fill a shop's vault with rubbish it
        /// cannot read.
        let documents: [URL]
        /// The renders and notes beside them, for the import plan (never imported on their own).
        var extras: [URL] = []
        /// What landed on the disk, in bytes: counted against the whole import's budget.
        var bytes: Int = 0
        /// The scratch directory itself, so the caller can clear it up.
        let scratch: URL
        /// What the archive was called, without its extension — the natural
        /// group for everything that came out of it.
        let group: String
    }

    /// Open an archive and put the models in it somewhere the importer can take
    /// them from.
    ///
    /// Throws rather than returning an empty list when the archive is refused:
    /// a shop that dropped a zip in and got nothing back deserves the sentence
    /// saying why, and "no models" and "this looked like a zip bomb" are not
    /// the same outcome.
    /// `quietIfEmpty`: an archive FOUND in a chosen folder, not chosen itself.
    /// One holding no models is passed over without the engine's scan, and
    /// says nothing (a Downloads folder is full of zips that are not prints).
    static func expand(_ url: URL, engine: KhaytEngine, quietIfEmpty: Bool = false) async throws -> Expanded {
        let name = url.lastPathComponent
        let ext = url.pathExtension.lowercased()
        if byLibarchive.contains(ext) {
            return try await expandWithLibarchive(url, ext: ext, engine: engine)
        }

        // The directory read OFF the main actor: a big pack's central directory
        // is thousands of entries, and a folder of them froze the window.
        let listed = await PinWork.run { () -> Result<[Zip.Entry], Error> in Result { try Zip.entries(of: url) } }
        let entries: [Zip.Entry]
        do { entries = try listed.get() }
        catch { throw Failure.unreadable(name, error) }
        if quietIfEmpty, !entries.contains(where: { LibraryImport.kinds.contains(($0.name as NSString).pathExtension.lowercased()) }) {
            throw Failure.noModels(name)
        }

        let size = (try? FileManager.default
            .attributesOfItem(atPath: url.path)[.size] as? Int) .flatMap { $0 } ?? 0

        // THE SHARED RULE DECIDES, not this file. Both apps refuse the same
        // archives for the same reasons, and the reasons have tests.
        let facts = entries.map { e in
            JSONValue.object([
                "name": .string(e.name),
                "size": .number(Double(e.size)),
                "compressedSize": .number(Double(e.compressedSize)),
            ])
        }
        let verdict = try await engine.scanUpload(ext: "zip", size: size,
                                                  header: header(of: url), entries: facts,
                                                  maxBytes: localBudget)
        guard verdict.ok else {
            throw Failure.refused(name, reason: verdict.reason ?? "refused")
        }

        // The models, and the documents that belong beside them. `Zip.entries`
        // reports directories too, and a zip from a model site is mostly
        // licence text and render previews.
        func usable(_ e: Zip.Entry) -> Bool {
            !e.name.hasSuffix("/")
                // A __MACOSX/._foo.stl resource fork is not a model; it is four
                // hundred bytes of Finder metadata wearing a model's name.
                && !e.name.hasPrefix("__MACOSX/")
                && !(e.name as NSString).lastPathComponent.hasPrefix("._")
                // A symbolic link is never a model, followed or not: written
                // out it would be a file holding a path, wearing a model's
                // name. Nor is a member that cannot be read without a password.
                && !e.isSymlink && !e.isEncrypted
        }
        // NOT named `ext`: the archive's own extension is already in scope
        // under that name, and shadowing it here compiles as a call to a String.
        func suffix(_ e: Zip.Entry) -> String { (e.name as NSString).pathExtension.lowercased() }
        let wanted = entries.filter { usable($0) && LibraryImport.kinds.contains(suffix($0)) }
        // THE GUIDES, which this used to extract and delete — see `Expanded`.
        let papers = entries.filter { usable($0) && Self.documentKinds.contains(suffix($0)) }
        // The renders and notes the plan reads beside the models.
        let beside = entries.filter { usable($0) && (Self.pictureKinds.contains(suffix($0)) || Self.noteKinds.contains(suffix($0))) }
        guard !wanted.isEmpty else { throw Failure.noModels(name) }

        let scratch = FileManager.default.temporaryDirectory
            .appending(path: "\(scratchPrefix)\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)

        // Written OFF the main actor, each member at its own path inside the
        // scratch folder (`unpackedPath`), so a zipped collection is planned
        // exactly as the same collection in a folder: thirty models stay
        // thirty, and two `body.stl` in two folders stay two (#3043 review).
        let written = await PinWork.run { () -> (models: [URL], papers: [URL], extras: [URL], bytes: Int) in
            var models: [URL] = [], papersOut: [URL] = [], extras: [URL] = []
            var bytes = 0
            for entry in wanted + papers + beside {
                guard let dest = Self.unpackedPath(entry.name, in: scratch) else { continue }
                // Bounded by what the scan allowed the whole archive to unpack to,
                // on BOTH sizes (`Zip.data` checks each before reading).
                guard let data = try? Zip.data(of: entry, in: url, limit: Self.unpackedBudget) else { continue }
                do {
                    try FileManager.default.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try data.write(to: dest, options: .withoutOverwriting)
                } catch { continue }
                bytes += data.count
                let kind = dest.pathExtension.lowercased()
                if Self.documentKinds.contains(kind) { papersOut.append(dest) }
                else if LibraryImport.kinds.contains(kind) { models.append(dest) }
                else { extras.append(dest) }
            }
            return (models, papersOut, extras, bytes)
        }
        guard !written.models.isEmpty else {
            try? FileManager.default.removeItem(at: scratch)
            throw Failure.noModels(name)
        }

        return Expanded(models: written.models, documents: written.papers, extras: written.extras, bytes: written.bytes,
                        scratch: scratch, group: url.deletingPathExtension().lastPathComponent)
    }

    /// Every scratch folder this app unpacks into starts with this, so one
    /// left behind (the app quit mid-import) is found and swept at launch.
    nonisolated static let scratchPrefix = "khayt-archive-"

    /// Scratch folders older than a day: an import that ended cleaned its own,
    /// so these are what a quit or a crash left behind.
    nonisolated static func sweepStaleScratch(in dir: URL = FileManager.default.temporaryDirectory,
                                              olderThan age: TimeInterval = 86_400, now: Date = Date()) {
        // lock: system — removes only Khayt's own archive scratch folders in the temporary directory, never the book or the shop's files.
        let names = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        for url in names where url.lastPathComponent.hasPrefix(scratchPrefix) {
            let when = (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? now
            if now.timeIntervalSince(when) > age { try? FileManager.default.removeItem(at: url) }
        }
    }

    /// Where a member is written inside `scratch`: its own relative path, each
    /// part a plain name — never absolute, never `..`, never empty — and the
    /// result still inside `scratch`. Nil refuses the member. A member already
    /// written under that path (an archive may name one twice) keeps the first.
    nonisolated static func unpackedPath(_ member: String, in scratch: URL) -> URL? {
        guard !member.hasPrefix("/"), !member.hasPrefix("\\") else { return nil }
        var parts: [String] = []
        for raw in member.split(separator: "/", omittingEmptySubsequences: true).map(String.init) {
            if raw == "." { continue }
            guard raw != "..", !raw.contains("\\"), !raw.contains("\0") else { return nil }
            parts.append(raw)
        }
        guard !parts.isEmpty else { return nil }
        let dest = parts.reduce(scratch) { $0.appending(path: $1) }.standardizedFileURL
        let base = scratch.standardizedFileURL.path
        guard dest.path.hasPrefix(base.hasSuffix("/") ? base : base + "/") else { return nil }
        guard !FileManager.default.fileExists(atPath: dest.path) else { return nil }
        return dest
    }

    // MARK: - RAR, 7-Zip and gzipped tar, through libarchive

    /// Opened by `bsdtar`, which macOS ships — libarchive, and no dependency
    /// this app has to carry.
    ///
    /// ── WHY IT UNPACKS FIRST AND CHECKS AS IT GOES ────────────────────────
    ///
    /// The zip path lists the members and has them judged before a byte is
    /// written, which is the better order. Nothing here can read a RAR or a
    /// 7-Zip directory, and `bsdtar` has no machine-readable listing — a
    /// long-format table parsed by column breaks on the first file name with
    /// two spaces in it.
    ///
    /// So the budget is enforced on what LANDS. That is a stronger promise
    /// than the declared sizes the zip path trusts: an archive that lies about
    /// its contents cannot lie about what it wrote to the disk. It is cut off
    /// mid-way and the scratch directory goes with it.
    private static func expandWithLibarchive(_ url: URL, ext: String,
                                             engine: KhaytEngine) async throws -> Expanded {
        let name = url.lastPathComponent
        let size = (try? FileManager.default
            .attributesOfItem(atPath: url.path)[.size] as? Int).flatMap { $0 } ?? 0

        // The name and the size are still the shared rule's to judge, and the
        // magic number is what stops a `.rar` that is really something else.
        let verdict = try await engine.scanUpload(ext: ext, size: size,
                                                  header: header(of: url),
                                                  maxBytes: localBudget)
        guard verdict.ok else {
            throw Failure.refused(name, reason: verdict.reason ?? "refused")
        }

        let scratch = URL(fileURLWithPath: NSTemporaryDirectory())
            .appending(path: "\(scratchPrefix)\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)

        // `-x` extracts, `-f` names the archive, `-C` puts it in the scratch.
        // No `-v`: nothing reads the output.
        //
        // NO `-P`, ever. Without it libarchive strips a leading `/`, refuses a
        // member whose path holds `..`, and refuses to write THROUGH a symlink
        // the archive planted earlier — the three ways a pack writes outside
        // the scratch directory. A symlink member itself still lands (as a
        // link); the walk below is what refuses to treat one as a model. The
        // `--no-*` flags are already the default for a non-root user and are
        // spelled out so that stays true if this ever runs as somebody else:
        // no owners, no set-id bits, no ACLs, flags or extended attributes
        // from a stranger's archive.
        let arguments = ["-x", "-f", url.path, "-C", scratch.path,
                         "--no-same-owner", "--no-same-permissions", "--no-acls",
                         "--no-fflags", "--no-xattrs", "--no-mac-metadata"]
        // OFF THE MAIN ACTOR, both pipes drained (a pack of ten thousand bad
        // members fills stderr), and watched while it runs: a bomb is stopped
        // part way rather than after it has filled the disk.
        //
        // ON ITS OWN DISPATCH QUEUE, not in a detached task. `BoundedProcess`
        // waits on the calling thread for up to `tarPatience` — ten minutes —
        // and a detached task runs on the cooperative pool every async task in
        // the app shares (one thread per core). A slow archive held one of
        // them blocked the whole time; a few at once starved the app. The
        // caller waits on a continuation instead, which holds no thread.
        let ran: BoundedProcess.Outcome
        do {
            ran = try await withCheckedThrowingContinuation {
                (done: CheckedContinuation<BoundedProcess.Outcome, Error>) in
                Self.tarQueue.async {
                    done.resume(with: Result {
                        try BoundedProcess.run("/usr/bin/tar", arguments, timeout: Self.tarPatience,
                                               keepOut: 0, every: 0.4,
                                               watch: { tooMuch(under: scratch) })
                    })
                }
            }
        } catch {
            try? FileManager.default.removeItem(at: scratch)
            throw Failure.unreadable(name, error)
        }
        let stopped = ran.stopped
        let said = String(decoding: ran.stderr, as: UTF8.self)

        if stopped || tooMuch(under: scratch) {
            try? FileManager.default.removeItem(at: scratch)
            throw Failure.refused(name, reason: "too-big-unpacked")
        }
        guard !ran.timedOut, ran.status == 0 else {
            try? FileManager.default.removeItem(at: scratch)
            // libarchive's own sentence, which names the format it could not
            // read — far more use than "could not open".
            throw Failure.refused(name, reason: ran.timedOut ? "unreadable"
                                  : said.isEmpty ? "unreadable" : Self.oneLine(said))
        }

        // The models, wherever they ended up. The group is the archive's own
        // name, as it is for a zip.
        var models: [URL] = []
        var documents: [URL] = []
        var extras: [URL] = []
        var bytes = 0
        let walker = FileManager.default.enumerator(at: scratch,
                                                    includingPropertiesForKeys: Self.fileKeys + [.fileSizeKey],
                                                    options: [.skipsHiddenFiles])
        while let next = walker?.nextObject() as? URL {
            // A REGULAR FILE INSIDE THE SCRATCH, or it is not ours to import.
            // A pack can carry `dragon.stl` as a symlink to the shop's own book,
            // an SSH key or `/dev/zero`, and a name-only walk took it for a
            // model: hashed (for ever, on `/dev/zero`), copied into the vault
            // and uploaded to the shop's bucket.
            guard Self.isOwnRegularFile(next, under: scratch) else { continue }
            let ext = next.pathExtension.lowercased()
            if LibraryImport.kinds.contains(ext) {
                models.append(next)
            } else if Self.documentKinds.contains(ext) {
                documents.append(next)
            } else if Self.pictureKinds.contains(ext) || Self.noteKinds.contains(ext) {
                extras.append(next)
            }
            bytes += (try? next.resourceValues(forKeys: [.fileSizeKey]).fileSize).flatMap { $0 } ?? 0
        }
        guard !models.isEmpty else {
            try? FileManager.default.removeItem(at: scratch)
            throw Failure.noModels(name)
        }
        return Expanded(models: models.sorted {
            $0.path.localizedStandardCompare($1.path) == .orderedAscending
        }, documents: documents.sorted {
            $0.path.localizedStandardCompare($1.path) == .orderedAscending
        }, extras: extras, bytes: bytes, scratch: scratch,
           // The archive's own name, decorations stripped — and its bare name
           // if the rule finds nothing in it worth calling a group. Spelled
           // as a person would (`ImportGrouping.display`): a zip is how a
           // site hands a model over, and `drybox-model_files` or
           // `holder+stand_stls` is the site's spelling, not the shop's.
           group: ImportGrouping.display(ImportGrouping.meaningful((name as NSString).deletingPathExtension)
               ?? (name as NSString).deletingPathExtension))
    }

    /// How long `bsdtar` may take. Ten minutes is far past anything the
    /// unpacked budget can hold; it exists so an archive that stalls the
    /// reader cannot keep a process (and an import) waiting for ever.
    nonisolated static let tarPatience: TimeInterval = 600

    /// Where tar is waited on: a GCD queue, so the blocking wait never sits on
    /// a cooperative-pool thread. Concurrent, so two archives do not queue
    /// behind each other.
    nonisolated static let tarQueue = DispatchQueue(label: "app.khayt.archive-import.tar",
                                                    qos: .userInitiated, attributes: .concurrent)

    nonisolated static let fileKeys: [URLResourceKey] = [.isRegularFileKey, .isSymbolicLinkKey]

    /// A regular file — not a symlink, device, pipe or directory — whose real
    /// path is inside `root`. `URLResourceValues` describe the item itself
    /// (lstat), so a symlink reads as a symlink and not as what it points at.
    nonisolated static func isOwnRegularFile(_ url: URL, under root: URL) -> Bool {
        guard let v = try? url.resourceValues(forKeys: Set(fileKeys)),
              v.isRegularFile == true, v.isSymbolicLink != true else { return false }
        let base = root.resolvingSymlinksInPath().standardizedFileURL.path
        let real = url.resolvingSymlinksInPath().standardizedFileURL.path
        return real.hasPrefix(base.hasSuffix("/") ? base : base + "/")
    }

    /// What has landed so far, in bytes.
    /// The most files an archive may unpack to: `lib/upload-scan.js`
    /// MAX_ENTRIES, the figure the scan holds a zip it can list to. A pack of
    /// a million empty files cost nothing in bytes and a million inodes, and
    /// the watcher walked all of them twice a second (beta.40 full review).
    nonisolated static let mostFiles = 2048

    /// Past the byte budget or the file count. Stops walking at whichever it
    /// passes first, so a huge tree costs one bounded walk, not a full one.
    nonisolated static func tooMuch(under dir: URL) -> Bool {
        var total = 0
        var files = 0
        let walker = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: [.fileSizeKey])
        while let next = walker?.nextObject() as? URL {
            files += 1
            if files > mostFiles { return true }
            total += (try? next.resourceValues(forKeys: [.fileSizeKey]).fileSize).flatMap { $0 } ?? 0
            if total > unpackedBudget { return true }
        }
        return false
    }

    /// libarchive's complaint, on one line.
    private static func oneLine(_ s: String) -> String {
        s.split(whereSeparator: \.isNewline).first.map(String.init)?
            .trimmingCharacters(in: .whitespaces) ?? "unreadable"
    }

    /// The first bytes, as hex — what the shared rule checks the name against.
    private static func header(of url: URL) -> String {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return "" }
        defer { try? handle.close() }
        let head = (try? handle.read(upToCount: 16)) ?? Data()
        return head.map { String(format: "%02x", $0) }.joined()
    }
}
