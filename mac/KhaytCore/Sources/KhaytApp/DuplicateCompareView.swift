import SwiftUI
import KhaytCore

/// ── LIBRARY DUPLICATES, SIDE BY SIDE (Turki, Dec 3) ──────────────────────
///
/// One column per copy (Figma page 30, frames 2 and 3): its picture, where
/// it lives, its size and shape, how often it was printed, what uses it — and
/// a Keep / Delete check. Where the copies differ, the row is marked. Apply
/// shows what will happen first (frame 4), then `Shop.mergeDuplicates` makes
/// it in one locked write; deleted files go to the Trash, and Undo puts back
/// the files and every link (frame 5).
///
/// A Same-file group starts from the suggestion (`lib/library-dedupe.js
/// suggest`: the copy used most stays). A Looks-the-same group starts with
/// every copy kept — they may be a left and a right part. A copy another
/// computer links is never Delete (#2865), and the last copy kept can never
/// be marked Delete.
struct DuplicateCompare: Identifiable, Equatable {
    let ids: [String]
    let kind: LibraryHealth.Kind
    var id: String { ids.joined(separator: "|") }
}

struct DuplicateCompareView: View {
    @Bindable var shop: Shop
    let compare: DuplicateCompare
    var close: () -> Void

    @State private var keep: [String: Bool] = [:]
    @State private var bringAcross = true
    @State private var confirming = false
    @State private var confirmingOutside = false
    @State private var refused: String?

    private var w: Words { shop.words }
    private var copies: [LibraryFile] {
        let byId = Dictionary(shop.files.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        return compare.ids.compactMap { byId[$0] }
    }
    private var elsewhere: Set<String> {
        let own = Set(shop.ownModelsQuietly(copies).map(\.id))
        return Set(copies.map(\.id).filter { !own.contains($0) })
    }
    private var kept: [String] { copies.map(\.id).filter { keep[$0] ?? true } }
    private var deleting: [String] { copies.map(\.id).filter { !(keep[$0] ?? true) } }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            header
            if compare.kind == .looksSame {
                Label(w.callIt("mac.lh_mirror_note"), systemImage: "arrow.left.and.right.righttriangle.left.righttriangle.right")
                    .font(TypeScale.body()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Label(w.callIt("mac.dup_suggested"), systemImage: "sparkles")
                    .font(TypeScale.body()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ScrollView([.horizontal, .vertical]) {
                HStack(alignment: .top, spacing: 14) {
                    ForEach(copies) { file in column(file) }
                }
                .padding(2)
            }
            Toggle(w.callIt("mac.dup_bring"), isOn: $bringAcross)
            Text(w.callIt("mac.dup_trash_note")).font(TypeScale.caption()).foregroundStyle(.secondary)
            if let refused {
                Label(refused, systemImage: "exclamationmark.triangle").foregroundStyle(Khayt.late).font(TypeScale.body())
            }
            footer
        }
        .padding(20)
        .frame(minWidth: 820, minHeight: 640)
        .task { await startFromSuggestion() }
        .confirmationDialog(w.callIt("mac.dup_confirm", ["n": .number(Double(deleting.count))]),
                            isPresented: $confirming, titleVisibility: .visible) {
            Button(w.callIt("mac.dup_apply_now"), role: .destructive) {
                // A copy kept outside the library folder is asked about a
                // SECOND time, on its own (spec §37), once this one has closed.
                if outsideCount > 0 {
                    Task { @MainActor in confirmingOutside = true }
                } else {
                    Task { await apply(confirmedOutside: false) }
                }
            }
            Button(w.callIt("common.cancel"), role: .cancel) {}
        } message: {
            Text(summary)
        }
        .confirmationDialog(w.callIt("mac.dup_outside_title"), isPresented: $confirmingOutside,
                            titleVisibility: .visible) {
            Button(w.callIt("mac.dup_outside_yes"), role: .destructive) { Task { await apply(confirmedOutside: true) } }
            Button(w.callIt("common.cancel"), role: .cancel) {}
        } message: {
            Text(w.callIt("mac.dup_outside", ["n": .number(Double(outsideCount))]))
        }
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(w.callIt(compare.kind == .sameFile ? "mac.lh_same_file" : "mac.lh_looks_same"))
                .font(TypeScale.title(weight: .semibold))
            Text(copies.first?.name ?? "").font(TypeScale.title()).foregroundStyle(.secondary).lineLimit(1)
            Spacer()
            Button(w.callIt("common.cancel"), action: close).keyboardShortcut(.cancelAction)
        }
    }

    // MARK: One copy

    private func column(_ file: LibraryFile) -> some View {
        let isKept = keep[file.id] ?? true
        let locked = elsewhere.contains(file.id)
        let lastKept = isKept && kept.count == 1
        return VStack(alignment: .leading, spacing: 10) {
            Picker("", selection: Binding(
                get: { isKept },
                set: { want in
                    // The last copy can never be marked Delete; a copy another
                    // computer links never is.
                    if !want && (lastKept || locked) { return }
                    keep[file.id] = want
                })) {
                Text(w.callIt("mac.dup_keep")).tag(true)
                Text(locked ? w.callIt("mac.dup_elsewhere") : w.callIt("mac.dup_delete")).tag(false)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .disabled(locked)
            Thumbnail(source: shop.thumbnail(for: file), tint: file.firstColour)
                .frame(height: 180)
                .frame(maxWidth: .infinity)
                .opacity(isKept ? 1 : 0.5)
            Text(file.name).font(TypeScale.title()).lineLimit(2)
            ForEach(Self.rowKeys, id: \.self) { key in
                let value = fact(key, file)
                let differs = Set(copies.map { fact(key, $0) }).count > 1
                HStack {
                    Text(w.callIt(key)).foregroundStyle(.secondary)
                    Spacer(minLength: 8)
                    Text(value).fontWeight(differs ? .semibold : .regular).lineLimit(1).truncationMode(.middle)
                }
                .font(TypeScale.body())
                .padding(.horizontal, 6).padding(.vertical, 3)
                .background(differs ? Khayt.attention.opacity(0.14) : Color.clear, in: RoundedRectangle(cornerRadius: 5))
            }
        }
        .padding(12)
        .frame(width: 300, alignment: .top)
        .background(RoundedRectangle(cornerRadius: 10).fill(Khayt.recessed))
        .overlay(RoundedRectangle(cornerRadius: 10)
            .strokeBorder(isKept ? Khayt.done : Khayt.late, lineWidth: locked ? 0 : 1.5))
    }

    static let rowKeys = ["mac.dup_row_where", "mac.dup_row_size", "mac.dup_row_added", "mac.dup_row_shape",
                          "mac.dup_row_printed", "mac.dup_row_last", "mac.dup_row_jobs", "mac.dup_row_products",
                          "mac.dup_row_tags"]

    /// One fact about a copy, as text, so copies compare by what is shown.
    private func fact(_ key: String, _ file: LibraryFile) -> String {
        let facts = shop.duplicateFacts(file)
        switch key {
        case "mac.dup_row_where": return file.externalPath.map { ($0 as NSString).deletingLastPathComponent } ?? (file.group ?? file.folder ?? "—")
        case "mac.dup_row_size": return file.sourceFile?.size.map { Format.bytes($0) } ?? "—"
        case "mac.dup_row_added": return file.createdAt?.date.map { w.say($0, Date.FormatStyle(date: .abbreviated, time: .omitted)) } ?? "—"
        case "mac.dup_row_shape": return file.geometryKey ?? "—"
        case "mac.dup_row_printed": return w.numeral(facts.prints)
        case "mac.dup_row_last": return facts.lastPrinted ?? "—"
        case "mac.dup_row_jobs": return w.numeral(facts.jobs)
        case "mac.dup_row_products": return w.numeral(facts.products)
        case "mac.dup_row_tags": return (file.tags ?? []).isEmpty ? "—" : (file.tags ?? []).joined(separator: " · ")
        default: return "—"
        }
    }

    // MARK: Apply

    private var keepId: String? {
        // The copy everything is relinked to: the most used of those kept.
        kept.max { shop.duplicateFacts(by: $0).prints < shop.duplicateFacts(by: $1).prints } ?? kept.first
    }

    private var summary: String {
        let links = deleting.reduce(0) { $0 + shop.duplicateFacts(by: $1).jobs + shop.duplicateFacts(by: $1).products }
        return w.callIt("mac.dup_summary", ["keep": .number(Double(kept.count)),
                                            "trash": .number(Double(deleting.count)),
                                            "links": .number(Double(links))])
    }

    /// Copies to delete that are kept outside the library folder: linked,
    /// adopted in place, or inside a ZIP. Their files are never touched.
    private var outsideCount: Int {
        copies.filter { deleting.contains($0.id) && Shop.keptOutside($0) }.count
    }

    private var footer: some View {
        HStack {
            Text(summary).font(TypeScale.body(weight: .semibold))
            Spacer()
            Button(w.callIt("mac.dup_apply")) { refused = nil; confirming = true }
                .buttonStyle(.borderedProminent)
                .disabled(deleting.isEmpty || !shop.canWrite)
        }
    }

    private func startFromSuggestion() async {
        guard compare.kind == .sameFile,
              let s = await shop.suggestDuplicateChoice(ids: compare.ids, linkedElsewhere: Array(elsewhere)),
              s.keepId != nil else { return }
        for id in s.deleteIds { keep[id] = false }
    }

    private func apply(confirmedOutside: Bool) async {
        guard let keepId else { return }
        if let no = await shop.mergeDuplicates(keep: keepId, delete: deleting, bringAcross: bringAcross,
                                               confirmedOutside: confirmedOutside) {
            switch no.code {
            case "vault_listing": refused = w.callIt("mac.dup_no_vault")
            case "online_only": refused = w.callIt("mac.dup_no_online")
            case "linked_shared": refused = w.callIt("mac.dup_no_linked")
            default: refused = w.callIt("mac.dup_refused", ["why": .string(no.code)])
            }
            return
        }
        shop.importNote = w.callIt("mac.dup_done", ["n": .number(Double(deleting.count))])
        close()
    }
}

extension Shop {
    /// What the compare shows about a copy's use: prints from the jobs
    /// (`PrintHistory`), the jobs and products that name it.
    struct DuplicateFacts: Equatable {
        var prints = 0
        var lastPrinted: String?
        var jobs = 0
        var products = 0
    }

    func duplicateFacts(_ file: LibraryFile) -> DuplicateFacts { duplicateFacts(by: file.id) }

    func duplicateFacts(by id: String) -> DuplicateFacts {
        var out = DuplicateFacts()
        if let h = printHistory[id] {
            out.prints = h.timesPrinted
            out.lastPrinted = h.lastPrinted.map { String($0.prefix(10)) }
        }
        out.jobs = orders.filter { o in o.parts.contains { $0.printFileId == id } }.count
        for case .object(let product) in productRows {
            guard case .array(let parts)? = product["parts"] else { continue }
            if parts.contains(where: { if case .object(let p) = $0 { return p["printFileId"] == .string(id) }; return false }) {
                out.products += 1
            }
        }
        return out
    }

    /// The chosen models less another computer's linked ones, WITHOUT saying
    /// so — the compare shows those as "Lives on another Mac" itself.
    func ownModelsQuietly(_ chosen: [LibraryFile]) -> [LibraryFile] {
        let linked = linkedFolders, located = locatedHere
        return chosen.filter { !Self.linkedElsewhere($0, linked: linked, located: located) }
    }

    /// The suggested Keep / Delete for a Same-file group (`lib/library-dedupe.js
    /// suggest`), from each copy's prints and jobs.
    func suggestDuplicateChoice(ids: [String], linkedElsewhere: [String]) async -> KhaytEngine.DedupeSuggestion? {
        guard let engine else { return nil }
        var uses: [String: (prints: Int, jobs: Int)] = [:]
        for id in ids { let f = duplicateFacts(by: id); uses[id] = (f.prints, f.jobs) }
        let models: [JSONValue] = files.filter { ids.contains($0.id) }.map { file in
            var o: [String: JSONValue] = ["id": .string(file.id)]
            if let d = file.createdAt?.date { o["addedAt"] = .string(ISO8601DateFormatter().string(from: d)) }
            return .object(o)
        }
        return try? KhaytEngine.libraryDedupeSuggest(store: ["printFiles": .array(models)], ids: ids, kind: "sameFile",
                                                      uses: uses, linkedElsewhere: linkedElsewhere)
    }
}
