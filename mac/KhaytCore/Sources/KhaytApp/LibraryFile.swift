import Foundation
import KhaytCore

/// One model in the shop's print library.
///
/// Decoded leniently, like `Order`, and for the same reason: this store is
/// written by the Electron app and a newer build will add fields. It is also
/// loose in its own right — `timesPrinted` and `lastPrinted` are absent on a
/// model nobody logged a print of (the jobs' answer is `printed`), `setups` on most, `slicerProfileId` is null
/// throughout, and `createdAt` is a number on some records and a string on
/// others — read through `LenientInstant`, which takes either.
struct LibraryFile: Identifiable, Decodable, Hashable, Sendable {
    let id: String
    /// When the model was added to the library.
    let createdAt: LenientInstant?
    let name: String
    let originalName: String?
    let updatedAt: String?
    let sourceFile: SourceFile?
    /// The names of the files this print is made of; nil on most records.
    let files: FileNames?
    /// The slicer's figures, for ONE file: a print of several has none here
    /// (`read`), because the record's are its first file's.
    private(set) var parsed: Parsed?
    /// A model bundle's word on time and grams: ANOTHER shop's slice, capped
    /// and marked `estimate: "bundle"` (`ModelBundle.fill`). Shown as a note,
    /// never read as `parsed` — the price paths treat `parsed` as measured.
    let bundleFigures: Parsed?
    private(set) var colors: [Colour]?
    let swapCount: Int?
    /// Which colour reader wrote `colors` (`lib/thumbnail-extract.js`
    /// COLOURS_READER). Below 2, or absent, a 3MF's dots may be the printer's
    /// LOADED spools rather than the print's, and it is read again where its
    /// file is here (`ColoursReread`).
    let coloursReader: Int?
    /// The paint budget (bytes of one model file) a colour read was refused
    /// under, on the Mac that tried; nil once a read named the slots. A Mac
    /// with a larger budget reads it again (`ColoursReread.due`).
    let coloursUnreadBudget: Int?
    /// The file a colour read failed on for any other reason (a model the
    /// rule cannot tell, a member that is not text, an error), as
    /// "size:mtimeMs". The same file is not read again at every launch; a
    /// changed file is (`ColoursReread.due` and the pass).
    let coloursUnreadFile: String?
    /// Whether `swapCount` came from a slice. False for an unsliced project,
    /// whose swaps are not known until it is sliced. Absent on records written
    /// before the field: see `swapsKnownGuess`.
    let swapsKnown: Bool?
    let thumbFile: String?
    /// What made `thumbFile`: "embedded" (a file's own preview, or for an
    /// STL a drawing an import made), "mesh" (the Mac's `--thumbnails` pass),
    /// "render" (Electron's STL renderer). Read only to decide whether a
    /// picture is one `MeshPreview` drew (`Shop.mayBeMeshDrawn`).
    let thumbSource: String?
    /// A `data:image/jpeg;base64,…` URI, inline in the store — not a path. A
    /// shop that has photographed a print carries the photo in `khayt-store.json`
    /// itself, which is most of why that file is large.
    let userPhoto: String?
    let testedNotes: String?
    let tags: [String]?
    /// The shop's own grouping, under the name the field has had since
    /// 3.7.0-beta.25. Records written by any earlier build carry only `folder`,
    /// and `assign()` writes both, so both are read.
    let group: String?
    /// What `group` used to be called. Nothing was migrated, deliberately.
    let folder: String?
    /// What the thing IS — busts, functional parts, toys — as against `group`,
    /// which is the set it belongs to. `lib/organise.js` explains why a library
    /// of hundreds needs both: you look for the GROUP when you want the set,
    /// and the CATEGORY when you do not yet know what you want.
    ///
    /// Read but never written here: filing by category is Khayt's screen for
    /// now. It was not decoded at all until the library grew filters, which is
    /// why this app could not offer one.
    let category: String?
    let material: String?
    let favorite: Bool?
    /// When this model was put aside, superseded by another.
    ///
    /// ARCHIVED, NOT DELETED, and the difference matters to the book. A job
    /// printed six months ago was printed from THESE bytes, and deleting them
    /// so a converted file could take their place would make that job appear to
    /// have been printed from a file it never saw. The record stays, the file
    /// stays, and the library simply stops offering it.
    let archivedAt: String?
    /// A newer version of the model came from another Mac through the vault
    /// (`Shop+VaultApply`), and its measured figures — geometry, time, grams,
    /// and so cost and price — are still the OLD bytes'. The hash of the bytes
    /// they are due for; cleared by the re-measure. Absent on every record
    /// whose figures are its own.
    let figuresStaleFor: String?
    var figuresStale: Bool { !(figuresStaleFor ?? "").isEmpty }
    /// The record's vault file (`docs/vault-format.md`), dropped when the
    /// vault purges it (`Shop.applyVaultEdits`).
    let vaultFileId: String?
    /// When the vault purged this record's copy (`VaultApply.Edit.purged`).
    /// With only a vault sidecar on this Mac, that was the last copy:
    /// Library Health says "deleted from the vault by the plan limit".
    let vaultPurgedAt: String?
    /// "plan" when the vault purged it while the lapse had set a deletion
    /// date — the only time Health names the plan limit (beta.8 review H3).
    let vaultPurgeReason: String?
    /// Archived BY the vault's Trash (`Shop.applyVaultEdits`), not by the shop.
    let vaultArchived: Bool?
    /// The model that took its place, by id. Absent when a model was put aside
    /// on its own rather than replaced by a conversion.
    let supersededBy: String?

    /// Put aside: still in the book, not in the library's list.
    var isArchived: Bool { !(archivedAt ?? "").isEmpty }
    /// SHA-256 of the file's bytes.
    ///
    /// The CERTAIN half of `lib/model-identity.js`'s pair — "the bytes are
    /// identical. Same file." — against `geometryKey` below, which that module
    /// calls "a STRONG HINT and nothing more". Read because adding a model has
    /// to be able to say "you already have this", and that answer may only come
    /// from the hash.
    let contentHash: String?
    /// `triangles:volumeMm3:XxYxZ`, composed by `lib/model-identity.js`.
    let geometryKey: String?
    /// Which reader wrote `geometryKey` (`lib/geometry-key.js` READER). Absent
    /// on a record written before readers were numbered, which counts as due.
    let geometryReader: Int?
    /// A model that was read and gave no measurement: the Mac's mesh reader
    /// generation that tried (`Mesh.readerGeneration`). Below today's, it is
    /// worth reading again (`OnlineMeasure.due`); absent with a hash and no
    /// key is a record from before the number existed, and counts as below.
    let meshTried: Int?
    /// Where the model came from — a URL, a designer, or "my own design".
    let source: String?
    /// When the shop put this model on its Print next list; absent when it is
    /// not on it. A date rather than a flag, so the list reads oldest first.
    let printNextAt: String?
    /// Who or what it is on the list for — "Noura's order", "the stand at the
    /// fair". Optional, the shop's own words, and taken off with the mark.
    let printNextFor: String?
    /// For a LINKED model — indexed where it sits, never copied — the file's
    /// own path. Absent for a model that lives in the vault.
    let externalPath: String?
    /// SAVED FROM A WEB PAGE with the browser extension (`WebSaveRecord`):
    /// the page's canonical address, its site (`printables`, `makerworld`, …,
    /// `web`), the licence in the page's own words, a short excerpt of its
    /// description, the model files it links to, and when it was saved.
    /// `savedFromWebAt` is what "Saved from web" finds; the rest is the page's
    /// and is refreshed by the next save of it.
    let sourceUrl: String?
    /// A REMIX: the address of the model this one was made from. Its
    /// licence follows the remix — a remix of a NonCommercial model may not be
    /// sold either (`Shop.saleProblems`).
    let remixOf: String?
    let sourceSite: String?
    let sourceLicenceText: String?
    let sourceNote: String?
    let sourceFiles: [SourceLink]?
    let savedFromWebAt: String?
    var isFromWeb: Bool { !(savedFromWebAt ?? "").isEmpty }
    /// Saved from the web and nothing on this Mac yet: no file in the vault,
    /// none linked. What the inspector offers "Open page" for, and what
    /// Library Health does not call missing.
    var isWebOnly: Bool { isFromWeb && sourceFile == nil && !isLinked }

    struct SourceLink: Decodable, Hashable, Sendable {
        let url: String?
        let name: String?
    }
    var isLinked: Bool { !(externalPath ?? "").isEmpty }
    /// For a model INSIDE a compressed file in a linked folder
    /// (`ArchiveFolder`): the member's name exactly as the archive lists it.
    /// `externalPath` is then the ARCHIVE — never the model's own bytes —
    /// and every reader goes through `Shop.modelFile`, which hands out the
    /// member extracted to the cache (`ArchiveMembers`).
    let archiveMember: String?
    /// SHA-256 of the archive when the member was indexed: the cache's key.
    let archiveHash: String?
    /// The member is encrypted: listed, never extracted, no password asked.
    let archiveLocked: Bool?
    /// The archive was changed (a newer pack saved over it) and no longer
    /// holds this member: Library Health lists it as missing.
    let archiveGone: Bool?
    /// The archive's size and modification time (epoch ms) when it was last
    /// hashed — how a rescan tells a changed archive without reading it.
    let archiveBytes: Double?
    let archiveModified: Double?
    var inArchive: Bool { isLinked && !(archiveMember ?? "").isEmpty }
    /// STACKED with its variants (`LibraryStacks`): the same id on every
    /// member, and `stackTop` on the one that wears the tile. Two plain
    /// fields, no container record — the Electron app carries them untouched
    /// and shows each member as its own model.
    let stackId: String?
    let stackTop: Bool?
    /// The stack id as the rules read it: trimmed, empty is none.
    var stack: String? { LibraryStacks.Member.clean(stackId) }
    var isStackTop: Bool { stackTop == true }
    var isLocked: Bool { inArchive && archiveLocked == true }
    /// The archive's path, for a member; nil otherwise.
    var archivePath: String? { inArchive ? externalPath : nil }
    /// How the member is named in the linked scan's lists (`memberKey`).
    var archiveKey: String? {
        guard inArchive, let path = externalPath, let member = archiveMember else { return nil }
        return ArchiveFolder.memberKey(archive: URL(fileURLWithPath: path).standardizedFileURL.path, member: member)
    }

    /// A 3MF with the preview its slicer embedded, read off a file that was
    /// on this Mac (`ThreeMF.preview`, `LibraryImport`).
    var hasEmbeddedPreview: Bool {
        guard thumbFile?.isEmpty == false else { return false }
        let name = sourceFile?.filename ?? externalPath ?? self.name
        return (name as NSString).pathExtension.lowercased() == "3mf"
    }
    /// What its licence lets a shop do. `lib/model-licence.js` reads it; this
    /// only carries it.
    let licence: String?
    /// Proof of a BOUGHT licence: the designer's licence code, a page that
    /// verifies it, and the last day it covers (`YYYY-MM-DD`) — merchant tiers
    /// are subscriptions. Only meaningful when `licence` is `commercial`.
    let licenceCode: String?
    let licenceUrl: String?
    let licenceExpires: String?
    /// The RECORD'S OWN counter and date — written only by the desktop's
    /// manual "log a print" button, never by a job. Read `printCount` and
    /// `printedLast`, which take the jobs into account; these two alone say
    /// "never printed" about a model made a hundred times.
    let timesPrinted: Int?
    let lastPrinted: String?
    /// What the jobs say, merged with the two above (`PrintHistory.merge`):
    /// put on by `Shop.withPrintHistory` when the library is shown, never read
    /// from the book (no record carries this key) and never written to it.
    var printed: PrintHistory.Merged?

    struct SourceFile: Decodable, Hashable, Sendable {
        let filename: String?
        let originalName: String?
        let size: Double?
        let ext: String?
        let kind: String?
    }

    /// The overhang summary, when the mesh has been walked for this model.
    ///
    /// The MEASUREMENT, not the verdict — see `Shop.analyseRisk`. Held as
    /// JSON rather than decoded into fields because it is handed straight back
    /// to `assessModel`, and a struct in the middle would be a second place the
    /// ninety-one buckets are described.
    let printRisk: StoredRisk?

    struct StoredRisk: Decodable, Hashable, Sendable {
        let analysis: JSONValue?
        /// The `contentHash` the walk was done from, when it was known.
        let contentHash: String?
        /// Milliseconds since the epoch.
        let at: Double?

        // Hashed on WHAT IT WAS MEASURED FROM and WHEN, not on the buckets.
        // `JSONValue` is not Hashable, and the identity is honest either way:
        // two walks of the same bytes at the same instant are the same walk.
        // `LibraryFile` is Hashable because SwiftUI selects on it, and this is
        // what that costs.
        static func == (a: Self, b: Self) -> Bool {
            a.contentHash == b.contentHash && a.at == b.at
        }
        func hash(into hasher: inout Hasher) {
            hasher.combine(contentHash)
            hasher.combine(at)
        }
    }

    /// `files[]`, by name. Never refuses a record over a broken row.
    struct FileNames: Decodable, Hashable, Sendable {
        let names: [String]
        init(from decoder: Decoder) throws {
            let rows = (try? decoder.singleValueContainer().decode([JSONValue].self)) ?? []
            names = rows.compactMap { SeveralFiles.name($0) }
        }
    }

    /// Above 0, this print is made of that many files and its weight, time and
    /// price are not known (`SeveralFiles`).
    var severalFiles: Int { SeveralFiles.count(names: files?.names ?? [], source: sourceFile?.filename) }

    /// A record as the app reads it. The ONE way from the book to a
    /// `LibraryFile`, so no screen can show, add up or price a print of several
    /// files from its first file's figures.
    static func read(_ data: Data, with decoder: JSONDecoder) throws -> LibraryFile {
        var file = try decoder.decode(LibraryFile.self, from: data)
        guard file.severalFiles > 0 else { return file }
        file.parsed = file.parsed.map {
            Parsed(printTimeMins: nil, filamentGrams: nil, filamentType: $0.filamentType, slicer: $0.slicer)
        }
        file.colors = file.colors.map { $0.map { Colour(hex: $0.hex, grams: nil, label: $0.label) } }
        return file
    }

    struct Parsed: Decodable, Hashable, Sendable {
        let printTimeMins: Double?
        let filamentGrams: Double?
        let filamentType: String?
        let slicer: String?
    }

    struct Colour: Decodable, Hashable, Sendable {
        let hex: String?
        let grams: Double?
        let label: String?
    }

    // MARK: - What the screen asks for

    var title: String { name.isEmpty ? (originalName ?? id) : name }
    var isFavourite: Bool { favorite == true }
    var isPrintNext: Bool { !(printNextAt ?? "").isEmpty }
    /// The note, while the model is on the list; nil otherwise.
    var printNextNote: String? {
        guard isPrintNext else { return nil }
        let note = (printNextFor ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return note.isEmpty ? nil : note
    }

    /// Who made it, as the library groups by: the designer the file or the
    /// shop named, or — for a link — the site it came from. Nil when unsaid.
    var creator: String? { Self.creator(of: source) }

    static func creator(of source: String?) -> String? {
        let s = (source ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return nil }
        if let url = URL(string: s), let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
           var host = url.host?.lowercased() {
            if host.hasPrefix("www.") { host.removeFirst(4) }
            return host
        }
        return s
    }
    /// Whether the library's search finds this model: its title, its FILE's
    /// name (a shop that renamed "Benchy_v3_0.4mm.3mf" to "Boat" still
    /// remembers the file), material, tags, creator, its notes, category and
    /// group — folded by
    /// `SearchText`, so case, width, Latin accents and the Arabic letters a
    /// shop types either way do not decide what is found.
    func matches(search query: String) -> Bool {
        matches(folded: SearchText.fold(query.trimmingCharacters(in: .whitespacesAndNewlines)))
    }

    /// `matches(search:)` for a query `SearchText.fold` has already folded.
    func matches(folded q: String) -> Bool {
        // Word by word, and with file-name separators read as spaces — the
        // same answer as the memoised `Shop.searchMatcher`.
        func spaced(_ s: String) -> String {
            String(s.map { "_-.+".contains($0) ? " " : $0 })
        }
        let words = spaced(q).split(separator: " ").map(String.init)
        let fields = searchFields.filter { !$0.isEmpty }.map(spaced)
        return words.allSatisfy { w in fields.contains { SearchText.containsFolded($0, w) } }
    }

    /// What the search reads, unfolded. One list, so the library's memoised
    /// search (`LibraryMemo.folded`) folds exactly what this reads.
    var searchFields: [String] {
        var fields = [title, material ?? "", creator ?? "", originalName ?? "",
                      sourceFile?.filename ?? "", sourceFile?.originalName ?? ""]
        if let path = externalPath, !path.isEmpty { fields.append((path as NSString).lastPathComponent) }
        fields.append(contentsOf: tags ?? [])
        // What the shop WROTE about it, and where it filed it: "the one with
        // the brim note", "something in Saudi Kings" are how a model is
        // remembered as often as by its name.
        fields += [testedNotes ?? "", category ?? "", groupName ?? ""]
        return fields
    }

    /// Times printed: the larger of the record's counter and its finished
    /// jobs (`lib/print-history.js`).
    var printCount: Int { printed?.timesPrinted ?? timesPrinted ?? 0 }
    /// When last printed, as stored: the later of the record's date and its
    /// newest finished job's.
    var printedLast: String? { printed == nil ? lastPrinted : printed?.lastPrinted }
    var swaps: Int { swapCount ?? 0 }

    /// Whether the swap count is the slicer's. The record's `swapsKnown` when
    /// it has one; a record written before the field counts when it was
    /// sliced, which a print time says (the desktop's rule, #2502).
    var swapsKnownGuess: Bool {
        if let swapsKnown { return swapsKnown }
        return (parsed?.printTimeMins ?? 0) > 0
    }
    var palette: [Colour] { colors ?? [] }

    /// The Colour filter rows this model is under: each colour family it was
    /// sliced in, `multi` for two or more different ones, or `none` when its
    /// record holds no colour (`ColourFamily`, `lib/colour-family.js`). Only
    /// what the slicer wrote — never guessed from the shop's spools.
    var colourTokens: [String] { ColourFamily.tokens(ofHexes: palette.map(\.hex)) }

    /// The File type filter row this model is under (`ModelFileType`,
    /// `lib/model-file-type.js`).
    var fileType: ModelFileType {
        ModelFileType.type(hasSourceFile: sourceFile != nil, ext: sourceFile?.ext, kind: sourceFile?.kind,
                           names: [sourceFile?.filename, sourceFile?.originalName, archiveMember, externalPath])
    }

    /// The group this model belongs to, or nil for ungrouped.
    ///
    /// **The PRESENCE of `folder` decides, not whether it holds anything.** A
    /// shop clearing the box on the older build leaves `folder: ''`, and that
    /// empty string is the instruction — falling back to `group` there would
    /// bring back the name they had just deleted. Only a record with no
    /// `folder` key at all falls through, which is what a product is.
    ///
    /// `folder` winning at all is a sync decision, not an accident: sync merges
    /// whole records last-writer-wins, and the older build's dialog writes only
    /// `folder`. Held to `KhaytOrganise.groupOf` by `OrganiseParityTests`.
    var groupName: String? { Self.groupName(folder: folder, group: group) }

    /// Split out from the property so the parity test can exercise the real
    /// rule. A test that restates the logic proves only that I can write it
    /// twice — and the first version of that test did exactly that, agreeing
    /// with a mistake.
    static func groupName(folder: String?, group: String?) -> String? {
        let name = normalise(folder != nil ? folder : group)
        return name.isEmpty ? nil : name
    }

    /// `String(raw).replace(/\s+/g, ' ').trim().slice(0, 60).trim()`, exactly.
    ///
    /// Deliberately does NOT strip control characters, though a NUL in a field
    /// like this has caused trouble elsewhere in Khayt. Whatever the two apps do
    /// here they must do identically, and JavaScript's `\s` does not match NUL —
    /// so neither does this. Divergence would file a model under one name here
    /// and another in the app beside it.
    static func normalise(_ raw: String?) -> String {
        guard let raw else { return "" }
        var out = String.UnicodeScalarView()
        var pendingSpace = false, started = false
        for scalar in raw.unicodeScalars {
            if Self.jsWhitespace.contains(scalar) {
                if started { pendingSpace = true }
                continue
            }
            if pendingSpace { out.append(" "); pendingSpace = false }
            out.append(scalar)
            started = true
        }
        // `.slice(0, 60)` counts UTF-16 code units, not Characters.
        let text = String(out)
        let units = Array(text.utf16)
        let cut = units.count <= 60 ? text : String(decoding: units.prefix(60), as: UTF16.self)
        return cut.trimmingCharacters(in: Self.jsWhitespaceSet)
    }

    /// The set JavaScript's `\s` matches. Written out rather than approximated
    /// with `.whitespacesAndNewlines`, which is close and not the same.
    static let jsWhitespace: Set<Unicode.Scalar> = [
        "\u{0009}", "\u{000A}", "\u{000B}", "\u{000C}", "\u{000D}", "\u{0020}",
        "\u{00A0}", "\u{1680}", "\u{2000}", "\u{2001}", "\u{2002}", "\u{2003}",
        "\u{2004}", "\u{2005}", "\u{2006}", "\u{2007}", "\u{2008}", "\u{2009}",
        "\u{200A}", "\u{2028}", "\u{2029}", "\u{202F}", "\u{205F}", "\u{3000}",
        "\u{FEFF}",
    ]
    static let jsWhitespaceSet: CharacterSet = {
        var set = CharacterSet()
        for scalar in jsWhitespace { set.insert(scalar) }
        return set
    }()

    /// Bytes of the model file, if the record says.
    var size: Double? { sourceFile?.size }

    /// The mesh, unpacked from `geometryKey`. Nil for a model whose geometry was
    /// never measured — an unparsed upload, or one too large to open under the
    /// mesh budget.
    var mesh: Mesh? {
        guard let key = geometryKey else { return nil }
        let parts = key.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 3,
              let tris = Int(parts[0]), let volume = Double(parts[1]) else { return nil }
        let dims = parts[2].split(separator: "x").compactMap { Double($0) }
        guard dims.count == 3 else { return nil }
        return Mesh(triangles: tris, volumeMm3: volume, x: dims[0], y: dims[1], z: dims[2])
    }

    /// The stored summary, or nil when there is none or it describes a file
    /// this record no longer points at.
    ///
    /// The staleness check is the point: a model re-uploaded as a new version
    /// keeps its id and its record, so a summary left from the previous mesh
    /// would be read as current and would describe overhangs that are not
    /// there any more.
    var riskAnalysis: [String: JSONValue]? {
        guard let held = printRisk, case .object(let a)? = held.analysis, !a.isEmpty else { return nil }
        if let measuredFrom = held.contentHash, let now = contentHash, measuredFrom != now {
            return nil
        }
        return a
    }

    /// True when the mesh has been walked and the answer still applies.
    var hasRiskAnalysis: Bool { riskAnalysis != nil }

    struct Mesh: Hashable, Sendable {
        let triangles: Int
        let volumeMm3: Double
        let x: Double, y: Double, z: Double
    }
}

/// How the library is ordered.
///
/// The default is not "by name". `renderer/printfiles.js` sorts favourites
/// first and then most recently updated, and a shop that switches between the
/// two apps and finds its models in a different order has been given two
/// libraries. This app opens the same way round and offers the rest.
enum LibrarySort: String, CaseIterable, Identifiable, Sendable {
    /// Newest first: what was just added is at the top. The shop asked for this
    /// to be the default, because after an import it had to go looking for the
    /// file it had just added.
    case added
    case khayt, name, size, lastPrinted, timesPrinted
    /// The facts a tile now says (`LibraryFacts`): the quickest print first,
    /// the lightest first, the dearest first. A model the app knows nothing
    /// about goes last in every one, never first.
    case printTime, grams, price

    var id: String { rawValue }

    /// Does this order read the tile facts — estimates and the catalogue as
    /// well as the file?
    var readsFacts: Bool { self == .printTime || self == .grams || self == .price }

    /// The key each one is named by, so the menu speaks the shop's language.
    var key: String {
        switch self {
        case .added: "mac.sort_added"
        case .khayt: "mac.sort_default"
        case .name: "mac.name"
        case .size: "set.store_size"
        case .lastPrinted: "mac.last_run"
        case .timesPrinted: "mac.printed"
        case .printTime: "mac.lg_sort_time"
        case .grams: "mac.lg_sort_grams"
        case .price: "mac.lg_sort_price"
        }
    }

    /// `sorted`, with each model's facts from the shop (estimates and the
    /// catalogue too). Each model's facts are read once, not per comparison.
    func sorted(_ files: [LibraryFile], facts: (LibraryFile) -> LibraryFacts) -> [LibraryFile] {
        guard readsFacts else { return sorted(files) }
        let keyed = files.map { ($0, Self.figure(self, facts($0))) }
        return keyed.sorted { a, b in Self.before(self, a.1, b.1, a.0, b.0) }.map(\.0)
    }

    /// `order`, with the facts from the shop.
    func ordering(_ facts: @escaping (LibraryFile) -> LibraryFacts) -> (LibraryFile, LibraryFile) -> Bool {
        guard readsFacts else { return order }
        return { a, b in Self.before(self, Self.figure(self, facts(a)), Self.figure(self, facts(b)), a, b) }
    }

    private static func figure(_ sort: LibrarySort, _ f: LibraryFacts) -> Double? {
        switch sort {
        case .printTime: f.minutes
        case .grams: f.grams
        case .price: f.price
        default: nil
        }
    }

    /// Unknown last; then by the figure (price dearest first, the others
    /// smallest first); then by name, so equal figures do not shuffle.
    private static func before(_ sort: LibrarySort, _ x: Double?, _ y: Double?,
                               _ a: LibraryFile, _ b: LibraryFile) -> Bool {
        switch (x, y) {
        case (nil, nil): break
        case (nil, _): return false
        case (_, nil): return true
        case (let x?, let y?) where x != y: return sort == .price ? x > y : x < y
        default: break
        }
        return a.title.localizedStandardCompare(b.title) == .orderedAscending
    }

    /// The files in this order, each one's dates read ONCE rather than on
    /// every comparison — the comparator form re-parsed two dates per compare,
    /// thousands of times per draw of a 250-model library (Sep 2026).
    func sorted(_ files: [LibraryFile]) -> [LibraryFile] {
        switch self {
        case .added:
            let keyed = files.map { ($0, $0.createdAt?.date ?? .distantPast) }
            return keyed.sorted { $0.1 > $1.1 }.map(\.0)
        case .khayt, .lastPrinted:
            let keyed = files.map { f in (f, self == .khayt ? f.updatedAtDate : f.lastPrintedDate) }
            return keyed.sorted { a, b in
                if self == .khayt, a.0.isFavourite != b.0.isFavourite { return a.0.isFavourite }
                return (a.1 ?? .distantPast) > (b.1 ?? .distantPast)
            }.map(\.0)
        default:
            return files.sorted(by: order)
        }
    }

    func order(_ a: LibraryFile, _ b: LibraryFile) -> Bool {
        switch self {
        case .added:
            return (a.createdAt?.date ?? .distantPast) > (b.createdAt?.date ?? .distantPast)
        case .khayt:
            if a.isFavourite != b.isFavourite { return a.isFavourite }
            return (a.updatedAtDate ?? .distantPast) > (b.updatedAtDate ?? .distantPast)
        case .name:
            return a.title.localizedStandardCompare(b.title) == .orderedAscending
        case .size:
            // Biggest first: the reason to sort by size is to find what is
            // filling the disk, not to admire the small ones.
            return (a.size ?? 0) > (b.size ?? 0)
        case .lastPrinted:
            return (a.lastPrintedDate ?? .distantPast) > (b.lastPrintedDate ?? .distantPast)
        case .timesPrinted:
            if a.printCount != b.printCount { return a.printCount > b.printCount }
            return a.title.localizedStandardCompare(b.title) == .orderedAscending
        case .printTime, .grams, .price:
            // Without the shop: what the file's own slicer said.
            return Self.before(self, Self.figure(self, .sliced(a)), Self.figure(self, .sliced(b)), a, b)
        }
    }
}

/// A moment written either as epoch milliseconds (`Date.now()`, what both
/// apps write today) or as an ISO string (older records). Never throws: an
/// unreadable value is simply no date.
struct LenientInstant: Decodable, Hashable, Sendable {
    let date: Date?

    init(_ date: Date?) { self.date = date }

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let n = try? c.decode(Double.self), n > 0 {
            // Seconds or milliseconds: anything past 1e11 is milliseconds.
            date = Date(timeIntervalSince1970: n > 1e11 ? n / 1000 : n)
        } else if let s = try? c.decode(String.self) {
            date = Calendar.instant(s) ?? Order.day(s)
        } else {
            date = nil
        }
    }
}

extension LibraryFile {
    var updatedAtDate: Date? { Order.day(updatedAt) }
    var lastPrintedDate: Date? { Order.day(printedLast) }
}

extension LibraryFile.Colour {
    /// The swatch colour. An unparseable or absent hex shows as nothing rather
    /// than as black, which would read as a real filament choice.
    var rgb: (r: Double, g: Double, b: Double)? { Swatch.rgb(fromHex: hex) }
}
