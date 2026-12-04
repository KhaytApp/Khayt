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
    /// One record whose files are all of these.
    case combined(key: String, name: String, files: [String], pictures: [String], notes: [String],
                  group: String?, unit: String)
    /// One record each, then one stack.
    case variants(files: [String], group: String?, unit: String)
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
                out.append(.variants(files: g.files, group: collection, unit: g.unit))
            default:
                if r.choice(g) == "combine" {
                    out.append(.combined(key: g.key, name: r.name(g), files: g.files, pictures: g.pictures,
                                         notes: g.notes, group: collection, unit: g.unit))
                } else {
                    // Kept separate: each file its own model, filed under the
                    // folder as an import always filed them.
                    let under = [collection, r.name(g)].compactMap { $0 }.joined(separator: "/")
                    for f in g.files { out.append(.asToday(path: f, group: under, unit: g.unit)) }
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

    func rememberImportChoices(_ review: ImportReview, defaults: UserDefaults = .standard) {
        var all = defaults.dictionary(forKey: Self.importChoicesKey) ?? [:]
        all[review.rememberKey] = review.choices
        // A shop that imports every day for years does not need every
        // folder it ever imported remembered: the newest 200.
        if all.count > 200 { for k in all.keys.sorted().prefix(all.count - 200) { all[k] = nil } }
        defaults.set(all, forKey: Self.importChoicesKey)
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
            let walker = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey],
                                                        options: [.skipsHiddenFiles, .skipsPackageDescendants])
            while let next = walker?.nextObject() as? URL {
                let path = next.standardizedFileURL.path
                if vaults.contains(where: { path == $0 || path.hasPrefix($0 + "/") }) { walker?.skipDescendants(); continue }
                guard let v = try? next.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]), v.isRegularFile == true,
                      path.hasPrefix(prefix) else { continue }
                out.append(.init(path: String(path.dropFirst(prefix.count)), size: Double(v.fileSize ?? 0)))
            }
        }
        return (base, out)
    }

    // MARK: Writing what was chosen

    /// One combined print: its first file through the ordinary import (as the
    /// record, with the group, the name and the pictures), the rest copied
    /// into the same record's folder and listed as its parts, the short notes
    /// appended, and where it came from. Returns the record's id.
    func importCombined(_ files: [URL], name: String, group: String?, pictures: [URL], notes: [URL],
                        unit: String, keepOriginal: Bool) async throws -> String {
        // lock: callers — addModelsToLibrary
        guard let build = source.build, let roots = libraryRoots, let engine else { throw LibraryImport.Failure.noLibrary }
        guard let first = files.first else { throw LibraryImport.Failure.failed("no files") }
        let libraryRoot = URL(fileURLWithPath: roots.primary)
        let added = try await LibraryImport.add(first, storeURL: build.storeURL, libraryRoot: libraryRoot,
                                                knownHashes: [], nameOfExisting: { _ in nil }, engine: engine,
                                                keepOriginal: keepOriginal, group: group, title: name, photos: pictures,
                                                owns: { StoreLock.weOwnIt(build) },
                                                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) })
        let id = added.id
        let dir = libraryRoot.appending(path: LibraryLocation.itemDirName(id))
        // The other parts, copied beside the first. A name the folder already
        // holds gets " 2", " 3" — two `body.stl` from two subfolders are two parts.
        let copied: (parts: [(URL, JSONValue)], failure: String?) = await PinWork.run {
            let fm = FileManager.default
            var out: [(URL, JSONValue)] = []
            for src in files.dropFirst() {
                let ext = src.pathExtension.lowercased()
                let stem = src.deletingPathExtension().lastPathComponent
                var dest = dir.appending(path: src.lastPathComponent)
                var n = 2
                while fm.fileExists(atPath: dest.path) { dest = dir.appending(path: "\(stem) \(n).\(ext)"); n += 1 }
                do { try fm.copyItem(at: src, to: dest) } catch { return (out, String(describing: error)) }
                let size = Double((try? dest.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
                out.append((src, .object(["filename": .string(dest.lastPathComponent), "originalName": .string(src.lastPathComponent),
                                          "size": .number(size), "ext": .string(ext),
                                          "kind": .string(ext.contains("gcode") ? "gcode" : "model")])))
            }
            return (out, nil)
        }
        // A part that would not copy: the parts that did are still listed —
        // the record is never left pointing at files it does not have.
        let parts = copied.parts
        // Short notes, read now (each is 8 KB or less), the file name as a heading.
        let noteText: String = await PinWork.run {
            notes.compactMap { url -> String? in
                guard let s = try? String(contentsOf: url, encoding: .utf8) else { return nil }
                let body = s.trimmingCharacters(in: .whitespacesAndNewlines)
                return body.isEmpty ? nil : url.lastPathComponent + "\n" + body
            }.joined(separator: "\n\n")
        }
        let from = unit
        let incoming = parts.map(\.1)
        try await StoreWriter.updateRecordOffMain(build, collection: "printFiles", id: id) { rec in
            // The parts join the record AS IT IS INSIDE THE WRITE (the shared
            // rule, `PrintFileParts.addParts`, in Swift): `sourceFile` stays
            // first, each filename once.
            if !incoming.isEmpty {
                let merged = PrintFileParts.addParts(.object(rec), incoming)
                rec["files"] = .array(merged.files)
                rec["sourceFile"] = merged.sourceFile
            }
            if !noteText.isEmpty {
                let had: String = { if case .string(let s)? = rec["testedNotes"] { return s }; return "" }()
                rec["testedNotes"] = .string(had.isEmpty ? noteText : had + "\n\n" + noteText)
            }
            rec["importedFrom"] = .string(from)
        }
        if !keepOriginal {
            await PinWork.run { for (src, _) in parts { try? FileManager.default.trashItem(at: src, resultingItemURL: nil) } }
        }
        return id
    }

    /// `importedFrom` for every record an import made as today, in one write:
    /// the unit's path RELATIVE to the import root — a synced record leaves
    /// this computer, and a home folder path is nobody else's business.
    func noteImportedFrom(_ byId: [String: String]) async {
        // lock: callers — addModelsToLibrary
        guard !byId.isEmpty, let build = source.build else { return }
        let ids = byId
        _ = try? await StoreWriter.updateOffMain(build) { root -> Int in
            var n = 0
            for (id, from) in ids {
                if StoreWriter.changeRecord(&root, collection: "printFiles", id: id, change: { rec -> Bool in
                    rec["importedFrom"] = .string(from); return true
                }) == true { n += 1 }
            }
            return n
        }
    }
}
