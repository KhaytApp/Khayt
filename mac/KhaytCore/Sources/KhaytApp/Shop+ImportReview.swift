import Foundation
import KhaytCore

/// THE PARTS OF ONE PRINT, asked before anything is written (Turki, Dec 4:
/// "even though some folders contained multiple parts for a single print
/// they were added as independent parts").
///
/// The rule is `lib/import-grouping.js`, the desktop's too. This is the Mac's
/// half: walk the chosen folders for EVERY file (models, pictures, notes,
/// documents), plan from names, show the review sheet when the plan needs it
/// (Figma p36 A), and write what the shop chose. A plan with nothing to
/// combine, group or ask goes the way an import always went (frame E).
struct ImportReview: Identifiable, Sendable {
    let id = UUID()
    let plan: ImportPlanner.Plan
    /// The chosen folder's parent: every path in the plan is relative to it.
    let base: URL
    /// What the shop chose, for the sheet's header ("in “Downloads”").
    let folder: String
    let fileCount: Int
    /// Where the answers are remembered: the folder and its file set.
    let rememberKey: String
    /// Group key → `combine` | `separate`; a collection's key is
    /// `collection:<group path>`.
    var choices: [String: String]
    /// Group key → the name the shop typed.
    var names: [String: String]

    static func collectionKey(_ path: String) -> String { "collection:" + path }

    /// What this group will be: the shop's answer, else Combine when sure,
    /// Keep separate when not (`choiceOf` in the lib).
    func choice(_ g: ImportPlanner.Group) -> String {
        if let c = choices[g.key], c == "combine" || c == "separate" { return c }
        return g.confidence == "unsure" ? "separate" : "combine"
    }

    /// A version group: "versions" (as before: each a model, stacked as
    /// versions of one) or "separate" (each a model, not stacked).
    func versionChoice(_ g: ImportPlanner.Group) -> String {
        choices[g.key] == "separate" ? "separate" : "versions"
    }

    func keepsCollection(_ path: String?) -> Bool {
        guard let path else { return false }
        return choices[Self.collectionKey(path)] != "separate"
    }
    func name(_ g: ImportPlanner.Group) -> String {
        let typed = (names[g.key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return typed.isEmpty ? g.name : typed
    }
    /// The collections the plan makes, each once, in plan order.
    var collections: [String] {
        var seen: Set<String> = []
        return plan.groups.compactMap(\.groupPath).filter { seen.insert($0).inserted }
    }
    /// Models the import makes with these answers — live on the sheet.
    var modelCount: Int {
        plan.groups.reduce(0) { n, g in
            switch g.kind {
            case "single": return n + 1
            case "variants": return n + g.files.count
            default: return n + (choice(g) == "combine" ? 1 : g.files.count)
            }
        }
    }
}

/// How each planned group is written.
enum ImportRoute: Equatable, Sendable {
    /// One file, one record — as every import was.
    case asToday(path: String, group: String?, unit: String)
    /// One record whose files are all of these. `whole`: the parts that are
    /// the assembled print, marked so on the record (`Group.whole`).
    case combined(key: String, name: String, files: [String], pictures: [String], notes: [String],
                  group: String?, unit: String, whole: [String])
    /// One record each; the group's pictures and short notes go with the
    /// FIRST (#3016 review: kept separate, they were dropped).
    case separate(files: [String], group: String?, unit: String, pictures: [String], notes: [String])
    /// One record each, then one stack; pictures and notes with the first.
    case variants(files: [String], group: String?, unit: String, pictures: [String], notes: [String])
}

extension Shop {

    /// The routes for a review the shop answered. Pure: the sheet's answer
    /// in, what gets written out.
    nonisolated static func importRoutes(_ r: ImportReview) -> [ImportRoute] {
        var out: [ImportRoute] = []
        for g in r.plan.groups {
            let collection = r.keepsCollection(g.groupPath) ? g.groupPath : nil
            switch g.kind {
            case "single":
                out.append(.asToday(path: g.files[0], group: collection, unit: g.unit))
            case "variants" where r.versionChoice(g) == "separate":
                // Kept separate (follow-up 8): each its own model, not stacked,
                // filed under the group's name like any kept-separate group.
                let under = [collection, r.name(g)].compactMap { $0 }.joined(separator: "/")
                out.append(.separate(files: g.files, group: under, unit: g.unit,
                                     pictures: g.pictures, notes: g.notes))
            case "variants":
                out.append(.variants(files: g.files, group: collection, unit: g.unit,
                                     pictures: g.pictures, notes: g.notes))
            default:
                if r.choice(g) == "combine" {
                    out.append(.combined(key: g.key, name: r.name(g), files: g.files, pictures: g.pictures,
                                         notes: g.notes, group: collection, unit: g.unit, whole: g.whole))
                } else {
                    // Kept separate: each file its own model, filed under the
                    // folder as an import always filed them.
                    let under = [collection, r.name(g)].compactMap { $0 }.joined(separator: "/")
                    out.append(.separate(files: g.files, group: under, unit: g.unit,
                                         pictures: g.pictures, notes: g.notes))
                }
            }
        }
        return out
    }

    // MARK: The sheet

    /// Show the review and wait for the shop. Nil: Cancel — nothing is added.
    func askImportReview(_ review: ImportReview) async -> ImportReview? {
        await withCheckedContinuation { (answer: CheckedContinuation<ImportReview?, Never>) in
            importReviewAnswer?.resume(returning: nil)
            importReviewAnswer = answer
            pendingImportReview = review
        }
    }

    /// The sheet's answer (Import with the choices, or nil for Cancel / Esc).
    func answerImportReview(_ review: ImportReview?) {
        pendingImportReview = nil
        let waiting = importReviewAnswer
        importReviewAnswer = nil
        waiting?.resume(returning: review)
    }

    // MARK: Remembered answers (per computer, never synced)

    nonisolated static let importChoicesKey = "KhaytImportChoices"

    func rememberedImportChoices(_ key: String, defaults: UserDefaults = .standard) -> [String: String] {
        (defaults.dictionary(forKey: Self.importChoicesKey)?[key] as? [String: String]) ?? [:]
    }

    nonisolated static let importChoicesAtKey = "KhaytImportChoicesAt"
    nonisolated static let importChoicesKept = 200

    func rememberImportChoices(_ review: ImportReview, defaults: UserDefaults = .standard, now: Date = Date()) {
        var all = defaults.dictionary(forKey: Self.importChoicesKey) ?? [:]
        var at = (defaults.dictionary(forKey: Self.importChoicesAtKey) as? [String: Double]) ?? [:]
        all[review.rememberKey] = review.choices
        at[review.rememberKey] = now.timeIntervalSince1970
        // A shop that imports every day for years does not need every folder
        // it ever imported remembered: the newest 200, BY WHEN they were
        // answered (an entry from before the dates were kept is oldest), and
        // never the one just saved (#3016 review: the keys' hash order could
        // evict it).
        if all.count > Self.importChoicesKept {
            let oldest = all.keys.filter { $0 != review.rememberKey }
                .sorted { (at[$0] ?? 0, $0) < (at[$1] ?? 0, $1) }
                .prefix(all.count - Self.importChoicesKept)
            for k in oldest { all[k] = nil; at[k] = nil }
        }
        defaults.set(all, forKey: Self.importChoicesKey)
        defaults.set(at, forKey: Self.importChoicesAtKey)
    }

    // MARK: Walking for the plan

    /// Every regular file under the chosen folders (models, pictures, notes,
    /// documents), relative to the first chosen folder's parent. Names and
    /// sizes only — nothing is read. Off the main thread (`PinWork`).
    /// An archive, unpacked for the import: where its plan names start (the
    /// archive's own path from the base, without its extension — "its
    /// unpacked folder's name", lib/import-grouping.js), the scratch folder,
    /// and what came out of it.
    struct UnpackedArchive: Sendable {
        let prefix: String
        let scratch: URL
        let files: [URL]
    }

    /// The plan's names: every file under the chosen folders relative to their
    /// parent, and every file out of an archive under the archive's own name
    /// (`members`: such a name → the scratch file), so a zipped print is
    /// planned like the same print in a folder (follow-up 7).
    nonisolated static func importNames(_ chosen: [URL], skippingAll roots: [String],
                                        archives: [UnpackedArchive] = []) -> (base: URL, files: [ImportPlanner.File], members: [String: URL])? {
        let dirs = chosen.filter { (try? $0.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true }
        guard let first = dirs.first ?? (archives.isEmpty ? nil : chosen.first) else { return nil }
        let base = first.deletingLastPathComponent().standardizedFileURL
        let prefix = base.path.hasSuffix("/") ? base.path : base.path + "/"
        let vaults = roots.filter { !$0.isEmpty }.map { URL(fileURLWithPath: $0).standardizedFileURL.path }
        var out: [ImportPlanner.File] = []
        for dir in dirs where dir.deletingLastPathComponent().standardizedFileURL.path == base.path {
            let walker = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: LibraryImport.fileKeys + [.fileSizeKey],
                                                        options: [.skipsHiddenFiles, .skipsPackageDescendants])
            while let next = walker?.nextObject() as? URL {
                let path = next.standardizedFileURL.path
                if vaults.contains(where: { path == $0 || path.hasPrefix($0 + "/") }) { walker?.skipDescendants(); continue }
                // A regular file the way the import itself tests one: a symbolic
                // link is not one (`LibraryImport.isRegularFile`).
                guard path.hasPrefix(prefix), LibraryImport.isRegularFile(next) else { continue }
                let size = (try? next.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                out.append(.init(path: String(path.dropFirst(prefix.count)), size: Double(size)))
            }
        }
        var members: [String: URL] = [:]
        for archive in archives {
            let scratch = archive.scratch.standardizedFileURL.path
            let head = scratch.hasSuffix("/") ? scratch : scratch + "/"
            for file in archive.files {
                let path = file.standardizedFileURL.path
                guard path.hasPrefix(head) else { continue }
                let rel = archive.prefix + "/" + String(path.dropFirst(head.count))
                guard members[rel] == nil else { continue }
                let size = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                out.append(.init(path: rel, size: Double(size)))
                members[rel] = file.standardizedFileURL
            }
        }
        return (base, out, members)
    }

    /// The archives under the chosen folders (not the chosen archives
    /// themselves), skipping the library's own folders and hidden ones.
    nonisolated static func archivesUnder(_ chosen: [URL], skippingAll roots: [String]) -> [URL] {
        let vaults = roots.filter { !$0.isEmpty }.map { URL(fileURLWithPath: $0).standardizedFileURL.path }
        var out: [URL] = []
        for dir in chosen where (try? dir.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true {
            let walker = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: LibraryImport.fileKeys,
                                                        options: [.skipsHiddenFiles, .skipsPackageDescendants])
            while let next = walker?.nextObject() as? URL {
                let path = next.standardizedFileURL.path
                if vaults.contains(where: { path == $0 || path.hasPrefix($0 + "/") }) { walker?.skipDescendants(); continue }
                if ArchiveImport.kinds.contains(next.pathExtension.lowercased()), LibraryImport.isRegularFile(next) {
                    out.append(next.standardizedFileURL)
                }
            }
        }
        return out
    }

    /// An archive's plan name: its path from `base`, without its extension;
    /// its own name when it is not under `base`.
    nonisolated static func archivePrefix(_ archive: URL, base: URL) -> String {
        let path = archive.standardizedFileURL.deletingPathExtension().path
        let head = base.standardizedFileURL.path.hasSuffix("/") ? base.standardizedFileURL.path : base.standardizedFileURL.path + "/"
        return path.hasPrefix(head) ? String(path.dropFirst(head.count)) : archive.deletingPathExtension().lastPathComponent
    }

    // MARK: Writing what was chosen

    /// Tests only: stands in for the part copy, so a copy that arrives
    /// corrupted can be made to happen. Nil in the app.
    nonisolated(unsafe) static var importCopyForTests: ((URL, URL) throws -> Void)?

    /// What the library already holds, as an import judges a part.
    struct ImportKnown: Equatable, Sendable {
        /// Models that are ONE file — imported on their own, earlier. A part
        /// with one of these hashes is left out: it is already a model.
        var own: Set<String> = []
        /// Parts of a model made of several, hash → that part's vault file. A
        /// part with one of these is SHARED: the new model gets its own copy,
        /// cloned from the vault (no extra space on APFS).
        var shared: [String: URL] = [:]
        var all: Set<String> { own.union(shared.keys) }
    }

    /// The library as `ImportKnown`. A hash that is both a model of its own and
    /// a part of another counts as its own model.
    func libraryKnown() -> ImportKnown {
        var known = ImportKnown()
        let root = libraryRoots.map { URL(fileURLWithPath: $0.primary) }
        for f in files {
            guard case .object(let rec)? = row(for: f.id) else { if let h = f.contentHash { known.own.insert(h) }; continue }
            let parts: [[String: JSONValue]] = { if case .array(let a)? = rec["files"] { return a.compactMap { if case .object(let o) = $0 { return o }; return nil } }; return [] }()
            if parts.count <= 1 {
                if let h = f.contentHash { known.own.insert(h) }
                if let h = parts.first.flatMap({ Shop.plainString($0["contentHash"]) }) { known.own.insert(h) }
                continue
            }
            let dir = root.map { $0.appending(path: LibraryLocation.itemDirName(f.id)) }
            for (i, part) in parts.enumerated() {
                // The first part's hash is the record's own (`contentHash`).
                guard let h = Shop.plainString(part["contentHash"]) ?? (i == 0 ? f.contentHash : nil),
                      let name = Shop.plainString(part["filename"]), let dir else { continue }
                known.shared[h] = dir.appending(path: name)
            }
        }
        for h in known.own { known.shared[h] = nil }
        return known
    }

    /// Every hash the library holds (models of their own and parts).
    func libraryHashes() -> Set<String> { libraryKnown().all }

    /// What one combined print came to.
    enum CombinedOutcome: Equatable, Sendable {
        /// `added`: each part it brought in, hash → its new vault file, so the
        /// rest of the import shares it. `known`: parts left out because they
        /// are models of their own already (names). `twice`: the same file
        /// twice in this folder (names, kept once). `shared`: parts the model
        /// shares with another (copied from the vault).
        case made(id: String, trashed: [URL], added: [String: URL], known: [String], twice: [String], shared: Int)
        /// Every part is already a model of its own: nothing written or moved.
        case duplicate(String)
    }

    /// One combined print, ALL OR NOTHING, judged PART BY PART (#3016 reviews).
    ///
    /// 1. Every part is hashed first. A second copy of a file in the group is
    ///    kept once ("the same file twice in this folder"). A part that is a
    ///    MODEL OF ITS OWN already is left out, named, and never moved. A part
    ///    of ANOTHER combined model is included — the same base in two kits
    ///    belongs to both — as its own copy, cloned from that model's vault
    ///    file. When no part is new, the group is a duplicate.
    /// 2. The first part left is prepared as any import prepares one.
    /// 3. The others are copied into its vault folder and read back against
    ///    their hash: a shared one from the vault copy, else from the source
    ///    (the vault copy missing, or changed since); never from a copy that
    ///    does not match. A part neither gives, or that does not arrive
    ///    intact, fails the WHOLE group by name; the folder and copies go.
    /// 4. One record, ONE write; a refused write removes the folder.
    /// 5. Only then, in move mode, the originals brought in go to the Trash.
    func importCombined(_ files: [URL], name: String, group: String?, pictures: [URL], notes: [URL],
                        unit: String, keepOriginal: Bool, whole: Set<String> = [],
                        known: ImportKnown, nameOfExisting: (String) -> String?) async throws -> CombinedOutcome {
        // lock: callers — addModelsToLibrary
        guard let build = source.build, let roots = libraryRoots, let engine else { throw LibraryImport.Failure.noLibrary }
        guard !files.isEmpty else { throw LibraryImport.Failure.failed("no files") }
        let hashed: [(URL, String?)] = await PinWork.run { files.map { ($0, try? LibraryImport.contentHash(of: $0)) } }
        if let unread = hashed.first(where: { $0.1 == nil }) {
            throw LibraryImport.Failure.failed("could not read " + unread.0.lastPathComponent)
        }
        var seen: Set<String> = []
        var included: [(url: URL, hash: String, vault: URL?)] = []
        var ownNames: [String] = [], twice: [String] = []
        for (url, h) in hashed {
            guard let h else { continue }
            if !seen.insert(h).inserted { twice.append(url.lastPathComponent); continue }
            if known.own.contains(h) { ownNames.append(url.lastPathComponent); continue }
            included.append((url, h, known.shared[h]))
        }
        // Nothing NEW: every part is already a model of its own or a part of
        // another — the same kit again, a duplicate (#3016: two identical
        // folders make one model). Sharing applies only beside a new part.
        guard let first = included.first, included.contains(where: { $0.vault == nil }) else {
            return .duplicate(hashed.compactMap(\.1).lazy.compactMap(nameOfExisting).first ?? name)
        }
        let libraryRoot = URL(fileURLWithPath: roots.primary)
        let made: LibraryImport.Prepared
        do {
            made = try await LibraryImport.prepare(first.url, libraryRoot: libraryRoot, knownHashes: known.own,
                                                   nameOfExisting: nameOfExisting, engine: engine,
                                                   group: group, title: name, photos: pictures)
        } catch LibraryImport.Failure.alreadyHere(let existing) {
            return .duplicate(existing)
        }
        let dir = made.dir
        let firstName = Shop.plainString(Shop.object(made.record["sourceFile"])["filename"])
            ?? Shop.plainString(made.record["filename"]) ?? first.url.lastPathComponent
        let rest = Array(included.dropFirst())
        let copied: (parts: [(URL, JSONValue, String, URL)], failure: String?) = await PinWork.run {
            let fm = FileManager.default
            var out: [(URL, JSONValue, String, URL)] = []
            for (src, hash, vault) in rest {
                let ext = src.pathExtension.lowercased()
                let stem = src.deletingPathExtension().lastPathComponent
                var dest = dir.appending(path: src.lastPathComponent)
                var n = 2
                while fm.fileExists(atPath: dest.path) { dest = dir.appending(path: "\(stem) \(n).\(ext)"); n += 1 }
                // The vault copy first (a clone on APFS: no extra space), then
                // the source. Each read back; one that does not match is gone.
                var arrived = false
                for from in [vault, src].compactMap({ $0 }) {
                    let copy = Shop.importCopyForTests ?? { try fm.copyItem(at: $0, to: $1) }
                    guard (try? copy(from, dest)) != nil else { continue }
                    if (try? LibraryImport.contentHash(of: dest)) == hash { arrived = true; break }
                    try? fm.removeItem(at: dest)
                }
                guard arrived else { return (out, src.lastPathComponent + " did not arrive intact") }
                let size = Double((try? dest.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
                var part: [String: JSONValue] = ["filename": .string(dest.lastPathComponent),
                                                 "originalName": .string(src.lastPathComponent),
                                                 "size": .number(size), "ext": .string(ext),
                                                 "kind": .string(ext.contains("gcode") ? "gcode" : "model"),
                                                 "contentHash": .string(hash)]
                if whole.contains(src.standardizedFileURL.path) { part["whole"] = .bool(true) }
                out.append((src, .object(part), hash, dest))
            }
            return (out, nil)
        }
        if let failure = copied.failure {
            await PinWork.run { try? FileManager.default.removeItem(at: dir) }
            throw LibraryImport.Failure.failed(failure)
        }
        let noteText: String = await PinWork.run { Self.noteText(notes) }
        var record = made.record
        let merged = PrintFileParts.addParts(.object(record), copied.parts.map(\.1))
        var mergedFiles = merged.files
        if case .object(var head)? = mergedFiles.first {
            head["contentHash"] = .string(first.hash)
            if whole.contains(first.url.standardizedFileURL.path) { head["whole"] = .bool(true) }
            mergedFiles[0] = .object(head)
        }
        record["files"] = .array(mergedFiles)
        record["sourceFile"] = mergedFiles.first ?? merged.sourceFile
        if !noteText.isEmpty {
            let had: String = { if case .string(let s)? = record["testedNotes"] { return s }; return "" }()
            record["testedNotes"] = .string(had.isEmpty ? noteText : had + "\n\n" + noteText)
        }
        record["importedFrom"] = .string(unit)
        do {
            try await LibraryImport.write([LibraryImport.Prepared(dir: dir, record: record, added: made.added)],
                                          storeURL: build.storeURL,
                                          owns: { StoreLock.weOwnIt(build) },
                                          whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) })
        } catch {
            await PinWork.run { try? FileManager.default.removeItem(at: dir) }
            throw LibraryImport.Failure.failed(ErrorText.plain(error))
        }
        var trashed: [URL] = []
        if !keepOriginal {
            let brought = included.map(\.url)
            trashed = await PinWork.run {
                brought.filter { (try? FileManager.default.trashItem(at: $0, resultingItemURL: nil)) != nil }
            }
        }
        var added: [String: URL] = [first.hash: dir.appending(path: firstName)]
        for (_, _, hash, dest) in copied.parts { added[hash] = dest }
        return .made(id: made.added.id, trashed: trashed, added: added, known: ownNames, twice: twice,
                     shared: included.filter { $0.vault != nil }.count)
    }

    /// File names for a note: the first five, then "…".
    nonisolated static func listed(_ names: [String]) -> String {
        names.prefix(5).joined(separator: ", ") + (names.count > 5 ? ", …" : "")
    }

    /// The notes as one text: each file's name, then what it says.
    nonisolated static func noteText(_ notes: [URL]) -> String {
        notes.compactMap { url -> String? in
            guard let s = try? String(contentsOf: url, encoding: .utf8) else { return nil }
            let body = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return body.isEmpty ? nil : url.lastPathComponent + "\n" + body
        }.joined(separator: "\n\n")
    }

    /// `importedFrom` for every record an import made as today, in one write:
    /// the unit's path RELATIVE to the import root — a synced record leaves
    /// this computer, and a home folder path is nobody else's business.
    func noteImportedFrom(_ byId: [String: String], notes: [String: String] = [:]) async {
        // lock: callers — addModelsToLibrary
        guard !byId.isEmpty || !notes.isEmpty, let build = source.build else { return }
        let ids = byId, texts = notes
        _ = try? await StoreWriter.updateOffMain(build) { root -> Int in
            var n = 0
            for id in Set(ids.keys).union(texts.keys) {
                if StoreWriter.changeRecord(&root, collection: "printFiles", id: id, change: { rec -> Bool in
                    if let from = ids[id] { rec["importedFrom"] = .string(from) }
                    if let text = texts[id], !text.isEmpty {
                        let had: String = { if case .string(let s)? = rec["testedNotes"] { return s }; return "" }()
                        rec["testedNotes"] = .string(had.isEmpty ? text : had + "\n\n" + text)
                    }
                    return true
                }) == true { n += 1 }
            }
            return n
        }
    }
}
