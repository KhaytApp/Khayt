import SwiftUI
import AppKit
import KhaytCore

/// Where the print library lives: this Mac's own folder, a folder the shop
/// chooses, or iCloud Drive — and the files already here moved along with it.
///
/// iCloud Drive is a folder on this Mac, synced by macOS. With "Optimize Mac
/// Storage" on, macOS moves models nobody has opened to iCloud by itself and
/// brings each one back when it is opened — the free-up-space feature, done by
/// the system. Saves ITSELF, because moving files is not a draft.
struct LibraryLocationSettings: View {
    let shop: Shop
    @State private var pending: URL?
    /// `Shop.importMovesOriginals` — the same default the Add panel asks.
    @AppStorage(Shop.importMovesOriginalsKey) private var movesOriginals = false
    /// The linked folder chosen for Unlink, held until the shop answers.
    @State private var unlinking: String?
    /// "Measure online models" pressed, held until the shop answers: it is a
    /// download of everything the drive kept online (`OnlineMeasure`).
    @State private var askMeasure = false

    private var here: String { shop.libraryRoots?.primary ?? "" }
    private var inICloud: Bool {
        guard let cloud = Shop.iCloudDrive else { return false }
        return LibraryMove.under(here, cloud.path)
    }

    /// What the "Now" row says.
    ///
    /// A path when the book has a library folder. When it has none the row
    /// used to be a label with nothing beside it (Nov 11 2026 review, B11):
    /// the sample shop has no folder at all, and a book whose engine has not
    /// answered yet has none to show. Both now say something true in words
    /// the app already had.
    enum Now: Equatable {
        case path(String)
        case word(String)
    }

    static func now(path: String, isReal: Bool) -> Now {
        let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { return .path((trimmed as NSString).abbreviatingWithTildeInPath) }
        // The sample shop keeps no files; a real book with no answer yet is
        // in this Mac's own folder, which is where every book starts.
        return .word(isReal ? "mac.on_this_mac" : "mac.sample")
    }

    /// Is anything moving or being scanned, so the progress row has
    /// something in it? An empty `HStack` in a grouped form is still a row:
    /// it drew as a blank strip at the foot of the section.
    static func showsProgress(progress: Bool, busy: Bool, stoppable: Bool) -> Bool {
        progress || busy || stoppable
    }

    var body: some View {
        Section(shop.words.callIt("mac.libmove_title")) {
            LabeledContent(shop.words.callIt("mac.libmove_now")) {
                switch Self.now(path: here, isReal: shop.source.isReal) {
                case .path(let path):
                    Text(verbatim: path)
                        .font(TypeScale.body().monospaced()).lineLimit(1).truncationMode(.middle)
                        .textSelection(.enabled)
                case .word(let key):
                    Text(shop.words.callIt(key)).foregroundStyle(.secondary)
                }
            }
            if inICloud {
                Label(shop.words.callIt("mac.libmove_in_icloud"), systemImage: "icloud")
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
            }
            HStack {
                if let cloud = Shop.iCloudDrive, !inICloud {
                    Button(shop.words.callIt("mac.libmove_use_icloud")) {
                        pending = cloud.appending(path: "Khayt print library")
                    }
                }
                Button(shop.words.callIt("mac.libmove_choose") + "\u{2026}") { choose() }
                if shop.libraryRoots?.isCustom == true, case .store(let build) = shop.source {
                    Button(shop.words.callIt("mac.libmove_back_home")) {
                        pending = URL(fileURLWithPath: LibraryLocation.defaultRoot(for: build))
                    }
                }
                Spacer()
            }
            .disabled(shop.libraryMoveBusy || !shop.canMoveJobs)
            if !shop.canMoveJobs { BookLockedNote(shop: shop) }
            Text(shop.words.callIt("mac.libmove_hint"))
                .font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            // ── WHAT ADDING A MODEL DOES TO THE ORIGINAL ─────────────────
            Picker(shop.words.callIt("mac.import_originals_title"), selection: $movesOriginals) {
                Text(shop.words.callIt("mac.import_keep_originals")).tag(false)
                Text(shop.words.callIt("mac.import_move_originals")).tag(true)
            }
            Text(shop.words.callIt("mac.import_originals_hint"))
                .font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            // ── FOLDERS INDEXED WHERE THEY ARE ───────────────────────────
            LabeledContent(shop.words.callIt("mac.linked_title")) {
                VStack(alignment: .trailing, spacing: 4) {
                    // The BOOK's entries for this Mac, each with whether this
                    // Mac reads it: one never picked here waits for "Confirm
                    // on this Mac"; one refused here says why (#3394).
                    ForEach(shop.linkedInBook, id: \.self) { path in
                        let standing = shop.linkedStanding(path)
                        VStack(alignment: .trailing, spacing: 2) {
                            HStack(spacing: 6) {
                                let here = FileManager.default.fileExists(atPath: path)
                                Image(systemName: standing != .trusted ? "exclamationmark.shield"
                                                  : here ? "folder" : "externaldrive.badge.exclamationmark")
                                    .foregroundStyle(standing == .trusted && here ? AnyShapeStyle(.secondary) : AnyShapeStyle(Khayt.attention))
                                Text(verbatim: (path as NSString).abbreviatingWithTildeInPath)
                                    .font(TypeScale.body().monospaced()).lineLimit(1).truncationMode(.middle)
                                if standing == .unconfirmed {
                                    Button(shop.words.callIt("mac.linked_confirm") + "\u{2026}") { chooseLinked(at: path) }
                                        .controlSize(.small)
                                        .disabled(shop.libraryMoveBusy || !shop.canMoveJobs)
                                }
                                // Not during a scan: one that walked this folder
                                // would add its models back after the unlink.
                                Button(shop.words.callIt("mac.linked_unlink") + "\u{2026}") { unlinking = path }
                                    .controlSize(.small)
                                    .disabled(shop.libraryMoveBusy)
                            }
                            switch standing {
                            case .trusted: EmptyView()
                            case .unconfirmed:
                                Text(shop.words.callIt("mac.linked_unconfirmed"))
                                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            case .refused(let why):
                                Text(Shop.linkedRefusalText(why, words: shop.words))
                                    .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                    HStack {
                        Button(shop.words.callIt("mac.linked_link") + "\u{2026}") { chooseLinked() }
                        if !shop.linkedFolders.isEmpty {
                            Button(shop.words.callIt("mac.linked_rescan")) { Task { await shop.rescanLinkedFolders() } }
                            Button(shop.words.callIt("mac.linked_regroup")) { Task { await shop.regroupLinkedFolders() } }
                                .help(shop.words.callIt("mac.linked_regroup_help"))
                            Button(shop.words.callIt("mac.linked_sort")) { Task { await shop.previewLinkedSort() } }
                                .help(shop.words.callIt("mac.linked_sort_help"))
                        }
                    }
                    .disabled(shop.libraryMoveBusy || !shop.canMoveJobs)
                }
            }
            Text(shop.words.callIt("mac.linked_hint") + " " + shop.words.callIt("mac.linked_open_with"))
                .font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            // ── MODELS THE DRIVE KEEPS ONLINE ONLY ───────────────────────
            // Unmeasured, so unpriced — on the Mac and on the phone. Hidden
            // while anything runs, when the progress below says what is.
            if !shop.linkedFolders.isEmpty, !shop.libraryMoveBusy, shop.onlineUnmeasured.count > 0 {
                let due = shop.onlineUnmeasured
                Group {
                    LabeledContent(shop.words.callIt("mac.measure_online_title")) {
                        Button(shop.words.callIt("mac.measure_online") + "\u{2026}") { askMeasure = true }
                            .disabled(!shop.canMoveJobs)
                    }
                    Text(shop.words.callIt(due.count == 1 ? "mac.measure_online_hint_single" : "mac.measure_online_hint",
                                           ["n": .string(Format.count(due.count)),
                                            "size": .string(Format.bytes(Double(due.bytes)))]))
                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if Self.showsProgress(progress: shop.libraryMoveProgress != nil, busy: shop.libraryMoveBusy,
                                  stoppable: shop.libraryScanStop != nil) {
            HStack(spacing: 8) {
                if let p = shop.libraryMoveProgress {
                    ProgressView(value: Double(p.done), total: Double(max(p.total, 1))) {
                        Text(shop.words.callIt("mac.cloudlib_progress", ["name": .string(p.name), "done": .number(Double(p.done)),
                                                                         "total": .number(Double(p.total))]))
                            .font(TypeScale.caption()).lineLimit(1).truncationMode(.middle)
                    }
                } else if shop.libraryMoveBusy {
                    ProgressView().controlSize(.small)
                    if shop.libraryScanStop != nil {
                        Text(shop.words.callIt(shop.librarySortAsking ? "mac.sort_asking" : "mac.library_looking"))
                            .font(TypeScale.caption()).foregroundStyle(.secondary)
                    }
                    Spacer()
                }
                // A scan — never a move — can be stopped, and keeps what it did.
                if shop.libraryScanStop != nil {
                    Button(shop.words.callIt("mac.stop")) { shop.stopLibraryScan() }
                        .controlSize(.small)
                        .disabled(shop.libraryScanStopping)
                }
            }
            }
            if let note = shop.libraryMoveNote {
                Label(note, systemImage: "checkmark.circle").font(TypeScale.caption()).foregroundStyle(Khayt.done)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let problem = shop.libraryMoveProblem {
                Label(problem, systemImage: "exclamationmark.triangle")
                    .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        // "Sort linked folders": nothing moves until the shop has seen what
        // would, and pressed Apply.
        .shopSheet(item: Binding(get: { shop.sortPreview }, set: { shop.sortPreview = $0 })) { preview in
            LinkedSortSheet(shop: shop, preview: preview)
        }
        .confirmationDialog(shop.words.callIt("mac.libmove_confirm_title"),
                            isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } })) {
            Button(shop.words.callIt("mac.libmove_confirm")) {
                if let to = pending { Task { await shop.moveLibrary(to: to) } }
                pending = nil
            }
            Button(shop.words.callIt("common.cancel"), role: .cancel) { pending = nil }
        } message: {
            Text(shop.words.callIt("mac.libmove_confirm_body",
                                   ["path": .string(((pending?.path ?? "") as NSString).abbreviatingWithTildeInPath)]))
        }
        // Counted again after every load (a pass writes, then reloads), off
        // the main actor.
        .task(id: shop.loadGeneration) { await shop.countOnlineUnmeasured() }
        .confirmationDialog(shop.words.callIt("mac.measure_online_q"), isPresented: $askMeasure) {
            Button(shop.words.callIt("mac.measure_online")) { Task { await shop.measureOnlineModels() } }
            Button(shop.words.callIt("common.cancel"), role: .cancel) {}
        } message: {
            let due = shop.onlineUnmeasured
            Text(shop.words.callIt(due.count == 1 ? "mac.measure_online_body_single" : "mac.measure_online_body",
                                   ["n": .string(Format.count(due.count)),
                                    "size": .string(Format.bytes(Double(due.bytes)))]))
        }
        // Unlinking drops every model indexed from the folder — with the tags,
        // notes and pictures the shop gave them — and there is no undo.
        .askFirst($unlinking,
                  title: { shop.words.callIt("mac.unlink_folder_q",
                                             ["name": .string(($0 as NSString).abbreviatingWithTildeInPath)]) },
                  message: { _ in shop.sharesLibrary ? shop.words.callIt("mac.unlink_folder_note_kept")
                                  : shop.words.callIt("mac.unlink_folder_note") + " " + shop.words.callIt("mac.no_undo") },
                  confirm: shop.words.callIt("mac.linked_unlink"),
                  cancel: shop.words.callIt("common.cancel")) { path in
            Task { await shop.unlinkFolder(path) }
        }
    }

    /// The picker. `at`: "Confirm on this Mac" opens it on the folder the book
    /// names, so the shop sees it and picks it themselves; picking it trusts it.
    private func chooseLinked(at path: String? = nil) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        if let path { panel.directoryURL = URL(fileURLWithPath: path).deletingLastPathComponent() }
        panel.prompt = shop.words.callIt(path == nil ? "mac.linked_link" : "mac.linked_confirm")
        if panel.runModal() == .OK, let url = panel.url { Task { await shop.linkFolder(url) } }
    }

    private func choose() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.prompt = shop.words.callIt("mac.libmove_choose_prompt")
        if panel.runModal() == .OK, let url = panel.url { pending = url }
    }
}

/// Why the buttons above it are grey, when it is because this Mac may not
/// change the book: another app has it open, or it is the sample shop.
/// Disabled with no reason given, a shop reads a broken screen.
struct BookLockedNote: View {
    let shop: Shop

    var body: some View {
        Label(shop.words.callIt(shop.source.isReal ? "mac.group_locked" : "mac.settings_sample"),
              systemImage: "lock")
            .font(TypeScale.caption()).foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}
