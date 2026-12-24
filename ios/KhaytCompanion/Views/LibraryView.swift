import SwiftUI

/// The shop's library, from the phone: find a model a customer is asking
/// about and price it. The library stays on the Mac — ten thousand models in
/// a real shop — so every search and every folder is a question to it
/// (`GET /api/library`), and the price is measured there too.
struct LibraryView: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss
    @State private var showVault = false
    @State private var showMakerRun = false

    var body: some View {
        NavigationStack {
            LibraryFolderPage(folder: "", filter: $filter, openMenu: $openMenu)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } }
                    // Khayt Vault (signed frame 290:117 · A): the shop's sealed files on Khayt Cloud.
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { showVault = true } label: { Image(systemName: "lock.shield") }
                            .accessibilityLabel(L10n.tr("vault.title"))
                    }
                    // MakerRun (signed frame 294:3 · A): the public catalogue.
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { showMakerRun = true } label: { Image(systemName: "globe") }
                            .accessibilityLabel(L10n.tr("makerrun.title"))
                    }
                }
                .navigationDestination(item: $opened) { LibraryItemPage(item: $0) }
                .navigationDestination(isPresented: $showVault) { VaultView() }
                .navigationDestination(isPresented: $showMakerRun) { MakerRunView() }
        }
        #if DEBUG
        .onAppear {
            // `-KhaytOpen library:<id>`: straight to a sample model, for screenshots.
            if let v = UserDefaults.standard.string(forKey: "KhaytOpen"), v.hasPrefix("library:") {
                opened = SampleLibrary.items.first { $0.id == v.dropFirst("library:".count) }
            }
            // `-KhaytLibraryFilter "colour=blue,black;type=3mf"` picks rows, and
            // `-KhaytLibraryMenu colour|type` opens a menu — for screenshots.
            if let v = UserDefaults.standard.string(forKey: "KhaytLibraryFilter") { filter = LibraryFilter(launchFlag: v) }
            // `-KhaytVault YES`: the vault, for screenshots.
            if UserDefaults.standard.bool(forKey: "KhaytVault") { showVault = true }
            // `-KhaytMakerRun YES`: the catalogue, for screenshots.
            if UserDefaults.standard.bool(forKey: "KhaytMakerRun") { showMakerRun = true }
            if let v = UserDefaults.standard.string(forKey: "KhaytLibraryMenu"), let m = LibraryFilterMenu(rawValue: v) {
                Task { try? await Task.sleep(for: .seconds(1.5)); openMenu = m }
            }
        }
        #endif
    }

    @State private var opened: LibraryItem?
    /// The Colour and File type picks, held here so they stay while the
    /// owner moves between folders and searches.
    @State private var filter = LibraryFilter()
    @State private var openMenu: LibraryFilterMenu?
}

/// One folder of the library, or — while something is typed — a search of
/// all of it.
struct LibraryFolderPage: View {
    let folder: String
    @Binding var filter: LibraryFilter
    /// The root page's menu, opened from a launch flag; a sub-folder keeps its own.
    @Binding var openMenu: LibraryFilterMenu?
    @EnvironmentObject private var api: KhaytAPIClient

    /// Set where a model is being chosen for something else: a tap picks it.
    @Environment(\.pickLibraryItem) private var pick
    @State private var query = ""
    @State private var page: LibraryPage?
    @State private var more: [LibraryItem] = []
    @State private var problem: String?
    @State private var loading = false
    @State private var ownMenu: LibraryFilterMenu?

    private var title: String {
        folder.isEmpty ? L10n.tr("library.title") : (folder.split(separator: "/").last.map(String.init) ?? folder)
    }
    private var items: [LibraryItem] { (page?.items ?? []) + more }

    var body: some View {
        List {
            Section {
                KhaytSearchField(text: $query, prompt: L10n.tr("library.search"))
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
                    .listRowSeparator(.hidden)
                // A Mac that cannot filter sends no counts: no menus then.
                if let page, let facets = page.facets {
                    LibraryFilterBar(filter: $filter, facets: facets, shown: page.shownTotal,
                                     of: page.unfilteredTotal,
                                     open: folder.isEmpty ? $openMenu : $ownMenu)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 4, trailing: 16))
                        .listRowSeparator(.hidden)
                }
            }
            if let problem {
                Section { V2Note(text: problem, tone: KhaytDesign.late).listRowBackground(Color.clear) }
            }
            if page?.fromCopy == true {
                Section { V2Note(text: L10n.tr("library.from_copy")).listRowBackground(Color.clear) }
            }
            if let page, !page.folders.isEmpty {
                Section(L10n.tr("library.folders")) {
                    ForEach(page.folders) { f in
                        NavigationLink { LibraryFolderPage(folder: f.path, filter: $filter, openMenu: $ownMenu) } label: { folderRow(f) }
                            .listRowBackground(KhaytDesign.surface)
                    }
                }
            }
            if !items.isEmpty {
                Section(query.isEmpty && !filtering ? L10n.tr("library.models") : L10n.format("library.found", page?.total ?? items.count)) {
                    ForEach(items) { item in
                        Group {
                            if let pick {
                                Button { pick(item) } label: { LibraryRow(item: item).contentShape(Rectangle()) }.buttonStyle(.plain)
                            } else {
                                NavigationLink { LibraryItemPage(item: item) } label: { LibraryRow(item: item) }
                            }
                        }
                        .listRowBackground(KhaytDesign.surface)
                    }
                    if let page, items.count < page.total {
                        Button(L10n.tr("library.more")) { Task { await loadMore() } }
                            .disabled(loading)
                            .listRowBackground(KhaytDesign.surface)
                    }
                }
            } else if let page, page.folders.isEmpty, !loading, problem == nil {
                Section {
                    Text(L10n.tr(query.isEmpty && !filtering ? "library.empty" : "library.no_match"))
                        .font(.khayt(14, relativeTo: .body)).foregroundStyle(KhaytDesign.note)
                        .listRowBackground(Color.clear)
                }
            }
            if loading && page == nil {
                ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
            }
        }
        .listStyle(.insetGrouped)
        // Inline, as every sheet (review W5); not `khaytScreen`, whose large
        // title wins over a mode set after it.
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .scrollContentBackground(.hidden)
        .background(KhaytDesign.bg.ignoresSafeArea())
        // A short pause while typing, so each letter is not its own question.
        .task(id: loadKey) {
            if !query.isEmpty { try? await Task.sleep(for: .milliseconds(300)) }
            guard !Task.isCancelled else { return }
            await load()
        }
        .refreshable { await load() }
    }

    private func folderRow(_ f: LibraryFolder) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "folder")
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(KhaytDesign.brand)
                .frame(width: 36, height: 36)
                .background(KhaytDesign.brand.opacity(0.12), in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
            Text(f.name).font(.khayt(15, .medium, relativeTo: .body)).foregroundStyle(KhaytDesign.ink).lineLimit(2)
            Spacer(minLength: 4)
            Text(f.count.formatted(.number.locale(L10n.locale)))
                .font(.khayt(13, relativeTo: .footnote).monospacedDigit()).foregroundStyle(KhaytDesign.note)
        }
    }

    /// The picks count only where the Mac answered them (it sent `facets`).
    private var filtering: Bool { !filter.isEmpty && page?.facets != nil }
    private var baseKey: String { query + "\u{1F}" + folder }
    private var loadKey: String { baseKey + "\u{1F}" + (filter.colourParam ?? "") + "\u{1F}" + (filter.typeParam ?? "") }

    private func load() async {
        loading = true
        defer { loading = false }
        do {
            page = try await api.fetchLibrary(query: query, folder: query.isEmpty ? folder : "", filter: filter)
            more = []
            problem = nil
        } catch is CancellationError {
        } catch let error as URLError where error.code == .cancelled {
        } catch {
            page = nil
            more = []
            problem = KhaytAPIClient.say(error)
        }
    }

    private func loadMore() async {
        loading = true
        defer { loading = false }
        let asked = loadKey
        guard let next = try? await api.fetchLibrary(query: query, folder: query.isEmpty ? folder : "",
                                                    offset: items.count, filter: filter),
              // The search changed while it was asked: these rows are the old one's.
              asked == loadKey else { return }
        let seen = Set(items.map(\.id))
        more += next.items.filter { !seen.contains($0.id) }
    }
}

extension EnvironmentValues {
    @Entry var pickLibraryItem: ((LibraryItem) -> Void)?
}

extension NewOrderDraft.Part {
    init(library item: LibraryItem, qty: Int = 1) {
        self.init(name: item.name, qty: qty, material: item.material ?? "", source: .library(item.id))
    }
}

/// The library, to choose one model from (New job's part).
struct LibraryPicker: View {
    let choose: (LibraryItem) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var filter = LibraryFilter()
    @State private var openMenu: LibraryFilterMenu?

    var body: some View {
        NavigationStack {
            LibraryFolderPage(folder: "", filter: $filter, openMenu: $openMenu)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } } }
        }
        .environment(\.pickLibraryItem) { item in choose(item); dismiss() }
    }
}

struct LibraryRow: View {
    let item: LibraryItem

    var body: some View {
        HStack(spacing: 12) {
            LibraryThumb(item: item, side: 52)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 5) {
                    if item.favorite {
                        Image(systemName: "star.fill").font(.system(size: 11)).foregroundStyle(KhaytDesign.attention)
                            .accessibilityLabel(L10n.tr("library.favorite"))
                    }
                    Text(item.name).font(.khayt(15, .medium, relativeTo: .body)).foregroundStyle(KhaytDesign.ink).lineLimit(2)
                }
                if let line = LibraryItemPage.figures(item) {
                    Text(line).font(.khayt(12.5, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note).lineLimit(1)
                } else if let folder = item.folder {
                    Text(folder).font(.khayt(12.5, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note).lineLimit(1)
                }
            }
            if !item.colors.isEmpty {
                Spacer(minLength: 4)
                // The colours the print uses: three dots, then "+N" for the
                // rest (iPhone Figma 235:49). VoiceOver hears the Mac card's
                // words, not a row of dots.
                HStack(spacing: 5) {
                    HStack(spacing: -4) {
                        ForEach(Array(LibraryColours.dots(item).enumerated()), id: \.offset) { _, hex in
                            Circle().fill(Color(modelHex: hex) ?? .gray)
                                .overlay(Circle().strokeBorder(KhaytDesign.note.opacity(0.45), lineWidth: 1))
                                .frame(width: 12, height: 12)
                        }
                    }
                    if let more = LibraryColours.more(item) {
                        Text(more).font(.khayt(11, .semibold, relativeTo: .caption2)).foregroundStyle(KhaytDesign.note)
                            .monospacedDigit()
                    }
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(LibraryColours.spoken(item))
            }
        }
    }
}

/// The model's picture from the Mac, or a cube where it has none.
struct LibraryThumb: View {
    let item: LibraryItem
    let side: CGFloat
    @EnvironmentObject private var api: KhaytAPIClient
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: side > 100 ? 14 : 9).fill(KhaytDesign.sunk)
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Image(systemName: "cube").font(.system(size: side * 0.36, weight: .light)).foregroundStyle(KhaytDesign.note)
            }
        }
        .frame(width: side, height: side)
        .clipShape(RoundedRectangle(cornerRadius: side > 100 ? 14 : 9))
        .accessibilityHidden(true)
        .task(id: item.id) {
            guard item.thumb, image == nil, let data = await api.libraryThumb(id: item.id) else { return }
            image = UIImage(data: data)
        }
    }
}

/// One model: what the library knows about it, and its price.
struct LibraryItemPage: View {
    let item: LibraryItem
    @EnvironmentObject private var api: KhaytAPIClient

    @State private var qty = 1
    @State private var plate: Int?
    @State private var answer: KhaytAPIClient.ModelEstimate?
    @State private var problem: String?
    /// A refusal that is not a fault — no Mac to ask — reads calmly.
    @State private var problemIsQuiet = false
    @State private var asking = false
    @State private var makingQuote = false
    @State private var calculating = false
    @State private var machines: [MachineInfo] = []

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .top, spacing: 14) {
                    LibraryThumb(item: item, side: 112)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(item.name).font(.khayt(19, .semibold, relativeTo: .title3)).foregroundStyle(KhaytDesign.ink)
                        if let folder = item.folder {
                            Text(folder).font(.khayt(13, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
                        }
                        if let material = item.material {
                            Text(material).font(.khayt(13, .medium, relativeTo: .footnote)).foregroundStyle(KhaytDesign.ink)
                        }
                        if let n = item.timesPrinted, n > 0 {
                            Text(L10n.format("library.printed", n)).font(.khayt(12.5, relativeTo: .footnote))
                                .foregroundStyle(KhaytDesign.note)
                        }
                    }
                }
                .padding(.bottom, 4)

                if !item.colors.isEmpty { LibraryColoursCard(item: item) }

                V2FieldCard {
                    if item.plates.count > 1 {
                        V2Field(label: L10n.tr("library.plate")) {
                            Picker(L10n.tr("library.plate"), selection: $plate) {
                                Text(L10n.tr("library.plate.all")).tag(Int?.none)
                                ForEach(item.plates) { p in
                                    Text(p.name ?? L10n.format("library.plate.n", p.index)).tag(Optional(p.index))
                                }
                            }
                            .pickerStyle(.menu)
                        }
                    }
                    V2Field(label: L10n.tr("order.field.quantity"), last: true) {
                        Stepper(value: $qty, in: 1...1000) {
                            Text(qty.formatted(.number.locale(L10n.locale))).monospacedDigit()
                        }
                    }
                }

                if asking {
                    ProgressView().frame(maxWidth: .infinity).padding(.vertical, 20)
                } else if let answer, answer.ok, answer.price != nil {
                    EstimateCard(answer: answer)
                    if let text = Self.shareText(item, plate: plate, qty: qty, answer: answer) {
                        ShareLink(item: text) {
                            Label(L10n.tr("calc.share"), systemImage: "square.and.arrow.up")
                                .font(.khayt(15.5, .semibold, relativeTo: .body))
                                .foregroundStyle(KhaytDesign.brand)
                                .frame(maxWidth: .infinity, minHeight: 52)
                                .background(KhaytDesign.brand.opacity(0.12), in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                                .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl).strokeBorder(KhaytDesign.brand, lineWidth: 1))
                        }
                    }
                    V2PrimaryButton(title: L10n.tr("quote.file.make_quote")) { makingQuote = true }
                }
                if let problem { V2Note(text: problem, tone: problemIsQuiet ? KhaytDesign.note : KhaytDesign.late) }
                if api.holdsBook {
                    Button { calculating = true } label: {
                        Label(L10n.tr("library.calculator"), systemImage: "function")
                            .font(.khayt(15, .semibold, relativeTo: .body))
                            .frame(maxWidth: .infinity, minHeight: 48)
                    }
                    .buttonStyle(.bordered)
                    .tint(KhaytDesign.brand)
                }
                if let notes = item.testedNotes {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(L10n.tr("library.notes")).font(.khayt(12, .semibold, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
                        Text(notes).font(.khayt(14, relativeTo: .body)).foregroundStyle(KhaytDesign.ink)
                    }
                    .padding(14).frame(maxWidth: .infinity, alignment: .leading).card()
                }
            }
            .padding(16)
        }
        .background(KhaytDesign.ground.ignoresSafeArea())
        .navigationTitle(item.name)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: "\(qty)|\(plate ?? 0)") { await ask() }
        .task { machines = (try? await api.fetchMachines()) ?? [] }
        .sheet(isPresented: $makingQuote) { NewOrderSheet(machines: machines, onCreated: {}, initial: draft) }
        .sheet(isPresented: $calculating) { CalculatorScreen(asSheet: true, seed: seed) }
    }

    /// The figures on one line: time and weight, when a slicer recorded them.
    static func figures(_ item: LibraryItem) -> String? {
        var bits: [String] = []
        if let m = item.printTimeMins {
            bits.append(L10n.format("quote.file.hours", (m / 60).formatted(.number.precision(.fractionLength(0...1)).locale(L10n.locale))))
        }
        if let g = item.grams { bits.append(L10n.grams(Int(g.rounded()))) }
        if let material = item.material { bits.append(material) }
        return bits.count > (item.material == nil ? 0 : 1) ? bits.joined(separator: " · ") : nil
    }

    /// What goes to the customer: the model (and plate), and the price in
    /// the calculator's own words. The figures behind it stay with the shop.
    static func shareText(_ item: LibraryItem, plate: Int?, qty: Int,
                          answer: KhaytAPIClient.ModelEstimate) -> String? {
        guard answer.ok, let total = answer.price, total > 0 else { return nil }
        var title = item.name
        if let p = plate.flatMap({ p in item.plates.first { $0.index == p } }) {
            title += " — " + (p.name ?? L10n.format("library.plate.n", p.index))
        }
        var lines = [title, L10n.format("calc.share.price", Money.text(total, answer.currency))]
        let pieces = answer.qty ?? qty
        if pieces > 1 {
            lines.append(L10n.format("calc.share.each", pieces, Money.text(total / Double(pieces), answer.currency)))
        }
        return lines.joined(separator: "\n")
    }

    /// The calculator's start: the Mac's figures when it gave some, else what
    /// the slicer recorded on the model (or the chosen plate).
    private var seed: CalculatorSeed {
        let chosen = plate.flatMap { p in item.plates.first { $0.index == p } }
        let recordedGrams = chosen?.grams ?? item.grams
        let recordedHours = (chosen?.printTimeMins ?? item.printTimeMins).map { $0 / 60 }
        // Both computers answer grams and hours for one piece; the price is
        // for the quantity.
        return CalculatorSeed(grams: answer?.grams ?? recordedGrams, hours: answer?.hours ?? recordedHours,
                              qty: qty, material: item.material)
    }

    private var draft: NewOrderDraft { Self.draft(item, qty: qty, answer: answer) }

    /// The quote, named with how many pieces its price is for.
    static func draft(_ item: LibraryItem, qty: Int, answer: KhaytAPIClient.ModelEstimate?) -> NewOrderDraft {
        var d = NewOrderDraft()
        d.project = NewOrderDraft.project(item.name, pieces: answer?.qty ?? qty)
        d.part = .init(library: item, qty: answer?.qty ?? qty)
        d.isQuote = true
        if let p = answer?.price { d.price = String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"), p) }
        return d
    }

    private func ask() async {
        problemIsQuiet = true
        guard item.estimable || item.grams != nil else {
            answer = nil
            problem = item.files.map(Self.severalFiles) ?? L10n.tr(item.figuresStale ? "library.stale" : "library.not_estimable")
            return
        }
        guard !api.isSampleShop else {
            answer = nil
            problem = L10n.tr("library.sample")
            return
        }
        asking = true
        problem = nil
        problemIsQuiet = false
        defer { asking = false }
        do {
            let a = try await api.estimate(libraryId: item.id, qty: qty, plate: plate)
            answer = a
            if !a.ok { problem = Self.reason(a.reason, files: a.files) }
        } catch is CancellationError {
        } catch {
            answer = nil
            problem = KhaytAPIClient.say(error)
        }
    }

    static func severalFiles(_ n: Int) -> String { L10n.format("library.reason.several-files", n) }

    static func reason(_ r: String?, files: Int? = nil) -> String {
        switch r {
        case "several-files" where (files ?? 0) > 1: return severalFiles(files ?? 0)
        case "no-file": return L10n.tr("library.reason.no-file")
        case "not-found": return L10n.tr("library.reason.not-found")
        case "not-configured": return L10n.tr("library.reason.not-configured")
        default: return QuoteFileSheet.reason(r)
        }
    }
}

/// The Mac's price for a model, with the weight and time it came from.
struct EstimateCard: View {
    let answer: KhaytAPIClient.ModelEstimate

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let price = answer.price {
                Text(Money.text(price, answer.currency))
                    .font(.khayt(30, .semibold, relativeTo: .largeTitle).monospacedDigit())
                    .foregroundStyle(KhaytDesign.ink)
            }
            HStack(spacing: 14) {
                if let g = answer.grams { Text(L10n.grams(Int(g.rounded()))) }
                if let h = answer.hours {
                    Text(L10n.format("quote.file.hours", h.formatted(.number.precision(.fractionLength(0...1)).locale(L10n.locale))))
                }
            }
            .font(.khayt(14, relativeTo: .subheadline)).foregroundStyle(KhaytDesign.note)
            Text(L10n.tr(answer.exact == true ? "quote.file.exact" : "quote.file.estimated"))
                .font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
            if answer.onPhone == true {
                Text(L10n.tr("library.priced_here"))
                    .font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
            }
            if answer.reliable == false {
                Label(L10n.tr("quote.file.unreliable"), systemImage: "exclamationmark.triangle")
                    .font(.khayt(12.5, .medium, relativeTo: .footnote)).foregroundStyle(KhaytDesign.attention)
            }
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .leading).card()
    }
}

/// What a model's colour dots and swap number say, in the Mac and desktop
/// cards' words (`PaletteTips`, `renderer/printfiles.js` colorDotsHtml). The
/// phone has no hover, so the model's page writes them out (iPhone Figma
/// 235:109 / 235:134) and a row says them to VoiceOver.
enum LibraryColours {
    /// The dots a row shows.
    static let rowDots = 3

    static func dots(_ item: LibraryItem) -> [String] { Array(item.colors.prefix(rowDots)) }

    /// "+2" for the colours past the row's three, or nil.
    static func more(_ item: LibraryItem) -> String? {
        let extra = item.colors.count - rowDots
        return extra > 0 ? L10n.format("library.colours_more", extra) : nil
    }

    /// "Colours: 5. The filaments this print uses."
    static func colours(_ item: LibraryItem) -> String { L10n.format("library.colours_tip", item.colors.count) }

    /// The swap number, only when a slicer counted it and it is above 0.
    static func swapCount(_ item: LibraryItem) -> Int? {
        guard item.swapsKnown, let n = item.swapCount, n > 0 else { return nil }
        return n
    }

    /// "4 swaps", or nil.
    static func swaps(_ item: LibraryItem) -> String? { swapCount(item).map { L10n.format("library.swaps", $0) } }

    /// "Filament swaps: about 4. …", or nil.
    static func swapsMeaning(_ item: LibraryItem) -> String? { swapCount(item).map { L10n.format("library.swaps_tip", $0) } }

    /// "Filament swaps are known once the file is sliced.", for a file no
    /// slicer has counted; nil otherwise.
    static func swapsUnknown(_ item: LibraryItem) -> String? { item.swapsKnown ? nil : L10n.tr("library.swaps_unknown") }

    /// All of it, as VoiceOver reads a row.
    static func spoken(_ item: LibraryItem) -> String {
        [colours(item), swapsUnknown(item), swapsMeaning(item)].compactMap { $0 }.joined(separator: " ")
    }
}

/// The model page's Colours card (iPhone Figma 235:109 / 235:134).
struct LibraryColoursCard: View {
    let item: LibraryItem

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L10n.tr("library.colours")).font(.khayt(12, .semibold, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
            // Every colour, wrapping onto a second line when there are many.
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 18, maximum: 18), spacing: 6, alignment: .leading)],
                      alignment: .leading, spacing: 6) {
                ForEach(Array(item.colors.enumerated()), id: \.offset) { _, hex in
                    Circle().fill(Color(modelHex: hex) ?? .gray)
                        .overlay(Circle().strokeBorder(KhaytDesign.note.opacity(0.45), lineWidth: 1))
                        .frame(width: 18, height: 18)
                }
            }
            .accessibilityHidden(true)
            Text(LibraryColours.colours(item)).font(.khayt(14, relativeTo: .body)).foregroundStyle(KhaytDesign.ink)
                .fixedSize(horizontal: false, vertical: true)
            if LibraryColours.swaps(item) != nil || LibraryColours.swapsUnknown(item) != nil { Divider() }
            if let swaps = LibraryColours.swaps(item), let meaning = LibraryColours.swapsMeaning(item) {
                Label(swaps, systemImage: "arrow.left.arrow.right")
                    .font(.khayt(14, .semibold, relativeTo: .body)).foregroundStyle(KhaytDesign.ink)
                    .accessibilityHidden(true)
                Text(meaning).font(.khayt(13, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
            } else if let unknown = LibraryColours.swapsUnknown(item) {
                Text(unknown).font(.khayt(13, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }
}
