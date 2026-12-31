import Foundation
import KhaytCore

/// ── THE LIBRARY, WORKED OUT ONCE PER CHANGE ─────────────────────────────
///
/// `shownFiles` filtered, folded and sorted the whole book every time it was
/// read, and `shownEntries`, `visibleFiles`, `selectedFiles`, `selectedFile`
/// and `selectedIds` each read it again. One draw of the library screen — the
/// grid, its empty-state check, the inspector, the toolbar count and the menu
/// bar's items — read it about ten times. Measured on a 5,000-model book in
/// 200 groups (Oct 17 2026, debug build): one pass took 25–60 ms, so a click
/// on a model took 260–300 ms before the window moved, and each key typed in
/// the search box 120–490 ms. Each visible tile also asked the disk twice
/// whether its thumbnail was there, on every draw.
///
/// Now each list is kept with the inputs it was made from (`LibraryMemo`) and
/// made again only when one of them changes. A longer search narrows the last
/// answer instead of starting over, the way ⌘K does (`GoToIndex.search`), and
/// every model's search text is folded once per change to the book rather
/// than once per row per key.
///
/// The selection rule is untouched: `visibleFiles` is still derived from the
/// very entries the grid draws, so a model folded inside a group tile can
/// never be selected (27 Sep 2026).
final class LibraryMemo {
    /// What one pass of `shownFiles` depended on. Anything that can change
    /// which models are shown, or their order, is here.
    struct ShownKey: Equatable {
        var files: Int
        var derived: Int
        var library: Bool
        var group: String?
        var archived: Bool
        var unfiled: Bool
        var neverPrinted: Bool
        var readyOn: String?
        var fitsOn: String?
        var category: Shop.FilterChoice?
        var tag: String?
        var creator: String?
        var printNext: Bool
        var duplicates: Bool
        /// A Library Health group's models, from its Show button.
        var healthFocus: LibraryHealthFocus?
        var storage: LibraryStorageFilter?
        /// The axes and ranges added with the saved searches.
        var readyAnywhere = false
        var noFigures = false
        var inCatalogue = false
        var fromWeb = false
        var colours: Set<String> = []
        var fileTypes: Set<String> = []
        var ranges = LibraryQuery.Ranges()
        /// What the printer chips were worked out from, while Fits is on.
        var fitsKey: [Int] = []
        /// Today, while a "last N days" range is on — tomorrow it finds less.
        var day = ""
        /// `librarySyncRevision`: a model moved out or brought back.
        var sync: Int
        var sort: LibrarySort
        /// What the tile facts were made from — only when the order READS
        /// them (print time, weight, price), so an ordinary sort is not
        /// rebuilt by every change to the catalogue.
        var facts: [Int] = []
        /// Trimmed and folded.
        var query: String

        /// The same view in every respect but the search.
        func sameView(as other: ShownKey) -> Bool {
            var me = self
            me.query = other.query
            return me == other
        }
    }

    struct EntriesKey: Equatable {
        var shown: ShownKey
        var flat: Bool
        var showsFlat: Bool
        /// The stacks drawn open (`Shop.libraryOpenStacks`).
        var openStacks: Set<String> = []
    }

    /// The work done, counted — so a test can prove a draw that changed
    /// nothing did nothing, without timing anything.
    struct Work: Equatable {
        /// `shownFiles` from the whole book.
        var builds = 0
        /// `shownFiles` narrowed from the last answer, for a longer search.
        var narrowed = 0
        /// Models compared against a search, over every pass.
        var rowsSearched = 0
        /// `shownEntries` built.
        var entryBuilds = 0
        /// Models whose search text was folded.
        var folds = 0
        /// Questions put to the disk about a thumbnail.
        var diskChecks = 0
        /// Searches a recount of the chips ran over the book — one per
        /// recount, however many pools it counts.
        var facetSearches = 0
        /// Models whose tile facts were worked out (`Shop.libraryFacts`).
        var factBuilds = 0
        /// Facet recounts that ran, and those the memo answered.
        var facetRecounts = 0
        var facetMemoHits = 0
        /// Saved-search counts worked out (`Shop.libraryCount`).
        var queryCounts = 0
        /// Models whose printer chips were worked out (`Shop.machineFits`),
        /// and passes over the whole book for the Fits sets.
        var fitBuilds = 0
        var fitSetBuilds = 0
        /// Old mesh-drawn pictures drawn again (`considerRedraw`).
        var thumbRedraws = 0
    }

    var work = Work()

    var shownKey: ShownKey?
    var shown: [LibraryFile] = []

    var entriesKey: EntriesKey?
    var entries: [LibraryEntry] = []
    var visible: [LibraryFile] = []
    var visiblePosition: [LibraryFile.ID: Int] = [:]

    /// Each model's Colour filter rows, as of `filesRevision`
    /// (`Shop.libraryColourTokens`).
    var colourTokensRevision = -1
    var colourTokens: [LibraryFile.ID: [String]] = [:]

    /// Each model's search text, folded, for the book revision it was made at.
    /// The `filesRevision` the whole of `folded` was last made for, off the
    /// main thread (`refoldLibrary`). Equal: every entry is current, and a
    /// lookup takes it as it is. Behind: an entry is taken only while the
    /// fields it was folded from are unchanged (`foldedKeys`).
    var foldedRevision = -1
    var folded: [LibraryFile.ID: Folded] = [:]
    /// Each entry's `Folded.key`: what it was folded FROM.
    var foldedKeys: [LibraryFile.ID: Int] = [:]
    /// The refold waiting or running, replaced by each newer one.
    var refold: Task<Void, Never>?

    /// One model's text, folded once: what the free search reads, and what
    /// each kind of token (`LibrarySearch.Field`) reads.
    ///
    /// Held as UTF-8 bytes, folded and composed, and matched with `memmem`:
    /// a recount runs the search over every model, and the Foundation
    /// comparison of the same folded text took 80 ms per pass at 6,600 models
    /// (Oct 2026 review bench). Both sides are folded by `SearchText` first,
    /// so a byte match is the comparison the folding was for.
    struct Folded {
        var free: [[UInt8]]
        var tags: [[UInt8]]
        var group: [[UInt8]]
        var category: [[UInt8]]
        var materials: [[UInt8]]
        var creators: [[UInt8]]

        /// The fields `init` folds, hashed: equal, and the folded text is the
        /// same. A fraction of the cost of folding (no ICU), so a lookup can
        /// tell an entry still current without folding it again.
        static func key(_ file: LibraryFile) -> Int {
            var h = Hasher()
            h.combine(file.searchFields)
            h.combine(file.tags ?? [])
            h.combine(file.groupName ?? "")
            h.combine(file.category ?? "")
            h.combine(file.material ?? "")
            h.combine(file.parsed?.filamentType ?? "")
            h.combine(file.creator ?? "")
            h.combine(file.source ?? "")
            return h.finalize()
        }

        init(_ file: LibraryFile) {
            func f(_ list: [String]) -> [[UInt8]] { list.map(Self.bytes).filter { !$0.isEmpty } }
            free = f(file.searchFields)
            tags = f(file.tags ?? [])
            group = f([file.groupName ?? ""])
            category = f([file.category ?? ""])
            materials = f([file.material ?? "", file.parsed?.filamentType ?? ""])
            creators = f([file.creator ?? "", file.source ?? ""])
        }

        /// Text as the matcher compares it. The separators file names use for
        /// spaces (`flexi_dragon-v2.3mf`) read AS spaces, on both sides, so a
        /// shop that types "flexi dragon" finds the file that says it with
        /// underscores.
        static func bytes(_ text: String) -> [UInt8] {
            Array(SearchText.fold(text).precomposedStringWithCanonicalMapping.utf8).map {
                separators.contains($0) ? 0x20 : $0
            }
        }

        /// `_ - . +` — every one an ASCII byte, so mapping them byte by byte
        /// never cuts a multi-byte letter.
        static let separators: Set<UInt8> = [0x5F, 0x2D, 0x2E, 0x2B]

        /// The query's words. Each must be found somewhere in the model's text,
        /// in any order and any field: "dragon pla" is the dragon in PLA, not
        /// the phrase "dragon pla".
        static func words(_ text: String) -> [[UInt8]] {
            bytes(text).split(separator: 0x20).map(Array.init)
        }

        /// Does any of `fields` hold `needle`?
        static func any(_ fields: [[UInt8]], _ needle: [UInt8]) -> Bool {
            guard !needle.isEmpty else { return true }
            return needle.withUnsafeBytes { n in
                fields.contains { hay in
                    hay.count >= n.count && hay.withUnsafeBytes { h in
                        memmem(h.baseAddress, h.count, n.baseAddress, n.count) != nil
                    }
                }
            }
        }
    }

    /// `files` by id, for the book revision it was made at.
    var byIdRevision = -1
    var byId: [LibraryFile.ID: LibraryFile] = [:]
    /// The models deleted on this Mac only, for the parts that name them.
    var hiddenRevision = -1
    var hiddenList: JSONValue?
    var hidden: [LibraryFile.ID: LibraryFile] = [:]

    /// `fileRows` position by record id, for the `fileRowsRevision` it was
    /// made at (`Shop.row(for:)`).
    var rowIndexRevision = -1
    var rowIndex: [String: Int] = [:]

    /// `Shop.libraryMeshes`, for the `filesRevision` it was made at.
    var meshesRevision = -1
    var meshes: [LibraryFile.ID: LibraryFile.Mesh] = [:]
    /// When the chips were last asked to recount (`recountLibrarySoon`).
    var recountAskedAt: ContinuousClock.Instant?

    /// The thumbnail answer per model, and the record it was worked out for:
    /// a record that changed (a new `thumbFile`) is asked again.
    var thumbRoots: [String]?
    var thumbs: [LibraryFile.ID: (file: LibraryFile, source: ThumbnailSource?)] = [:]

    /// The tile facts (`LibraryDisplay.swift`): the numbers per model, the
    /// line each one is said in, and the catalogue prices they read — all
    /// for the revisions in `factsKey`.
    var factsKey: [Int]?
    var facts: [LibraryFile.ID: LibraryFacts] = [:]
    var prices: [LibraryFile.ID: Double] = [:]
    var factLinesLanguage = ""
    var factLines: [LibraryFile.ID: String] = [:]

    /// The last facet recount's inputs, hashed (`Shop.facetMemoKey`).
    var facetKey: Int?
    /// Each smart folder's count, for the revisions it was counted at.
    var countsRevision: [Int] = []
    /// The name sort (`Shop.libraryNameRanks`): every title seen, in the
    /// order `localizedStandardCompare` puts them, and each one's place —
    /// as of `nameRevision`.
    var nameRevision = -1
    var nameOrder: [String] = []
    var nameRank: [String: Int] = [:]
    var counts: [LibraryQuery: Int] = [:]
    /// The models a catalogue product is made from, per book revision.
    var catalogueKey = -1
    var catalogueIds: Set<String>?

    /// Each model's answer machine by machine (`Shop.machineFits`), its tile
    /// chips, and every machine's set of models it fits — all for the inputs
    /// in `machineFitsKey`.
    var machineFitsKey: [Int]?
    var machineFits: [LibraryFile.ID: [ModelSummary.MachineFit]] = [:]
    var fitChips: [LibraryFile.ID: LibraryFitChips.Row] = [:]
    var fitSets: [String: Set<String>]?

    /// The list view's rows, for the entries and facts they were made from.
    var rowsKey: LibraryRow.Key?
    var rows: [LibraryRow] = []

    /// Who is in which stack, for the book revision it was read at
    /// (`Shop.libraryStacks`), and the suggestions worked out from it.
    /// `Shop.groups` and `Shop.folderPaths`, as of `filesRevision`.
    var groupsRevision = -1
    var groups: [String] = []
    var groupCountsRevision = -1
    var groupCounts: [String: Int] = [:]
    var folderPathsRevision = -1
    var folderPaths: [String] = []
    var stacksRevision = -1
    var stacks = Shop.StackIndex()
    var stackSuggestionsRevision = -1
    var stackSuggestions: [LibraryStacks.Suggestion] = []
    /// Each drawn tile's stack, by the model it shows — from the last
    /// `memoEntries`, so a tile asks nothing to draw its badge.
    var stackTiles: [LibraryFile.ID: LibraryStacks.Tile] = [:]

    /// Old mesh-drawn pictures (`Shop+ThumbnailRedraw.swift`): the models
    /// whose picture was looked at this run, those waiting to be checked,
    /// and how many times each was drawn again (the picture cache's key).
    var thumbChecked: Set<LibraryFile.ID> = []
    var thumbQueue: [(id: LibraryFile.ID, thumbnail: URL, model: URL)] = []
    var thumbRedrawing = false
    var thumbGeneration: [LibraryFile.ID: Int] = [:]
}

extension Shop.Shelf {
    var isLibrary: Bool {
        if case .library = self { return true }
        return false
    }
}

extension Shop {

    /// Every input of `shownFiles`, read here — which is also what tells
    /// SwiftUI the view depends on them.
    func libraryShownKey() -> LibraryMemo.ShownKey {
        _ = files.count
        _ = readyByMachine.count
        _ = duplicateOf.count
        var group: String?
        var library = false
        if case .library(let g) = shelf { library = true; group = g }
        return .init(files: filesRevision, derived: libraryDerivedRevision,
                     library: library, group: group,
                     archived: libraryShowArchived, unfiled: libraryUnfiledOnly,
                     neverPrinted: libraryNeverPrintedOnly, readyOn: libraryReadyOn,
                     fitsOn: libraryFitsOn,
                     category: libraryCategory, tag: libraryTag, creator: libraryCreator,
                     printNext: libraryPrintNextOnly, duplicates: libraryDuplicatesOnly,
                     healthFocus: libraryHealthFocus,
                     storage: libraryStorage,
                     readyAnywhere: libraryReadyAnywhere, noFigures: libraryNoFiguresOnly,
                     inCatalogue: libraryInCatalogueOnly, fromWeb: libraryFromWebOnly,
                     colours: libraryColours, fileTypes: libraryFileTypes, ranges: libraryRanges,
                     fitsKey: libraryFitsOn == nil ? [] : machineFitsKey(),
                     day: libraryRanges.added.lastDays == nil ? "" : Calendar.book.dayString(Date()),
                     sync: libraryStorage == nil ? 0 : librarySyncRevision,
                     sort: librarySort,
                     // The facts too when a filter READS them (a range, No
                     // print figures, the catalogue's files), not only the order.
                     facts: librarySort.readsFacts || libraryRanges.isActive || libraryNoFiguresOnly
                        || libraryInCatalogueOnly ? libraryFactsKey() : [],
                     query: SearchText.fold(search.trimmingCharacters(in: .whitespaces)))
    }

    /// `shownFiles`, from the memo when nothing it depends on has moved.
    func memoShownFiles() -> [LibraryFile] {
        let key = libraryShownKey()
        let memo = libraryMemo
        if memo.shownKey == key { return memo.shown }
        let rows: [LibraryFile]
        if let old = memo.shownKey, old.sameView(as: key), !old.query.isEmpty,
           LibrarySearch.parse(key.query).narrows(from: LibrarySearch.parse(old.query)) {
            // Typed one more letter: everything the longer search finds, the
            // shorter one found too, already filtered and in order. Asked of
            // the PARSED search, not the string: `tag` → `tag:` is longer and
            // not narrower (`LibrarySearch.narrows`).
            memo.work.narrowed += 1
            memo.work.rowsSearched += memo.shown.count
            let matches = searchMatcher(LibrarySearch.parse(key.query))
            rows = memo.shown.filter(matches)
        } else {
            memo.work.builds += 1
            rows = buildShownFiles(query: key.query)
        }
        memo.shownKey = key
        memo.shown = rows
        return rows
    }

    /// Does this model's search text hold `q` (already folded)? The same
    /// answer as `LibraryFile.matches(folded:)`, from text folded once.
    func matchesSearch(_ file: LibraryFile, _ q: String) -> Bool {
        searchMatcher(LibrarySearch.parse(q))(file)
    }

    /// One model's folded text, from the memo.
    func foldedText(_ file: LibraryFile) -> LibraryMemo.Folded {
        // ── A LIBRARY EDIT NO LONGER REFOLDS EVERY MODEL ON A KEYSTROKE ───
        //
        // Hang plan B (Nov 29): every library write moved `filesRevision`,
        // which threw the whole folded memo away, so the next keystroke in the
        // search box folded every model on the main thread: 775 ms for 15,885
        // models on a real book (`libraryScreenCost`). Now nothing is thrown
        // away: an entry folded from fields that have not changed is kept, and
        // the refold runs off the main thread (`refoldLibrary`). Exact at every
        // moment: an entry is taken only if it is current.
        let memo = libraryMemo
        if memo.foldedRevision == filesRevision, let known = memo.folded[file.id] { return known }
        let key = LibraryMemo.Folded.key(file)
        if let known = memo.folded[file.id], memo.foldedKeys[file.id] == key { return known }
        let made = LibraryMemo.Folded(file)
        memo.folded[file.id] = made
        memo.foldedKeys[file.id] = key
        memo.work.folds += 1
        return made
    }

    /// The whole library folded again OFF the main thread, after it moved: the
    /// entries still current kept, the rest folded, the gone ones dropped. Put
    /// up only if the library has not moved again meanwhile. Called from
    /// `files`'s `didSet`; a newer call replaces an older one.
    func refoldLibrary() {
        let memo = libraryMemo
        memo.refold?.cancel()
        let revision = filesRevision, snapshot = files
        let prior = memo.folded, priorKeys = memo.foldedKeys
        memo.refold = Task { [weak self] in
            // A burst of edits (a scan, a drop of fifty files) is one refold.
            try? await Task.sleep(for: .milliseconds(50))
            guard !Task.isCancelled else { return }
            let made = await LibraryFoldWork.run { Self.refolded(snapshot, prior: prior, keys: priorKeys) }
            guard !Task.isCancelled, let self, self.filesRevision == revision else { return }
            memo.folded = made.folded
            memo.foldedKeys = made.keys
            memo.foldedRevision = revision
        }
    }

    nonisolated static func refolded(_ files: [LibraryFile], prior: [LibraryFile.ID: LibraryMemo.Folded],
                                     keys: [LibraryFile.ID: Int])
        -> (folded: [LibraryFile.ID: LibraryMemo.Folded], keys: [LibraryFile.ID: Int]) {
        var folded: [LibraryFile.ID: LibraryMemo.Folded] = [:]
        var made: [LibraryFile.ID: Int] = [:]
        folded.reserveCapacity(files.count)
        made.reserveCapacity(files.count)
        for file in files {
            let key = LibraryMemo.Folded.key(file)
            made[file.id] = key
            if let known = prior[file.id], keys[file.id] == key { folded[file.id] = known }
            else { folded[file.id] = LibraryMemo.Folded(file) }
        }
        return (folded, made)
    }


    /// The test a search puts each model to, made once per pass: what
    /// `printer:` asks is worked out here for the whole book (which models are
    /// ready on a machine of that name), not once per model.
    ///
    /// `printer:` is the Ready on menu typed: a model every colour of which is
    /// loaded on a machine whose name holds the value, in a material that
    /// fits — so, like that menu, it finds nothing on a machine that does not
    /// say what it has loaded.
    func searchMatcher(_ query: LibrarySearch) -> (LibraryFile) -> Bool {
        let readyFor: [[String: Bool]] = query.tokens.filter { $0.field == .printer }.map { token in
            var ids: [String: Bool] = [:]
            for machine in machines where SearchText.fold(machine.name).localizedStandardContains(token.folded) {
                for id in readyByMachine[machine.id] ?? [] { ids[id] = true }
            }
            return ids
        }
        let words = LibraryMemo.Folded.words(query.text)
        let tokens = query.tokens.map { ($0.field, LibraryMemo.Folded.bytes($0.folded)) }
        let any = LibraryMemo.Folded.any
        // `colour:` and `type:` are those two menus typed: the value is held
        // against each row's id and its name in English and in the shop's
        // language, and the token finds the models under any row that
        // STARTS with it — so `colour:red`, `colour:أحمر` and a half-typed
        // `colour:re` all narrow. The start, not anywhere in the word as the
        // other tokens read: these are a dozen fixed names, and "re" inside
        // "green" and "grey" would make `colour:re` three colours.
        let shopWords = self.words
        func rows(_ token: [UInt8], _ names: [(id: String, key: String?, plain: String?)]) -> Set<String> {
            var out: Set<String> = []
            for row in names {
                var said = [row.id]
                if let plain = row.plain { said.append(plain) }
                if let key = row.key {
                    // A key borrowed from the shared catalogue has no English
                    // of this app's own, and reads back as itself.
                    let english = Words.english(key)
                    if english != key { said.append(english) }
                    said.append(shopWords.callIt(key))
                }
                if said.contains(where: { LibraryMemo.Folded.bytes($0).starts(with: token) }) { out.insert(row.id) }
            }
            return out
        }
        let colourRows: [Set<String>] = query.tokens.filter { $0.field == .colour }.map { token in
            rows(LibraryMemo.Folded.bytes(token.folded),
                 ColourFamily.tokens.map { ($0, LibraryFilterBar.colourKey($0), nil) })
        }
        let typeRows: [Set<String>] = query.tokens.filter { $0.field == .type }.map { token in
            rows(LibraryMemo.Folded.bytes(token.folded), ModelFileType.allCases.map {
                ($0.rawValue, nil, LibraryFilterBar.typeLabel($0, shopWords))
            })
        }
        return { [self] file in
            let f = foldedText(file)
            for word in words where !any(f.free, word) { return false }
            var printer = 0, colour = 0, type = 0
            for (field, v) in tokens {
                let ok: Bool
                switch field {
                case .tag: ok = any(f.tags, v)
                case .group: ok = any(f.group, v)
                case .category: ok = any(f.category, v)
                case .material: ok = any(f.materials, v)
                case .creator: ok = any(f.creators, v)
                case .printer:
                    ok = readyFor[printer][file.id] == true
                    printer += 1
                case .colour:
                    ok = libraryColourTokens(file).contains(where: colourRows[colour].contains)
                    colour += 1
                case .type:
                    ok = typeRows[type].contains(file.fileType.rawValue)
                    type += 1
                }
                if !ok { return false }
            }
            return true
        }
    }

    /// `shownEntries` and the model tiles in it, from the memo when nothing
    /// they depend on has moved.
    func memoEntries() -> (entries: [LibraryEntry], visible: [LibraryFile], position: [LibraryFile.ID: Int]) {
        let shown = memoShownFiles()
        let memo = libraryMemo
        guard let shownKey = memo.shownKey else { return ([], [], [:]) }
        let key = LibraryMemo.EntriesKey(shown: shownKey, flat: libraryFlat, showsFlat: libraryShowsFlat,
                                         openStacks: libraryOpenStacks)
        _ = libraryGroupKinds.count
        if memo.entriesKey == key { return (memo.entries, memo.visible, memo.visiblePosition) }
        memo.work.entryBuilds += 1
        var entries: [LibraryEntry]
        if key.showsFlat || !shownKey.library {
            entries = shown.map { LibraryEntry.file($0) }
        } else {
            entries = Self.libraryEntries(shown, under: shownKey.group, flat: libraryFlat,
                                          showingMatches: libraryShowsMatches, kinds: libraryGroupKinds,
                                          order: librarySort.ordering(libraryFacts))
        }
        // Variants of one model as one tile (`LibraryStacks`) — never under
        // a Library Health or Find Similar focus, which is a list of exactly
        // those models to look at side by side.
        if shownKey.library, shownKey.healthFocus == nil {
            entries = stacked(entries)
        } else {
            memo.stackTiles = [:]
        }
        let visible = Self.modelTiles(entries)
        var position: [LibraryFile.ID: Int] = [:]
        position.reserveCapacity(visible.count)
        for (i, f) in visible.enumerated() where position[f.id] == nil { position[f.id] = i }
        memo.entriesKey = key
        memo.entries = entries
        memo.visible = visible
        memo.visiblePosition = position
        return (entries, visible, position)
    }

    /// `files` by id.
    func libraryFile(id: LibraryFile.ID) -> LibraryFile? {
        let memo = libraryMemo
        if memo.byIdRevision != filesRevision {
            memo.byIdRevision = filesRevision
            memo.byId = Dictionary(files.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        }
        return memo.byId[id]
    }

    /// The model a job's or a product's part NAMES, also when it was deleted on this Mac only
    /// (`forgottenHere`): it is in no list here, but the part keeps its title, picture and file.
    func namedModel(id: LibraryFile.ID) -> LibraryFile? {
        libraryFile(id: id) ?? hiddenModels[id]
    }

    /// The models of the book this Mac doesn't show (`forgottenHere`), by id.
    var hiddenModels: [LibraryFile.ID: LibraryFile] {
        let memo = libraryMemo, list = printLibrarySettings["forgottenHere"]
        if memo.hiddenRevision != libraryRowsRevision || memo.hiddenList != list {
            memo.hiddenRevision = libraryRowsRevision
            memo.hiddenList = list
            let hidden = Self.forgottenHere(settingsDict)
            memo.hidden = hidden.isEmpty ? [:] : Self.decoded(hidden, in: libraryRows)
        }
        return memo.hidden
    }
    private var printLibrarySettings: [String: JSONValue] {
        if case .object(let library)? = settingsDict["printLibrary"] { return library }
        return [:]
    }

    // ── THUMBNAILS ON DISK ──────────────────────────────────────────────

    /// The disk is asked once per model per record, not once per tile per
    /// draw: a library kept on a network drive made each of those a round
    /// trip, on the main thread, for every visible tile on every redraw.
    func cachedThumbnail(for file: LibraryFile) -> ThumbnailSource? {
        _ = libraryDiskEpoch
        let roots = libraryRoots?.roots
        let memo = libraryMemo
        if memo.thumbRoots != roots {
            memo.thumbRoots = roots
            memo.thumbs = [:]
        }
        if let known = memo.thumbs[file.id], known.file == file { return known.source }
        memo.work.diskChecks += 1
        var found = Self.thumbnailOnDisk(file, roots: roots)
        // A picture drawn again this run is a new key for the picture cache.
        if case .file(let url)? = found { found = redrawnSource(url, id: file.id) }
        memo.thumbs[file.id] = (file, found)
        return found
    }

    nonisolated static func thumbnailOnDisk(_ file: LibraryFile, roots: [String]?) -> ThumbnailSource? {
        guard let roots, let dir = LibraryLocation.directory(for: file.id, roots: roots) else { return nil }
        // A name in the model's own folder, never a path: `thumbFile` arrives
        // by sync, and the phone's thumbnail route serves what this finds.
        let name = file.thumbFile ?? "thumb.jpg"
        guard !name.isEmpty, !name.contains("/"), name != "..", name != "." else { return nil }
        let url = dir.appending(path: name)
        return FileManager.default.fileExists(atPath: url.path) ? .file(url) : nil
    }

    /// Look at the disk again: the library was opened, or the app came back
    /// to the front, and a drive may have been mounted or a picture written.
    func forgetLibraryDisk() {
        libraryMemo.thumbs = [:]
        libraryDiskEpoch &+= 1
    }
}

/// The library's folding, on a queue of its own: never the main thread, never
/// `BookWork` (a reload's seconds-long read would hold it up), never the
/// cooperative pool (seconds of CPU there starve every other task).
enum LibraryFoldWork {
    static let queue = DispatchQueue(label: "khayt.library-fold", qos: .utility)

    static func run<T: Sendable>(_ work: @escaping @Sendable () -> T) async -> T {
        await withCheckedContinuation { done in queue.async { done.resume(returning: work()) } }
    }
}
