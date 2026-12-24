import SwiftUI

/// The shop's library, from the phone: find a model a customer is asking
/// about and price it. The library stays on the Mac — ten thousand models in
/// a real shop — so every search and every folder is a question to it
/// (`GET /api/library`), and the price is measured there too.
struct LibraryView: View {
    /// The iPhone's own tab (frames 611:2, A), or a sheet from Home's New.
    var asTab = false
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss
    @State private var showVault = false
    @State private var showMakerRun = false

    var body: some View {
        NavigationStack {
            LibraryFolderPage(folder: "", heads: asTab, filter: $filter, openMenu: $openMenu)
                .toolbar {
                    if !asTab {
                        ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } }
                    }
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

/// One group of the library, or — while something is typed — a search of all
/// of it: pictures first, newest first (frames 611:2).
struct LibraryFolderPage: View {
    let folder: String
    /// Draws its own large title (the tab's first page).
    var heads = false
    @Binding var filter: LibraryFilter
    /// The root page's menu, opened from a launch flag; a sub-folder keeps its own.
    @Binding var openMenu: LibraryFilterMenu?
    @EnvironmentObject private var api: KhaytAPIClient

    @State private var query = ""
    @State private var pages = LibraryPages()
    @State private var problem: String?
    @State private var loading = false
    @State private var ownMenu: LibraryFilterMenu?
    /// How many models stand here before a search or a filter.
    @State private var standing: Int?
    /// Remembered on this phone: the pictures or the list, and the order.
    @AppStorage("khayt.library.asList") private var asList = false
    @AppStorage("khayt.library.sort") private var sortWord = LibrarySort.newest.rawValue

    private var sort: LibrarySort { LibrarySort(rawValue: sortWord) ?? .newest }
    private var title: String {
        folder.isEmpty ? L10n.tr("library.title") : (folder.split(separator: "/").last.map(String.init) ?? folder)
    }
    private var page: LibraryPage? { pages.first }
    private var items: [LibraryItem] { pages.items }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                head
                KhaytSearchField(text: $query, prompt: L10n.tr("library.search"))
                // A Mac that cannot filter sends no counts: no menus then. One
                // that cannot sort says so by sending no order: none is offered.
                if let page, let facets = page.facets {
                    LibraryFilterBar(filter: $filter, facets: facets, shown: page.shownTotal,
                                     of: page.unfilteredTotal,
                                     open: folder.isEmpty ? $openMenu : $ownMenu,
                                     sort: page.sort == nil ? nil : Binding(get: { sort }, set: { sortWord = $0.rawValue }))
                }
                if let problem { V2Note(text: problem, tone: KhaytDesign.late) }
                if page?.fromCopy == true { V2Note(text: L10n.tr("library.from_copy")) }
                if let page, !page.folders.isEmpty { groups(page) }
                models
            }
            .padding(.horizontal, 16).padding(.top, 4).padding(.bottom, 24)
        }
        .navigationTitle(heads ? "" : title)
        .navigationBarTitleDisplayMode(.inline)
        .background(KhaytDesign.bg.ignoresSafeArea())
        // A short pause while typing, so each letter is not its own question.
        // Not when the page only came back, from a model or another tab.
        .task(id: loadKey) {
            guard !pages.keeps(loadKey) else { return }
            if !query.isEmpty { try? await Task.sleep(for: .milliseconds(300)) }
            guard !Task.isCancelled else { return }
            await load()
        }
        .refreshable { await load() }
    }

    private var head: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                if heads {
                    Text(title).font(.khayt(30, .bold, relativeTo: .largeTitle)).foregroundStyle(KhaytDesign.ink)
                        .accessibilityAddTraits(.isHeader)
                }
                if let standing {
                    Text(L10n.count("library.count", standing))
                        .font(.khayt(13, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
                }
            }
            Spacer(minLength: 8)
            HStack(spacing: 2) {
                shape(list: false, icon: "square.grid.2x2", key: "library.view.grid")
                shape(list: true, icon: "list.bullet", key: "library.view.list")
            }
            .background(KhaytDesign.sunk, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
        }
    }

    private func shape(list: Bool, icon: String, key: String) -> some View {
        Button { asList = list } label: {
            Image(systemName: icon).font(.system(size: 15, weight: .medium))
                .foregroundStyle(asList == list ? KhaytDesign.brand : KhaytDesign.note)
                .frame(width: 44, height: 44)
                .background(asList == list ? KhaytDesign.surface : .clear,
                            in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.tr(key))
        .accessibilityAddTraits(asList == list ? .isSelected : [])
    }

    // MARK: Groups

    /// Chips over the models of all of them. A computer that lists only what
    /// is filed right here gets the groups as rows, as before: they are the way.
    @ViewBuilder private func groups(_ page: LibraryPage) -> some View {
        if page.deep, query.isEmpty {
            HStack {
                Text(L10n.tr("library.folders")).font(.khayt(13, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                NavigationLink {
                    LibraryGroupsPage(title: title, groups: page.folders, filter: $filter)
                } label: {
                    Text(L10n.format("library.groups.all", page.folders.count))
                        .font(.khayt(13, .semibold, relativeTo: .footnote)).foregroundStyle(KhaytDesign.brand)
                }
                .tapTarget()
            }
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 8) {
                    ForEach(page.folders) { f in
                        NavigationLink { LibraryFolderPage(folder: f.path, filter: $filter, openMenu: .constant(nil)) } label: {
                            Label { Text(f.name).foregroundStyle(KhaytDesign.ink).lineLimit(1) } icon: {
                                Image(systemName: "folder").foregroundStyle(KhaytDesign.brand)
                            }
                            .font(.khayt(13.5, .medium, relativeTo: .footnote))
                            .padding(.horizontal, 12).frame(minHeight: 44)
                            .background(KhaytDesign.surface, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                            .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl).strokeBorder(KhaytDesign.hairline, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .scrollClipDisabled()
        } else {
            Text(L10n.tr("library.folders")).font(.khayt(13, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
                .accessibilityAddTraits(.isHeader)
            LibraryGroupRows(groups: page.folders, filter: $filter)
        }
    }

    // MARK: Models

    @ViewBuilder private var models: some View {
        if !items.isEmpty {
            if !query.isEmpty || filtering {
                Text(L10n.format("library.found", page?.total ?? items.count))
                    .font(.khayt(13, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
            }
            if asList {
                LazyVStack(spacing: 0) {
                    ForEach(items) { item in
                        NavigationLink { LibraryItemPage(item: item) } label: {
                            LibraryRow(item: item).padding(.horizontal, 12).padding(.vertical, 8)
                                .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        if item.id != items.last?.id { Divider().padding(.leading, 76) }
                    }
                }
                .background(KhaytDesign.surface, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl).strokeBorder(KhaytDesign.hairline, lineWidth: 1))
            } else {
                LibraryGrid(items: items)
            }
            if let page, items.count < page.total {
                // The next page comes as the thumb reaches the end; the button
                // stays for when it did not.
                Button(L10n.tr("library.more")) { Task { await loadMore() } }
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .disabled(loading)
                    .onAppear { Task { await loadMore() } }
                    .id(items.count)
            }
        } else if let page, page.folders.isEmpty || page.deep, !loading, problem == nil {
            Text(L10n.tr(query.isEmpty && !filtering ? "library.empty" : "library.no_match"))
                .font(.khayt(14, relativeTo: .body)).foregroundStyle(KhaytDesign.note)
        }
        if loading, page == nil { ProgressView().frame(maxWidth: .infinity) }
    }

    /// The picks count only where the Mac answered them (it sent `facets`).
    private var filtering: Bool { !filter.isEmpty && page?.facets != nil }
    private var loadKey: String {
        [query, folder, filter.colourParam ?? "", filter.typeParam ?? "", sort.rawValue].joined(separator: "\u{1F}")
    }

    private func ask(offset: Int = 0) async throws -> LibraryPage {
        try await api.fetchLibrary(query: query, folder: query.isEmpty ? folder : "", offset: offset,
                                   filter: filter, sort: sort, deep: true)
    }

    private func load() async {
        let key = loadKey, round = pages.begin()
        loading = true
        defer { loading = false }
        do {
            let fresh = try await ask()
            guard pages.take(fresh, key: key, shown: loadKey, round: round) else { return }
            problem = nil
            if query.isEmpty, filter.isEmpty {
                standing = fresh.deep ? fresh.total : fresh.unfilteredTotal
            }
        } catch is CancellationError {
        } catch let error as URLError where error.code == .cancelled {
        } catch {
            guard key == loadKey, pages.fail(round: round) else { return }
            problem = KhaytAPIClient.say(error)
        }
    }

    private func loadMore() async {
        guard !loading else { return }
        let round = pages.asking
        loading = true
        let next = try? await ask(offset: items.count)
        loading = false
        // The key as it is now: the search may have changed while it was asked.
        if let next, pages.join(next, key: loadKey, round: round) == .startAgain { await load() }
    }
}

/// Every group, from "All".
struct LibraryGroupsPage: View {
    let title: String
    let groups: [LibraryFolder]
    @Binding var filter: LibraryFilter

    var body: some View {
        ScrollView { LibraryGroupRows(groups: groups, filter: $filter).padding(16) }
            .navigationTitle(L10n.tr("library.folders"))
            .navigationBarTitleDisplayMode(.inline)
            .background(KhaytDesign.bg.ignoresSafeArea())
    }
}

struct LibraryGroupRows: View {
    let groups: [LibraryFolder]
    @Binding var filter: LibraryFilter

    var body: some View {
        LazyVStack(spacing: 0) {
            ForEach(groups) { f in
                NavigationLink { LibraryFolderPage(folder: f.path, filter: $filter, openMenu: .constant(nil)) } label: { row(f) }
                    .buttonStyle(.plain)
                if f.id != groups.last?.id { Divider().padding(.leading, 60) }
            }
        }
        .background(KhaytDesign.surface, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
        .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl).strokeBorder(KhaytDesign.hairline, lineWidth: 1))
    }

    private func row(_ f: LibraryFolder) -> some View {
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
            Image(systemName: "chevron.forward").font(.system(size: 11, weight: .semibold)).foregroundStyle(KhaytDesign.note)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .contentShape(Rectangle())
    }
}

/// Three pictures a row on an iPhone, more where there is room; one at the
/// accessibility text sizes' widths.
struct LibraryGrid: View {
    let items: [LibraryItem]
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: typeSize.isAccessibilitySize ? 150 : 100), spacing: 10, alignment: .top)],
                  spacing: 14) {
            ForEach(items) { item in
                NavigationLink { LibraryItemPage(item: item) } label: { LibraryTile(item: item) }
                    .buttonStyle(.plain)
            }
        }
    }
}

struct LibraryTile: View {
    let item: LibraryItem

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            LibraryThumb(item: item, side: nil)
                .overlay(alignment: .topTrailing) {
                    if item.favorite {
                        Image(systemName: "star.fill").font(.system(size: 12)).foregroundStyle(KhaytDesign.attention)
                            .padding(7)
                    }
                }
            Text(item.name).font(.khayt(13, .semibold, relativeTo: .footnote)).foregroundStyle(KhaytDesign.ink)
                .lineLimit(2).multilineTextAlignment(.leading)
            HStack(spacing: 5) {
                if !item.colors.isEmpty { LibraryDots(item: item) }
                if let material = item.material {
                    Text(material).font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.note).lineLimit(1)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([item.name, item.favorite ? L10n.tr("library.favorite") : nil, item.material,
                             item.colors.isEmpty ? nil : LibraryColours.spoken(item)].compactMap { $0 }.joined(separator: ", "))
        .accessibilityAddTraits(.isButton)
    }
}

/// The colours a print uses: three dots, then "+N" for the rest (iPhone
/// Figma 235:49). VoiceOver hears the Mac card's words, not a row of dots.
struct LibraryDots: View {
    let item: LibraryItem

    var body: some View {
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
                LibraryDots(item: item)
            }
        }
    }
}

/// The model's picture from the Mac, or a cube where it has none.
struct LibraryThumb: View {
    let item: LibraryItem
    /// Nil: a square as wide as there is room.
    let side: CGFloat?
    /// A shape of its own instead of a square: the model page's picture.
    var ratio: CGFloat = 1
    @EnvironmentObject private var api: KhaytAPIClient
    @State private var image: UIImage?

    var body: some View {
        // The picture lies over a shape of the right size, so a wide one is
        // cropped and never makes its tile wider.
        Color.clear
            .aspectRatio(ratio, contentMode: .fit)
            .frame(width: side)
            .overlay {
                if let image {
                    Image(uiImage: image).resizable().aspectRatio(contentMode: ratio == 1 ? .fill : .fit)
                } else {
                    Image(systemName: "cube").font(.system(size: (side ?? 100) * 0.36, weight: .light)).foregroundStyle(KhaytDesign.note)
                }
            }
            .background(KhaytDesign.sunk)
            .clipShape(RoundedRectangle(cornerRadius: (side ?? 200) > 100 ? 14 : 9))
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
                LibraryThumb(item: item, side: nil, ratio: 1.5)
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.name).font(.khayt(22, .bold, relativeTo: .title2)).foregroundStyle(KhaytDesign.ink)
                        .accessibilityAddTraits(.isHeader)
                    if let folder = item.folder {
                        Text(Self.path(folder)).font(.khayt(13, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
                    }
                    HStack(spacing: 6) {
                        if !item.colors.isEmpty { LibraryDots(item: item) }
                        if let line = Self.madeOf(item) {
                            Text(line).font(.khayt(13, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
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
                    V2PrimaryButton(title: L10n.tr("quote.file.make_quote")) { makingQuote = true }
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
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: "\(qty)|\(plate ?? 0)") { await ask() }
        .task { machines = (try? await api.fetchMachines()) ?? [] }
        .sheet(isPresented: $makingQuote) { NewOrderSheet(machines: machines, onCreated: {}, initial: draft) }
        .sheet(isPresented: $calculating) { CalculatorScreen(asSheet: true, seed: seed) }
    }

    /// "Home › Lighting": each group's name in its own direction.
    static func path(_ folder: String) -> String {
        folder.split(separator: "/").map { "\u{2068}\($0)\u{2069}" }.joined(separator: " › ")
    }

    /// "PLA Silk · Printed 6 times", what is known of it.
    static func madeOf(_ item: LibraryItem) -> String? {
        let bits = [item.material, item.timesPrinted.flatMap { $0 > 0 ? L10n.format("library.printed", $0) : nil }].compactMap { $0 }
        return bits.isEmpty ? nil : bits.joined(separator: " · ")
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
