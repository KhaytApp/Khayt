import SwiftUI
import KhaytCore
import AppKit

/// What a shop wants to do with a model it has just found.
///
/// All of it read-only, and all of it handing off to the rest of the Mac rather
/// than reimplementing it: Finder shows the file, and whatever the shop has set
/// as its slicer opens it. A library you can look at but not get to the file
/// from is a catalogue, not a tool.
enum FileActions {

    static func reveal(_ url: URL) {
        NSWorkspace.shared.activateFileViewerSelecting([url])
    }

    /// Kinds the library files whose usual app RUNS what is in the file when
    /// it opens it: OpenSCAD renders (runs) a `.scad` script, and Inventor's
    /// iLogic rules can fire on opening an `.ipt` (#3394 H1, Dev Hub Dec 16).
    /// Never opened, sliced or previewed from Khayt: shown in Finder instead,
    /// where the shop decides. Every other kind in `LibraryImport.kinds` is
    /// data a viewer, a slicer or a CAD app reads.
    nonisolated static let revealOnly: Set<String> = ["scad", "ipt"]

    nonisolated static func isRevealOnly(_ url: URL) -> Bool {
        revealOnly.contains(url.pathExtension.lowercased())
    }

    /// The kinds Khayt ever hands to the system to OPEN: an ALLOW-list, not a
    /// list of what runs (#3416 follow-up). A deny-list let `.terminal`,
    /// `.fileloc`, `.inetloc`, `.webloc`, `.pkg`, `.scpt` and `.workflow`
    /// through, and an attachment's name comes from the book, which syncs.
    /// Anything not here is shown in Finder only. Held to the desktop's list
    /// by `test/fixtures/attachment-openable-vectors.json`.
    ///
    /// Models and machine files the library files (`LibraryImport.kinds`,
    /// less `revealOnly`), pictures, PDFs and plain text, the office formats
    /// that carry no macros, and video for a time-lapse. Not `.svg` (a browser
    /// runs its script), not the macro forms or the legacy `doc`/`xls`/`ppt`.
    nonisolated static let openable: Set<String> = {
        var kinds = LibraryImport.kinds.subtracting(revealOnly)
        kinds.formUnion(["png", "jpg", "jpeg", "gif", "heic", "heif", "webp", "tif", "tiff", "bmp",
                         "pdf", "txt", "csv", "rtf",
                         "docx", "xlsx", "pptx", "odt", "ods", "odp",
                         "mp4", "mov", "m4v",
                         // A job vault keeps print files zipped; Archive Utility
                         // unpacks or browses one and runs nothing in it.
                         "zip"])
        return kinds
    }()

    /// The extension both apps judge a name by (the shared rule): the text
    /// after the LAST "." of the final component ("/" or "\\" separate),
    /// lowercased, nothing trimmed. None when that "." is the component's
    /// first character (".stl") or its last ("x.bat."). Written out rather
    /// than `URL.pathExtension`, so `"x.bat "` is `"bat "` and
    /// `"part.stl:evil.exe"` is `"exe"` exactly as on the desktop.
    nonisolated static func lastExtension(_ name: String) -> String? {
        let component = name.split(omittingEmptySubsequences: false, whereSeparator: { $0 == "/" || $0 == "\\" }).last ?? ""
        guard let dot = component.lastIndex(of: "."), dot != component.startIndex,
              component.index(after: dot) != component.endIndex else { return nil }
        return component[component.index(after: dot)...].lowercased()
    }

    /// Is a file of this NAME one Khayt opens (`openable`)? By its last
    /// extension: `boat.stl.command` is a `.command`.
    nonisolated static func openableName(_ name: String) -> Bool {
        lastExtension(name).map(openable.contains) ?? false
    }

    nonisolated static func openableKind(_ url: URL) -> Bool { openableName(url.lastPathComponent) }

    /// Would the system RUN this rather than show it (#3416/#3417 review)?
    /// Every file Khayt hands to the system passes through here, the library's
    /// own folder, a model's papers, attachments, receipts and photos as much
    /// as a linked drive. A plain folder opens in Finder and is fine; a bundle
    /// or an app is not. A file must be a kind Khayt opens (`openable`) and
    /// plain (`LibraryImport.isRegularFile`: no symlink, no Finder alias, no
    /// Open With binding, nothing executable). Nothing there at all (not even
    /// a dangling link, which lstat still sees) runs nothing: opening it fails
    /// as it always did.
    nonisolated static func runsOnOpen(_ url: URL) -> Bool {
        guard url.isFileURL, (try? FileManager.default.attributesOfItem(atPath: url.path)) != nil else { return false }
        let v = try? url.resourceValues(forKeys: [.isDirectoryKey, .isPackageKey, .isApplicationKey, .isSymbolicLinkKey])
        if v?.isDirectory == true, v?.isSymbolicLink != true {
            return v?.isPackage == true || v?.isApplication == true
        }
        return !openableKind(url) || !LibraryImport.isRegularFile(url) || launcherInside(url)
    }

    /// What the file's first bytes or its FinderInfo say it is, when that is
    /// something that runs or points elsewhere (`LaunchGuard`, the desktop's
    /// `lib/launch-guard.js`): a script, a program, a shortcut or a Finder
    /// bookmark named like a document. Read only when a file is about to be
    /// opened, never on a library walk. Asked after `isRegularFile`, so it is
    /// never a link it reads through. A file that cannot be read is refused:
    /// it is shown in Finder, where the shop decides.
    nonisolated static func launcherInside(_ url: URL) -> Bool {
        if finderInfoIsAlias(url) { return true }
        guard let handle = try? FileHandle(forReadingFrom: url) else { return true }
        defer { try? handle.close() }
        let head: Data?
        do { head = try handle.read(upToCount: LaunchGuard.headBytes) } catch { return true }
        return LaunchGuard.launcherKind([UInt8](head ?? Data())) != nil
    }

    /// The file's own FinderInfo (`com.apple.FinderInfo`, 32 bytes) has the
    /// alias flag. None at all is not an alias.
    nonisolated static func finderInfoIsAlias(_ url: URL) -> Bool {
        url.withUnsafeFileSystemRepresentation { path in
            guard let path else { return true }   // unreadable path: fail closed
            var info = [UInt8](repeating: 0, count: 32)
            let n = getxattr(path, "com.apple.FinderInfo", &info, info.count, 0, XATTR_NOFOLLOW)
            return n > 0 && LaunchGuard.finderInfoIsAlias(Array(info.prefix(n)))
        }
    }

    /// Open a file in what usually opens its kind, or show it in Finder when
    /// opening it would run something (`revealOnly`, `runsOnOpen`).
    static func open(_ url: URL) {
        guard !isRevealOnly(url), !runsOnOpen(url) else { reveal(url); return }
        NSWorkspace.shared.open(url)
    }

    static func copy(_ text: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }

    /// Open a model in one of the shop's own slicers.
    ///
    /// ── WHY NOT JUST `NSWorkspace.open` ───────────────────────────────────
    ///
    /// `open` above hands the file to whatever macOS has registered for the
    /// extension, which for a `.3mf` is as likely to be a viewer as the slicer
    /// the shop actually prints from. A shop with four slicers installed — and
    /// this one has four — has already told Khayt which of them it means.
    ///
    /// ── THE PATH IS NOT TRUSTED, EVEN THOUGH IT IS IN THE SETTINGS ───────
    ///
    /// `settings.slicers[]` arrives in a restored backup and through cloud
    /// sync, so the executable named there was chosen by whoever wrote that
    /// book. `mayLaunch` is the shared allowlist — the name has to look like a
    /// slicer — and it is asked here rather than assumed from the fact that the
    /// entry exists. The Electron app had that rule for months and called it
    /// nowhere; this is the caller.
    ///
    /// Launched as an APPLICATION rather than as a binary. The stored path
    /// points inside the bundle (`…/Snapmaker Orca.app/Contents/MacOS/…`)
    /// because that is what a slicer needs on the command line, and running it
    /// that way on macOS gives a second, dockless copy of an app the shop may
    /// already have open. `NSWorkspace` is asked for the bundle instead, which
    /// reuses the running one and opens the file in it.
    static func openInSlicer(_ url: URL, slicerPath: String,
                             mayLaunch: (String) -> Bool) -> String? {
        guard !isRevealOnly(url) else { reveal(url); return nil }
        guard mayLaunch(slicerPath) else { return "notAllowed" }
        let executable = URL(fileURLWithPath: slicerPath)
        guard FileManager.default.fileExists(atPath: executable.path) else { return "missing" }
        // The file itself, last, right before it is handed over: an alias or a
        // launcher is shown in Finder instead (#3416 review).
        guard !runsOnOpen(url) else { reveal(url); return nil }

        let bundle = appBundle(containing: executable)
        let configuration = NSWorkspace.OpenConfiguration()
        NSWorkspace.shared.open([url], withApplicationAt: bundle,
                                configuration: configuration) { _, _ in }
        return nil
    }

    /// The `.app` an executable lives inside, or the executable itself.
    ///
    /// `/Applications/Snapmaker Orca.app/Contents/MacOS/Snapmaker_Orca` →
    /// `/Applications/Snapmaker Orca.app`. A path that is not inside a bundle —
    /// a Homebrew build, a Linux-style install someone copied over — is handed
    /// back unchanged, and `NSWorkspace` will say no to it rather than this
    /// guessing.
    ///
    /// THE OUTERMOST BUNDLE, not the first one found walking up. Slicers ship
    /// helper apps inside themselves — updaters, crash reporters — and a stored
    /// path that points into one would otherwise launch the helper and report
    /// success. Written the other way first, and the test caught it.
    static func appBundle(containing executable: URL) -> URL {
        var candidate = executable
        var outermost: URL?
        while candidate.pathComponents.count > 1 {
            if candidate.pathExtension.lowercased() == "app" { outermost = candidate }
            candidate = candidate.deletingLastPathComponent()
        }
        return outermost ?? executable
    }
}

/// The menu on a model, in the grid and in the inspector alike.
///
/// ── TWENTY-ONE ITEMS IN A ROW WAS A LIST, NOT A MENU ──────────────────────
///
/// It had grown one item at a time to twenty-one, in no order a shop could
/// learn. Now: getting at the file first (Quick Look, Open, the slicers,
/// Reveal), then the three things a shop opens a model to DO (quote, job,
/// catalogue), then three submenus — Organise, Share & Sell, Storage — and
/// Archive and Delete last, alone.
///
/// The two entries that need the file are absent — not disabled — when it is
/// not on this Mac. The reason is said once, in the inspector.
struct ModelActions: View {
    let file: LibraryFile
    let shop: Shop

    var body: some View {
        // "Every one selected" is every one selected AND ON SCREEN — never a
        // model inside a folder tile or behind a filter (`Shop.selectedIds`).
        let picked = shop.selectedIds
        let chosen = picked.contains(file.id) ? shop.selectedFiles : []
        if let url = shop.modelFile(for: file) {
            Button(shop.words.callIt("mac.quick_look")) { shop.quickLook(url) }
            Button(shop.words.callIt("mac.open")) { FileActions.open(url) }
            // The shop's OWN slicer, above the system's idea of one.
            if let first = shop.defaultSlicer {
                Button(shop.words.callIt("mac.open_in", ["name": .string(first.name)])) {
                    Task { await shop.openInSlicer(url, slicer: first) }
                }
                // The rest behind one item: a shop reaches for its default
                // nearly every time.
                let rest = shop.slicers.filter { $0.id != first.id }
                if !rest.isEmpty {
                    Menu(shop.words.callIt("mac.open_in_other")) {
                        ForEach(rest) { slicer in
                            Button(slicer.name) {
                                Task { await shop.openInSlicer(url, slicer: slicer) }
                            }
                        }
                    }
                }
            }
            // CONVERT, beside the slicers: a maker converts a file in order to
            // open it in one of them. Only for a 3MF — an STL carries no
            // printer settings to rewrite.
            // SEVERAL 3MFs selected: the desktop's batch converter, one
            // printer for all of them (`BatchConvertSheet`).
            let batch = chosen.filter { ($0.sourceFile?.ext ?? "").lowercased() == "3mf" }
            if batch.count > 1, !shop.printerProfiles.isEmpty {
                Menu(shop.words.callIt("conv.batch_target")) {
                    ForEach(shop.printerProfiles) { profile in
                        Button(profile.name + "\u{2026}") { shop.openBatchConverter(batch, targetId: profile.id) }
                    }
                    Divider()
                    Button(shop.words.callIt("mac.standard_3mf") + "\u{2026}") {
                        shop.openBatchConverter(batch, targetId: nil)
                    }
                }
                .disabled(shop.converting)
            } else if (file.sourceFile?.ext ?? "").lowercased() == "3mf", !shop.printerProfiles.isEmpty {
                Menu(shop.words.callIt("mac.convert_for")) {
                    ForEach(shop.printerProfiles) { profile in
                        // Opens the converter on that printer: colours,
                        // slots, Full Spectrum and the bed fit are chosen
                        // there before anything is written.
                        Button(profile.name + "\u{2026}") {
                            shop.openConverter(file, targetId: profile.id)
                        }
                    }
                    Divider()
                    // The vendor's settings stripped rather than replaced.
                    Button(shop.words.callIt("mac.standard_3mf") + "\u{2026}") {
                        shop.openConverter(file, targetId: nil)
                    }
                }
                .disabled(shop.converting)
            }
            Button(shop.words.callIt(file.inArchive ? "mac.arc_reveal" : "mac.reveal_in_finder")) {
                FileActions.reveal(shop.revealable(file) ?? url)
            }
        } else if shop.isInCloudOnly(file) {
            // Moved to the cloud to free space: the one thing to do with the
            // FILE is bring it back. Quoting does not need it (below).
            Button(shop.words.callIt(file.isLinked ? "mac.linked_download" : "mac.cloudlib_bring_back")) { Task { await shop.bringBack(file) } }
                .disabled(shop.cloudLibraryBusy)
        } else if let dir = shop.directory(for: file) {
            Button(shop.words.callIt("mac.reveal_folder")) { FileActions.reveal(dir) }
        }
        Divider()

        // ── PRINT: what a shop opens a model to do ───────────────────────
        // A quote or a job on the model's own figures — or, from several
        // selected, one job with a line for each.
        let forJob = chosen.count > 1 ? chosen : [file]
        let many: [String: JSONValue] = ["n": .number(Double(forJob.count))]
        Button(shop.words.callIt(forJob.count > 1 ? "mac.quote_n_models" : "mac.quote_model", many) + "\u{2026}") {
            Task { await shop.startJob(fromModels: forJob, asQuote: true) }
        }
        .disabled(!shop.canMoveJobs)
        Button(shop.words.callIt(forJob.count > 1 ? "mac.job_from_n_models" : "mac.job_from_model", many) + "\u{2026}") {
            Task { await shop.startJob(fromModels: forJob, asQuote: false) }
        }
        .disabled(!shop.canMoveJobs)
        // To the catalogue: this model — or all of those selected, as one
        // product or one each.
        if chosen.count > 1 {
            let n: [String: JSONValue] = ["n": .number(Double(chosen.count))]
            Button(shop.words.callIt("mac.catalogue_add_as_one", n) + "\u{2026}") {
                Task { await shop.editingProduct = shop.productFromFiles(chosen, name: nil) }
            }
            Button(shop.words.callIt("mac.catalogue_add_each", n)) {
                Task { await shop.addEachToCatalogue(chosen) }
            }
        } else {
            Button(shop.words.callIt("mac.product_from_model") + "\u{2026}") {
                Task { await shop.editingProduct = shop.productFromFile(file) }
            }
        }
        // On or off the Print next list — this model, or every one selected.
        let marked = picked.contains(file.id) && picked.count > 1 ? picked : [file.id]
        let allOn = shop.files.filter { marked.contains($0.id) }.allSatisfy(\.isPrintNext)
        Button(shop.words.callIt(allOn ? "mac.print_next_remove" : "mac.print_next_add")) {
            shop.setPrintNext(marked, on: !allOn)
        }
        // The models most like this one, as a focus on the grid — nothing
        // written (`Shop.findSimilar`).
        Button(shop.words.callIt("mac.sim_find")) { shop.findSimilar(to: file) }
        Divider()

        // ── ORGANISE ─────────────────────────────────────────────────────
        Menu(shop.words.callIt("mac.li_group_organise")) {
            // The title, never the file: `Shop.rename`. This model alone.
            Button(shop.words.callIt("mac.rename_model") + "\u{2026}") { shop.beginRename(file) }
                .disabled(!shop.canWrite)
            if shop.canWrite {
                Button(shop.words.callIt(file.isFavourite ? "mac.unmake_favourite" : "mac.make_favourite")) {
                    shop.toggleFavourite(file)
                }
            }
            Divider()
            // Into a group (a folder): the toolbar's Group menu, here because
            // right-clicking the models is where a shop looks for it. A model
            // right-clicked outside the selection becomes the selection first.
            Menu(shop.words.callIt(picked.contains(file.id) && picked.count > 1
                                   ? "mac.group_n_models" : "mac.group",
                                   ["n": .number(Double(picked.count))])) {
                ForEach(shop.groups, id: \.self) { group in
                    Button(group) { fileUnder(group) }
                }
                if !shop.groups.isEmpty { Divider() }
                Button(shop.words.callIt("mac.new_group")) {
                    adoptSelection()
                    shop.namingGroup = true
                }
                if (picked.contains(file.id) ? shop.selectedFiles : [file]).contains(where: { $0.groupName != nil }) {
                    Button(shop.words.callIt("mac.remove_from_group")) { fileUnder("") }
                }
            }
            .disabled(!shop.canWrite)
            // What it IS — the categories already in use, as the toolbar's.
            Menu(shop.words.callIt("mac.category")) {
                ForEach(shop.categoriesInUse, id: \.self) { category in
                    Button(category) { fileUnder(category: category) }
                }
                if (picked.contains(file.id) ? shop.selectedFiles : [file]).contains(where: { !($0.category ?? "").isEmpty }) {
                    if !shop.categoriesInUse.isEmpty { Divider() }
                    Button(shop.words.callIt("mac.remove_from_category")) { fileUnder(category: "") }
                }
            }
            .disabled(!shop.canWrite || shop.categoriesInUse.isEmpty && (file.category ?? "").isEmpty)
            // A tag the shop already uses, ADDED to what each carries.
            if !shop.tagsInUse.isEmpty {
                Menu(shop.words.callIt("mac.li_add_tag_menu")) {
                    ForEach(shop.tagsInUse.prefix(30), id: \.self) { tag in
                        Button(tag) { addTag(tag) }
                    }
                }
                .disabled(!shop.canWrite)
            }
            StackActions(file: file, shop: shop, picked: picked)
            Divider()
            // This model's picture as its group's, from the model itself.
            if let group = file.groupName, shop.thumbnail(for: file) != nil {
                Button(shop.words.callIt("mac.group_picture_choose")) {
                    Task { await shop.useModelPicture(group, model: file.id) }
                }
                .disabled(!shop.canWrite || shop.groupCover(group) == .model(file.id))
            }
            // A photograph of the print — the CLICKED model, never the
            // selection: a photo is of one print. Gated as the page's own.
            let hasPhoto = LibraryPhoto.has(file)
            Button(shop.words.callIt(hasPhoto ? "mac.lp_replace" : "mac.lp_add") + "\u{2026}") {
                shop.chooseLibraryPhoto(for: file.id)
            }
            .disabled(!shop.canMoveJobs)
            if hasPhoto {
                Button(shop.words.callIt("mac.lp_remove")) { shop.clearLibraryPhoto(file.id) }
                    .disabled(!shop.canMoveJobs)
            }
            Divider()
            Button(shop.words.callIt("mac.copy_name")) { FileActions.copy(file.title) }
            if let original = file.sourceFile?.originalName ?? file.originalName {
                Button(shop.words.callIt("mac.copy_file_name")) { FileActions.copy(original) }
            }
        }

        // ── SHARE & SELL ─────────────────────────────────────────────────
        // A PRIVATE LINK, or a product, from this model or the selection it
        // is part of. Absent unless the library's remote is the vault: there
        // is nothing a link could share from a bucket or a Drive.
        if shop.libraryOnVault {
            Menu(shop.words.callIt("mac.li_group_share")) {
                Button(shop.words.callIt("mac.vl_share") + "\u{2026}") { shop.shareByLink(file) }
                    .disabled(!shop.canWrite)
                Button(shop.words.callIt("mac.vp_sell") + "\u{2026}") { Task { await shop.sellAsProduct(file) } }
                    .disabled(!shop.canWrite)
            }
        }

        // ── STORAGE ──────────────────────────────────────────────────────
        // This model alone, as the inspector's Storage section does it.
        if shop.libraryHasRemote {
            let kept = shop.isKeptOnThisMac(file)
            Menu(shop.words.callIt("mac.li_group_storage")) {
                if !file.isLinked, !shop.isInCloudOnly(file) {
                    Button(shop.words.callIt("mac.storage_free_one")) { Task { await shop.freeUpSpace(model: file) } }
                        .disabled(kept || shop.cloudLibraryBusy || !shop.canWrite)
                }
                Button(shop.words.callIt(kept ? "mac.li_unkeep" : "mac.storage_keep")) {
                    Task { await shop.keepOnThisMac(file, !kept) }
                }
                .disabled(shop.cloudLibraryBusy || shop.syncIndex == nil)
            }
        }
        Divider()

        // ── PUT ASIDE, OR GONE ───────────────────────────────────────────
        // Put aside, or brought back — the selection when this model is one
        // of it. Never a delete: `Shop.archive`.
        let restoring = file.isArchived
        let aside = shop.archiveTargets(for: file, archiving: !restoring)
        Button(Self.archiveTitle(restoring: restoring, count: aside.count, words: shop.words)) {
            if restoring { shop.unarchive(aside) } else { shop.archive(aside) }
        }
        .disabled(!shop.canWrite || aside.isEmpty)
        // Last, alone, and marked: the one item here that cannot be undone.
        // The ellipsis is the promise that it asks first — see `WindowSheets`.
        // Asked through `askToDeleteFromLibrary`, which refuses any model not
        // on screen rather than trusting the selection to hold none.
        let chosenForDelete = picked.contains(file.id) ? shop.selectedFiles : []
        if chosenForDelete.count > 1 {
            Button(shop.words.callIt("mac.delete_n_models",
                                     ["n": .number(Double(chosenForDelete.count))]) + "\u{2026}",
                   role: .destructive) {
                shop.askToDeleteFromLibrary(chosenForDelete)
            }
        } else {
            Button(shop.words.callIt("common.delete") + "\u{2026}", role: .destructive) {
                shop.pendingLibraryDelete = file
            }
        }
    }
}

extension ModelActions {
    /// "Archive", "Archive 3 Models", "Restore", "Restore 3 Models".
    static func archiveTitle(restoring: Bool, count: Int, words: Words) -> String {
        if count > 1 {
            return words.callIt(restoring ? "mac.unarchive_n_models" : "mac.archive_n_models",
                                ["n": .number(Double(count))])
        }
        return words.callIt(restoring ? "mac.unarchive_model" : "mac.archive_model")
    }

    /// Right-clicking a model outside the selection acts on that model alone.
    @MainActor fileprivate func adoptSelection() {
        if !shop.fileSelection.contains(file.id) { shop.select(file, modifiers: .replace) }
    }

    @MainActor fileprivate func fileUnder(_ group: String) {
        adoptSelection()
        Task { await shop.fileSelection(under: group) }
    }

    @MainActor fileprivate func fileUnder(category: String) {
        adoptSelection()
        Task { await shop.fileSelection(underCategory: category) }
    }

    @MainActor fileprivate func addTag(_ tag: String) {
        adoptSelection()
        Task { await shop.addTagToSelection(tag) }
    }
}


/// The stack items of a model's right-click menu (`LibraryStacks`): stack
/// the selection, accept a suggestion, open or close the stack, put this one
/// on top, take it out, or take the whole stack apart. Every write is
/// undoable (`Shop+LibraryStacks.swift`).
struct StackActions: View {
    let file: LibraryFile
    let shop: Shop
    let picked: Set<LibraryFile.ID>

    var body: some View {
        let w = shop.words
        Divider()
        if picked.contains(file.id), picked.count > 1 {
            Button(w.counting(picked.count, "mac.stk_stack_n")) { shop.stackSelection() }
                .disabled(!shop.canStackSelection)
        }
        if let s = shop.stackOf(file) {
            let open = shop.isStackOpen(s)
            Button(w.callIt(open ? "mac.stk_hide" : "mac.stk_show")) { shop.toggleStackOpen(s) }
            if shop.stackMembers(s).first?.id != file.id {
                Button(w.callIt("mac.stk_make_cover")) { shop.makeStackCover(file.id) }
                    .disabled(!shop.canWrite)
            }
            Button(w.callIt("mac.stk_remove")) { shop.removeFromStack([file.id]) }
                .disabled(!shop.canWrite)
            Button(w.callIt("mac.stk_unstack")) { shop.unstack(s) }
                .disabled(!shop.canWrite)
        } else if let suggestion = shop.stackSuggestion(for: file), !(picked.contains(file.id) && picked.count > 1) {
            Button(w.callIt("mac.stk_accept", ["variants": .string(w.counting(suggestion.ids.count - 1, "mac.stk_n_variants"))])) {
                shop.acceptStackSuggestion(suggestion, cover: file.id)
            }
            .disabled(!shop.canWrite)
        }
    }
}
