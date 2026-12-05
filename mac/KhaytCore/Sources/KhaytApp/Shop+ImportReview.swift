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
    nonisolated static func importNames(_ chosen: [URL], skippingAll roots: [String]) -> (base: URL, files: [ImportPlanner.File])? {
        let dirs = chosen.filter { (try? $0.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true }
        guard let first = dirs.first else { return nil }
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
        return (base, out)
    }

    // MARK: Writing what was chosen

    /// Every hash the library holds: each model's own, and each PART of a
    /// model made of several (their `contentHash`), so a part imported once
    /// is known wherever it sits (#3016 re-review).
    func libraryHashes() -> Set<String> {
        var out = Set(files.compactMap(\.contentHash))
        for f in files {
            guard case .object(let rec)? = row(for: f.id), case .array(let parts)? = rec["files"] else { continue }
            for case .object(let part) in parts { if case .string(let h)? = part["contentHash"] { out.insert(h) } }
        }
        return out
    }

    /// What one combined print came to.
    enum CombinedOutcome: Equatable, Sendable {
        /// `hashes`: what each part it brought in hashes to, so the rest of
        /// the import knows them. `known`: parts left out because the library
        /// already had them.
        case made(id: String, trashed: [URL], hashes: [String], known: Int)
        /// Every part is already in the library: nothing written, nothing moved.
        case duplicate(String)
    }

    /// One combined print, ALL OR NOTHING, and judged PART BY PART (#3016
    /// review).
    ///
    /// 1. Every part is hashed first. A part the library already has — the
    ///    shop's own case, parts imported before as separate models — is left
    ///    out and counted, and never moved; so is a second copy of one part
    ///    inside the group. When no part is new, the group is a duplicate.
    /// 2. The first NEW part is prepared as any import prepares one, and is
    ///    the record's file.
    /// 3. The other new parts are copied into that record's vault folder and
    ///    read back against their hash. One that will not copy, or does not
    ///    arrive intact, fails the WHOLE group; the folder and every copy go.
    /// 4. One record, with every new part, the notes and where it came from,
    ///    in ONE write. A write that fails removes the folder and its copies.
    /// 5. Only then, in move mode, the parts brought in go to the Trash.
    func importCombined(_ files: [URL], name: String, group: String?, pictures: [URL], notes: [URL],
                        unit: String, keepOriginal: Bool, whole: Set<String> = [],
                        knownHashes: Set<String>, nameOfExisting: (String) -> String?) async throws -> CombinedOutcome {
        // lock: callers — addModelsToLibrary
        guard let build = source.build, let roots = libraryRoots, let engine else { throw LibraryImport.Failure.noLibrary }
        guard !files.isEmpty else { throw LibraryImport.Failure.failed("no files") }
        // 1. Every part's bytes, before anything is touched.
        let hashed: [(URL, String?)] = await PinWork.run {
            files.map { ($0, try? LibraryImport.contentHash(of: $0)) }
        }
        if let unread = hashed.first(where: { $0.1 == nil }) {
            throw LibraryImport.Failure.failed("could not read " + unread.0.lastPathComponent)
        }
        var seen = knownHashes
        var fresh: [(URL, String)] = []
        var known = 0
        for (url, hash) in hashed {
            guard let hash else { continue }
            if seen.contains(hash) { known += 1; continue }
            seen.insert(hash)
            fresh.append((url, hash))
        }
        guard let (first, _) = fresh.first else {
            let existing = hashed.compactMap(\.1).lazy.compactMap(nameOfExisting).first
            return .duplicate(existing ?? name)
        }
        let libraryRoot = URL(fileURLWithPath: roots.primary)
        // 2. The first new part, prepared as any import prepares one.
        let made: LibraryImport.Prepared
        do {
            made = try await LibraryImport.prepare(first, libraryRoot: libraryRoot, knownHashes: knownHashes,
                                                   nameOfExisting: nameOfExisting, engine: engine,
                                                   group: group, title: name, photos: pictures)
        } catch LibraryImport.Failure.alreadyHere(let existing) {
            return .duplicate(existing)
        }
        let dir = made.dir
        // 3. The other new parts, copied beside it and read back. A name the
        //    folder already holds gets " 2", " 3".
        let rest = Array(fresh.dropFirst())
        let copied: (parts: [(URL, JSONValue)], failure: String?) = await PinWork.run {
            let fm = FileManager.default
            var out: [(URL, JSONValue)] = []
            for (src, hash) in rest {
                let ext = src.pathExtension.lowercased()
                let stem = src.deletingPathExtension().lastPathComponent
                var dest = dir.appending(path: src.lastPathComponent)
                var n = 2
                while fm.fileExists(atPath: dest.path) { dest = dir.appending(path: "\(stem) \(n).\(ext)"); n += 1 }
                do { try fm.copyItem(at: src, to: dest) }
                catch { return (out, src.lastPathComponent + ": " + ErrorText.plain(error)) }
                // COPY, READ BACK, COMPARE — as `prepare` does for the first.
                guard (try? LibraryImport.contentHash(of: dest)) == hash else {
                    return (out, src.lastPathComponent + " did not arrive intact")
                }
                let size = Double((try? dest.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
                var part: [String: JSONValue] = ["filename": .string(dest.lastPathComponent),
                                                 "originalName": .string(src.lastPathComponent),
                                                 "size": .number(size), "ext": .string(ext),
                                                 "kind": .string(ext.contains("gcode") ? "gcode" : "model"),
                                                 "contentHash": .string(hash)]
                if whole.contains(src.standardizedFileURL.path) { part["whole"] = .bool(true) }
                out.append((src, .object(part)))
            }
            return (out, nil)
        }
        if let failure = copied.failure {
            await PinWork.run { try? FileManager.default.removeItem(at: dir) }
            throw LibraryImport.Failure.failed(failure)
        }
        let noteText: String = await PinWork.run { Self.noteText(notes) }
        // 4. The record as it goes into the book: the prepared one, with its parts.
        var record = made.record
        let merged = PrintFileParts.addParts(.object(record), copied.parts.map(\.1))
        var mergedFiles = merged.files
        if whole.contains(first.standardizedFileURL.path), case .object(var head)? = mergedFiles.first {
            head["whole"] = .bool(true)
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
        // 5. THE LAST THING: the parts brought in, only now that the record is
        //    written. A part left out as already known is never consumed.
        var trashed: [URL] = []
        if !keepOriginal {
            let brought = fresh.map(\.0)
            trashed = await PinWork.run {
                brought.filter { (try? FileManager.default.trashItem(at: $0, resultingItemURL: nil)) != nil }
            }
        }
        return .made(id: made.added.id, trashed: trashed, hashes: fresh.map(\.1), known: known)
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
