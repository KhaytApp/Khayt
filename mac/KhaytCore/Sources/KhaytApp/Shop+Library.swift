import Foundation
import UniformTypeIdentifiers
import AppKit
import Observation
import KhaytCore
import KhaytWebSave

extension Shop {

    // MARK: - Measuring the library again

    /// Reads again the 3MFs an older reader measured, and rewrites the keys
    /// that come out different. The rule and the reasons are on `Remeasure`;
    /// this is the wiring: after the book loads, off the main thread at a
    /// priority below the screen's, one write at the end, and a note when a
    /// number the shop was shown has changed. Nothing for the sample book,
    /// whose files are nobody's.
    func remeasureIfDue() {
        guard case .store(let build) = source, let roots = libraryRoots, let engine,
              !remeasuredBooks.contains(build.rawValue) else { return }
        remeasuredBooks.insert(build.rawValue)
        // The colours an older reader wrote, read again on the same terms.
        rereadColoursIfDue(build: build, engine: engine)
        let files = self.files
        let vault = URL(fileURLWithPath: roots.primary)
        remeasuring = Task { [weak self] in
            let due = await Remeasure.due(files, engine: engine)
            guard !due.isEmpty else { return }
            let report = await Task.detached(priority: .utility) {
                await Remeasure.measure(due, vault: vault, engine: engine)
            }.value
            guard !report.measured.isEmpty, let self else { return }
            await self.recordRemeasure(report, build: build, engine: engine)
        }
    }

    /// Ask the model files who made them, once per book per launch.
    ///
    /// Wired the way `remeasureIfDue` is, and for the same reason: a rule with
    /// no caller is this repo's recurring bug, and a menu item a shop has to
    /// find is barely a caller. Background and best-effort — nothing on any
    /// screen waits for it, and a book where every model has already been
    /// asked does no work at all, because `readProvenanceFromFiles` looks only
    /// at records whose licence is still blank.
    ///
    /// The cost on a book where the files say nothing is one bounded header
    /// read per model — the part before `<resources`, not the geometry — which
    /// is why this can run again on the next launch rather than needing a
    /// marker written into the book.
    /// Should this record's slicer figures be (re)read? When it has none; or,
    /// for a 3MF, when they were read before plates were read one by one.
    ///
    /// `platesRead` is a VERSION, not a flag. `true` (Sep 2026) was plates
    /// summed; 2 (Oct 2026) adds each plate's name and filaments and each
    /// spool's grams over the whole project — which the library's colour list
    /// was missing: it kept plate 1's grams per colour (a tester: "it only
    /// shows the filament data and time for one"). A record read at 1 is read
    /// once more so the data already on disk gets them too.
    nonisolated static let platesReadVersion = 2.0

    nonisolated static func slicerFiguresDue(_ parsed: JSONValue?, ext: String) -> Bool {
        guard case .object(let o)? = parsed, !o.isEmpty else { return true }
        guard ext == "3mf" else { return false }
        if case .number(let v)? = o["platesRead"] { return v < platesReadVersion }
        return true
    }

    /// The record's colour list with each colour's grams taken from the
    /// slicer's per-spool totals (`parsed.filaments`, summed over every plate),
    /// matched by colour. Nil when there is nothing to change. A colour the
    /// slicer did not list keeps what it had.
    nonisolated static func coloursWithProjectGrams(_ colours: JSONValue?, filaments: JSONValue?) -> JSONValue? {
        guard case .array(let list)? = colours, !list.isEmpty,
              case .array(let spools)? = filaments, !spools.isEmpty else { return nil }
        func key(_ v: JSONValue?) -> String? {
            guard case .string(let h)? = v else { return nil }
            let t = h.trimmingCharacters(in: .whitespaces).uppercased()
            let bare = t.hasPrefix("#") ? String(t.dropFirst()) : t
            return bare.count >= 6 ? String(bare.prefix(6)) : nil
        }
        var grams: [String: Double] = [:]
        for case .object(let f) in spools {
            guard let k = key(f["color"]), case .number(let g)? = f["grams"] else { continue }
            grams[k, default: 0] += g
        }
        var changed = false
        let out: [JSONValue] = list.map { v in
            guard case .object(var c) = v, let k = key(c["hex"]), let g = grams[k] else { return v }
            let rounded = (g * 100).rounded() / 100
            if c["grams"] != .number(rounded) { c["grams"] = .number(rounded); changed = true }
            return .object(c)
        }
        return changed ? .array(out) : nil
    }

    /// Write what the slicer said onto the records it was read for.
    ///
    /// ── A RE-READ IS NOT AN EDIT ─────────────────────────────────────────
    ///
    /// `platesReadVersion` 2 re-read every 3MF already in the library, and
    /// each one was STAMPED — a new `rev` and `updatedAt` on every model. With
    /// sync merging whole records last-writer-wins, that re-read could beat an
    /// edit another machine had made to the same model (a rename, a price)
    /// and not yet pulled here: the newer stamp won and the edit was lost, for
    /// figures the other machine works out for itself from the same file.
    ///
    /// So only a FIRST read is stamped — a record that had no slicer figures
    /// before, where the figures are new facts worth sending. A re-read writes
    /// its derived fields (plates, per-spool grams, the colour list's grams)
    /// with `rev` and `updatedAt` untouched: each machine re-reads by version
    /// on its own, and an edit made elsewhere still wins the merge.
    nonisolated static func applySlicerFigures(_ found: [String: [String: JSONValue]],
                                   extOf: [String: String],
                                   to root: inout [String: JSONValue]) {
        guard case .array(var rows)? = root["printFiles"] else { return }
        for i in rows.indices {
            guard case .object(var r) = rows[i], case .string(let id)? = r["id"],
                  let parsed = found[id] else { continue }
            guard slicerFiguresDue(r["parsed"], ext: extOf[id] ?? "") else { continue }
            // MERGED, never replaced. A re-read that found figures
            // wins where it has them; one that found nothing adds
            // only its mark. Keys this reader does not write (a
            // cost another app recorded) stay as they were.
            var merged: [String: JSONValue] = [:]
            if case .object(let had)? = r["parsed"] { merged = had }
            let hadFigures = (plainNumber(merged["printTimeMins"]) ?? 0) > 0
                || (plainNumber(merged["filamentGrams"]) ?? 0) > 0
            let readSomething = (plainNumber(parsed["printTimeMins"]) ?? 0) > 0
                || (plainNumber(parsed["filamentGrams"]) ?? 0) > 0
            if readSomething { for (k, v) in parsed { merged[k] = v } }
            else { merged["platesRead"] = .number(platesReadVersion) }
            r["parsed"] = .object(merged)
            // The colour list was written at import with plate 1's
            // grams per colour; the per-spool totals fix it here,
            // on the data already on disk.
            if let fixed = coloursWithProjectGrams(r["colors"], filaments: parsed["filaments"]) {
                r["colors"] = fixed
            }
            if !hadFigures && readSomething { StoreWriter.stamp(&r) }
            rows[i] = .object(r)
        }
        root["printFiles"] = .array(rows)
    }

    /// New models in the linked folders, picked up once when the book opens.
    func rescanLinkedIfDue() {
        guard case .store(let build) = source, !linkedScannedBooks.contains(build.rawValue),
              !linkedFolders.isEmpty else { return }
        linkedScannedBooks.insert(build.rawValue)
        linkedScan = Task { [weak self] in await self?.rescanLinkedFolders(byPerson: false) }
    }

    /// Read the slicer's own time, weight and material off every sliced file
    /// the library has none for — once per book per launch, in the background.
    ///
    /// ── THE DATA ALREADY ON DISK ─────────────────────────────────────────
    ///
    /// Until Sep 2026 the Mac imported models without these, so a shop's whole
    /// library — 247 models in this one — carried no slicer figures, and a
    /// product made from a U1 3MF that says 4 h 37 min was priced at a 0.97 h
    /// geometry guess. Fixing the import alone would have left every model
    /// already there wrong, so the ones there are read too. Only an EMPTY
    /// `parsed` is filled; nothing the shop or the other app wrote is replaced,
    /// no undo is registered, and products already made are left alone — a
    /// price does not change behind the shop's back.
    func readSlicerFiguresIfDue() {
        guard case .store(let build) = source, let engine,
              !slicerFiguresReadBooks.contains(build.rawValue) else { return }
        slicerFiguresReadBooks.insert(build.rawValue)
        // Each record found by its id ONCE: `row(for:)` walks the whole
        // library, and asking it once per model was ten thousand walks of ten
        // thousand records on the main actor at every launch (Oct 2026).
        var rowsById: [String: [String: JSONValue]] = [:]
        for case .object(let rec) in fileRows {
            if case .string(let id)? = rec["id"], rowsById[id] == nil { rowsById[id] = rec }
        }
        let candidates: [(file: LibraryFile, parsed: JSONValue?)] = files.compactMap { file in
            guard let rec = rowsById[file.id] else { return nil }
            return (file, rec["parsed"])
        }
        guard !candidates.isEmpty else { return }
        let roots = libraryRoots?.roots, trusted = linkedFolders
        let isOnline = linkedIsOnline
        Task { [weak self] in
            // Where each model is, found off the main actor: a stat per root
            // per model, ten thousand models, and on a NAS or a cloud drive
            // each one a round trip — on the main actor that was the window
            // frozen at launch (Oct 2026).
            // Not a file the cloud would have to download to be read: a
            // linked Drive's online models are read when they are here. Asked
            // off the main actor — a cloud drive answers slowly.
            let due: [(id: String, url: URL, ext: String)] = await PinWork.run {
                candidates.compactMap { c in
                    guard let url = Shop.modelFile(for: c.file, roots: roots, linked: trusted) else { return nil }
                    let ext = url.pathExtension.lowercased()
                    guard ["3mf", "gcode", "gco"].contains(ext) else { return nil }
                    // Empty, or a 3MF read before plates were read one by one (its
                    // time was one plate's and its grams every plate's).
                    guard Shop.slicerFiguresDue(c.parsed, ext: ext) else { return nil }
                    if c.file.isLinked && isOnline(url) { return nil }
                    return (c.file.id, url, ext)
                }
            }
            guard !due.isEmpty else { return }
            var found: [String: [String: JSONValue]] = [:]
            let extOf = Dictionary(due.map { ($0.id, $0.ext) }, uniquingKeysWith: { a, _ in a })
            for item in due {
                if let parsed = await SlicerFigures.read(item.url, engine: engine) { found[item.id] = parsed }
                // Nothing read (an unsliced 3MF, or a file this reader cannot
                // open): only the mark, so it is not opened again every launch
                // — merged below, so figures already there are KEPT.
                else if item.ext == "3mf" { found[item.id] = ["platesRead": .number(Self.platesReadVersion)] }
            }
            guard let self, !found.isEmpty else { return }
            let figures = found
            do {
                // `recordingDeletes: false`: nothing is deleted here, and the
                // automatic stamp must not run — see `applySlicerFigures`.
                // Off the main actor: the whole book is read and written.
                // lock: system — background: the slicer's own figures read out of files already in the library.
                try await StoreWriter.updateOffMain(build, recordingDeletes: false) { root in
                    Shop.applySlicerFigures(figures, extOf: extOf, to: &root)
                }
                await self.load(self.source)
                FileHandle.standardError.write(Data("slicer figures: \(found.count) model(s) filled\n".utf8))
            } catch {}
        }
    }

    func readProvenanceIfDue() {
        guard case .store(let build) = source,
              !provenanceReadBooks.contains(build.rawValue) else { return }
        provenanceReadBooks.insert(build.rawValue)
        Task { [weak self] in
            guard let self else { return }
            let filled = await self.readProvenanceFromFiles()
            if filled > 0 {
                FileHandle.standardError.write(Data(
                    "provenance: \(filled) model(s) now name their designer\n".utf8))
            }
        }
    }

    private func recordRemeasure(_ report: Remeasure.Report, build: StoreReader.Build,
                                 engine: KhaytEngine) async {
        guard let reader = try? await engine.geometryReader() else { return }
        do {
            // lock: system — background: files re-measured because the measuring rule changed.
            // On the write chain: nobody asked for this, so nobody should
            // wait for it.
            try await StoreWriter.updateOffMain(build) { root in
                Remeasure.apply(report, reader: reader, to: &root)
            }
        } catch {
            // Somebody else has the book, or the disk refused: nothing was
            // marked, so the same files are due at the next launch.
            return
        }
        guard !report.changed.isEmpty else { return }
        await load(source)
        importNote = words.callIt("mac.remeasured", ["n": .number(Double(report.changed.count))])
    }

    // MARK: - What a customer has agreed to pay

    /// The agreed price for each named part, or nil. Empty answers — no
    /// customer, no record, no agreements, no engine — are all "nothing
    /// applies", so a caller never has to tell them apart.
    func agreedPrices(for names: [String], clientId: String?) async -> [Double?] {
        let none = names.map { _ in Double?.none }
        guard let clientId, let engine,
              let client = clients.first(where: { $0.id == clientId }),
              !client.priceList.isEmpty else { return none }
        let list = client.priceList.map { JSONValue.object($0.raw) }
        return (try? await engine.agreedPrices(names: names, priceList: list)) ?? none
    }

    func open(_ next: Source) { Task { await load(next) } }

    var canEditSelection: Bool { canWrite && !selectedFiles.isEmpty }

    var selectionIsOnThisMac: Bool {
        guard let one = selectedFile else { return false }
        return modelFile(for: one) != nil
    }

    func toggleFavouriteOnSelection() {
        guard let one = selectedFile else { return }
        toggleFavourite(one)
    }

    func revealSelection() {
        guard let one = selectedFile, let url = revealable(one) else { return }
        FileActions.reveal(url)
    }

    func openSelection() {
        guard let one = selectedFile, let url = modelFile(for: one) else { return }
        FileActions.open(url)
    }

    /// Space in the library, and ⌘Y in the menu — Finder's own two gestures.
    ///
    /// A print-file library where you cannot look at the file without launching
    /// a slicer is a filing cabinet. This costs nothing: macOS already knows how
    /// to draw an STL, an OBJ, a USDZ and a PDF, and for anything it does not it
    /// shows the file's own icon and details rather than failing.
    func quickLookSelection() {
        guard let one = selectedFile, let url = modelFile(for: one) else { return }
        quickLook(url)
    }

    /// Show one file in Quick Look.
    ///
    /// ── A SECOND QUICK LOOK USED TO TAKE THE APP WITH IT ──────────────────
    ///
    /// Silently: no crash report from macOS, no `last-crash.txt`, nothing on
    /// stderr, and not even an orderly `terminate:` in the log. The app was
    /// simply gone, which reads to the person using it as a crash and leaves
    /// nothing at all to look at.
    ///
    /// What the log shows, three reproductions running:
    ///
    ///     [PlugInKit:lifecycle] all extension sessions ended     <- dismissed
    ///     (AppKit) perform action for menu item                  <- second ⌘Y
    ///     [quicklook] QLPreviewPanel called while the panel has no controller
    ///
    /// `.quickLookPreview` does NOT put its binding back to nil when the panel
    /// is dismissed. So `previewing` still held the first file, and the next
    /// selection was a url → url change rather than a fresh one.
    ///
    /// THAT TRANSITION IS THE FATAL PART, not the warning above it. The
    /// "no controller" line is still logged after this fix — nineteen times
    /// across fifteen Quick Looks in the run that proved it, with the app
    /// staying up throughout. So it is a symptom that appears either way, and
    /// a comment blaming it would send the next person after the wrong thing.
    /// What changed is only the shape of the binding change.
    ///
    /// Clearing it first makes every Quick Look a fresh nil → url, which is
    /// the only transition the modifier is reliable for. The set is deferred to
    /// the next turn of the main loop because both halves inside one update are
    /// coalesced into no change at all.
    ///
    /// BOTH CALLERS COME THROUGH HERE. The menu's ⌘Y and the file row's
    /// context menu each used to assign `previewing` themselves, so a fix in
    /// one would have left the other still doing it.
    func quickLook(_ url: URL) {
        // A script a previewer would run is shown in Finder instead (FileActions.revealOnly).
        guard !FileActions.isRevealOnly(url), !FileActions.runsOnOpen(url) else { FileActions.reveal(url); return }
        guard previewing != nil else { previewing = url; return }
        previewing = nil
        Task { @MainActor in self.previewing = url }
    }

    /// Mark a model a favourite, or stop. The first thing this app ever wrote.
    func toggleFavourite(_ file: LibraryFile) {
        let wanted = !file.isFavourite
        editFiles([file.id],
                  named: words.callIt(wanted ? "mac.add_to_favourites" : "mac.remove_from_favourites")) { record in
            record["favorite"] = .bool(wanted)
        }
    }

    /// File every selected model under one name, or clear it.
    ///
    /// One write for the whole selection, not one per model. Seven kings filed
    /// one at a time is seven read-modify-writes, seven `.prev` generations, and
    /// six windows in which a crash leaves the collection half made.
    ///
    /// `kind` is what the group is IF this filing makes it (the naming popover
    /// asks); a group that already exists keeps the kind it has, and nil never
    /// writes one. Written in the same store write as the files, so a group
    /// never exists for a moment with the wrong kind. Whether the group is new
    /// is decided HERE, on the path the engine resolved — see `kindForFiling`.
    func fileSelection(under name: String, kind: GroupKind? = nil) async {
        clearLastOutcome()
        let ids = selectedIds
        guard !ids.isEmpty else { return }
        // Through the engine, so a name matching one the shop already uses
        // adopts that spelling rather than becoming a second chip holding part
        // of the same collection.
        guard let engine, let patch = try? await engine.fileUnderGroup(name, known: groups) else {
            writeProblem = words.callIt("mac.group_unknown")
            return
        }
        let named = name.isEmpty
            ? words.callIt("mac.remove_from_group")
            : words.callIt("mac.file_in", ["name": .string(name)])
        // The name the engine WROTE, which is the shop's existing spelling
        // when `unify` adopted one — and so the path the kind belongs to.
        var written = name
        if case .string(let g)? = patch["group"], !g.isEmpty { written = g }
        let kinds = Self.kindForFiling(kind, into: written, existing: files.map(\.groupName))
        var alsoRoot: (@Sendable (inout [String: JSONValue]) -> Void)?
        if !kinds.isEmpty { alsoRoot = { root in GroupKinds.write(kinds, into: &root) } }
        let wrote = editFiles(ids, named: named, alsoRoot: alsoRoot) { record in
            for (key, value) in patch { record[key] = value }
        }
        // SAY WHERE THEY WENT, with the way there. From "All models" a
        // collection's models stay where they were, so filing changed nothing
        // on screen and a shop cannot tell it worked (reported: "the group I
        // created still appears as single models"). Only when the write
        // happened: a book this app cannot write leaves `editFiles` doing
        // nothing, and a note would claim otherwise.
        guard wrote, !name.isEmpty else { return }
        groupNote = GroupNote(
            text: words.callIt("mac.filed_in_group", [
                "models": .string(words.counting(ids.count, "mac.n_models")),
                "name": .string(Self.groupLeaf(written))]),
            path: written)
    }

    /// The kind filing writes: `kind` for `written`, only when no model sits
    /// at or beneath that path yet.
    ///
    /// ── WHY ON THE RESOLVED PATH, NOT THE TYPED NAME ──────────────────────
    ///
    /// The popover used to decide "new" by comparing the name as typed (only
    /// trimmed) with the shop's groups. The engine's `unify` does more: it
    /// collapses runs of spaces and cuts at 60 characters (`lib/organise.js`
    /// `normalise`). "Saudi  Kings", with two spaces, matched no group in the
    /// popover, so it was "new" and carried the popover's default — parts —
    /// while the engine filed it under the existing "Saudi Kings", and the
    /// shop's collection silently became parts. `written` is the path the
    /// engine actually wrote, so the question is asked of the group the
    /// models really landed in.
    nonisolated static func kindForFiling(_ kind: GroupKind?, into written: String,
                                          existing: [String?]) -> [String: GroupKind] {
        guard let kind, !written.isEmpty,
              !existing.contains(where: { isUnder($0, written) }) else { return [:] }
        return [written: kind]
    }

    /// What filing models into a group had to say, and the group to show.
    struct GroupNote: Equatable {
        let text: String
        let path: String
    }

    func groupKind(_ path: String) -> GroupKind { GroupKinds.kind(of: path, in: libraryGroupKinds) }

    /// Say what a group is: one print in parts, or separate prints.
    func setGroupKind(_ path: String, _ kind: GroupKind) async {
        guard permitted("inventory", "edit") else { return }
        guard let build = source.build, !path.isEmpty, groupKind(path) != kind else { return }
        do {
            // On the write chain: a whole book written on the main thread
            // froze the window for seconds at 10,000 models.
            let covers = try await StoreWriter.updateOffMain(build) { root -> GroupCoverChange in
                var covers = GroupCoverChange()
                covers.before = GroupKinds.covers(Self.settings(root))
                GroupKinds.write([path: kind], into: &root)
                covers.after = GroupKinds.covers(Self.settings(root))
                return covers
            }
            writeProblem = nil
            settleGroupPictures(covers)
            await load(source)
        } catch {
            writeProblem = self.said(error)
        }
    }

    /// The last level of a group path — what a shop calls the group it is
    /// looking at. `MyProject/pose 1` is "pose 1"; the whole path is for the
    /// tooltip, where there is room for it.
    nonisolated static func groupLeaf(_ path: String) -> String {
        path.components(separatedBy: ImportGrouping.separator).last(where: { !$0.isEmpty }) ?? path
    }

    /// Open a group in the library, from anywhere that names one: a model's
    /// group label in "All models", or the note that says models were filed.
    ///
    /// Opening it also ends a search and the filters. The label is mostly
    /// met on a search's flat list of matches, and a search left on would
    /// narrow the group to the one model that matched — the group the shop
    /// asked to see would never appear whole.
    func showGroup(_ path: String) {
        groupNote = nil
        search = ""
        clearLibraryFilter()
        shelf = .library(path)
    }

    /// Change some print files, and be able to put them back.
    ///
    /// The Edit menu has always shown Undo and Redo; until now they did
    /// nothing, which is worse than their being absent — a menu item that is
    /// enabled and inert teaches people not to trust the menu.
    ///
    /// What is captured is the WHOLE record as it was, not the fields about to
    /// change. An undo then restores everything, including a field some later
    /// version of this method starts touching and forgets to snapshot.
    ///
    /// What is NOT restored is `rev`. An undo is an edit like any other: it
    /// stamps a new revision, because a record that went backwards would look
    /// to the next sync like the change never happened and the other machine's
    /// copy would win.
    /// Move a whole folder — and everything under it — somewhere else.
    ///
    /// ── WHY A FOLDER AND NOT A SELECTION ──────────────────────────────────
    ///
    /// Filing models into a group has always worked on a SELECTION, which is
    /// right when a shop is picking out six of forty. It is the wrong tool for
    /// repairing a library: a project that was imported flat is twenty-three
    /// folders holding hundreds of files, and putting them back by hand means
    /// opening each one, selecting all of it, and typing a path exactly.
    ///
    /// This is the same write, addressed by PATH. The subtree moves with it,
    /// so `Blue` going under `Helmet/pose 1` takes anything below `Blue` too.
    ///
    /// `under` is nil to move a folder out to the top level.
    func moveFolder(_ path: String, under newParent: String?) async {
        let leaf = path.components(separatedBy: ImportGrouping.separator).last ?? path
        let parent = (newParent?.isEmpty == false) ? newParent : nil
        let destination = parent.map { $0 + ImportGrouping.separator + leaf } ?? leaf
        guard destination != path else { return }
        // A folder cannot be moved inside itself: `Helmet` under `Helmet/pose 1`
        // would write a path that contains its own prefix and the folder would
        // vanish from the level it was on.
        guard !Self.isUnder(destination, path) else {
            writeProblem = words.callIt("mac.move_into_itself"); return
        }
        let moving = files.filter { Self.isUnder($0.groupName, path) }
        guard !moving.isEmpty else { return }

        // Each file keeps its own depth BELOW the folder being moved, so a
        // three-level project arrives as a three-level project.
        let wanted = Self.folderMoveTargets(path, to: destination,
                                            files: moving.map { ($0.id, $0.groupName) })
        // A group path is read back through `lib/organise.js normalise`, which
        // cuts it at 60 UTF-16 units. A move that writes a longer one files the
        // models under the first 60 characters — which can be ANOTHER folder's
        // path, and the two merge with nothing said. Refused, by name.
        guard Self.folderMoveFits(wanted) else {
            writeProblem = words.callIt("mac.move_path_too_long"); return
        }
        // The folder's kind, and every kind beneath it, go with it — or a
        // collection moved under a new parent would read as parts there.
        let ids = Set(wanted.keys)
        editFiles(ids,
                  named: words.callIt("mac.file_in", ["name": .string(destination)]),
                  alsoRoot: { root in GroupKinds.carry(from: path, to: destination, moving: ids, in: &root) }) { record in
            Self.moveRecord(&record, wanted: wanted)
        }
    }

    /// Where each file under `path` lands when that folder moves to
    /// `destination`, by id: its own depth below the folder kept.
    nonisolated static func folderMoveTargets(_ path: String, to destination: String,
                                              files: [(id: String, group: String?)]) -> [String: String] {
        var wanted: [String: String] = [:]
        for file in files where isUnder(file.group, path) {
            wanted[file.id] = destination + (file.group ?? "").dropFirst(path.count)
        }
        return wanted
    }

    /// Does every path a folder move would write survive `normalise`'s
    /// 60-unit cut intact? (`groupPathLimit`; "Move into Group…" asks the
    /// same question of every group it moves — `planGroupMove`.)
    nonisolated static func folderMoveFits(_ wanted: [String: String]) -> Bool {
        wanted.values.allSatisfy { $0.utf16.count <= groupPathLimit }
    }

    /// One file's record, moved to where `folderMoveTargets` put it.
    nonisolated static func moveRecord(_ record: inout [String: JSONValue], wanted: [String: String]) {
        guard case .string(let id)? = record["id"], let to = wanted[id] else { return }
        // BOTH fields, as `KhaytOrganise.assign` writes them — the older
        // build's dialog writes only `folder`, and sync merges whole
        // records last-writer-wins.
        record["group"] = .string(to)
        record["folder"] = .string(to)
    }

    /// What an edit to the library changed, to put back on Undo: each file
    /// record whole, and each group-kind entry (`settings.libraryGroups`) it
    /// touched — nil for an entry that was not there.
    ///
    /// The kinds are part of it because a folder move MOVES them
    /// (`GroupKinds.carry`): without them an undone move would put the files
    /// back under paths whose kinds had gone.
    ///
    /// FIELD-LEVEL, like every undo (`FieldUndo.swift`): each record and kind
    /// entry is kept as it was AND as the edit left it, so Undo puts back only
    /// what the edit changed and leaves whatever was written since — a
    /// remeasure, a phone's rename, a cloud merge.
    struct LibraryUndo {
        var files: [String: [String: JSONValue]] = [:]
        var groupEntries: [String: JSONValue?] = [:]
        /// Each file record as the edit left it.
        var after: [String: [String: JSONValue]] = [:]
        /// Each kind entry the edit changed, as it left it (nil: removed).
        var groupAfter: [String: JSONValue?] = [:]
        /// What an Undo producing this could not put back. Only set on a redo.
        var notUndone: [String] = []
        var isEmpty: Bool { files.isEmpty && groupEntries.isEmpty }
    }

    /// The entries of the kind map that differ between two readings, as the
    /// FIRST had them.
    nonisolated static func groupEntriesChanged(from old: [String: JSONValue],
                                                to new: [String: JSONValue]) -> [String: JSONValue?] {
        var out: [String: JSONValue?] = [:]
        for key in Set(old.keys).union(new.keys) where old[key] != new[key] {
            out[key] = .some(old[key])
        }
        return out
    }

    /// The store write `editFiles` makes, on a book in memory: change those
    /// records, then `alsoRoot`. Returns what Undo needs.
    nonisolated static func applyFileEdit(_ root: inout [String: JSONValue], ids: Set<String>,
                              alsoRoot: ((inout [String: JSONValue]) -> Void)?,
                              change: (inout [String: JSONValue]) -> Void) -> LibraryUndo {
        var undo = LibraryUndo()
        guard case .array(var rows)? = root["printFiles"] else { return undo }
        let kindsBefore = GroupKinds.entries(root)
        for i in rows.indices {
            guard case .object(var record) = rows[i],
                  case .string(let id)? = record["id"], ids.contains(id) else { continue }
            undo.files[id] = record
            change(&record)
            StoreWriter.stamp(&record)
            undo.after[id] = record
            rows[i] = .object(record)
        }
        root["printFiles"] = .array(rows)
        alsoRoot?(&root)
        let kindsAfter = GroupKinds.entries(root)
        undo.groupEntries = groupEntriesChanged(from: kindsBefore, to: kindsAfter)
        for key in undo.groupEntries.keys { undo.groupAfter[key] = .some(kindsAfter[key]) }
        return undo
    }

    /// The store write an Undo makes, on a book in memory: the FIELDS the
    /// edit changed put back on each record, and the kind entries it changed
    /// — each only where it still holds what the edit wrote. Returns what
    /// Redo needs, with `notUndone` naming what had changed since.
    nonisolated static func applyRestore(_ root: inout [String: JSONValue], _ snapshot: LibraryUndo) -> LibraryUndo {
        var redo = LibraryUndo()
        guard case .array(var rows)? = root["printFiles"] else { return redo }
        let kindsBefore = GroupKinds.entries(root)
        var seen: Set<String> = []
        for i in rows.indices {
            guard case .object(let current) = rows[i],
                  case .string(let id)? = current["id"],
                  let wanted = snapshot.files[id] else { continue }
            seen.insert(id)
            guard let now = snapshot.after[id] else {
                // No after-copy: nothing can be compared, so nothing is put
                // back rather than a stale whole record.
                redo.notUndone.append(id)
                continue
            }
            var (next, changed, kept) = undoFields(current: current, was: wanted,
                                                   now: now, byDelta: [])
            redo.notUndone += kept.map { "\($0) (\(id))" }
            guard changed else { continue }
            next["rev"] = current["rev"]
            StoreWriter.stamp(&next)
            redo.files[id] = current
            redo.after[id] = next
            rows[i] = .object(next)
        }
        for id in snapshot.files.keys.sorted() where !seen.contains(id) { redo.notUndone.append(id) }
        root["printFiles"] = .array(rows)

        // A kind entry goes back only if it still reads what the edit wrote.
        var entries: [String: JSONValue?] = [:]
        for (key, before) in snapshot.groupEntries {
            let wrote: JSONValue? = snapshot.groupAfter[key] ?? nil
            if snapshot.groupAfter[key] == nil || kindsBefore[key] == wrote {
                entries[key] = before
            } else if kindsBefore[key] != before {
                redo.notUndone.append(key)
            }
        }
        GroupKinds.restore(entries, into: &root)
        let kindsAfter = GroupKinds.entries(root)
        redo.groupEntries = groupEntriesChanged(from: kindsBefore, to: kindsAfter)
        for key in redo.groupEntries.keys { redo.groupAfter[key] = .some(kindsAfter[key]) }
        return redo
    }

    /// True when the change was accepted: it is on screen at once and written
    /// on the write chain (`Shop+LibraryWrites.swift`). A write that then
    /// fails says so in `writeProblem` and puts the screen back.
    ///
    /// `alsoRoot` is a change to the rest of the book made in the SAME write —
    /// a group's kind, which lives in settings and must not land a write apart
    /// from the files it describes. What it changes in the kind map is undone
    /// with the files (`LibraryUndo`).
    @discardableResult
    func editFiles(_ ids: Set<LibraryFile.ID>, named actionName: String,
                           alsoRoot: (@Sendable (inout [String: JSONValue]) -> Void)? = nil,
                           change: @escaping @Sendable (inout [String: JSONValue]) -> Void) -> Bool {
        guard permitted("inventory", "edit") else { return false }
        guard let build = source.build, !ids.isEmpty else { return false }
        writeProblem = nil
        let base = libraryBase()
        let pending = beginLibraryChange(ids, change: change)
        // The write, and what Undo needs from it. Started now and registered
        // now, so the undo stack holds this edit in the order it was made —
        // a ⌘Z pressed before the write lands waits for it.
        let written = Task { () -> LibraryUndo? in
            defer { self.libraryWrites[pending] = nil }
            do {
                let (undo, covers, library) = try await StoreWriter.updateOffMain(build) { root in
                    let before = Self.rows(root, "printFiles")
                    var covers = GroupCoverChange()
                    covers.before = GroupKinds.covers(Self.settings(root))
                    let undo = Self.applyFileEdit(&root, ids: ids, alsoRoot: alsoRoot, change: change)
                    covers.after = GroupKinds.covers(Self.settings(root))
                    return (undo, covers, Self.libraryWritten(root, touched: ids, before: before, base: base))
                }
                self.endLibraryChange(pending)
                self.settleGroupPictures(covers)
                await self.showLibraryWritten(library, touched: ids)
                return undo
            } catch {
                self.writeProblem = self.said(error)
                self.endLibraryChange(pending)
                // Nothing was written: the screen goes back to the book.
                await self.load(self.source)
                return nil
            }
        }
        registerUndo(after: written, named: actionName)
        libraryWrites[pending] = written
        return true
    }

    /// Put those records back exactly as they were, and make THAT undoable too.
    func registerUndo(of before: LibraryUndo, named actionName: String) {
        guard let undoManager, !before.isEmpty else { return }
        undoManager.setActionName(actionName)
        undoManager.registerUndo(withTarget: self) { shop in
            shop.restore(after: Task { () -> LibraryUndo? in before }, named: actionName)
        }
    }

    /// The same, for an edit whose write is still running: the undo waits for
    /// it. Registered at once rather than when the write lands, because an
    /// undo registered later goes on the stack after whatever the shop did
    /// next — and a redo registered later than its undo goes on the UNDO
    /// stack instead.
    ///
    /// ── A WRITE THAT FAILS TAKES ITS UNDO WITH IT ─────────────────────────
    ///
    /// Registered before the write is known to land, so a write that then
    /// fails (another app took the book, the disk refused) left an entry on
    /// the stack that did nothing: ⌘Z was swallowed by it instead of
    /// reaching the shop's previous real change. Each entry is registered
    /// against a target of its own, so exactly that entry can be taken off
    /// again — from the undo stack, or the redo stack for an undo's redo —
    /// once its write says there is nothing to undo.
    func registerUndo(after write: Task<LibraryUndo?, Never>, named actionName: String) {
        guard let undoManager else { return }
        let ticket = UndoTicket()
        undoManager.setActionName(actionName)
        undoManager.registerUndo(withTarget: ticket) { [weak self] _ in
            // The entry holds the ticket alive for as long as it exists.
            _ = ticket
            self?.restore(after: write, named: actionName)
        }
        // Kept, so "the writes are settled" includes this: a ⌘Z that comes
        // after `settleLibraryWrites` never meets a dead entry (#2807's CI,
        // Nov 30 — this task and the settle both await the write, and which
        // wakes first is not promised).
        let key = UUID()
        undoCleanups[key] = Task { [weak self, weak undoManager] in
            let landed = await write.value
            if landed == nil || landed?.isEmpty == true {
                undoManager?.removeAllActions(withTarget: ticket)
            }
            self?.undoCleanups[key] = nil
        }
    }

    private func restore(after write: Task<LibraryUndo?, Never>, named actionName: String) {
        guard permitted("inventory", "edit") else { return }
        guard let build = source.build else { return }
        pendingLibraryToken += 1
        let token = pendingLibraryToken
        let undone = Task { () -> LibraryUndo? in
            defer { self.libraryWrites[token] = nil }
            guard let snapshot = await write.value, !snapshot.isEmpty else { return nil }
            return await self.restoreWritten(snapshot, build: build)
        }
        // Now, inside the undo, so it is the REDO.
        registerUndo(after: undone, named: actionName)
        libraryWrites[token] = undone
    }

    /// An Undo's write, on the write chain. Returns what Redo needs.
    private func restoreWritten(_ snapshot: LibraryUndo, build: StoreReader.Build) async -> LibraryUndo? {
        guard permitted("inventory", "edit") else { return nil }
        let ids = Set(snapshot.files.keys)
        let base = libraryBase()
        do {
            let (redo, covers, library) = try await StoreWriter.updateOffMain(build) { root in
                let before = Self.rows(root, "printFiles")
                var covers = GroupCoverChange()
                covers.before = GroupKinds.covers(Self.settings(root))
                let redo = Self.applyRestore(&root, snapshot)
                covers.after = GroupKinds.covers(Self.settings(root))
                return (redo, covers, Self.libraryWritten(root, touched: ids, before: before, base: base))
            }
            // A picture an undone change had sent to the Trash comes back
            // with the entry that names it.
            settleGroupPictures(covers)
            writeProblem = Self.partialUndoSentence(redo.notUndone, words: words)
            await showLibraryWritten(library, touched: ids)
            return redo
        } catch {
            // An undo that cannot be applied — the book changed hands while the
            // menu was open — must say so rather than fail quietly.
            writeProblem = self.said(error)
            return nil
        }
    }

    /// Wait for every library write started so far — for a test, and for
    /// anything that must read the book after an edit has landed.
    func settleLibraryWrites() async {
        while let write = libraryWrites.values.first { _ = await write.value }
        // And their undo bookkeeping: a write that landed nothing is off the
        // undo stack before this returns.
        while let cleanup = undoCleanups.values.first { await cleanup.value }
    }

    /// The QC failure's write, on a book in memory: the order, the waste row
    /// and the shelf, in one swap (`QcFailureBook.writeFailure`, in KhaytCore
    /// so the iPhone writes it the same way). Returns what Undo needs —
    /// including the waste row as a record this action CREATED, so undoing
    /// the failure takes it away again (if nobody has changed it since).
    static func writeQcFailure(_ root: inout [String: JSONValue], order: JSONValue,
                               waste wasteRow: JSONValue, inventory: [JSONValue],
                               ordersBefore orders: [JSONValue],
                               shelfBefore: [JSONValue]) -> [ChangedRecord] {
        undoRecords(QcFailureBook.writeFailure(&root, order: order, waste: wasteRow, inventory: inventory,
                                               ordersBefore: orders, shelfBefore: shelfBefore), in: root)
    }

    /// What `QcFailureBook` touched, as this app's Undo records, sealed.
    /// `then`: what a move made in the same write changed after it (QC
    /// reprints off: back to Pending). A record both touched keeps the
    /// failure's before-copy and takes the move's after-copy, so one Undo
    /// puts it back as it was before either.
    static func undoRecords(_ changes: [QcFailureBook.Change], in root: [String: JSONValue],
                            then: [ChangedRecord] = []) -> [ChangedRecord] {
        var undo: [ChangedRecord] = changes.map { change in
            switch change {
            case .edited(let collection, let id, let was, let now):
                return ChangedRecord(collection: collection, id: id, was: was, now: now)
            case .created(let collection, let id):
                return ChangedRecord(collection: collection, id: id, was: [:], kind: .created)
            }
        }
        for later in then {
            if let i = undo.firstIndex(where: { $0.collection == later.collection && $0.id == later.id }) {
                undo[i].now = nil
            } else {
                undo.append(later)
            }
        }
        Self.sealUndo(&undo, in: root)
        return undo
    }

    // MARK: - What a model would cost

    static func priceMeshes(_ files: [LibraryFile], settings: [String: JSONValue],
                            orders: [JSONValue], engine: KhaytEngine?) async
        -> [String: KhaytEngine.MeshEstimate] {
        guard let engine else { return [:] }
        // THE SURFACE AREA, WHERE THE SHOP HAS ALREADY PAID FOR IT.
        //
        // The shell fraction is `area x wallThickness / volume`, and with no
        // area the estimator keeps a flat assumed constant — honest, and
        // weaker. The geometry key holds triangles, volume and dimensions
        // but no area, and measuring every file on every load would mean
        // reading the whole library.
        //
        // But a model the shop has checked for print risks ALREADY has its
        // area measured and stored. So a mesh that has been walked gets a
        // real shell fraction, and one that has not keeps the assumption —
        // and `shellSource` says which, because "a number nobody can
        // attribute is a number nobody can check". (`LoadFigures.meshInputs`.)
        //
        // ONE crossing for all of them, not one per model: each per-model
        // call carried the whole settings (a megabyte, with the logo) and the
        // print log across, and learned the rate again (`estimateMeshes`).
        let meshes = LoadFigures.meshInputs(files)
        guard !meshes.isEmpty else { return [:] }
        let answers = (try? await engine.estimateMeshes(meshes.map(\.input), settings: settings,
                                                       orders: orders)) ?? []
        var out: [String: KhaytEngine.MeshEstimate] = [:]
        for (k, answer) in answers.enumerated() { if let answer { out[meshes[k].id] = answer } }
        return out
    }

    // MARK: - Adding a model

    /// Clear the answer to the LAST thing the shop asked for.
    ///
    /// The library's banner area answers one question — what happened when you
    /// last asked for something — and four gestures write there: a move, an
    /// import, a conversion, opening a slicer. Each used to clear only its own
    /// line, so they piled up: a conversion that failed appeared UNDERNEATH a
    /// green "1 moved in · 0 failed" from an import minutes earlier, which
    /// together say something that never happened. Reported from the running
    /// app, with a TypeError sitting below a tick.
    ///
    /// A gesture is what supersedes a gesture, so every one of them starts
    /// here. `LibraryOutcomeTests` holds all four to it.
    func clearLastOutcome() {
        moveProblem = nil
        importNote = nil
        importProblem = nil
        convertNote = nil
        convertProblem = nil
        slicerProblem = nil
        groupNote = nil
    }

    /// Ask for a file and add it.
    func addModelToLibrary() async {
        clearLastOutcome()
        // Adding to the library is adding stock (the staff lock).
        guard permitted("inventory", "create") else { importProblem = moveProblem; return }
        guard source.build != nil else {
            importProblem = words.callIt("mac.move_sample"); return
        }
        let panel = NSOpenPanel()
        // MANY, AND FOLDERS. A shop importing what it has downloaded has
        // hundreds of files in nested folders, and one trip through this panel
        // per file is not an import, it is an afternoon.
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = true
        panel.prompt = words.callIt("mac.add_model")
        // Archives too: a zip is not a model, but the models come out of it —
        // see ArchiveImport. Offering only model types meant a shop that had
        // just downloaded one could not even select it.
        panel.allowedContentTypes = LibraryImport.kinds.union(ArchiveImport.kinds).compactMap {
            UTType(filenameExtension: $0)
        }
        // A slicer's own type is not always registered on a Mac that has no
        // slicer, and a panel that will open nothing is worse than one that
        // opens too much.
        panel.allowsOtherFileTypes = true
        // WHAT HAPPENS TO THE ORIGINALS, asked in the same panel, LABELLED,
        // and warning about iCloud Drive and Dropbox when Move is chosen —
        // see `ImportOriginalsChoice`. It starts at Settings › Library's
        // answer and applies to THIS import only: it used to be remembered,
        // and a Move chosen here once then silently trashed the originals
        // of every folder dragged onto the library afterwards.
        let choice = ImportOriginalsChoice(words: words, moves: importMovesOriginals)
        panel.accessoryView = choice.view
        panel.isAccessoryViewDisclosed = true
        guard panel.runModal() == .OK, !panel.urls.isEmpty else { return }
        await addModelsToLibrary(panel.urls, movesOriginals: choice.moves)
    }

    /// Where the shop's answer to "keep my original files?" is remembered —
    /// this Mac's own defaults, not the book: it is about this Mac's folders.
    static let importMovesOriginalsKey = "libraryImportMovesOriginals"

    /// Adding models MOVES the originals in (they go to the Trash) only when
    /// the shop chose that. Absent is keep.
    ///
    /// ── WHY KEEP IS THE DEFAULT ───────────────────────────────────────────
    ///
    /// Every import used to trash its source. For a model in iCloud Drive or
    /// Dropbox that is a delete on every device the folder syncs to — the
    /// shop's other Mac, a partner's laptop — for a file it only meant to add
    /// here. A duplicate in Downloads is the recoverable half of that trade.
    var importMovesOriginals: Bool {
        UserDefaults.standard.bool(forKey: Self.importMovesOriginalsKey)
    }

    /// Every model under what was chosen, in a stable order.
    ///
    /// A folder is walked; a file is taken as it is. Anything that is not a
    /// kind the library holds is passed over silently — a folder of models has
    /// READMEs and slicer projects in it, and a summary that reported each of
    /// them as a failure would bury the ones that matter.
    ///
    /// The library's own root is skipped. Importing the vault into itself would
    /// refuse every file as a duplicate, which is harmless, and take a very long
    /// time to do it.
    static func modelsUnder(_ chosen: [URL], skipping root: String?) -> [LibraryImport.Incoming] {
        modelsUnder(chosen, skippingAll: root.map { [$0] } ?? [])
    }

    /// The same, skipping EVERY folder the library has lived in — the current
    /// one, the built-in vault, the mirror and every past location. Skipping
    /// only the current one meant importing from an old library folder moved
    /// out files that existing records still point at, and they then read as
    /// missing. And by folder boundary, so `/a/lib` does not also skip
    /// `/a/library2`. Found by a file-safety scan.
    nonisolated static func modelsUnder(_ chosen: [URL], skippingAll roots: [String]) -> [LibraryImport.Incoming] {
        let fm = FileManager.default
        var found: [LibraryImport.Incoming] = []
        let vaults = roots.filter { !$0.isEmpty }.map { URL(fileURLWithPath: $0).standardizedFileURL.path }
        func isInVault(_ u: URL) -> Bool {
            let path = u.standardizedFileURL.path
            return vaults.contains { path == $0 || path.hasPrefix($0.hasSuffix("/") ? $0 : $0 + "/") }
        }
        for url in chosen where !isInVault(url) {
            var isDir: ObjCBool = false
            guard fm.fileExists(atPath: url.path, isDirectory: &isDir) else { continue }
            if isDir.boolValue {
                let walker = fm.enumerator(at: url, includingPropertiesForKeys: LibraryImport.fileKeys,
                                           options: [.skipsHiddenFiles, .skipsPackageDescendants])
                var here: [URL] = []
                while let next = walker?.nextObject() as? URL {
                    // Regular files only: a symlink named `x.stl` in a folder
                    // the shop picked is a pointer to somewhere else on this
                    // Mac (or to `/dev/zero`, which hashes for ever), not a
                    // model that lives in that folder.
                    if LibraryImport.kinds.contains(next.pathExtension.lowercased()),
                       LibraryImport.isRegularFile(next),
                       !isInVault(next) {
                        here.append(next)
                    }
                }
                // Where it sat on disk IS the shop's grouping, but judged over
                // the WHOLE folder at once: a folder of several models is a
                // project, a folder of one names its model — see
                // `ImportGrouping.placements`.
                // And the photo that came with each — see `ModelPhoto`.
                let photos = ModelPhoto.candidates(for: here, everyModel: here, boundary: url)
                found += ImportGrouping.incoming(here, chosen: url).map {
                    var file = $0
                    file.photos = photos[$0.url] ?? []
                    return file
                }
            } else if LibraryImport.kinds.contains(url.pathExtension.lowercased()) {
                // Picked on its own: no group. The shop chose one file, not a set.
                // Its photo only by its own name: the folder it sits in is not
                // a project the shop chose.
                var file = LibraryImport.Incoming(url: url, group: nil)
                file.photos = ModelPhoto.candidates(for: [url], everyModel: [url], boundary: nil)[url] ?? []
                found.append(file)
            }
        }
        // Sorted so a run is repeatable and a person watching can follow it.
        return found.sorted { $0.url.path.localizedStandardCompare($1.url.path) == .orderedAscending }
    }

    /// Import everything under what was chosen.
    ///
    /// ONE reload at the end rather than one per file. `LibraryImport.add(_:shop:)`
    /// re-reads the whole book after each import, which is right for a single
    /// file and quadratic for three thousand — a megabyte of JSON parsed once
    /// per model. This calls the lower seam directly and reloads once.
    ///
    /// `known` grows as it goes, so two copies of the same model inside one
    /// selection do not both get in.
    func addModelsToLibrary(_ chosen: [URL], movesOriginals: Bool? = nil) async {
        let keepOriginal = !(movesOriginals ?? importMovesOriginals)
        clearLastOutcome()
        var reviewBase: URL?
        var reviewMembers: [String: URL] = [:]
        guard permitted("inventory", "create") else { importProblem = moveProblem; return }
        importCancelled = false
        guard let build = source.build, StoreLock.weOwnIt(build) else {
            importProblem = LibraryImport.Failure.notOurs.said(words); return
        }
        guard let roots = libraryRoots else {
            importProblem = LibraryImport.Failure.noLibrary.said(words); return
        }
        guard let engine else { importProblem = "the engine is not loaded"; return }

        // ARCHIVES FIRST, so what comes out of them is imported like anything
        // else. A shop downloads a model as a zip because that is how every
        // model site hands one over, and dropping one here used to do nothing
        // at all — the walk below looks for models and a `.zip` is not one, so
        // it was skipped in silence.
        //
        // The archive itself is never consumed: it stays where the shop put it,
        // and only copies of the models inside are moved into the vault.
        // Linked folders too: their files are indexed WHERE THEY ARE, and an
        // import from inside one would pull a file out from under its record.
        //
        // The walk (and each model's photo search) OFF the main actor, and
        // under the import banner: a pack dropped from a Drive folder is a
        // network round trip per directory, and on the main actor that was a
        // window frozen with nothing on it saying why (Nov 2026 review).
        importing = true
        defer { importing = false; importProgress = nil }
        let skipping = (roots.roots + [roots.primary] + linkedFolders)
        importScanning = true
        defer { importScanning = false }
        var files = await PinWork.run { Self.modelsUnder(chosen, skippingAll: skipping) }
        var scratches: [URL] = []
        var refusals: [String] = []
        // The archives chosen, and those INSIDE a chosen folder (follow-up 7:
        // a zip in a folder was walked past). Each unpacked one goes into the
        // plan under its own name, so a zipped print is planned too.
        let nested = await PinWork.run { Self.archivesUnder(chosen, skippingAll: skipping) }
        let archives = chosen.filter { ArchiveImport.kinds.contains($0.pathExtension.lowercased()) } + nested
        let planBase = (chosen.first(where: { (try? $0.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true }) ?? chosen.first)?
            .deletingLastPathComponent().standardizedFileURL
        var unpacked: [UnpackedArchive] = []
        // Chosen archives speak up; ones FOUND in a chosen folder say nothing
        // when they hold no models (a Downloads folder is mostly not prints).
        let chosenArchives = Set(chosen.map { $0.standardizedFileURL.path })
        var spent = 0
        for url in archives {
            // Stop, between archives: the ones not opened yet are left alone.
            if importCancelled { break }
            // The whole import's budget, across every archive it opens.
            if spent > ArchiveImport.importBudget {
                refusals.append(words.callIt("mac.import_archives_budget"))
                break
            }
            let quiet = !chosenArchives.contains(url.standardizedFileURL.path)
            do {
                let out = try await ArchiveImport.expand(url, engine: engine, quietIfEmpty: quiet)
                scratches.append(out.scratch)
                spent += out.bytes
                if let planBase {
                    // Its renders and notes too: the plan reads them as it reads a folder's.
                    unpacked.append(UnpackedArchive(prefix: Self.archivePrefix(url, base: planBase), scratch: out.scratch,
                                                    files: out.models + out.documents + out.extras))
                }
                // Grouped by the archive's own name, the way a folder of models
                // is grouped by the folder — see `ImportGrouping`.
                // Kept, not moved: they are scratch copies, deleted below,
                // and "move originals" would send each one to the Trash.
                files += ImportGrouping.incoming(archive: out.models, group: out.group,
                                                 documents: out.documents)
                    .map { var f = $0; f.keepOriginal = true; return f }
            } catch let refusal as ArchiveImport.Failure {
                if quiet, case .noModels = refusal { continue }
                refusals.append(refusal.description)
            } catch {
                refusals.append(self.said(error))
            }
        }
        // The scratch copies are imported as kept originals (copied in, never
        // trashed), and deleted here with the rest of the scratch folder.
        defer { for dir in scratches { try? FileManager.default.removeItem(at: dir) } }
        // Stop pressed while archives were opening: nothing is asked or written.
        if importCancelled { importNote = words.callIt("mac.ir_stopped_none"); return }

        guard !files.isEmpty else {
            // A refused archive is a reason, not an absence. "Nothing to
            // import" beside a zip the shop can see is the unhelpful half of
            // this, and it is what the old code would have said.
            importProblem = refusals.isEmpty
                ? words.callIt("mac.import_nothing")
                : refusals.joined(separator: "\n")
            return
        }
        if !refusals.isEmpty { importProblem = refusals.joined(separator: "\n") }
        // Stop pressed while it was looking: nothing is asked, nothing written.
        if importCancelled { importNote = words.callIt("mac.ir_stopped_none"); return }

        // THE PARTS OF ONE PRINT (Turki, Dec 4; Figma p36). Every file under
        // the chosen folders, by name, through the shared plan. When it needs
        // asking, the review sheet comes up before anything is written; when
        // it does not (every folder one model), the import goes on as always.
        var combined: [ImportRoute] = []
        var variantSets: [[URL]] = []
        var unitOf: [String: String] = [:]          // file path → importedFrom
        var notesOf: [String: [URL]] = [:]          // first file path → the group's short notes
        // The walk and the plan both off the main thread: names only, but a
        // big Downloads is thousands of them.
        let unpackedNow = unpacked
        if let (named, plan) = await PinWork.run({ () -> ((base: URL, files: [ImportPlanner.File], members: [String: URL]), ImportPlanner.Plan)? in
               guard let n = Self.importNames(chosen, skippingAll: skipping, archives: unpackedNow) else { return nil }
               return (n, ImportPlanner.plan(n.files))
           }), plan.needsReview, !importCancelled {
            importScanning = false
            let key = ImportPlanner.choiceKey(root: chosen.map(\.path).sorted().joined(separator: "\n"),
                                              names: named.files.map(\.path))
            let asked = ImportReview(plan: plan, base: named.base, folder: chosen.first?.lastPathComponent ?? "",
                                     fileCount: named.files.count, rememberKey: key,
                                     choices: rememberedImportChoices(key), names: [:])
            guard let answer = await askImportReview(asked) else {
                importNote = words.callIt("mac.ir_cancelled")
                return
            }
            if importCancelled { importNote = words.callIt("mac.ir_stopped_none"); return }
            if !key.isEmpty { rememberImportChoices(answer) }
            let byPath = Dictionary(files.map { ($0.url.standardizedFileURL.path, $0) }, uniquingKeysWith: { a, _ in a })
            var planned: Set<String> = []
            var next: [LibraryImport.Incoming] = []
            // A plan name, as the file it names: out of an archive's scratch
            // folder, or under the base.
            let url = { (rel: String) in named.members[rel] ?? named.base.appending(path: rel).standardizedFileURL }
            func incoming(_ rel: String, group: String?, pictures: [String] = []) -> LibraryImport.Incoming {
                let u = url(rel)
                var f = LibraryImport.Incoming(url: u, group: group)
                if let was = byPath[u.path] { f.photos = was.photos; f.documents = was.documents; f.keepOriginal = was.keepOriginal }
                // The group's own pictures go with its first model (nit 9).
                if !pictures.isEmpty { f.photos = pictures.map(url) + f.photos.filter { p in !pictures.map(url).contains(p) } }
                return f
            }
            // A kept-separate or version group: one model each, the first with
            // the group's pictures and short notes.
            func each(_ rels: [String], group: String?, unit: String, pictures: [String], notes: [String]) {
                for (i, rel) in rels.enumerated() {
                    next.append(incoming(rel, group: group, pictures: i == 0 ? pictures : []))
                    planned.insert(url(rel).path); unitOf[url(rel).path] = unit
                }
                if let head = rels.first, !notes.isEmpty { notesOf[url(head).path] = notes.map(url) }
            }
            for route in Self.importRoutes(answer) {
                switch route {
                case .asToday(let rel, let group, let unit):
                    next.append(incoming(rel, group: group)); planned.insert(url(rel).path); unitOf[url(rel).path] = unit
                case .separate(let rels, let group, let unit, let pictures, let notes):
                    each(rels, group: group, unit: unit, pictures: pictures, notes: notes)
                case .variants(let rels, let group, let unit, let pictures, let notes):
                    each(rels, group: group, unit: unit, pictures: pictures, notes: notes)
                    variantSets.append(rels.map(url))
                case .combined(_, _, let rels, _, _, _, _, _):
                    for rel in rels { planned.insert(url(rel).path) }
                    combined.append(route)
                }
            }
            // Anything the plan did not cover (a zip's members) goes as it came.
            files = next + files.filter { !planned.contains($0.url.standardizedFileURL.path) }
            reviewBase = named.base
            reviewMembers = named.members
        }
        importScanning = false

        let titles = Dictionary(self.files.compactMap { f in
            f.contentHash.map { ($0, f.title) }
        }, uniquingKeysWith: { a, _ in a })

        // The loop itself is `LibraryImport.addMany`, shared with `--import`.
        // What is left here is only how a WINDOW says what happened: a banner
        // per file, and a sentence at the end.
        let report = await LibraryImport.addMany(
            files,
            storeURL: build.storeURL,
            libraryRoot: URL(fileURLWithPath: roots.primary),
            knownHashes: Set(self.files.compactMap(\.contentHash)),
            nameOfExisting: { titles[$0] },
            engine: engine,
            keepOriginal: keepOriginal,
            analyseRisk: analysesRiskAtImport,
            owns: { StoreLock.weOwnIt(build) },
            whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) },
            shouldStop: { [weak self] in self?.importCancelled ?? false },
            progress: { [weak self] done, total, file in
                self?.importProgress = (done: done, total: total, name: file.lastPathComponent)
            })

        // THE COMBINED PRINTS, after the ordinary ones, under the same banner
        // and the same Stop (#3016 review: they ignored both).
        var made: [String] = []
        var combinedDuplicates = 0
        var knownNames: [String] = [], twiceNames: [String] = []
        var sharedParts = 0
        var combinedFailures: [String] = []
        var trashed = report.trashed
        var stopped = report.stopped
        if let base = reviewBase {
            // What the library holds NOW, ordinary imports of this run included
            // (#3016 review: the list missed them, and never grew).
            if !report.addedIds.isEmpty { await load(source) }
            var known = libraryKnown()
            for (i, route) in combined.enumerated() {
                guard case .combined(_, let name, let rels, let pictures, let notes, let group, let unit, let whole) = route else { continue }
                if importCancelled { stopped = true; break }
                importProgress = (done: i, total: combined.count, name: name)
                do {
                    let at = { (rel: String) in reviewMembers[rel] ?? base.appending(path: rel) }
                    // Out of an archive: scratch copies, deleted below — never
                    // the Trash's, whatever "move originals" says.
                    let fromArchive = rels.contains { reviewMembers[$0] != nil }
                    let outcome = try await importCombined(rels.map(at), name: name, group: group,
                                                           pictures: pictures.map(at),
                                                           notes: notes.map(at),
                                                           unit: unit, keepOriginal: keepOriginal || fromArchive,
                                                           whole: Set(whole.map { at($0).standardizedFileURL.path }),
                                                           known: known, nameOfExisting: { titles[$0] })
                    switch outcome {
                    case .made(let id, let gone, let added, let own, let twice, let shared):
                        made.append(id); trashed += gone
                        knownNames += own; twiceNames += twice; sharedParts += shared
                        // The next group shares every part of this one.
                        for (h, url) in added where !known.own.contains(h) { known.shared[h] = url }
                    case .duplicate: combinedDuplicates += 1
                    }
                } catch {
                    combinedFailures.append(name + ": " + said(error))
                }
            }
            var from: [String: String] = [:]
            var noteTexts: [String: String] = [:]
            for (u, id) in zip(report.addedURLs, report.addedIds) {
                let path = u.standardizedFileURL.path
                if let unit = unitOf[path] { from[id] = unit }
                if let notes = notesOf[path] { noteTexts[id] = await PinWork.run { Self.noteText(notes) } }
            }
            await noteImportedFrom(from, notes: noteTexts)
            await load(source)
            // Versions of one print: one stack each, all ONE undo step (nit 14).
            let idOf = Dictionary(zip(report.addedURLs.map { $0.standardizedFileURL.path }, report.addedIds),
                                  uniquingKeysWith: { a, _ in a })
            stackModelSets(variantSets.map { set in set.compactMap { idOf[$0.path] } })
        }
        await load(source)
        importProgress = nil
        // Into the bucket too, when the shop backs its library up there — the
        // combined models with the rest (#3016 review: they were left out).
        let addedIds = report.addedIds + made
        lastImportedIds = addedIds
        if !addedIds.isEmpty {
            // One import, however many models it brought in.
            Telemetry.feature(.libraryImport, in: self)
            Task { [weak self] in await self?.backUpToCloud(ids: addedIds) }
        }
        let failures = report.failures + combinedFailures
        importNote = words.callIt(keepOriginal ? "mac.import_done_kept" : "mac.import_done", [
            "moved": .number(Double(report.moved + made.count)),
            "duplicates": .number(Double(report.duplicates + combinedDuplicates)),
            "failed": .number(Double(failures.count)),
        ]) + Self.trashedNote(trashed, scratches: scratches, words: words)
            + (knownNames.isEmpty ? "" : " " + words.callIt("mac.ir_known_named", ["names": .string(Self.listed(knownNames))]))
            + (twiceNames.isEmpty ? "" : " " + words.callIt("mac.ir_twice_named", ["names": .string(Self.listed(twiceNames))]))
            + (sharedParts > 0 ? " " + words.counting(sharedParts, "mac.ir_shared") : "")
            + (stopped ? " " + words.callIt("mac.ir_stopped_rest") : "")
        if !failures.isEmpty {
            importProblem = [importProblem, failures.prefix(10).joined(separator: "\n")
                + (failures.count > 10 ? "\n" + "… and \(failures.count - 10) more" : "")]
                .compactMap { $0 }.joined(separator: "\n")
        }
    }

    /// Which of the shop's machines each measured model goes on.
    ///
    /// Only the models that were measured: a model with no `geometryKey` has no
    /// bounds, and guessing at one would put a warning on a screen about a fact
    /// nobody has.
    static func measureFit(_ files: [LibraryFile], machines: [JSONValue],
                           engine: KhaytEngine?) async -> [String: KhaytEngine.Fit] {
        guard engine != nil, !machines.isEmpty else { return [:] }
        // The rule is Swift (`PrintFit`): asked directly, not one engine hop
        // per model.
        var out: [String: KhaytEngine.Fit] = [:]
        for file in files {
            guard let mesh = file.mesh else { continue }
            out[file.id] = KhaytEngine.fit((x: mesh.x, y: mesh.y, z: mesh.z), among: machines)
        }
        return out
    }

    // MARK: - Converting a model

    /// Convert a model for another printer, and put the result where the shop
    /// says. `nil` target means normalise: strip the vendor's settings and
    /// leave a clean standard 3MF that any slicer opens.
    ///
    /// The save panel first, deliberately. A conversion that runs and then asks
    /// where to put it has already spent the time before the shop can change
    /// its mind, and a shop that cancels should have cost nothing.
    ///
    /// `extra` is what the converter sheet chose (`ConvertSheet`): a slot
    /// map, Full Spectrum, band-swap, a spool match, or `mode: normalize` for a
    /// printer from another ecosystem — the options the desktop's converter
    /// hands `hub:mf-convert`, by the same names.
    func convertModel(_ file: LibraryFile, targetId: String?, extra: [String: JSONValue] = [:]) async {
        guard permitted("inventory", "create") else { return }
        clearLastOutcome()
        guard let source = modelFile(for: file) else {
            convertProblem = words.callIt("mac.not_found"); return
        }
        guard let engine else { convertProblem = "the engine is not loaded"; return }

        let target = printerProfiles.first { $0.id == targetId }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedConvertName(file, target: target)
        panel.allowedContentTypes = [UTType(filenameExtension: "3mf")].compactMap { $0 }
        panel.canCreateDirectories = true

        // ASKED HERE, WITH EVERYTHING ELSE ABOUT WHERE IT GOES.
        //
        // In the same panel as the name and the folder, because it is the same
        // question — what this conversion is FOR. A shop converting a model to
        // move to a new printer wants the old one out of the way; a shop
        // keeping both wants both. Asking afterwards would be asking about work
        // already done.
        //
        // OFF by default. Keeping both is the answer that loses nothing.
        let replace = NSButton(checkboxWithTitle: words.callIt("mac.replace_original"),
                               target: nil, action: nil)
        replace.state = .off
        let holder = NSView(frame: NSRect(x: 0, y: 0, width: 320, height: 30))
        replace.frame = NSRect(x: 12, y: 5, width: 296, height: 20)
        holder.addSubview(replace)
        panel.accessoryView = holder

        guard panel.runModal() == .OK, let destination = panel.url else { return }
        let replaceOriginal = replace.state == .on

        converting = true
        defer { converting = false }
        var options = extra
        if let targetId {
            // One of the shop's own printers travels whole (`targetProfile`):
            // the converter has no registry entry to look it up by.
            for (key, value) in convertTarget(targetId) { options[key] = value }
        } else { options["mode"] = .string("normalize") }

        do {
            _ = try await Converter.convert(source, into: destination,
                                            options: options, engine: engine)

            // AND INTO THE LIBRARY.
            //
            // A conversion used to end at a file in a folder. The shop then had
            // to go and import the thing it had just made, in the one app whose
            // whole job is knowing what models it has — so the converted file
            // was the only model in the building Khayt did not know about.
            //
            // `keepOriginal: true` because the shop chose that folder in a save
            // panel a moment ago. The import copies the bytes in and would
            // otherwise take the file away from where it was just asked to put
            // it. The library ends up with its own copy, which is what the
            // library is.
            //
            // A failed import is NOT a failed conversion: the file exists and is
            // correct, and saying otherwise would send a shop looking for a
            // problem with a conversion that worked. It is said separately.
            var landed = false
            var addedId: String?
            do {
                addedId = try await LibraryImport.add(destination, shop: self, keepOriginal: true).id
                landed = true
            } catch let refusal as LibraryImport.Failure {
                convertProblem = refusal.said(words)
            } catch {
                convertProblem = self.said(error)
            }

            // Only once the replacement is IN the library. Putting the
            // original aside in favour of a file the library does not have
            // would leave the shop with neither.
            // BY THE ID THE IMPORT HANDED BACK. Looked up by title, the first
            // model of that name won — an older conversion, or the original
            // itself, which was then put aside as superseded by itself.
            // The original's photo, tags and details onto the copy, before it
            // can be superseded (`Shop+ConversionCarry`).
            var carried = false
            if landed, let addedId {
                carried = await carryConversions([ConversionOutput(originalId: file.id, newId: addedId)],
                                                 retargeted: targetId != nil)
            }
            if replaceOriginal, landed, let addedId, addedId != file.id,
               files.contains(where: { $0.id == addedId }) {
                await supersede(file, with: addedId)       // reloads
            } else if carried {
                await load(self.source)
            }

            convertNote = words.callIt(landed ? "mac.converted_into_library" : "mac.converted", [
                "name": .string(destination.lastPathComponent),
                "target": .string(target?.name ?? words.callIt("mac.standard_3mf")),
            ])
        } catch let refusal as Converter.Failure {
            convertProblem = refusal.said(words)
        } catch {
            convertProblem = self.said(error)
        }
    }

    /// "Split into plates (one file each)": every plate of a multi-plate
    /// project converted into a file of its own, in a folder the shop picks,
    /// each with only the colours its plate prints with
    /// (`Converter.convertPlates`, `lib/plate-split.js`). Every file goes into
    /// the library as well, as a single conversion does. A plate that cannot
    /// stand alone is said by number; the others are still written.
    ///
    /// `bindMeshes` when the project has more colours than the target has
    /// slots: a plate's own colour map reads and rewrites its paint.
    func convertModelPlates(_ file: LibraryFile, targetId: String?, extra: [String: JSONValue] = [:],
                            bindMeshes: Bool) async {
        guard permitted("inventory", "create") else { return }
        clearLastOutcome()
        guard let source = modelFile(for: file) else {
            convertProblem = words.callIt("mac.not_found"); return
        }
        guard let engine else { convertProblem = "the engine is not loaded"; return }

        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.message = words.callIt("mac.cv_split_folder")
        panel.prompt = words.callIt("conv.batch_dest_folder")
        guard panel.runModal() == .OK, let folder = panel.url else { return }

        converting = true
        defer { converting = false }
        var options = extra
        if let targetId {
            for (key, value) in convertTarget(targetId) { options[key] = value }
        } else { options["mode"] = .string("normalize") }

        do {
            let results = try await Converter.convertPlates(source, into: folder, options: options,
                                                            bindMeshes: bindMeshes, engine: engine)
            var saved = 0
            var outputs: [ConversionOutput] = []
            var problems: [String] = []
            for result in results {
                guard let url = result.url else {
                    problems.append(words.callIt("mac.cv_split_failed", [
                        "n": .string(Money.quantity(Double(result.index), decimals: 0)),
                        "why": .string(result.error ?? "")]))
                    continue
                }
                saved += 1
                // A failed import is not a failed conversion, as for one file.
                do {
                    let added = try await LibraryImport.add(url, shop: self, keepOriginal: true)
                    outputs.append(ConversionOutput(originalId: file.id, newId: added.id))
                }
                catch let refusal as LibraryImport.Failure { problems.append(refusal.said(words)) }
                catch { problems.append(self.said(error)) }
            }
            convertNote = words.callIt("mac.cv_split_done", [
                "ok": .string(Money.quantity(Double(saved), decimals: 0)),
                "n": .string(Money.quantity(Double(results.count), decimals: 0)),
                "folder": .string(folder.lastPathComponent)])
            if !problems.isEmpty { convertProblem = problems.joined(separator: "\n") }
            // Every plate's copy at once: one read and one write of the book.
            if await carryConversions(outputs, retargeted: targetId != nil) { await load(self.source) }
        } catch let refusal as Converter.Failure {
            convertProblem = refusal.said(words)
        } catch {
            convertProblem = self.said(error)
        }
    }

    /// Put a model aside because another has taken its place.
    ///
    /// ARCHIVED, NOT DELETED. A job printed from this model months ago was
    /// printed from THESE bytes. Deleting them so the converted file could take
    /// the record's place would make that job appear to have been printed from
    /// a file it never saw, and a book that misreports its own history is worse
    /// than a library with one extra thing in it.
    ///
    /// So the record keeps everything it had, gains the date and the id of what
    /// replaced it, and stops being offered. The file stays where it is.
    func supersede(_ original: LibraryFile, with replacement: String) async {
        guard permitted("inventory", "edit") else { return }
        guard let build = source.build else { return }
        let now = ISO8601DateFormatter().string(from: Date())
        do {
            try await StoreWriter.updateRecordOffMain(build, collection: "printFiles", id: original.id) { record in
                record["archivedAt"] = .string(now)
                record["supersededBy"] = .string(replacement)
            }
        } catch {
            convertProblem = self.said(error)
            return
        }
        await load(source)
    }

    /// Put models aside by hand: out of the library's list, still in the book.
    ///
    /// The same field a conversion writes (`archivedAt`), without
    /// `supersededBy` — nothing replaced these, the shop simply stopped
    /// choosing them. NOTHING ON DISK IS TOUCHED: not the file, not its
    /// folder, not a sidecar. A job printed from one of these months ago was
    /// printed from those bytes, and the Archived view is where they come back
    /// from. One write for the whole selection, and undoable, like every other
    /// library edit (`editFiles`).
    @discardableResult
    func archive(_ ids: Set<LibraryFile.ID>) -> Bool {
        let at = StoreWriter.iso(Date())
        let named = ids.count > 1
            ? words.callIt("mac.archive_n_models", ["n": .number(Double(ids.count))])
            : words.callIt("mac.archive_model")
        return editFiles(ids, named: named) { record in
            // A model already put aside keeps the date it was put aside on.
            if case .string(let was)? = record["archivedAt"], !was.isEmpty { return }
            record["archivedAt"] = .string(at)
        }
    }

    /// Bring models back into the library.
    ///
    /// The other half, because a one-way door is not a decision a shop should
    /// have to be sure about before it makes it. Clears `supersededBy` too:
    /// a converted original brought back is a model in its own right again.
    @discardableResult
    func unarchive(_ ids: Set<LibraryFile.ID>) -> Bool {
        let named = ids.count > 1
            ? words.callIt("mac.unarchive_n_models", ["n": .number(Double(ids.count))])
            : words.callIt("mac.unarchive_model")
        // An original a conversion replaced, whose conversion is still in
        // the library: restoring it gives the shop two. Said once, counted.
        let both = ids.count { id in
            guard let file = libraryFile(id: id), let next = file.supersededBy, !next.isEmpty else { return false }
            return libraryFile(id: next) != nil
        }
        let wrote = editFiles(ids, named: named) { record in
            record.removeValue(forKey: "archivedAt")
            record.removeValue(forKey: "supersededBy")
        }
        if wrote, both > 0 {
            importNote = both == 1
                ? words.callIt("mac.unarchive_both_one")
                : words.callIt("mac.unarchive_both_n", ["n": .number(Double(both))])
        }
        return wrote
    }

    /// Give a model a new title — its `name`, never its file.
    ///
    /// The FILE keeps the name it has: `originalName` and the folder are what
    /// the vault, the sidecars and the other app find it by, and a past job
    /// names the model by id. What a shop renames is what it reads on the tile
    /// (`LibraryFile.title`). Through `editFiles`, so it is one write on the
    /// store's chain and ⌘Z puts the old title back.
    ///
    /// Refused when the title is blank once trimmed — a blank `name` falls back
    /// to the filename, which reads as the rename having been ignored — or
    /// when nothing would change.
    @discardableResult
    func rename(_ id: LibraryFile.ID, to typed: String) -> Bool {
        let title = Self.cleanTitle(typed)
        guard !title.isEmpty, let file = libraryFile(id: id), file.name != title else { return false }
        return editFiles([id], named: words.callIt("mac.rename_model_undo")) { record in
            record["name"] = .string(title)
        }
    }

    /// What a typed title is stored as: one line, trimmed. A newline pasted
    /// into a title would break every one-line place it is drawn.
    nonisolated static func cleanTitle(_ typed: String) -> String {
        typed.components(separatedBy: .newlines).joined(separator: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Start renaming a model: it becomes the selection, and the inspector
    /// opens its title for editing.
    func beginRename(_ file: LibraryFile) {
        if fileSelection != [file.id] { select(file, modifiers: .replace) }
        renamingFileId = file.id
    }

    /// The selected models that are (true) or are not (false) put aside.
    func selectedArchiveIds(_ archived: Bool) -> Set<LibraryFile.ID> {
        Set(selectedFiles.filter { $0.isArchived == archived }.map(\.id))
    }

    /// What Archive or Restore acts on from a model's menu: every model
    /// selected when it is one of them, else that model alone — and only the
    /// ones the action would change.
    func archiveTargets(for file: LibraryFile, archiving: Bool) -> Set<LibraryFile.ID> {
        let picked = selectedFiles
        let pool = picked.contains(where: { $0.id == file.id }) && picked.count > 1 ? picked : [file]
        return Set(pool.filter { $0.isArchived != archiving }.map(\.id))
    }

    /// `Falcon hood — Snapmaker U1.3mf`. The target in the name, because a
    /// folder of conversions of one model is otherwise a folder of the same
    /// filename with numbers after it.
    func suggestedConvertName(_ file: LibraryFile,
                              target: KhaytEngine.PrinterProfile?) -> String {
        let base = file.title.isEmpty ? "model" : file.title
        let suffix = target?.name ?? words.callIt("mac.standard_3mf")
        return "\(base) — \(suffix).3mf"
    }

    // MARK: - What the library shows

    /// The groups a shop has actually made, in the order it reads them.
    ///
    /// Kept per change to the book (`LibraryMemo.groups`): on 14,151 models it
    /// took 36 ms, and the sidebar, the toolbar's Group menu, the Edit menu
    /// and the inspector each read it on every draw, so choosing a model
    /// paid for it several times over (Nov 2 2026).
    var groups: [String] {
        let memo = libraryMemo
        _ = files.count
        if memo.groupsRevision == filesRevision { return memo.groups }
        let out = buildGroups()
        memo.groupsRevision = filesRevision
        memo.groups = out
        return out
    }

    private func buildGroups() -> [String] {
        var seen = Set<String>(), out: [String] = []
        for g in files.compactMap(\.groupName) where !seen.contains(g) {
            seen.insert(g); out.append(g)
        }
        return out.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    }

    var ungroupedCount: Int { files.count { $0.groupName == nil } }

    /// Every folder in the library, including the levels between — so a file
    /// filed under `A/B/C` offers `A`, `A/B` and `A/B/C` as places to move to,
    /// not only the leaf it happens to sit in.
    /// Kept per change to the book, as `groups` is (42 ms on 14,151 models).
    var folderPaths: [String] {
        let memo = libraryMemo
        _ = files.count
        if memo.folderPathsRevision == filesRevision { return memo.folderPaths }
        let out = buildFolderPaths()
        memo.folderPathsRevision = filesRevision
        memo.folderPaths = out
        return out
    }

    private func buildFolderPaths() -> [String] {
        var seen = Set<String>()
        for group in files.compactMap(\.groupName) {
            var parts: [String] = []
            for level in group.components(separatedBy: ImportGrouping.separator) {
                parts.append(level)
                seen.insert(parts.joined(separator: ImportGrouping.separator))
            }
        }
        return seen.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    }

    // MARK: - Where a model came from

    /// Record what a model's licence is, on everything selected.
    ///
    /// ── WHY THIS HAD TO EXIST ─────────────────────────────────────────────
    ///
    /// The inspector has always READ a licence and nothing on this Mac could
    /// write one, so on a real book the panel was blank on every model and the
    /// only way to fill it in was to open the other app. A library holds work
    /// the shop made and models it downloaded, they look identical in a grid,
    /// and the difference decides whether a print can be SOLD.
    ///
    /// An empty string CLEARS it, back to "nobody has recorded one" — which is
    /// not the same as "may not be sold" and must stay reachable, because a
    /// licence set by mistake is worse than no licence at all.
    func fileSelection(licence: String) async {
        let ids = selectedIds
        guard !ids.isEmpty else { return }
        // Through `ModelLicence`, so a value this app cannot name never reaches
        // the book: the id stored is the module's own spelling of it.
        let id = ModelLicence.find(licence)?.id ?? ""
        guard !licence.isEmpty == !id.isEmpty else {
            writeProblem = words.callIt("mac.licence_unknown"); return
        }
        let named = id.isEmpty ? words.callIt("mac.licence_cleared")
                               : words.callIt("mac.licence_set")
        editFiles(ids, named: named) { record in
            record["licence"] = .string(id)
        }
    }

    /// Record the proof behind a bought licence — code, verification page, last
    /// day covered. Blank clears a field. A link must be an http(s) address and
    /// a date must be a real `YYYY-MM-DD`, or nothing is written: a proof the
    /// shop cannot click, or a date `lib/model-licence.js` cannot read, is a
    /// proof that silently never expires.
    ///
    /// `alsoFor`: other models by the same designer the shop's licence covers
    /// (a membership or merchant tier covers the designer's whole catalogue).
    /// They become `commercial` with the same proof, in the same Undo step, so
    /// renewing the membership is one edit, not one per model.
    func setLicenceProof(_ fileId: LibraryFile.ID, code: String, url: String, expires: String,
                         alsoFor others: [LibraryFile.ID] = []) {
        let code = code.trimmingCharacters(in: .whitespacesAndNewlines)
        let url = url.trimmingCharacters(in: .whitespacesAndNewlines)
        let expires = expires.trimmingCharacters(in: .whitespacesAndNewlines)
        if !url.isEmpty {
            guard let u = URL(string: url), ["http", "https"].contains(u.scheme?.lowercased() ?? ""),
                  u.host() != nil else { writeProblem = words.callIt("mac.licence_bad_link"); return }
        }
        if !expires.isEmpty {
            let f = DateFormatter()
            f.calendar = Calendar(identifier: .gregorian)
            f.locale = Locale(identifier: "en_US_POSIX")
            f.dateFormat = "yyyy-MM-dd"
            guard f.date(from: expires).map({ f.string(from: $0) == expires }) == true else {
                writeProblem = words.callIt("mac.licence_bad_date"); return
            }
        }
        let widened = Set(others).subtracting([fileId])
        // Widening turns NonCommercial and Standard Digital File models
        // sellable, so it takes the proof that says so: a code or a page.
        // An end date alone proves nothing.
        if !widened.isEmpty, code.isEmpty, url.isEmpty {
            writeProblem = words.callIt("mac.licence_whole_needs_proof"); return
        }
        editFiles(widened.union([fileId]), named: words.callIt("mac.licence_proof")) { record in
            Self.applyLicenceProof(&record, code: code, url: url, expires: expires)
        }
    }

    /// One record's share of `setLicenceProof`: it becomes `commercial` — bought
    /// from the designer — and carries the proof.
    ///
    /// ── THE FREE VERSION AND THE PAID ONE ─────────────────────────────────
    ///
    /// Turki (Nov 2026): "it's always possible that there is a free version not
    /// allowed to sell and a special commercial licence version". A model
    /// downloaded under NonCommercial or a site's Standard Digital File
    /// License is very often sold again by the same designer with a licence to
    /// sell prints. The file is the same; the shop's right to sell is not. So
    /// "I have a licence to sell prints" on a NonCommercial model records it
    /// as bought, which overrides the free licence everywhere a sale asks
    /// (`ModelLicence.saleProblems`, `remixProblems`). A code, page or end date
    /// is optional for one model; widening to a whole catalogue still needs
    /// a code or a page (above).
    nonisolated static func applyLicenceProof(_ record: inout [String: JSONValue],
                                              code: String, url: String, expires: String) {
        record["licence"] = .string("commercial")
        for (key, value) in [("licenceCode", code), ("licenceUrl", url), ("licenceExpires", expires)] {
            if value.isEmpty { record.removeValue(forKey: key) } else { record[key] = .string(value) }
        }
    }

    /// The other models by the designer `file` names, that a licence bought
    /// from that designer could cover: same `source` (not an address), not
    /// the shop's own work. Empty when the file names no designer.
    func sameDesigner(as file: LibraryFile) -> [LibraryFile] { Self.sameDesigner(as: file, in: files) }

    nonisolated static func sameDesigner(as file: LibraryFile, in files: [LibraryFile]) -> [LibraryFile] {
        let designer = (file.source ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !designer.isEmpty, !designer.lowercased().hasPrefix("http") else { return [] }
        return files.filter {
            $0.id != file.id && ($0.licence ?? "") != "own"
                && ($0.source ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    .compare(designer, options: [.caseInsensitive, .diacriticInsensitive]) == .orderedSame
        }
    }

    /// The models behind a job or a product that may not be sold TODAY —
    /// non-commercial, or a bought licence past its last day. Unknown licences
    /// are not in it: unknown is not no. `ModelLicence.saleProblems`.
    func saleProblems(_ printFileIds: [String]) -> [ModelLicence.SaleProblem] {
        ModelLicence.saleProblems(printFileIds, records: libraryRows, today: Self.today())
            + Self.remixProblems(printFileIds, files: files, today: Self.today())
    }

    /// Remixes whose ORIGINAL may not be sold, where the remix itself says
    /// nothing that settles it.
    ///
    /// A remix carries its parent's terms (NC stays NC, and a platform's
    /// personal-use terms cover a remix of the file). So a model whose
    /// `remixOf` names a library model — matched by its page address — that
    /// may not be sold is a problem too, unless the remix is the shop's own
    /// licence to give (`commercial`, bought) or already a problem by itself.
    /// An original that is not in the library is not guessed at.
    nonisolated static func remixProblems(_ ids: [String], files: [LibraryFile],
                                          today: String) -> [ModelLicence.SaleProblem] {
        func key(_ s: String?) -> String {
            var t = (s ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            while t.hasSuffix("/") { t.removeLast() }
            return t
        }
        var seen = Set<String>()
        var out: [ModelLicence.SaleProblem] = []
        for id in ids where seen.insert(id).inserted {
            guard let file = files.first(where: { $0.id == id }) else { continue }
            let parentUrl = key(file.remixOf)
            guard !parentUrl.isEmpty,
                  ModelLicence.sellable(file.licence) != false,
                  (file.licence ?? "") != "commercial",
                  let parent = files.first(where: { $0.id != id && key($0.sourceUrl) == parentUrl }),
                  ModelLicence.sellable(parent.licence) == false else { continue }
            out.append(.init(id: id, name: file.title, licence: parent.licence ?? "",
                             reason: "remix", until: parent.title))
        }
        return out
    }

    /// Record (or clear, with blank) what the selection is a remix of.
    func setRemixOfOnSelection(_ typed: String) async {
        let ids = selectedIds
        guard !ids.isEmpty else { return }
        let url = String(typed.trimmingCharacters(in: .whitespacesAndNewlines).prefix(500))
        if !url.isEmpty, WebSave.https(url) == nil {
            writeProblem = words.callIt("mac.licence_bad_link"); return
        }
        editFiles(ids, named: words.callIt("mac.remix_set")) { record in
            if url.isEmpty { record.removeValue(forKey: "remixOf") } else { record["remixOf"] = .string(url) }
        }
    }

    var remixOfOnSelection: String {
        let chosen = selectedFiles
        guard let first = chosen.first?.remixOf else { return "" }
        return chosen.allSatisfy { ($0.remixOf ?? "") == first } ? first : ""
    }

    /// The designers a sale of these models must credit (CC BY licences).
    func licenceCredits(_ printFileIds: [String]) -> [ModelLicence.Credit] {
        ModelLicence.credits(printFileIds, records: libraryRows)
    }

    /// Read provenance out of the model files a shop ALREADY has.
    ///
    /// ── A FIX ONLY ON NEW IMPORTS STRANDS THE WHOLE LIBRARY ───────────────
    ///
    /// Reading the designer and the licence at import time fixes every model
    /// added from now on and nothing a shop has. This book holds ninety 3MFs;
    /// twenty-one of them name a designer in the file and three are
    /// non-commercial, and not one of those records was written by an import
    /// that knew to look. So the same read runs over what is on disk.
    ///
    /// ── IT ONLY EVER FILLS A BLANK ────────────────────────────────────────
    ///
    /// Never overwrites. A shop that typed "my own design" over a file whose
    /// metadata still names the creator it was remixed from has said something
    /// this must not undo — and a licence a person CHOSE outranks one a slicer
    /// copied. So a record with either field already set is left entirely
    /// alone, which also makes running this twice free.
    ///
    /// Returns how many records gained something, so the shop is told rather
    /// than left to go and look.
    @discardableResult
    func readProvenanceFromFiles() async -> Int {
        // Every record with no licence yet, not only those with no designer
        // either: a file whose designer was read when its licence (`Standard
        // Digital File License`) still translated to nothing was otherwise
        // never asked again.
        let blank = files.filter { ($0.licence ?? "").isEmpty }
        // A page saved from the web worded its licence already: translated
        // from that, with no file to open.
        var fromPage: [LibraryFile.ID: (source: String, licence: String)] = [:]
        for file in blank {
            if let text = file.sourceLicenceText, let licence = ModelLicence.fromFile(text) {
                fromPage[file.id] = ("", licence.id)
            }
        }
        let candidates = blank.filter { fromPage[$0.id] == nil }
        guard !candidates.isEmpty || !fromPage.isEmpty else { return 0 }

        // Read first, write once, and read OFF the main thread: this opens
        // up to a few hundred model zips, and doing that on the MainActor
        // froze the window just after launch.
        let roots = libraryRoots?.roots, trusted = linkedFolders
        let isOnline = linkedIsOnline
        // On a dispatch queue, not a detached task holding a cooperative
        // thread for a few hundred zips. Where each model is, too: finding
        // it is a stat per root, a round trip each on a NAS or a cloud drive.
        let read: [LibraryFile.ID: (designer: String, licence: String)] = await PinWork.run {
            var out: [LibraryFile.ID: (designer: String, licence: String)] = [:]
            for file in candidates {
                guard let url = Shop.modelFile(for: file, roots: roots, linked: trusted) else { continue }
                // Never a linked file the cloud would have to download first.
                if file.isLinked, isOnline(url) { continue }
                guard let said = Mesh.provenance(of: url) else { continue }
                out[file.id] = (said.designer, said.licence)
            }
            return out
        }
        var found = fromPage
        for (id, said) in read {
            let licence = ModelLicence.fromFile(said.licence)?.id ?? ""
            guard !said.designer.isEmpty || !licence.isEmpty else { continue }
            found[id] = (said.designer, licence)
        }
        guard !found.isEmpty, let build = source.build else { return 0 }

        // NOT `editFiles`: that registers an Undo, and the first Cmd-Z after
        // launch then undid a change the shop never made. And each field is
        // filled only if it is STILL blank in the book as it is now — a
        // source typed while the zips were being read is the shop's, and
        // wins. Found by the September 2026 scan.
        let filled = found
        do {
            // lock: system — background: where a model came from, read out of the files themselves.
            // Off the main actor: the whole book is read and written.
            try await StoreWriter.updateOffMain(build) { root in
                let found = filled
                guard case .array(var rows)? = root["printFiles"] else { return }
                for i in rows.indices {
                    guard case .object(var record) = rows[i],
                          case .string(let id)? = record["id"], let said = found[id] else { continue }
                    var changed = false
                    if !said.source.isEmpty, (Self.plainString(record["source"]) ?? "").isEmpty {
                        record["source"] = .string(said.source); changed = true
                    }
                    if !said.licence.isEmpty, (Self.plainString(record["licence"]) ?? "").isEmpty {
                        record["licence"] = .string(said.licence); changed = true
                    }
                    guard changed else { continue }
                    StoreWriter.stamp(&record)
                    rows[i] = .object(record)
                }
                root["printFiles"] = .array(rows)
            }
        } catch {
            return 0
        }
        await load(source)
        return found.count
    }

    /// Record where a model came from — a model-site URL, or the shop's own
    /// name for it. Free text on purpose: it is a note to a person.
    func setSourceOnSelection(_ typed: String) async {
        let ids = selectedIds
        guard !ids.isEmpty else { return }
        // Trimmed and capped at the other app's own `maxlength`, so a source
        // typed here is one it will show back.
        let source = String(typed.trimmingCharacters(in: .whitespacesAndNewlines).prefix(300))
        editFiles(ids, named: words.callIt("mac.source_set")) { record in
            record["source"] = .string(source)
        }
    }

    /// The licence everything selected already carries, or nil when they
    /// disagree — the same reasoning as `tagsOnSelection`: showing one model's
    /// answer and writing it to the rest would hand them one they never had.
    var licenceOnSelection: String? {
        let chosen = selectedFiles
        guard let first = chosen.first else { return nil }
        let id = ModelLicence.find(first.licence)?.id ?? ""
        return chosen.allSatisfy { (ModelLicence.find($0.licence)?.id ?? "") == id } ? id : nil
    }

    /// The source shared by everything selected, or empty when they disagree.
    var sourceOnSelection: String {
        let chosen = selectedFiles
        guard let first = chosen.first?.source else { return "" }
        return chosen.allSatisfy { ($0.source ?? "") == first } ? first : ""
    }

    /// What the tag box starts with: the tags shared by everything selected.
    ///
    /// Not the first one's tags. With several chosen, showing one model's tags
    /// and then writing them to all of them would quietly hand the rest a set
    /// they never had.
    var tagsOnSelection: [String] {
        let chosen = selectedFiles
        guard let first = chosen.first else { return [] }
        var shared = first.tags ?? []
        for file in chosen.dropFirst() {
            let theirs = Set((file.tags ?? []).map { $0.lowercased() })
            shared = shared.filter { theirs.contains($0.lowercased()) }
        }
        return shared
    }

    /// What the library grid shows: projects as folders, then loose files.
    ///
    /// Only at the TOP of the library. Inside a folder the shelf already
    /// carries the group, and the grid is the files in it — a folder within a
    /// folder is a different feature and this is not pretending to be it.
    /// Is this file's group the folder being looked at, or somewhere beneath
    /// it?
    ///
    /// The separator matters: `MyProject` must not swallow `MyProjectile`, so
    /// a deeper match has to be on `MyProject/` and never on the bare prefix.
    nonisolated static func isUnder(_ group: String?, _ folder: String) -> Bool {
        guard let group else { return false }
        return group == folder || group.hasPrefix(folder + ImportGrouping.separator)
    }

    var shownEntries: [LibraryEntry] {
        // THE ONE BUILDER of what the grid draws: the selection
        // (`visibleFiles`) is read from this list, so a new way of drawing
        // the library belongs here and nowhere else. See `libraryShowsFlat`.
        // Built in `memoEntries`, once per change to what it depends on.
        memoEntries().entries
    }

    /// The library's tiles, without a shop around it, so it can be tested on
    /// a library with groups in it (the sample book has none).
    ///
    /// - Inside a folder, either view: that folder's own levels. A project
    ///   with levels shows its sub-folders when it is opened; before that it
    ///   showed a flat list of everything beneath it, which was as hard to
    ///   read as the flat import it replaced.
    /// - Groups view at the top: every group a tile, loose models as models.
    /// - All models, searching or filtering: the matches flat, wherever they
    ///   live, the way a Finder search is — each tile names its group
    ///   (`Cell.groupShown`) with a way into it.
    /// - All models otherwise: a group that is one print in parts is one
    ///   tile, a collection's models are models (`LibraryEntry.allModels`).
    ///   Before the kinds existed this was every model flat, and a group the
    ///   shop had just made was nowhere to be seen — reported as *"the group I
    ///   created still appears as single models in All models"*.
    static func libraryEntries(_ files: [LibraryFile], under group: String?, flat: Bool,
                               showingMatches: Bool, kinds: [String: GroupKind],
                               order: (LibraryFile, LibraryFile) -> Bool) -> [LibraryEntry] {
        if showsFlat(under: group, flat: flat, showingMatches: showingMatches) {
            return files.map { LibraryEntry.file($0) }
        }
        if group != nil || !flat { return LibraryEntry.top(of: files, under: group, order: order) }
        return LibraryEntry.allModels(of: files, kinds: kinds, order: order)
    }

    /// Is every shown model its own tile? Only in All models, at the top, while
    /// a search or filter is on. Plain All models is NOT flat any more: a
    /// group that is one print in parts collapses to one tile.
    nonisolated static func showsFlat(under group: String?, flat: Bool, showingMatches: Bool) -> Bool {
        group == nil && flat && showingMatches
    }

    /// One axis of the library filter: a name, or the things that have none.
    ///
    /// "Unfiled" is a CASE rather than a sentinel string. The other app used a
    /// magic value and it went through a `data-` attribute, where a NUL became
    /// U+FFFD and the chip quietly matched nothing — the Unfiled chip was dead
    /// for weeks. A case cannot be mangled on the way to a comparison.
    enum FilterChoice: Hashable {
        case named(String)
        case unfiled

        /// Does a record's value for this axis match? Case-insensitively,
        /// because the shop's own spellings are folded everywhere else too.
        func matches(_ value: String?) -> Bool {
            switch self {
            case .unfiled: return (value ?? "").isEmpty
            case .named(let want):
                return (value ?? "").lowercased() == want.lowercased()
            }
        }
    }

    /// The chips the library filter bar offers.
    ///
    /// ── EVERY AXIS IS COUNTED OVER WHAT THE OTHERS LEAVE ──────────────────
    ///
    /// A chip says a number, a shop decides whether to press it on that number,
    /// and a count describing a different population from the grid under it is
    /// a lie the shop cannot see. The other app shipped exactly that and its own
    /// note records the symptom: *"these counted the whole catalogue while the
    /// grid narrows on three things at once, so with a category on, a group
    /// chip said 7 and pressing it showed 2."*
    ///
    /// So each axis is counted over the rows the OTHER axes leave — the shelf,
    /// the search box and the two chips that are not this one. Counting a chip
    /// against its own axis would instead narrow the row to whatever is already
    /// on and the shop could never press a second value.
    ///
    /// ── AND FROM THE SHARED RULE, NOT FROM SWIFT ──────────────────────────
    ///
    /// The arithmetic is the easy half. What matters is the FOLDING: a shop that
    /// typed "Wall art" once and "wall art" twice has one category holding
    /// three, not two holding some each. `Dictionary(grouping:)` would get the
    /// sum right and the shop's own idea of its library wrong.
    struct LibraryFacets: Equatable {
        var categories: [KhaytEngine.GroupCount] = []
        var tags: [KhaytEngine.GroupCount] = []
        /// Models in no project at all — the answer to "what have I not filed
        /// yet". Zero inside a folder, where nothing can be unfiled, which is
        /// how that chip disappears when it would teach the wrong thing.
        var unfiled = 0
        /// Models this shop has never actually made.
        ///
        /// The other library tools in this category carry a printed FLAG a
        /// person ticks. Khayt has the real answer — its finished jobs name
        /// the model they made (`parts[].printFileId`), and `PrintHistory`
        /// (`lib/print-history.js`) counts them, merged with the record's own
        /// `timesPrinted` (which only the desktop's manual "log a print" ever
        /// wrote, and NO job does) into `LibraryFile.printCount` — so this is
        /// a fact rather than a reminder, and the question it answers is the
        /// one a shop with a big library asks: what have I collected and never
        /// printed.
        var neverPrinted = 0
        /// Per machine that says what it has loaded: how many models could
        /// start on it now, without a spool swap.
        var ready: [Ready] = []
        /// Creators, busiest first; see `LibraryFile.creator`.
        var creators: [CreatorCount] = []
        var printNext = 0
        var duplicates = 0
        /// Models put aside (`LibraryFile.archivedAt`), for the Show menu's
        /// Archived view — in the shelf, over what the other chips leave.
        var archived = 0
        /// Not on this Mac, and on this Mac with no copy online.
        var onlineOnly = 0
        var thisMacOnly = 0
        /// Ready on at least one machine that says what it has loaded.
        var readyAnywhere = 0
        /// Neither a print time nor a weight known.
        var noFigures = 0
        /// A catalogue product is made from it.
        var inCatalogue = 0
        /// Saved from a web page with the browser extension.
        var fromWeb = 0
        /// Per machine that prints in 3D: how many models go on its bed —
        /// the tile chip's count (`LibraryFitChips`), over what the other
        /// axes leave.
        var fits: [Ready] = []
        /// Per Colour row (`ColourFamily.tokens`: the families, `multi`,
        /// `none`): how many models are under it. A multicolour model is
        /// counted under EACH of its families and under `multi`, so the rows
        /// add up to more than the library — on purpose.
        var colours: [String: Int] = [:]
        /// Per File type row (`ModelFileType` raw values).
        var fileTypes: [String: Int] = [:]
        struct Ready: Equatable, Identifiable {
            let machineId: String
            let machineName: String
            let count: Int
            var id: String { machineId }
        }
        var isEmpty: Bool {
            categories.isEmpty && tags.isEmpty && unfiled == 0 && neverPrinted == 0 && ready.isEmpty
                && creators.isEmpty && printNext == 0 && duplicates == 0 && archived == 0
                && onlineOnly == 0 && thisMacOnly == 0 && readyAnywhere == 0 && noFigures == 0
                && inCatalogue == 0 && fromWeb == 0 && colours.isEmpty && fileTypes.isEmpty
        }
    }

    enum LibraryAxis {
        case unfiled, category, tag, neverPrinted, ready, creator, printNext, duplicates, archived, storage
        case noFigures, inCatalogue, fromWeb, fits
        case colour, fileType
    }

    /// The group a record is in, by the rule the grid files it under —
    /// `folder` if the key is there at all, then `group`. Splitting on `group`
    /// alone would count a model under one project and draw it in another.
    private static func rowGroup(_ row: JSONValue) -> String? {
        guard case .object(let o) = row else { return nil }
        let text: (String) -> String? = { key in
            if case .string(let v)? = o[key] { return v }
            return o[key] == nil ? nil : ""
        }
        return LibraryFile.groupName(folder: text("folder"), group: text("group"))
    }

    private static func rowText(_ row: JSONValue, _ key: String) -> String {
        guard case .object(let o) = row, case .string(let v)? = o[key] else { return "" }
        return v
    }

    private static func rowTags(_ row: JSONValue) -> [String] {
        guard case .object(let o) = row, case .array(let rows)? = o["tags"] else { return [] }
        return rows.compactMap { if case .string(let t) = $0 { t } else { nil } }
    }

    func readLibraryFacets() async {
        libraryRecount += 1
        let mine = libraryRecount
        guard let engine, !libraryRows.isEmpty else { libraryFacets = LibraryFacets(); return }
        // THE SAME QUESTION OF THE SAME LIBRARY HAS THE SAME COUNTS: a recount
        // the shelf, an index sweep or a redraw started, with nothing it reads
        // moved, does nothing (`facetMemoKey`).
        let memoKey = facetMemoKey()
        if memoKey == facetMemo { libraryMemo.work.facetMemoHits += 1; return }
        // The search the grid runs, tokens and all — it read `title`, which
        // no record has, so a search narrowed the grid and not the counts.
        // Once, here, for every pool below.
        let query = LibrarySearch.parse(SearchText.fold(search.trimmingCharacters(in: .whitespaces)))
        libraryMemo.work.facetRecounts += 1
        let searched: Set<String>? = query.isEmpty ? nil : {
            let matches = searchMatcher(query)
            libraryMemo.work.facetSearches += 1
            return Set(files.lazy.filter(matches).map(\.id))
        }()
        guard !Task.isCancelled else { return }
        // Across the whole book, once per machine that reports what it has
        // loaded; the chip's count is that set within what the other chips and
        // the search have left.
        // The sets are the book's (`readinessSets`), worked out the same way
        // whether or not this screen is up; only the count inside the pool is
        // the recount's.
        let sets = await readinessSets()
        guard mine == libraryRecount, !Task.isCancelled else { return }
        let byMachine = sets.onBed, spoolsByMachine = sets.spools
        // Only when they moved: each is observed and in the library's memo
        // key, so writing the same answer back redrew the grid and rebuilt
        // its lists after every key typed.
        if byMachine != readyByMachine { readyByMachine = byMachine }
        if spoolsByMachine != spoolReadyByMachine { spoolReadyByMachine = spoolsByMachine }
        let copies = Self.duplicateGroups(files)
        if copies != duplicateOf { duplicateOf = copies }

        // ── EVERY POOL IN ONE PASS ──────────────────────────────────────────
        //
        // Each axis is counted over what the OTHERS leave: the shelf, the
        // search, and every chip but its own — the grid's own test
        // (`libraryMatcher`), with that axis left out. That was one pass over
        // the book per axis, and another over the rows to pick each pool out:
        // about fifteen of each per keystroke, ~30 passes over ten thousand
        // models. Now each model is put to the test once, which says every
        // axis it fails (`libraryAxisMisses`); it is in the pool that leaves
        // out A when A is all it fails. Then one pass over the rows counts
        // every chip at once.
        var group: String?
        if case .library(let g) = shelf { group = g }
        let misses = libraryAxisMisses(libraryQuery, group: group,
                                       focus: libraryHealthFocus.map { Set($0.ids) })
        var poolsOf: [String: UInt32] = [:]
        poolsOf.reserveCapacity(files.count)
        for f in files where searched?.contains(f.id) ?? true {
            guard let missed = misses(f) else { continue }
            let pools = LibraryAxis.pools(missing: missed)
            if pools != 0 { poolsOf[f.id, default: 0] |= pools }
        }
        guard !Task.isCancelled else { return }

        let readyOn: [(machine: Machine, onBed: Set<String>)] = machinesInUse.compactMap { m in
            byMachine[m.id].map { (m, $0) }
        }
        let anywhere = byMachine.values.reduce(into: Set<String>()) { $0.formUnion($1) }
        let index = syncIndex, remote = libraryRemoteId
        var categoryPool: [JSONValue] = [], tagPool: [JSONValue] = []
        // The engine is asked only when the rows it would count changed: the
        // same pool, of the same book, has the same counts. Typing a search
        // that leaves the pool as it was, or a recount the index started,
        // crossed the bridge with the whole book twice for nothing.
        var categoryKey = Hasher(), tagKey = Hasher()
        categoryKey.combine(libraryRowsRevision)
        tagKey.combine(libraryRowsRevision)
        var unfiled = 0, never = 0, archived = 0, readyAnywhere = 0
        var readyCounts = [Int](repeating: 0, count: readyOn.count)
        var onlineOnly = 0, thisMacOnly = 0
        // The ids in each pool the Swift-side counts read, as sets: a record
        // twice in the book is one model there.
        var creatorIds = Set<String>(), printNextIds = Set<String>(), dupeIds = Set<String>()
        var noFigureIds = Set<String>(), catalogueIds = Set<String>(), webIds = Set<String>()
        var fitIds = Set<String>()
        var colourIds = Set<String>(), typeIds = Set<String>()
        // Off the models, not the rows: a record's own `timesPrinted` is only
        // the desktop's manual log, and the jobs' answer is on `LibraryFile`.
        let printedIds = Set(files.lazy.filter { $0.printCount > 0 }.map(\.id))
        for row in libraryRows {
            let id = Self.rowText(row, "id")
            guard let pools = poolsOf[id] else { continue }
            func on(_ axis: LibraryAxis) -> Bool { pools & axis.bit != 0 }
            if on(.category) { categoryPool.append(row); categoryKey.combine(id) }
            if on(.tag) { tagPool.append(row); tagKey.combine(id) }
            if on(.unfiled), Self.rowGroup(row) == nil { unfiled += 1 }
            if on(.neverPrinted), !printedIds.contains(id) { never += 1 }
            if on(.ready) {
                for (k, r) in readyOn.enumerated() where r.onBed.contains(id) { readyCounts[k] += 1 }
                if anywhere.contains(id) { readyAnywhere += 1 }
            }
            if on(.archived), !Self.rowText(row, "archivedAt").isEmpty { archived += 1 }
            // Only once there is an index to read: before it, every model would
            // count as "on this Mac only", which is a guess.
            if let index, on(.storage) {
                let state = index.state(id, remote: remote)
                if LibraryStorageFilter.onlineOnly.matches(state) { onlineOnly += 1 }
                else if LibraryStorageFilter.thisMacOnly.matches(state) { thisMacOnly += 1 }
            }
            if on(.creator) { creatorIds.insert(id) }
            if on(.printNext) { printNextIds.insert(id) }
            if on(.duplicates) { dupeIds.insert(id) }
            if on(.noFigures) { noFigureIds.insert(id) }
            if on(.inCatalogue) { catalogueIds.insert(id) }
            if on(.fromWeb) { webIds.insert(id) }
            if on(.fits) { fitIds.insert(id) }
            if on(.colour) { colourIds.insert(id) }
            if on(.fileType) { typeIds.insert(id) }
        }
        // "On this Mac only" says something only beside somewhere else.
        if index != nil, !libraryHasRemote && onlineOnly == 0 { thisMacOnly = 0 }

        func counted(_ name: String, _ pool: [JSONValue], _ key: Int,
                     _ ask: ([JSONValue]) async throws -> [KhaytEngine.GroupCount]) async -> [KhaytEngine.GroupCount] {
            if let held = facetCountMemo[name], held.key == key { return held.rows }
            let rows = (try? await ask(pool)) ?? []
            facetCountMemo[name] = (key, rows)
            return rows
        }
        let categories = await counted("category", categoryPool, categoryKey.finalize()) {
            try await engine.categoryCounts($0)
        }
        let tags = await counted("tag", tagPool, tagKey.finalize()) { try await engine.tagCounts($0) }
        guard mine == libraryRecount, !Task.isCancelled else { return }

        var ready: [LibraryFacets.Ready] = []
        for (k, r) in readyOn.enumerated() {
            ready.append(.init(machineId: r.machine.id, machineName: r.machine.name, count: readyCounts[k]))
        }
        // The rest counted in Swift, over the same pools.
        var creatorCounts: [String: (name: String, n: Int)] = [:]
        for id in creatorIds {
            guard let c = libraryFile(id: id)?.creator else { continue }
            creatorCounts[c.lowercased(), default: (c, 0)].n += 1
        }
        let creators = creatorCounts.values.map { CreatorCount(name: $0.name, count: $0.n) }
            .sorted { $0.count != $1.count ? $0.count > $1.count : $0.name < $1.name }
        let printNext = printNextIds.count { libraryFile(id: $0)?.isPrintNext == true }
        let dupes = dupeIds.count { duplicateOf[$0] != nil }
        let noFigures = noFigureIds.count { id in libraryFile(id: id).map(libraryHasNoFigures) ?? false }
        let sells = catalogueFileIds()
        let inCatalogue = sells.isEmpty ? 0 : catalogueIds.count { sells.contains($0) }
        var facets = LibraryFacets(categories: categories, tags: tags,
                                   unfiled: unfiled, neverPrinted: never, ready: ready,
                                   creators: creators, printNext: printNext, duplicates: dupes,
                                   archived: archived, onlineOnly: onlineOnly, thisMacOnly: thisMacOnly)
        facets.readyAnywhere = anywhere.isEmpty ? 0 : readyAnywhere
        facets.noFigures = noFigures
        facets.inCatalogue = inCatalogue
        facets.fromWeb = webIds.count { libraryFile(id: $0)?.isFromWeb == true }
        // Fits, per machine: the sets are the book's, once per change
        // (`libraryFitSets`); only the count inside the pool is per recount.
        let fitSets = libraryFitSets()
        facets.fits = modelMachines.compactMap { machine in
            let set = fitSets[machine.id] ?? []
            guard !set.isEmpty || libraryFitsOn == machine.id else { return nil }
            return .init(machineId: machine.id, machineName: machine.name,
                         count: fitIds.count { set.contains($0) })
        }
        // Colour and File type, off the models: one rule for the row a model
        // is counted under and the row that finds it (`libraryAxisMisses`).
        for id in colourIds {
            guard let file = libraryFile(id: id) else { continue }
            for token in libraryColourTokens(file) { facets.colours[token, default: 0] += 1 }
        }
        for id in typeIds {
            guard let file = libraryFile(id: id) else { continue }
            facets.fileTypes[file.fileType.rawValue, default: 0] += 1
        }
        if facets != libraryFacets { libraryFacets = facets }
        // Taken AFTER the run: writing `readyByMachine` and `duplicateOf`
        // above moves the derived revision, and the next recount compares
        // against the library as this one left it.
        facetMemo = facetMemoKey()
    }

    /// A newer recount makes the one in flight pointless: it is cancelled,
    /// and stops at its next step rather than finishing work nobody will see.
    ///
    /// A recount asked for within `recountPause` of the last one waits that
    /// long first, so typing a word recounts once, after it, rather than once
    /// per letter; a single click is counted at once.
    func recountLibrarySoon() {
        libraryRecountTask?.cancel()
        let now = ContinuousClock.now
        let memo = libraryMemo
        let pause = memo.recountAskedAt.map { now - $0 < Self.recountPause } ?? false
        memo.recountAskedAt = now
        libraryRecountTask = Task {
            if pause {
                try? await Task.sleep(for: Self.recountPause)
                if Task.isCancelled { return }
            }
            await readLibraryFacets()
        }
    }

    nonisolated static let recountPause: Duration = .milliseconds(120)

    /// Wait for the chips to catch up with what was last asked of them.
    ///
    /// The recounts are started by the setters, so nothing on screen has to
    /// remember to ask — but that leaves no moment at which they are known to be
    /// finished, and a test that reads them right after changing the shelf is
    /// reading whatever happened to land. Draining in a loop rather than
    /// awaiting once, because a change made WHILE one is in flight starts
    /// another.
    func settleLibraryFacets() async {
        while let pending = libraryRecountTask {
            libraryRecountTask = nil
            await pending.value
        }
    }

    /// Is the shop LOOKING for something — a search typed, or any filter on?
    /// Then All models shows the matching models flat, parts and all; see
    /// `libraryEntries`.
    var libraryShowsMatches: Bool {
        libraryFilterOn || !search.trimmingCharacters(in: .whitespaces).isEmpty
    }

    /// Does the library draw every shown model as a tile (true), or the tiles
    /// `libraryEntries` builds — folders, parts groups, models (false)?
    ///
    /// THE ONE PLACE that decides it. `shownEntries` draws from it and
    /// `visibleFiles` — which every selection reads — is derived from the same
    /// entries, so what can be selected can never drift from what is drawn.
    /// Outside the library everything shown is a plain row.
    var libraryShowsFlat: Bool {
        guard case .library(let group) = shelf else { return true }
        return Self.showsFlat(under: group, flat: libraryFlat, showingMatches: libraryShowsMatches)
    }

    /// A filter axis changed: recount the chips, and drop from the selection
    /// anything the change has taken off the screen.
    func libraryViewChanged() {
        recountLibrarySoon()
        pruneSelectionToVisible()
    }

    /// What a machine has loaded: as it last reported it, or, for a printer
    /// that cannot say, what the shop typed on the machine. The printer's own
    /// reading wins whenever it has one — it is the thing that was swapped.
    func loadedSlots(for machineId: String) -> [KhaytEngine.LoadedSlot] {
        let reported = printers.readings[machineId]?.status?.loaded ?? []
        if !reported.isEmpty { return reported }
        return machines.first { $0.id == machineId }?.loadedByHand ?? []
    }

    /// Can this model start on that machine now, with what it has loaded?
    func isReady(_ file: LibraryFile, on machineId: String) -> Bool {
        readyByMachine[machineId]?.contains(file.id) ?? false
    }

    /// A machine's loaded spools changed: the ready counts are stale. The
    /// sets are put right on their own (`refreshReadiness`), not only by the
    /// chips' recount, which a screen or a newer recount can cut short.
    func loadedChanged() {
        recountLibrarySoon()
        Task { await refreshReadiness() }
    }

    /// Which models are ready on which machine — loaded AND on the bed
    /// (`ModelReadiness`) — and the spools half alone, for the whole book.
    /// No screen, search or filter goes in: the sidebar's "Ready to print"
    /// count reads these, and read 0 until the Library screen had been
    /// opened once, because only the chips' recount ever wrote them.
    func readinessSets() async -> (onBed: [String: Set<String>], spools: [String: Set<String>]) {
        guard let engine, !libraryRows.isEmpty else { return ([:], [:]) }
        var byMachine: [String: Set<String>] = [:]
        var spoolsByMachine: [String: Set<String>] = [:]
        // The beds, once: a model loaded for a machine it does not fit on is
        // not ready there (`ModelReadiness`).
        // Unpacked once per change to the files, not per recount: it is a
        // string parsed per model (`LibraryFile.mesh`), ten thousand of them.
        let meshes = libraryMeshes()
        for machine in machinesInUse {
            let loaded = loadedSlots(for: machine.id)
            guard !loaded.isEmpty else { continue }
            // Asked of the engine only when the book or the machine's spools
            // changed — never because a key was typed: it is the whole book
            // across the bridge, per machine, and was most of a recount
            // (240 ms of 300 at 6,600 models, Oct 2026).
            let ids: Set<String>
            let rowsAt = libraryRowsRevision
            if let held = readyMemo[machine.id], held.revision == rowsAt, held.loaded == loaded {
                ids = held.ids
            } else {
                ids = Set((try? await engine.readyToPrint(libraryRows, loaded: loaded)) ?? [])
                readyMemo[machine.id] = (rowsAt, loaded, ids)
            }
            spoolsByMachine[machine.id] = ids
            let bed = bed(of: machine.id)
            byMachine[machine.id] = bed == nil ? ids : ids.filter { id in
                guard let m = meshes[id] else { return true }
                return ModelReadiness.canStart(ModelReadiness.state(
                    bounds: ModelReadiness.bounds(x: m.x, y: m.y, z: m.z), bed: bed, spoolsReady: true))
            }
        }
        return (byMachine, spoolsByMachine)
    }

    /// Every model's mesh by id, for the `filesRevision` it was made at.
    func libraryMeshes() -> [LibraryFile.ID: LibraryFile.Mesh] {
        let memo = libraryMemo
        if memo.meshesRevision != filesRevision {
            memo.meshesRevision = filesRevision
            memo.meshes = Dictionary(files.compactMap { f in f.mesh.map { (f.id, $0) } },
                                     uniquingKeysWith: { a, _ in a })
        }
        return memo.meshes
    }

    /// Put the ready sets right, whatever is on screen. Written only when
    /// they moved: each is observed and moves the derived revision.
    func refreshReadiness() async {
        let sets = await readinessSets()
        if sets.onBed != readyByMachine { readyByMachine = sets.onBed }
        if sets.spools != spoolReadyByMachine { spoolReadyByMachine = sets.spools }
    }

    var libraryFilterOn: Bool {
        libraryCategory != nil || libraryTag != nil || libraryUnfiledOnly
            || libraryNeverPrintedOnly || libraryReadyOn != nil || libraryFitsOn != nil
            || libraryCreator != nil || libraryPrintNextOnly || libraryDuplicatesOnly
            || !libraryColours.isEmpty || !libraryFileTypes.isEmpty
            || libraryShowArchived || libraryStorage != nil
            || libraryReadyAnywhere || libraryNoFiguresOnly || libraryInCatalogueOnly || libraryFromWebOnly || libraryRanges.isActive || libraryHealthFocus != nil
    }

    func clearLibraryFilter() {
        libraryCategory = nil
        libraryTag = nil
        libraryUnfiledOnly = false
        libraryNeverPrintedOnly = false
        libraryReadyOn = nil
        libraryFitsOn = nil
        libraryCreator = nil
        libraryColours = []
        libraryFileTypes = []
        libraryPrintNextOnly = false
        libraryDuplicatesOnly = false
        libraryShowArchived = false
        libraryStorage = nil
        libraryReadyAnywhere = false
        libraryNoFiguresOnly = false
        libraryInCatalogueOnly = false
        libraryFromWebOnly = false
        libraryRanges = LibraryQuery.Ranges()
        libraryHealthFocus = nil
    }

    /// ── DUPLICATES, in the library already there ─────────────────────────
    ///
    /// An import refuses a file whose bytes are already in the library, but a
    /// library that grew before that rule — or through the other app, or two
    /// re-exports of one model — holds copies nobody can see. Two kinds, as
    /// `lib/model-identity.js` draws them: the SAME FILE (`contentHash`,
    /// certain) and the SAME MESH (`geometryKey`, a strong hint — a model
    /// re-saved from another slicer). Each id maps to the key it shares.
    static func duplicateGroups(_ files: [LibraryFile]) -> [String: String] {
        var byKey: [String: [String]] = [:]
        for f in files where !f.isArchived {
            if let h = f.contentHash, !h.isEmpty { byKey["file:" + h, default: []].append(f.id) }
            if let g = f.geometryKey, let tris = Int(g.split(separator: ":").first ?? ""), tris > 0 {
                byKey["mesh:" + g, default: []].append(f.id)
            }
        }
        // Joined as connected sets, the way Library Health groups them: A and B
        // the same bytes and C the same mesh as A are ONE set of three. Giving
        // each id its strongest key instead left C under a mesh key nobody else
        // still held — counted as a copy, shown with no partner.
        var parent: [String: String] = [:]
        func root(_ id: String) -> String {
            var r = id
            while let p = parent[r], p != r { r = p }
            var n = id
            while let p = parent[n], p != r { parent[n] = r; n = p }
            return r
        }
        var shared: [(key: String, ids: [String])] = []
        for (key, ids) in byKey where Set(ids).count > 1 {
            shared.append((key, ids))
            for id in ids where parent[id] == nil { parent[id] = id }
            for id in ids.dropFirst() {
                let a = root(ids[0]), b = root(id)
                if a != b { parent[max(a, b)] = min(a, b) }
            }
        }
        // A set's key: its smallest "file:" key when any two of it are the same
        // file ("file:" sorts before "mesh:"), else its smallest mesh key.
        var keyOf: [String: String] = [:]
        for (key, ids) in shared {
            let r = root(ids[0])
            if keyOf[r].map({ key < $0 }) ?? true { keyOf[r] = key }
        }
        var out: [String: String] = [:]
        for id in parent.keys { out[id] = keyOf[root(id)] }
        return out
    }

    /// The other models this one is a duplicate of.
    func duplicates(of file: LibraryFile) -> [LibraryFile] {
        guard let key = duplicateOf[file.id] else { return [] }
        return files.filter { $0.id != file.id && duplicateOf[$0.id] == key }
    }

    /// The creators in the library, busiest first.
    struct CreatorCount: Equatable, Identifiable { let name: String; let count: Int; var id: String { name } }

    /// Put these models on the Print next list, or take them off.
    ///
    /// The ONE mark for "I mean to print this": Printventory's Want/Queued,
    /// which Khayt does not need the rest of — a job is the queue, and a
    /// finished job is Printed (`LibraryFile.printCount`). On the record (`printNextAt`, and its
    /// optional `printNextFor`), so it syncs with the model, through
    /// `editFiles` — on the write chain, gated by `permitted`, undoable.
    /// Taking a model off takes its note with it. False when refused.
    @discardableResult
    func setPrintNext(_ ids: Set<LibraryFile.ID>, on: Bool) -> Bool {
        let at = StoreWriter.iso(Date())
        return editFiles(ids, named: words.callIt(on ? "mac.print_next_add" : "mac.print_next_remove")) { record in
            Self.markPrintNext(&record, on: on, at: at)
        }
    }

    /// The mark itself, on one record. An existing date is kept: the list
    /// reads oldest first, and marking twice must not move a model to the end.
    nonisolated static func markPrintNext(_ record: inout [String: JSONValue], on: Bool, at: String) {
        if on {
            if record["printNextAt"] == nil { record["printNextAt"] = .string(at) }
        } else {
            record.removeValue(forKey: "printNextAt")
            record.removeValue(forKey: "printNextFor")
        }
    }

    /// Who or what a model on the list is for. Empty clears it. Only on a
    /// model that is on the list — a note with no mark would be a note
    /// nobody sees. False when refused.
    @discardableResult
    func setPrintNextNote(_ id: LibraryFile.ID, _ typed: String) -> Bool {
        guard libraryFile(id: id)?.isPrintNext == true else { return false }
        let note = String(typed.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
        return editFiles([id], named: words.callIt("mac.print_next_for")) { record in
            guard record["printNextAt"] != nil else { return }
            if note.isEmpty { record.removeValue(forKey: "printNextFor") }
            else { record["printNextFor"] = .string(note) }
        }
    }

    /// Model ▸ Print Next (⌘B): every selected model on, unless every one
    /// is on already — then off. The VISIBLE selection only (`selectedFiles`).
    func togglePrintNextOnSelection() {
        let chosen = selectedFiles
        guard !chosen.isEmpty else { return }
        setPrintNext(Set(chosen.map(\.id)), on: !chosen.allSatisfy(\.isPrintNext))
    }

    /// ── STARTING THE JOB TAKES IT OFF THE LIST ──────────────────────────
    ///
    /// A model on Print next that becomes a JOB has been dealt with: the
    /// mark is cleared in the same write that saves the job, without asking.
    /// A QUOTE leaves it — nothing will be printed until the customer says
    /// yes. Which models: the ones the job's parts print from
    /// (`printFileId`, `lib/order-file-link.js`). Returns the ids cleared.
    @discardableResult
    nonisolated static func clearPrintNext(_ root: inout [String: JSONValue],
                                           forJob order: [String: JSONValue]) -> Set<String> {
        guard plainString(order["status"]) != "quote",
              case .array(let parts)? = order["parts"] else { return [] }
        let printed = Set(parts.compactMap { part -> String? in
            guard case .object(let p) = part, case .string(let id)? = p["printFileId"], !id.isEmpty else { return nil }
            return id
        })
        guard !printed.isEmpty, case .array(var rows)? = root["printFiles"] else { return [] }
        var cleared: Set<String> = []
        for i in rows.indices {
            guard case .object(var record) = rows[i], case .string(let id)? = record["id"],
                  printed.contains(id), record["printNextAt"] != nil else { continue }
            markPrintNext(&record, on: false, at: "")
            StoreWriter.stamp(&record)
            rows[i] = .object(record)
            cleared.insert(id)
        }
        if !cleared.isEmpty { root["printFiles"] = .array(rows) }
        return cleared
    }

    /// The same, for a QUOTE that has just become a job: accepted on the Mac
    /// (a move out of Quote — the board, the Job menu, a portal approval that
    /// advances it), or approved by the customer on the LAN quote page
    /// (`lib/lan-quote-page.js`, run by `approveQuote`). `before` is the job as
    /// the write found it, `after` as the write leaves it. A quote on hold
    /// (`hasQuote`) is still a quote; a cancelled one prints nothing.
    @discardableResult
    nonisolated static func clearPrintNext(_ root: inout [String: JSONValue],
                                           acceptedFrom before: JSONValue?, now after: JSONValue?) -> Set<String> {
        guard case .object(let was)? = before, case .object(let job)? = after else { return [] }
        let wasStatus = plainString(was["status"]) ?? ""
        let wasQuote = wasStatus == "quote" || (wasStatus == "on_hold" && was["hasQuote"] == .bool(true))
        let status = plainString(job["status"]) ?? ""
        let stillQuote = status == "quote" || (status == "on_hold" && job["hasQuote"] == .bool(true))
        guard wasQuote, !stillQuote, status != "cancelled" else { return [] }
        return clearPrintNext(&root, forJob: job)
    }

    /// Kept between draws; see `Shop+LibraryMemo.swift`.
    var shownFiles: [LibraryFile] { memoShownFiles() }

    /// One pass over the whole book, for `memoShownFiles`. `query` is the
    /// search, trimmed and folded.
    func buildShownFiles(query q: String) -> [LibraryFile] {
        // Every axis narrows at once, deliberately: "the busts in the Saudi
        // Kings" is the question a library of hundreds is actually asked — the
        // same reasoning renderer/printfiles.js gives for its own chips. What
        // each axis means is `libraryMatcher`, the one rule the facet counts
        // and the saved searches' counts are worked out by too.
        var group: String?
        if case .library(let g) = shelf { group = g }
        var rows = files.filter(libraryMatcher(libraryQuery, group: group,
                                               focus: libraryHealthFocus.map { Set($0.ids) }))
        if !q.isEmpty {
            // The file's name too, and folded — see `LibraryFile.matches`.
            libraryMemo.work.rowsSearched += rows.count
            rows = rows.filter(searchMatcher(LibrarySearch.parse(q)))
        }
        // A Library Health group, in the group's own order: the copies of one
        // model side by side, as the health page listed them.
        if let focus = libraryHealthFocus {
            let at = Dictionary(focus.ids.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
            return rows.sorted { (at[$0.id] ?? .max) < (at[$1.id] ?? .max) }
        }
        // Side by side: the copies of one model together, oldest first.
        if libraryDuplicatesOnly {
            return rows.sorted { (duplicateOf[$0.id] ?? "", $0.id) < (duplicateOf[$1.id] ?? "", $1.id) }
        }
        // The list, in the order it was made.
        if libraryPrintNextOnly {
            return rows.sorted { ($0.printNextAt ?? "") < ($1.printNextAt ?? "") }
        }
        if librarySort == .name {
            let rank = libraryNameRanks()
            // Integers are sorted and the models gathered ONCE: a sort that
            // swaps the models themselves moves a large value (and its
            // references) about 220,000 times, and that, not the compares,
            // was most of the cost — 183-264 ms even for a plain `<`.
            let keys = rows.map { rank[$0.title] ?? .max }
            return rows.indices.sorted { keys[$0] < keys[$1] || (keys[$0] == keys[$1] && $0 < $1) }.map { rows[$0] }
        }
        return librarySort.sorted(rows, facts: libraryFacts)
    }

    /// Each title's place in the name sort, kept between edits.
    ///
    /// Sorting by name compared titles with `localizedStandardCompare` about
    /// 220,000 times for a 15,930-model library, and every library edit paid
    /// it again: 254-362 ms on the main thread (hang plan B, parked, Nov 30,
    /// `sortAndCountsCost`). The titles' order does not change when one model
    /// does, so it is kept: a title not seen before is placed by a binary
    /// search (about 14 compares), and the sort itself compares integers.
    /// The same order as `LibrarySort.order`, by construction — the kept list
    /// is sorted by that very compare (`nameRanksAgreeWithTheCompare`).
    func libraryNameRanks() -> [String: Int] {
        let memo = libraryMemo
        if memo.nameRevision == filesRevision { return memo.nameRank }
        memo.nameRevision = filesRevision
        let titles = Set(files.map(\.title))
        let missing = titles.filter { memo.nameRank[$0] == nil }
        // A first sort, a whole new book, or a list grown twice the library
        // (titles renamed away): sort them all, once.
        if memo.nameOrder.isEmpty || missing.count > 256 || memo.nameOrder.count > 2 * titles.count + 256 {
            memo.nameOrder = titles.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
        } else if !missing.isEmpty {
            for title in missing {
                var low = 0, high = memo.nameOrder.count
                while low < high {
                    let mid = (low + high) / 2
                    if memo.nameOrder[mid].localizedStandardCompare(title) == .orderedAscending {
                        low = mid + 1
                    } else {
                        high = mid
                    }
                }
                memo.nameOrder.insert(title, at: low)
            }
        } else {
            return memo.nameRank
        }
        memo.nameRank = Dictionary(memo.nameOrder.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        return memo.nameRank
    }

    /// The inspector shows one model. More than one selected is a different
    /// screen — what they have in common, and what can be done to all of them.
    ///
    /// ── ONLY WHAT IS ON SCREEN ────────────────────────────────────────────
    ///
    /// Both read through `visibleFiles`, never `files` or `shownFiles`. In the
    /// grouped view `shownFiles` also holds every model INSIDE the folder
    /// tiles, and a selection read from it acted on models nobody could see:
    /// ⌘A, a ⇧-click range and a ⇧-arrow all reached into the folders, and a
    /// right-click "Delete 34 Models…" deleted a whole group the shop never
    /// chose (27 Sep 2026). A folder tile is not a selected model.
    var selectedFile: LibraryFile? {
        guard fileSelection.count == 1 else { return nil }
        let chosen = selectedFiles
        return chosen.count == 1 ? chosen[0] : nil
    }
    var selectedFiles: [LibraryFile] {
        let chosen = fileSelection
        guard !chosen.isEmpty else { return [] }
        // In the order they are drawn, found by position rather than by
        // walking every tile — the menu bar asks this on every redraw.
        let (_, visible, position) = memoEntries()
        return chosen.compactMap { position[$0] }.sorted().map { visible[$0] }
    }
    /// The ids every "these models" action writes to. See `selectedFiles`.
    var selectedIds: Set<LibraryFile.ID> { Set(selectedFiles.map(\.id)) }

    /// The models drawn as model tiles right now, in the order they are drawn.
    ///
    /// ALWAYS derived from `shownEntries` — the very list the grid draws —
    /// and never from `shownFiles`. Grouped: the models loose at this level;
    /// whatever sits inside a folder tile is not here. Flat: every shown
    /// model. Whatever `shownEntries` comes to draw (a group shown as one tile
    /// in the flat view, say), this follows without being told.
    var visibleFiles: [LibraryFile] { memoEntries().visible }

    /// The `.file` entries of a drawn list — the only things a selection may
    /// hold. A folder tile is not a selected model.
    static func modelTiles(_ entries: [LibraryEntry]) -> [LibraryFile] {
        entries.compactMap { entry in
            if case .file(let f) = entry { return f }
            return nil
        }
    }

    /// Drop from the selection anything no longer drawn as a model tile.
    func pruneSelectionToVisible() {
        guard !fileSelection.isEmpty || anchor != nil || cursor != nil else {
            pruneGroupSelectionToVisible(); return
        }
        let visible = Set(visibleFiles.map(\.id))
        let kept = fileSelection.intersection(visible)
        if kept != fileSelection { fileSelection = kept }
        if let a = anchor, !visible.contains(a) { anchor = nil }
        if let c = cursor, !visible.contains(c) { cursor = nil }
        pruneGroupSelectionToVisible()
    }

    /// Nothing selected, and the keyboard standing nowhere.
    func clearLibrarySelection() {
        if !fileSelection.isEmpty { fileSelection = [] }
        if !groupSelection.isEmpty { groupSelection = [] }
        groupAnchor = nil
        anchor = nil
        cursor = nil
    }

    /// Click, ⌘-click, ⇧-click. Written out because a grid is not a `List` and
    /// gets none of this for free — and a Mac app where ⌘-click does not extend
    /// a selection is one that reads as a web page however it is drawn.
    func select(_ file: LibraryFile, modifiers: SelectionModifier) {
        switch modifiers {
        case .replace:
            fileSelection = [file.id]
            anchor = file.id
            cursor = file.id
        case .toggle:
            if fileSelection.contains(file.id) { fileSelection.remove(file.id) }
            else { fileSelection.insert(file.id); anchor = file.id }
            cursor = file.id
        case .extend:
            let rows = visibleFiles
            guard let end = rows.firstIndex(where: { $0.id == file.id }) else { return }
            let start = anchor.flatMap { a in rows.firstIndex { $0.id == a } } ?? end
            let range = start <= end ? start...end : end...start
            fileSelection.formUnion(rows[range].map(\.id))
            cursor = file.id
        }
    }

    enum SelectionModifier { case replace, toggle, extend }

    /// Move the selection by `step` places in reading order.
    ///
    /// Reading order, not screen order: in a mirrored window the next model is
    /// to the LEFT. The caller has already turned the key into a direction;
    /// this only counts.
    ///
    /// TWO POSITIONS, NOT ONE. `anchor` is where a selection run started and
    /// `cursor` is where the keyboard is standing. Computing the next place from
    /// the anchor — which is what this did first — means a second shift-arrow
    /// lands where the first one did and the selection never grows past two.
    ///
    /// Returns whether it moved, so a key at either end is left unhandled and
    /// the system beep can do its job.
    @discardableResult
    func moveSelection(by step: Int, extending: Bool) -> Bool {
        let rows = visibleFiles
        guard !rows.isEmpty else { return false }

        guard let here = cursor.flatMap({ c in rows.firstIndex { $0.id == c } }) else {
            // Nothing chosen yet: the first press picks an end rather than doing
            // nothing, which is what a Finder window does.
            let landing = step >= 0 ? rows.first! : rows.last!
            fileSelection = [landing.id]
            anchor = landing.id
            cursor = landing.id
            return true
        }

        let next = here + step
        guard rows.indices.contains(next) else { return false }
        cursor = rows[next].id
        if extending {
            let start = anchor.flatMap { a in rows.firstIndex { $0.id == a } } ?? here
            let range = start <= next ? start...next : next...start
            fileSelection = Set(rows[range].map(\.id))
        } else {
            fileSelection = [rows[next].id]
            anchor = rows[next].id
        }
        return true
    }

    /// ⌘A: every model tile on screen — never what is inside a folder tile.
    func selectAllShown() {
        let rows = visibleFiles
        fileSelection = Set(rows.map(\.id))
        anchor = rows.first?.id
        cursor = anchor
    }

    /// The one the keyboard is standing on, for scrolling into view.
    var focusedFile: LibraryFile.ID? { cursor ?? fileSelection.first }

    /// Show a model now if the book is open, and as soon as it is if not.
    func revealWhenLoaded(fileId: String) {
        if reveal(fileId: fileId) { return }
        // Not found YET is not the same as not there. If the library has rows
        // and this is not one of them, the model is genuinely gone and holding
        // the request would make the next load jump somewhere unasked.
        pendingReveal = files.isEmpty ? fileId : nil
    }

    /// Answer a held request, once there is a library to answer it from.
    func answerPendingReveal() {
        guard let wanted = pendingReveal else { return }
        pendingReveal = nil
        reveal(fileId: wanted)
    }

    /// Returns whether the model was found at all. A book that has moved on
    /// since Spotlight last heard about it is a real state, and the caller
    /// needs to know rather than leave the window sitting on an empty library.
    @discardableResult
    func reveal(fileId: String) -> Bool {
        guard let file = libraryFile(id: fileId) else { return false }
        search = ""
        // Every axis, not some: a filter left on (ready on a machine, a
        // creator, Print next, duplicates) can hide the model, and a model not
        // on screen cannot be the selection — see `selectedFiles`.
        clearLibraryFilter()
        if file.isArchived { libraryShowArchived = true }
        // Into its own project if it has one: that is where the model lives,
        // and opening the library at the top with one tile selected somewhere
        // below is not showing it to anybody.
        shelf = .library(file.groupName)
        fileSelection = [file.id]
        cursor = file.id
        return true
    }

    // MARK: - What a model is set up to print like

    /// What the file says about how it prints, or nil until it has been read.
    ///
    /// READ FROM THE FILE, NOT FROM THE RECORD. These could have been captured
    /// at import and stored, and then every model imported before today would
    /// have none — and a model re-sliced for a different machine would keep
    /// saying what it used to be. The configs are two small members of the zip;
    /// finding them costs the central directory, not the 436 MB in front of it.
    /// Stand up a farm, for a snapshot that has no farm to photograph.
    ///
    /// A ten-printer shop is the case the band's compact density exists for, and
    /// nothing in this repo has ten printers — so without this the layout that
    /// only appears above four machines would ship having been reviewed by
    /// nobody. It is the same concession as `setReadingForTesting`: the runner
    /// cannot put nine more printers on this Mac's network.
    ///
    /// Copies the shop's own machines and the jobs on them, so the picture is of
    /// this app drawing real rows rather than of a fixture.
    /// Give one of the book's machines a printer connection, for a test that
    /// needs a WATCHED machine — the sample shop's machines have none. Decoded
    /// the way `standUpFarmForSnapshot` decodes, for the same reason.
    func connectMachineForTesting(_ id: String, type: String) {
        guard let i = machineRows.firstIndex(where: { Self.recordId($0) == id }),
              case .object(var row) = machineRows[i] else { return }
        row["printerApi"] = .object(["type": .string(type), "host": .string("192.0.2.1")])
        let copy = JSONValue.object(row)
        guard let data = try? JSONEncoder().encode(copy),
              let machine = try? JSONDecoder().decode(Machine.self, from: data),
              let j = machines.firstIndex(where: { $0.id == id }) else { return }
        machines[j] = machine
        machineRows[i] = copy
    }

    /// Take the book's printing jobs off one machine, in memory only, so a
    /// test can reach the band's IDLE path — every filament printer in the
    /// sample shop has a job on it.
    func clearPrintingForTesting(on machineId: String) {
        orderRows = orderRows.map { row in
            guard case .object(var o) = row,
                  case .string(let m)? = o["machineId"], m == machineId,
                  case .string("printing")? = o["status"] else { return row }
            o["status"] = .string("pending")
            o["machineId"] = .null
            return .object(o)
        }
    }

    func standUpFarmForSnapshot(_ n: Int) {
        guard !machines.isEmpty, machines.count < n else { return }
        var grown = machines
        var rows = machineRows
        var i = machines.count
        while grown.count < n, i < n {
            guard case .object(var row) = machineRows[i % machineRows.count] else { break }
            row["id"] = .string(String(format: "FARM-%02d", i + 1))
            row["name"] = .string(String(format: "Printer %02d", i + 1))
            let copy = JSONValue.object(row)
            // Decoded rather than copied field by field: a `Machine` built here
            // by hand would drift from the one the store produces the moment
            // anybody adds a field, and this is the only place that would not
            // notice.
            if let data = try? JSONEncoder().encode(copy),
               let machine = try? JSONDecoder().decode(Machine.self, from: data) {
                grown.append(machine)
                rows.append(copy)
            }
            i += 1
        }
        machines = grown
        machineRows = rows
    }

    /// The next `hours` on the machines.
    ///
    /// Recomputed rather than cached: it depends on the printers' answers and on
    /// the time, and a band that is five minutes stale draws its now-line in the
    /// wrong place — which is the one mark on it that has to be right.
    ///
    /// ── WHICH MACHINES GET A READING ───────────────────────────────────────
    ///
    /// Only the ones whose printer says it is PRINTING. A failed poll carries a
    /// `problem` and no status, so it is already absent — but an idle printer
    /// answers perfectly well with `progress: 0`, and a job still marked
    /// printing in the book against an idle machine would then be drawn as
    /// starting now and running its whole estimate. That is a confident picture
    /// of something that is not happening. Left out, the row says the end is
    /// unknown, which is true and is what a shop should go and look at.
    func machineBand(hours: Double = 48) async -> KhaytEngine.MachineBand? {
        guard let engine else { return nil }
        // ── ONE STATUS SOURCE ─────────────────────────────────────────────
        //
        // Every machine is asked `quiet` — the test the dashboard tile and
        // Next up read — and nothing else. It went wrong twice: first a
        // printer with NO reading was drawn free while the other screens said
        // not answering; then (alpha.51) one with a failed reading and fewer
        // than three misses was drawn "Free · 48:00" and counted into the
        // total, because the band granted the three-poll grace to a printer
        // that had never answered at all. `heard` decides the grace now, for
        // all three. A machine Khayt has no protocol for, or one not set up,
        // is still counted as free: the shop plans those by hand.
        // Not a retired printer: it has no lane on the floor any more.
        return try? await engine.machineBand(machines: machineRowsInUse, orders: orderRows,
                                             inventory: inventoryRows, live: liveReadings(),
                                             now: Date(), hours: hours)
    }

    /// What the printers said, in the shape `lib/machine-band.js` and
    /// `lib/kiosk.js` both read: a reading only for a machine that is
    /// PRINTING (see `machineBand` for why an idle answer is left out), an
    /// `error` for one that is not answering.
    private func liveReadings() -> [String: JSONValue] {
        var live: [String: JSONValue] = [:]
        for machine in machinesInUse {
            // Under service: down, said in those words — never drawn as a
            // free lane a job could be planned onto.
            if machine.isUnderService {
                live[machine.id] = .object(["error": .string(words.callIt("mac.life_badge_service"))])
                continue
            }
            if let status = printers.heard(machine.id) {
                guard PrinterWatch.isPrinting(status.state) else { continue }
                var seen: [String: JSONValue] = ["progress": .number(Double(status.progress))]
                if let left = status.timeRemaining { seen["timeRemaining"] = .number(left) }
                live[machine.id] = .object(seen)
            } else if quiet(machine) == .notAnswering {
                let why = printers.readings[machine.id]?.problem ?? words.callIt("mac.attn_state_offline")
                live[machine.id] = .object(["error": .string(why)])
            }
        }
        return live
    }

    /// The kiosk's cards: one per machine, from the same readings as the band,
    /// so the screen across the room cannot disagree with the Machines screen
    /// about which printer is printing.
    func kiosk() async -> [KhaytEngine.KioskCard]? {
        guard let engine else { return nil }
        return try? await engine.kiosk(machines: machineRowsInUse, orders: orderRows,
                                       live: liveReadings(), mode: mode, now: Date())
    }

    /// What one machine is due for.
    ///
    /// Recomputed rather than cached, like the band: the hour meter climbs with
    /// every job that finishes, and a card still showing "40h remaining" after
    /// the meter passed it is the one thing this screen exists to prevent.
    ///
    /// ── NIL ONLY WHEN MAINTENANCE IS OFF ─────────────────────────────────
    ///
    /// This used to be nil whenever the machine had no tasks, so the card
    /// could leave the section out — and the section is where "New task" and
    /// the service log live. A shop whose only app is this one could never
    /// add its first task or log its first service. Now a shop with
    /// maintenance on gets a card, empty when nothing is scheduled; the card
    /// keeps that state quiet. Nil means the feature is off (or there is no
    /// engine to ask).
    func maintenance(for machine: Machine) async -> KhaytEngine.MaintenanceCard? {
        guard has("maintenance"), let engine else { return nil }
        guard !maintTaskRows.isEmpty else { return .empty }
        let card = try? await engine.maintenance(
            machineId: machine.id, tasks: maintTaskRows, jobs: orderRows,
            machine: .object(["id": .string(machine.id)]), now: Date())
        return card ?? .empty
    }

    /// Record a task as done, at the meter's current reading.
    ///
    /// The patch is the shared rule's, not one assembled here — which fields a
    /// completion writes is part of the maintenance contract, and the Electron
    /// app reads these same records back.
    ///
    /// The hours written are the meter as it reads NOW, which is the whole
    /// point: the next interval is counted from this moment, and writing the
    /// figure the card happened to be showing would count any job that finished
    /// while the card was open twice.
    /// Put back the spool SIZE a product was costed on — when the shop says so.
    ///
    /// ── WHAT WAS WRONG ─────────────────────────────────────────────────────
    ///
    /// Five places copied a spool's `weight` (grams LEFT) into a part's
    /// `spoolWeight`, which `calculator-cost.js` divides the spool's price by.
    /// A product costed from a spool with 859 g left paid 75/859 a gram, not
    /// 75/1000: 16% too much for the plastic, and more as the spool empties.
    /// The code is fixed; this fixes what it already wrote.
    ///
    /// ── WHY IT NO LONGER RUNS ON ITS OWN ──────────────────────────────────
    ///
    /// It used to run on EVERY open, and every write reopens the book. "A part
    /// whose figure differs from its spool's size" is not only the old bug: it
    /// is also every product costed on a spool whose size the shop has since
    /// edited, or that a sync merged a different record of. So changing one
    /// spool's size silently re-priced every product made from it — and a live
    /// web store then followed. That is the shape of the Sep 2026 catalogue
    /// price incident (a save re-priced a product 50 → 13.74 without asking).
    ///
    /// A price is a promise the shop makes to customers. Nothing here changes
    /// one without the shop seeing the before and after first: an open only
    /// COUNTS the products that would change (`spoolRepairPending`), the
    /// catalogue offers a review, `spoolRepairPreview` says what each price
    /// would become, and `applySpoolRepair` writes only what was shown.
    ///
    /// A spool with no recorded size is 1000 g, as everywhere.
    /// The parts with each spool's SIZE in place, or nil when none differed.
    static func spoolSizesFixed(_ parts: [JSONValue], sizes: [String: Double]) -> [JSONValue]? {
        var changed = false
        let fixed: [JSONValue] = parts.map { part in
            guard case .object(var p) = part, case .string(let spool)? = p["filamentId"],
                  let size = sizes[spool] else { return part }
            if case .number(let had)? = p["spoolWeight"], had == size { return part }
            p["spoolWeight"] = .number(size)
            changed = true
            return .object(p)
        }
        return changed ? fixed : nil
    }

    /// Each spool's size as the cost model reads it: at least a gram, 1000
    /// when none is recorded.
    var spoolSizes: [String: Double] {
        var sizes: [String: Double] = [:]
        for spool in spools { sizes[spool.id] = max(1, spool.spoolWeight ?? 1000) }
        return sizes
    }

    /// How many products are costed on a figure other than their spool's
    /// size. Pure and cheap, so an open can afford it — and it WRITES NOTHING.
    static func spoolRepairCount(products: [JSONValue], sizes: [String: Double]) -> Int {
        products.reduce(0) { n, row in
            guard case .object(let p) = row, case .array(let parts)? = p["parts"] else { return n }
            return spoolSizesFixed(parts, sizes: sizes) == nil ? n : n + 1
        }
    }

    /// One product the repair would change, and what its price would become.
    struct SpoolRepairChange: Identifiable, Equatable {
        let id: String
        let name: String
        /// The record as it was read, so a product edited since the preview
        /// was shown is left alone rather than overwritten.
        let was: JSONValue
        /// The record as it would be written.
        let now: [String: JSONValue]
        let priceWas: Double?
        let priceNow: Double?
    }

    /// The price a product is listed at: its typed price, else the base.
    static func listedPrice(_ record: [String: JSONValue]) -> Double? {
        for key in ["price", "basePrice"] {
            switch record[key] {
            case .number(let n)?: return n
            case .string(let s)?: if let n = Double(s.trimmingCharacters(in: .whitespaces)) { return n }
            default: continue
            }
        }
        return nil
    }

    /// What the repair WOULD do, priced by the same rule the product editor
    /// saves with. Reads only.
    func spoolRepairPreview() async -> [SpoolRepairChange] {
        guard let engine else { return [] }
        let inventory = inventoryRows, settings = settingsDict, consumables = consumableRows
        return await Self.spoolRepairPlan(products: productRows, sizes: spoolSizes) { input in
            try? await engine.productPricingFields(.object(input), inventory: inventory,
                                                   settings: settings, consumables: consumables)
        }
    }

    /// The plan, given the catalogue, the spools' sizes and the pricing rule.
    /// Static so a test can hold it to the sample book with a size changed.
    static func spoolRepairPlan(products: [JSONValue], sizes: [String: Double],
                                price: ([String: JSONValue]) async -> [String: JSONValue]?) async -> [SpoolRepairChange] {
        var out: [SpoolRepairChange] = []
        for row in products {
            guard case .object(let product) = row, case .string(let id)? = product["id"],
                  case .array(let parts)? = product["parts"],
                  let fixed = spoolSizesFixed(parts, sizes: sizes) else { continue }
            var input: [String: JSONValue] = ["parts": .array(fixed)]
            for key in ["defaultMargin", "components", "assemblyQty", "priceRound", "priceOverride"] {
                if let v = product[key] { input[key] = v }
            }
            var next = product
            next["parts"] = .array(fixed)
            if let priced = await price(input) {
                for (key, value) in priced { next[key] = value }
            }
            var name = ""
            for key in ["name", "nameEn", "nameAr"] where name.isEmpty {
                if case .string(let s)? = product[key] { name = s.trimmingCharacters(in: .whitespaces) }
            }
            out.append(SpoolRepairChange(id: id, name: name, was: row, now: next,
                                         priceWas: listedPrice(product),
                                         priceNow: listedPrice(next)))
        }
        return out
    }

    /// Write the reviewed changes into a book. A product is written only if it
    /// is still exactly as the preview read it. Returns the ids written.
    nonisolated static func applySpoolRepair(_ changes: [SpoolRepairChange], to root: inout [String: JSONValue]) -> [String] {
        let byId = Dictionary(changes.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var rows = rows(root, "products")
        var done: [String] = []
        for i in rows.indices {
            guard let id = recordId(rows[i]), let fix = byId[id], rows[i] == fix.was else { continue }
            var record = fix.now
            StoreWriter.stamp(&record)
            rows[i] = .object(record)
            done.append(id)
        }
        if !done.isEmpty { root["products"] = .array(rows) }
        return done
    }

    /// The shop confirmed the preview: write it. Each product re-priced here
    /// is a price the shop chose, so a live web store may follow it.
    func applySpoolRepair(_ changes: [SpoolRepairChange]) async {
        guard permitted("inventory", "edit") else { return }
        guard let build = source.build, canMoveJobs, !changes.isEmpty else { return }
        let done: [String]
        do {
            done = try await StoreWriter.updateOffMain(build) { root in
                Self.applySpoolRepair(changes, to: &root)
            }
        } catch {
            moveProblem = self.said(error)
            return
        }
        guard !done.isEmpty else { return }
        FileHandle.standardError.write(Data("khayt: spool size repair — re-priced \(done.count) product(s) on the shop's say-so\n".utf8))
        moveNotices.append(words.counting(done.count, "mac.spool_repair_done"))
        await load(source)
        for id in done { noteExplicitPrice(id) }
    }

    /// Move a service log written under the old key into the right one.
    ///
    /// ── WHY THIS RUNS AT ALL, AND WHY IT RUNS ONCE ────────────────────────
    ///
    /// A fix verified only on newly-created data strands what a shop already
    /// has. Alphas 21 through 23 wrote every repair into `hub_maint_log_v1`,
    /// which nothing reads, so those rows are a shop's own work sitting in a
    /// field that has no meaning. They are moved, not dropped.
    ///
    /// It is a no-op the second time: the stray key is removed by the same
    /// write, so there is nothing left to find.
    func rescueStrandedServiceLog(_ build: StoreReader.Build?) {
        guard let build, canWrite else { return }
        // Asked before writing, so an ordinary load of an ordinary book does
        // not open the store for writing at all.
        guard rawHasStrandedLog else { return }
        // lock: system — migration: a service log stranded by an old build, moved where the app reads it.
        try? StoreWriter.update(build) { root in
            _ = ServiceLogEdit.rescueStranded(&root)
        }
    }

    /// Empty a camera URL with credentials in it, saved before the shared rule
    /// refused them (`Camera.scrubCredentials`). Once: the write leaves
    /// nothing for the next load to find. Inside the write chain, and only
    /// when a machine in memory has an `@` in a camera URL, so an ordinary
    /// load does not open the store for writing.
    func scrubWebcamCredentials(_ build: StoreReader.Build?) async {
        guard let build, canWrite, let engine else { return }
        guard machines.contains(where: {
            ($0.webcam?.snapshotUrl ?? "").contains("@") || ($0.webcam?.streamUrl ?? "").contains("@")
        }) else { return }
        // lock: system — migration: a camera password saved in plain text by an older build, removed.
        try? await StoreWriter.updateAsync(build) { root in
            _ = await Camera.scrubCredentials(&root) { url, api in
                try? await engine.normalizeWebcamUrl(url, printerApi: api)
            }
        }
    }

    func markMaintenanceDone(_ taskId: String, on machine: Machine) async {
        guard permitted("inventory", "edit") else { return }
        guard let engine, let build = source.build, canMoveJobs else { return }
        guard let task = maintTaskRows.first(where: {
            if case .object(let o) = $0, case .string(let id)? = o["id"] { return id == taskId }
            return false
        }) else { return }
        guard let card = try? await engine.maintenance(
            machineId: machine.id, tasks: maintTaskRows, jobs: orderRows,
            machine: .object(["id": .string(machine.id)]), now: Date()),
              let patch = try? await engine.markMaintenanceDone(
                task: task, hours: card.hours, at: Date())
        else { return }

        // What the task is called, for the line this writes in the log.
        var taskName = ""
        if case .object(let o) = task, case .string(let n)? = o["name"] { taskName = n }

        let machineId = machine.id, noted = taskName
        do {
            try await StoreWriter.updateOffMain(build) { root in
                guard case .array(var rows)? = root["machMaintTasks"] else { return }
                for i in rows.indices {
                    guard case .object(var record) = rows[i],
                          case .string(let id)? = record["id"], id == taskId else { continue }
                    for (key, value) in patch { record[key] = value }
                    // Without the stamp the other machine's older copy wins the
                    // next merge and the task goes back to overdue.
                    StoreWriter.stamp(&record)
                    rows[i] = .object(record)
                }
                root["machMaintTasks"] = .array(rows)

                // ── AND THE SERVICE ITSELF ────────────────────────────────
                //
                // The schedule says a nozzle is due; the log says one was
                // changed. Only the second is a history, and this app used to
                // write only the first — so a shop that did its servicing here
                // and read it in Khayt found no record of any of it, and the
                // maintenance figures totalled nothing however much work had
                // been done. The other app has always written both.
                //
                // At no cost. Marking a task done is one click and the shop is
                // standing at the machine, not holding a receipt; what it cost
                // is typed into the entry afterwards, which is also how Khayt
                // does it.
                var log: [JSONValue] = []
                if case .array(let had)? = root[ServiceLogEdit.collection] { log = had }
                var entry = ServiceLogEdit.entry(machineId: machineId, day: Self.localDay(),
                                                 note: noted, cost: 0,
                                                 id: Self.uid("MAINT"))
                StoreWriter.stamp(&entry)
                root[ServiceLogEdit.collection] = .array(ServiceLogEdit.appending(entry, to: log))
            }
            writeProblem = nil
            await load(source)
        } catch {
            writeProblem = self.said(error)
        }
    }

    /// The machine's hours meter, as the shared rule counts it.
    ///
    /// A new task is counted from this reading, so a schedule set up today does
    /// not open overdue on a printer that has been running for two years.
    private func machineHours(_ machineId: String) async -> Double {
        guard let engine else { return 0 }
        let card = try? await engine.maintenance(
            machineId: machineId, tasks: maintTaskRows, jobs: orderRows,
            machine: .object(["id": .string(machineId)]), now: Date())
        return card?.hours ?? 0
    }

    /// Set up a recurring maintenance task.
    ///
    /// The schedule half of maintenance, which this app could show and tick off
    /// but never write. A shop whose only app is this one had no way to create
    /// a task at all, so it had no schedule.
    func addMaintenanceTask(machineId: String, name: String,
                            intervalHours: Double, intervalDays: Double) async {
        writeProblem = nil
        guard permitted("inventory", "edit") else { return }
        guard let build = source.build, canMoveJobs else {
            writeProblem = words.callIt("mac.move_sample"); return
        }
        if let problem = MaintenanceTaskEdit.problem(name: name, intervalHours: intervalHours,
                                                     intervalDays: intervalDays) {
            writeProblem = words.callIt(problem); return
        }
        let hours = await machineHours(machineId)
        let record = MaintenanceTaskEdit.record(
            machineId: machineId, name: name, intervalHours: intervalHours,
            intervalDays: intervalDays, hours: hours,
            nowIso: StoreWriter.iso(Date()), id: Self.uid("MTASK"))
        do {
            try await StoreWriter.updateOffMain(build) { root in
                var rows: [JSONValue] = []
                if case .array(let had)? = root[MaintenanceTaskEdit.collection] { rows = had }
                var stamped = record
                StoreWriter.stamp(&stamped)
                rows.append(.object(stamped))
                root[MaintenanceTaskEdit.collection] = .array(rows)
            }
            await load(source)
        } catch {
            writeProblem = self.said(error)
        }
    }

    /// Change what a task is called and how often it comes round.
    ///
    /// Deliberately does NOT restamp when it was last done: changing "every 100
    /// hours" to "every 80" says something about the schedule, not that the work
    /// was just carried out. Restamping would quietly clear a task that is
    /// overdue at this moment.
    func editMaintenanceTask(_ taskId: String, name: String,
                             intervalHours: Double, intervalDays: Double,
                             opened: MaintenanceTaskEdit.Opened?) async {
        writeProblem = nil
        guard permitted("inventory", "edit") else { return }
        guard let build = source.build, canMoveJobs else {
            writeProblem = words.callIt("mac.move_sample"); return
        }
        if let problem = MaintenanceTaskEdit.problem(name: name, intervalHours: intervalHours,
                                                     intervalDays: intervalDays) {
            writeProblem = words.callIt(problem); return
        }
        do {
            try await StoreWriter.updateOffMain(build) { root in
                guard case .array(var rows)? = root[MaintenanceTaskEdit.collection] else { return }
                for i in rows.indices {
                    guard case .object(let task) = rows[i],
                          case .string(let id)? = task["id"], id == taskId else { continue }
                    var next = MaintenanceTaskEdit.edited(task, name: name,
                                                          intervalHours: intervalHours,
                                                          intervalDays: intervalDays,
                                                          opened: opened)
                    // Without the stamp the other machine's older copy wins the
                    // next merge and the interval goes back.
                    StoreWriter.stamp(&next)
                    rows[i] = .object(next)
                }
                root[MaintenanceTaskEdit.collection] = .array(rows)
            }
            await load(source)
        } catch {
            writeProblem = self.said(error)
        }
    }

    /// Stop tracking a task. The services already logged against the machine
    /// stay: a schedule is a plan, and deleting a plan does not unmake the work.
    func deleteMaintenanceTask(_ taskId: String) async {
        writeProblem = nil
        guard permitted("inventory", "delete") else { return }
        guard let build = source.build, canMoveJobs else {
            writeProblem = words.callIt("mac.move_sample"); return
        }
        do {
            try await StoreWriter.updateOffMain(build) { root in
                guard case .array(let rows)? = root[MaintenanceTaskEdit.collection] else { return }
                root[MaintenanceTaskEdit.collection] =
                    .array(MaintenanceTaskEdit.removing(taskId, from: rows))
            }
            await load(source)
        } catch {
            writeProblem = self.said(error)
        }
    }

    /// Write down a service: what was done, when, and what it cost.
    ///
    /// The one thing this app could not record about its machines. A shop can
    /// see what its printers are due for and tick them off, and until now none
    /// of that reached the figures — because the figures come from this log and
    /// nothing here wrote to it.
    func addServiceEntry(machineId: String, date: Date, note: String, cost: Double,
                         alsoAnExpense: Bool) async {
        writeProblem = nil
        guard permitted("inventory", "edit") else { return }
        guard let build = source.build, canMoveJobs else {
            writeProblem = words.callIt("mac.move_sample"); return
        }
        let said = note.trimmingCharacters(in: .whitespaces)
        guard !said.isEmpty else {
            writeProblem = words.callIt("maint.need_note"); return
        }
        let day = Self.localDay(date)
        let paid = max(0, cost)
        let name = machineName(forId: machineId)
        do {
            try await StoreWriter.updateOffMain(build) { root in
                // Asked first, so a refusal writes neither the service nor the
                // expense: the desktop refuses the whole entry and says to untick
                // the expense or pick a later date (`maint.add_filed`).
                if alsoAnExpense, paid > 0,
                   let held = ExpenseRefusals.add(day: .string(day), settings: root["settings"]) {
                    // Off the main actor here: the sentence is said once back on it.
                    throw ExpenseHeld(refusal: held)
                }
                var log: [JSONValue] = []
                if case .array(let had)? = root[ServiceLogEdit.collection] { log = had }
                var entry = ServiceLogEdit.entry(machineId: machineId, day: day,
                                                 note: said, cost: paid,
                                                 id: Self.uid("MAINT"))
                StoreWriter.stamp(&entry)
                root[ServiceLogEdit.collection] = .array(ServiceLogEdit.appending(entry, to: log))

                // ── AND, IF ASKED, THE EXPENSE ────────────────────────────
                //
                // OPT IN, never automatic, and this is the reason: a machine's
                // profit already has its servicing subtracted from it, so a
                // shop that also books the repair as an expense has charged
                // itself twice. Which of the two a shop wants is a question
                // about how it keeps its books, so it is asked rather than
                // decided here — the other app asks it the same way.
                guard alsoAnExpense, paid > 0 else { return }
                var expenses: [JSONValue] = []
                if case .array(let had)? = root["expenses"] { expenses = had }
                var expense: [String: JSONValue] = [
                    "id": .string(Self.uid("EXP")),
                    "date": .string(day),
                    "category": .string("maintenance"),
                    "amount": .number(paid),
                    "note": .string("\(name): \(said)"),
                ]
                StoreWriter.stamp(&expense)
                expenses.insert(.object(expense), at: 0)
                root["expenses"] = .array(expenses)
            }
            await load(source)
        } catch let held as ExpenseHeld {
            writeProblem = Self.expenseRefusalSentence(held.refusal, words: words, kind: "add",
                                                       filedKey: "maint.add_filed")
        } catch {
            writeProblem = self.said(error)
        }
    }

    /// An expense refusal thrown out of a write that runs off the main actor,
    /// where `Words` cannot be read: said by the caller once back on it.
    struct ExpenseHeld: Error { let refusal: ExpenseRefusals.Refusal }

    /// Take one service out of the log.
    ///
    /// The entry only. An expense written beside it is left alone: it is a
    /// record of money that left the shop, the shop's accountant may already
    /// have seen it, and deleting a line from a maintenance history is not a
    /// statement that the money was never spent.
    func deleteServiceEntry(_ entryId: String) async {
        writeProblem = nil
        guard permitted("inventory", "delete") else { return }
        guard let build = source.build, canMoveJobs else {
            writeProblem = words.callIt("mac.move_sample"); return
        }
        do {
            try await StoreWriter.updateOffMain(build) { root in
                guard case .array(let log)? = root[ServiceLogEdit.collection] else { return }
                root[ServiceLogEdit.collection] = .array(ServiceLogEdit.removing(entryId, from: log))
            }
            await load(source)
        } catch {
            writeProblem = self.said(error)
        }
    }

    /// Whether the shop's invoices have been reported to ZATCA.
    ///
    /// Recomputed rather than cached: it moves when a job completes and when
    /// the Electron app submits one, and a stale "not submitted" against an
    /// invoice that has been reported is worse than no answer at all.
    func zatcaReporting() async -> KhaytEngine.ZatcaReporting? {
        guard let engine else { return nil }
        return try? await engine.zatcaReporting(settings: settingsDict, orders: orderRows)
    }

    /// One print file's raw record, for the rules that read more of it than
    /// `LibraryFile` models.
    ///
    /// By an index made once per change to `fileRows` (`LibraryMemo.rowIndex`)
    /// rather than a walk of the whole library per question: the inspector
    /// asks on every draw, and the phone's library pages asked once per model
    /// on a page — ten thousand records walked for each (Nov 2026 review).
    /// The FIRST record with the id, as the walk found.
    func row(for id: LibraryFile.ID) -> JSONValue? {
        let rows = fileRows
        let memo = libraryMemo
        if memo.rowIndexRevision != fileRowsRevision {
            memo.rowIndexRevision = fileRowsRevision
            var index: [String: Int] = [:]
            index.reserveCapacity(rows.count)
            for (i, row) in rows.enumerated() {
                if case .object(let rec) = row, case .string(let known)? = rec["id"], index[known] == nil {
                    index[known] = i
                }
            }
            memo.rowIndex = index
        }
        guard let i = memo.rowIndex[id], rows.indices.contains(i) else { return nil }
        return rows[i]
    }

    /// The files this print is made of.
    func parts(for id: LibraryFile.ID) async -> PrintFileParts.Summary? {
        guard let rec = row(for: id) else { return nil }
        return PrintFileParts.summary(rec)
    }

    /// The settings this file is known to work at, and which to reach for.
    func setups(for id: LibraryFile.ID) async -> KhaytEngine.PrintSetups? {
        guard let engine, let rec = row(for: id) else { return nil }
        return try? await engine.printSetups(rec)
    }

    /// The alternatives this file exists as.
    func versions(for id: LibraryFile.ID) async -> KhaytEngine.PrintVersions? {
        guard let engine, let rec = row(for: id) else { return nil }
        return try? await engine.printVersions(rec)
    }

    /// Filaments in the bundled catalogue matching what has been typed.
    ///
    /// The catalogue is handed to the engine on first use rather than found by
    /// it: the file belongs to this target, and `AppResources` is what knows
    /// where this target's resources are.
    func filamentSearch(_ query: String, limit: Int = 8) async -> [KhaytEngine.FilamentHit] {
        guard let engine, query.trimmingCharacters(in: .whitespaces).count >= 2 else { return [] }
        guard await handFilamentCatalog(to: engine) else { return [] }
        return (try? await engine.filamentSearch(query, limit: limit)) ?? []
    }

    private func handFilamentCatalog(to engine: KhaytEngine) async -> Bool {
        if filamentCatalogEngine == ObjectIdentifier(engine) { return true }
        guard let json = AppResources.filamentCatalogJSON else { return false }
        guard (try? await engine.useFilamentCatalog(json)) != nil else { return false }
        filamentCatalogEngine = ObjectIdentifier(engine)
        return true
    }

    /// The spool fields a catalogue entry can speak for — and only those.
    func filamentFields(brand: String, name: String, colour: String,
                        weight: Double?) async -> [String: JSONValue] {
        guard let engine, await handFilamentCatalog(to: engine) else { return [:] }
        return (try? await engine.filamentAsSpool(brand: brand, name: name,
                                                  colour: colour, weight: weight)) ?? [:]
    }

    /// How old the bundled catalogue is, in days.
    func filamentCatalogAge() async -> Double? {
        guard let engine, await handFilamentCatalog(to: engine) else { return nil }
        return (try? await engine.filamentCatalogAge()) ?? nil
    }

    /// The consumables worth ordering, most urgent first.
    ///
    /// Recomputed rather than cached: the rate is measured over a trailing
    /// window, so what is urgent changes as jobs finish even when nobody has
    /// touched the shelf.
    func consumableNeeds() async -> [KhaytEngine.ConsumableNeed] {
        guard let engine, !consumableRows.isEmpty else { return [] }
        return (try? await engine.consumableNeeds(
            consumables: consumableRows, orders: orderRows, now: Date())) ?? []
    }

    /// What that list was computed FROM.
    ///
    /// The shelf changes when stock moves; the rate changes when a job
    /// finishes. Counting the finished jobs is enough for the second — the
    /// window is trailing, so the answer moves when the set of jobs in it does.
    var consumableSignature: String {
        let shelf = consumableRows.compactMap { row -> String? in
            guard case .object(let c) = row, case .string(let id)? = c["id"] else { return nil }
            var have = "-"
            if case .number(let n)? = c["stock"] { have = String(n) }
            return id + ":" + have
        }
        let done = orderRows.reduce(into: 0) { total, row in
            if case .object(let job) = row, case .string(let state)? = job["status"],
               state == "completed" { total += 1 }
        }
        return "\(done)|" + shelf.sorted().joined(separator: ",")
    }

    /// What one machine's maintenance card was computed FROM.
    ///
    /// Same job as `bandSignature`: a `.task(id:)` needs something cheap that
    /// changes exactly when the answer would. That is the task records
    /// themselves — a completion rewrites `lastDoneHours` — and the hours this
    /// machine has run, because the meter climbing is what moves a task from
    /// ok to due without anybody touching it.
    func maintenanceSignature(for machine: Machine) -> String {
        var meter = 0.0
        for row in orderRows {
            guard case .object(let job) = row,
                  case .string(let on)? = job["machineId"], on == machine.id,
                  case .string(let state)? = job["status"], state == "completed",
                  case .number(let hours)? = job["printTime"] else { continue }
            meter += hours
        }
        let marks = maintTaskRows.compactMap { row -> String? in
            guard case .object(let task) = row,
                  case .string(let on)? = task["machineId"], on == machine.id,
                  case .string(let id)? = task["id"] else { return nil }
            var done = "-"
            if case .number(let h)? = task["lastDoneHours"] { done = String(h) }
            if case .string(let at)? = task["lastDoneAt"] { done += "@" + at }
            // ── AND WHAT THE TASK SAYS, NOT ONLY WHEN IT WAS LAST DONE ────
            //
            // The name and the intervals are here because they can now be
            // EDITED. While the schedule could only be written in the other
            // app, an id and a last-done stamp caught everything this app could
            // change; the moment it could rename a task or tighten an interval,
            // a signature blind to both meant the card carried on drawing the
            // old one until something unrelated moved.
            var says = ""
            if case .string(let name)? = task["name"] { says += name }
            if case .number(let h)? = task["intervalHours"] { says += "/h" + String(h) }
            if case .number(let d)? = task["intervalDays"] { says += "/d" + String(d) }
            // "Not needed" moves the due point without touching lastDone*.
            if case .string(let seen)? = task["inspectedAt"] { says += "/i" + seen }
            if case .string(let care)? = task["careTaskId"] { says += "/c" + care }
            return id + ":" + done + ":" + says
        }
        return "\(machine.id)|\(meter)|" + marks.sorted().joined(separator: ",")
    }

    /// What the band was computed FROM, as one string.
    ///
    /// A `.task(id:)` needs something cheap that changes exactly when the answer
    /// would. The readings change on every sweep and most sweeps change nothing,
    /// so this is the progress and the time left, which are the only two things
    /// the band reads out of a printer.
    var bandSignature: String {
        printers.readings.keys.sorted().map { id in
            guard let s = printers.readings[id]?.status, PrinterWatch.isPrinting(s.state) else { return "\(id):-" }
            return "\(id):\(s.progress):\(s.timeRemaining.map { String(Int(saturating: $0 / 60)) } ?? "-")"
        }.joined(separator: "|")
    }

    func printFacts(for file: LibraryFile) -> KhaytEngine.PrintFacts? {
        if let known = factsByFile[file.id] { return known }
        loadPrintFacts(for: file)
        return nil
    }

    /// True once the answer is in, whatever the answer was. The inspector uses
    /// it to tell "still reading" from "this file says nothing".
    func printFactsAreIn(for file: LibraryFile) -> Bool { factsByFile[file.id] != nil }

    private func loadPrintFacts(for file: LibraryFile) {
        guard !factsInFlight.contains(file.id), let engine else { return }
        guard let url = modelFile(for: file),
              url.pathExtension.lowercased() == "3mf" else {
            factsByFile[file.id] = .some(nil)
            return
        }
        // Not by SELECTING a linked model its drive has not downloaded:
        // reading the zip is downloading the model, and arrowing down a
        // linked Drive's list fetched every model passed over (alpha.66
        // review). Not remembered either, so the facts are read once the
        // shop opens or brings it down.
        if file.isLinked, LinkedCloud.isOnlineOnly(url) { return }
        factsInFlight.insert(file.id)
        let id = file.id
        Task { [weak self] in
            // The zip is read off the main thread; the RULE runs on the engine's
            // own actor, which is where the one JavaScriptCore context lives.
            // What goes to a background thread is the file, not the interpreter.
            // A DISPATCH thread, not `Task.detached`: unzipping blocks, and
            // blocking holds one of the cooperative pool's few threads — the
            // swift-pool-starvation trap (`PinWork`, `SlicerFigures.offPool`).
            let read: (entries: [Zip.Entry], configs: ColourRead.Configs)? = await PinWork.run {
                guard let entries = try? Zip.entries(of: url) else { return nil }
                let c = ColourRead.configs(entries, in: url)
                if c.project.isEmpty && c.model.isEmpty && c.prusa.isEmpty { return nil }
                return (entries, c)
            }
            guard let self else { return }
            guard let read else { self.factsInFlight.remove(id); self.factsByFile[id] = .some(nil); return }
            // The slots the print uses narrow its materials to those, not every
            // loaded spool's (`lib/print-facts.js` usedSlots, #2500).
            let slots = await ColourRead.usedSlots(url, entries: read.entries, configs: read.configs, engine: engine)
            self.factsInFlight.remove(id)
            self.factsByFile[id] = .some(try? await engine.printFacts(
                projectSettings: read.configs.project,
                modelSettings: read.configs.model,
                prusa: read.configs.prusa,
                usedSlots: slots))
        }
    }

    /// A photograph the shop took beats a generated thumbnail: it is the print
    /// as it came off the bed, which is what someone is trying to recognise.
    func thumbnail(for file: LibraryFile) -> ThumbnailSource? {
        if let photo = file.userPhoto, photo.hasPrefix("data:") { return .inlineData(photo) }
        return cachedThumbnail(for: file)
    }

    /// `thumbnail`, for a picture about to be DRAWN — a tile, a list row, the
    /// model page. Only these ask for an old mesh-drawn picture to be checked
    /// (`considerRedraw`); a count, the phone's list or a group's cover never
    /// do, so nothing ever passes over the whole library.
    func displayedThumbnail(for file: LibraryFile) -> ThumbnailSource? {
        let source = thumbnail(for: file)
        if case .file(let url)? = source { considerRedraw(file, thumbnail: URL(fileURLWithPath: url.path)) }
        return source
    }

    /// Does ANY job name a customer, or promise a date?
    ///
    /// The jobs table drops those columns when nothing in the book fills them:
    /// a shop whose work is auto-logged from its printers has neither, and a
    /// column of dashes is not a column. Asked of the whole book rather than of
    /// what is on screen, so filtering to one stage cannot make a column vanish
    /// and reappear as the shop types in the search box.
    var anyJobHasAClient: Bool { orders.contains { !$0.client.isEmpty } }
    var anyJobHasADueDate: Bool { orders.contains { !($0.dueDate ?? "").isEmpty } }

    /// The picture of what a job printed.
    ///
    /// A job is a row of text in a table of rows of text, and the shop is
    /// looking for the one it made last Tuesday. It already knows what that
    /// looked like — the model is in the library with a thumbnail — and the
    /// table was the only place not showing it.
    ///
    /// Only where the job SAYS which model it was: a job auto-logged from a
    /// printer's history knows a filename and nothing about the library, and
    /// guessing by name would eventually put the wrong picture on a job.
    /// Nothing rather than the wrong thing.
    func modelThumbnail(for job: Order) -> ThumbnailSource? {
        for part in job.parts {
            guard let id = part.printFileId,
                  let file = libraryFile(id: id) else { continue }
            if let source = thumbnail(for: file) { return source }
        }
        return nil
    }

    /// The colours a job was printed in, as the shop wrote them down.
    ///
    /// Words, not swatches. "bone", "sand" and "natural" are a shop's own
    /// names for filament it owns, and nothing in Khayt maps a word to a
    /// colour — so a swatch here would be this app's guess at what "sand"
    /// looks like, painted next to a photograph of the real thing.
    func partColours(of job: Order) -> [String] {
        var seen = Set<String>()
        return job.parts.compactMap { part in
            let word = part.colour.trimmingCharacters(in: .whitespaces)
            guard !word.isEmpty, seen.insert(word.lowercased()).inserted else { return nil }
            return word
        }
    }

    /// What the shop is owed across everything still open. The one number an
    /// owner looks for, so it is on screen without being asked for.
    var owed: Double { orders.filter { !$0.isSettled }.reduce(0) { $0 + $1.owed } }
    var overdueCount: Int { orders.count { $0.isOverdue() } }

    var selected: Order? { orders.first { $0.id == selection } }
}
