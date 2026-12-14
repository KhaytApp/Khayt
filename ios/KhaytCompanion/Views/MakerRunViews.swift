import SwiftUI
import UIKit
import KhaytCore

/// MakerRun (signed frame 294:3): the public catalogue, from Library's
/// toolbar. See `Services/PhoneMakerRun.swift`.
struct MakerRunView: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @State private var terms: PhoneMakerRunTerms?
    @State private var designs: [MakerRun.Design] = []
    @State private var total = 0
    @State private var query = ""
    @State private var category = ""
    @State private var loading = false
    @State private var problem: String?
    @State private var loaded = false
    @State private var opened: MakerRun.Design?
    private let columns = [GridItem(.adaptive(minimum: 150, maximum: 240), spacing: 14)]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let terms, !terms.categories.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            chip(terms.word("mr.all_categories"), on: category.isEmpty) { category = "" }
                            ForEach(terms.categories, id: \.value) { c in
                                chip(c.label, on: category == c.value) { category = c.value }
                            }
                        }
                    }
                }
                if let problem { V2Note(text: problem, tone: KhaytDesign.attention) }
                if loaded, designs.isEmpty, problem == nil, let terms { V2Note(text: terms.word("mr.no_results")) }
                LazyVGrid(columns: columns, spacing: 16) {
                    ForEach(designs) { d in
                        NavigationLink { MakerRunDesignPage(slug: d.slug, title: d.title, terms: terms) } label: { tile(d) }
                            .buttonStyle(.plain)
                    }
                }
                if designs.count < total, !loading {
                    Button(terms?.word("mr.next") ?? "") { Task { await load(more: true) } }
                        .font(.khayt(15, .semibold, relativeTo: .body)).frame(maxWidth: .infinity, minHeight: 44)
                }
                if loading { ProgressView().frame(maxWidth: .infinity) }
            }
            .padding(16)
        }
        .background(KhaytDesign.ground.ignoresSafeArea())
        .navigationTitle(terms?.word("mr.home_title") ?? L10n.tr("makerrun.title"))
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: Text(terms?.word("mr.search_ph") ?? ""))
        .onSubmit(of: .search) { Task { await load() } }
        .onChange(of: category) { _, _ in Task { await load() } }
        .task {
            if terms == nil { terms = await PhoneMakerRun.terms(engine: try? await api.bookEngine(), language: L10n.engineLanguage) }
            await load()
            #if DEBUG
            // `-KhaytMakerRunOpen design`: the first design, for screenshots.
            if UserDefaults.standard.string(forKey: "KhaytMakerRunOpen") == "design", let d = designs.first(where: { $0.cover != nil }) {
                opened = d
            }
            #endif
        }
        .navigationDestination(item: $opened) { d in MakerRunDesignPage(slug: d.slug, title: d.title, terms: terms) }
    }

    private func load(more: Bool = false) async {
        guard !loading else { return }
        loading = true; defer { loading = false; loaded = true }
        var q = MakerRun.Query()
        q.q = query; q.category = category; q.offset = more ? designs.count : 0
        do {
            let list = try await PhoneMakerRun.client.listDesigns(q)
            designs = more ? designs + list.designs : list.designs
            total = list.page.total
            problem = nil
        } catch {
            problem = PhoneMakerRun.words(error, terms: terms)
        }
    }

    private func chip(_ title: String, on: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.khayt(12.5, .semibold, relativeTo: .caption))
                .padding(.horizontal, 11).padding(.vertical, 6)
                .foregroundStyle(on ? KhaytDesign.onBrand : KhaytDesign.ink)
                .background(on ? KhaytDesign.brand : KhaytDesign.surface, in: Capsule())
        }
        .buttonStyle(.plain)
    }

    private func tile(_ d: MakerRun.Design) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            MakerRunCover(address: d.cover)
                .clipShape(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl, style: .continuous))
            Text(d.title).font(.khayt(13, .semibold, relativeTo: .footnote)).foregroundStyle(KhaytDesign.ink).lineLimit(2)
            if let terms {
                let use = PhoneMakerRun.useLine(d, terms: terms)
                Text(use.text).font(.khayt(11.5, relativeTo: .caption2))
                    .foregroundStyle(use.commercial == false ? KhaytDesign.attention : KhaytDesign.note).lineLimit(2)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// A design's cover, fetched once per address for the session.
struct MakerRunCover: View {
    let address: String?
    @State private var image: UIImage?
    private static let cache = NSCache<NSString, UIImage>()
    /// Sign-out: no cover stays in memory (security review, Dec 9, LOW 6).
    static func forget() { cache.removeAllObjects() }

    var body: some View {
        // A fixed 4:3 frame the picture only fills: a scaled-to-fill image
        // must not size the tile, or the grid's rows go uneven.
        KhaytDesign.surface
            .aspectRatio(4.0 / 3.0, contentMode: .fit)
            .overlay {
                if let image { Image(uiImage: image).resizable().scaledToFill() }
                else { Image(systemName: "cube").font(.system(size: 26)).foregroundStyle(KhaytDesign.note) }
            }
            .clipped()
        .task(id: address) {
            guard let address, !address.isEmpty else { return }
            if let hit = Self.cache.object(forKey: address as NSString) { image = hit; return }
            if let data = try? await PhoneMakerRun.client.cover(address), let img = UIImage(data: data) {
                Self.cache.setObject(img, forKey: address as NSString)
                image = img
            }
        }
    }
}

/// One design: licence, verification, profiles, files (frame 294:3 · B, C).
struct MakerRunDesignPage: View {
    @Environment(\.openURL) private var openURL
    let slug: String
    let title: String
    let terms: PhoneMakerRunTerms?
    @State private var detail: MakerRun.DesignDetail?
    @State private var problem: String?
    @State private var saving = false
    @State private var saved: [URL] = []
    /// The page has gone: a download that finishes later is deleted at once.
    @State private var gone = false
    @State private var connecting = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let detail, let terms {
                    let d = detail.design
                    MakerRunCover(address: d.cover)
                        .clipShape(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl, style: .continuous))
                    if let creator = d.creator, !creator.isEmpty {
                        Text(terms.word("mr.by_creator", ["name": creator])).font(.khayt(13.5, relativeTo: .subheadline)).foregroundStyle(KhaytDesign.note)
                    }
                    VStack(spacing: 0) {
                        let use = PhoneMakerRun.useLine(d, terms: terms)
                        line(terms.word("mr.licence"), use.text, tone: use.commercial == false ? KhaytDesign.attention : (use.commercial == true ? KhaytDesign.done : KhaytDesign.note))
                        if d.verification.badge { line(terms.word("mr.verification"), terms.word("mr.verified")) }
                        ForEach(Array(detail.profiles.enumerated()), id: \.offset) { _, p in
                            let printer = [p.printerBrand, p.printerModel].compactMap { $0 }.joined(separator: " ")
                            line(terms.word("mr.profiles"), [printer, p.filamentType ?? ""].filter { !$0.isEmpty }.joined(separator: " · "))
                        }
                    }
                    .card()
                    if d.nsfw { V2Note(text: terms.word("mr.nsfw_note"), tone: KhaytDesign.attention) }
                    Text(terms.word("mr.files").uppercased()).font(.khayt(10.5, .bold, relativeTo: .caption2)).khaytTracking(1.05).foregroundStyle(KhaytDesign.note)
                    let hosted = detail.files.filter(\.hosted)
                    if hosted.isEmpty {
                        V2Note(text: terms.word(detail.files.isEmpty ? "mr.files_none" : "mr.files_external"))
                    } else {
                        VStack(spacing: 0) {
                            ForEach(hosted) { f in
                                line(f.filename, f.sizeBytes.map { Int64($0).formatted(.byteCount(style: .file).locale(L10n.locale)) } ?? "")
                            }
                        }
                        .card()
                    }
                    if let problem { V2Note(text: problem, tone: KhaytDesign.late) }
                    if !saved.isEmpty {
                        ShareLink(items: saved) {
                            Label(L10n.tr("makerrun.share_files"), systemImage: "square.and.arrow.up")
                                .font(.khayt(17, .semibold, relativeTo: .headline)).foregroundStyle(KhaytDesign.onBrand)
                                .frame(maxWidth: .infinity, minHeight: 58)
                                .background(KhaytDesign.brand, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                        }
                    } else if !hosted.isEmpty, (d.sale?.price ?? 0) <= 0 {
                        V2PrimaryButton(title: L10n.tr("makerrun.save_files"), busy: saving) { Task { await save(hosted) } }
                    }
                    if let url = MakerRun.pageURL(slug: slug) {
                        Button(terms.word("mr.open_page")) { openURL(url) }
                            .font(.khayt(15, .semibold, relativeTo: .body)).frame(maxWidth: .infinity, minHeight: 46)
                    }
                } else if let problem {
                    V2Note(text: problem, tone: KhaytDesign.late)
                } else {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                }
            }
            .padding(16)
        }
        .background(KhaytDesign.ground.ignoresSafeArea())
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $connecting) { MakerRunConnectSheet(terms: terms) }
        .onAppear { gone = false }
        .onDisappear { gone = true; ShopTraces.removeDownloadFolder(holding: saved.first); saved = [] }
        .task {
            do { detail = try await PhoneMakerRun.client.design(slug) } catch { problem = PhoneMakerRun.words(error, terms: terms) }
        }
    }

    private func save(_ files: [MakerRun.File]) async {
        guard !saving else { return }
        guard await PhoneMakerRun.client.isLinked() else { connecting = true; return }
        saving = true; defer { saving = false }
        problem = nil
        do {
            let urls = try await PhoneMakerRun.save(slug: slug, files: files, title: title)
            guard !gone else { ShopTraces.removeDownloadFolder(holding: urls.first); return }
            saved = urls
            CompanionHaptics.success()
        } catch {
            problem = PhoneMakerRun.words(error, terms: terms, downloading: true)
            if (error as? MakerRun.Failure).map({ ["not_linked", "relink", "auth", "unauthorized"].contains($0.code) }) == true { connecting = true }
            CompanionHaptics.warning()
        }
    }

    private func line(_ label: String, _ value: String, tone: Color = KhaytDesign.note) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label).font(.khayt(14, relativeTo: .subheadline)).foregroundStyle(KhaytDesign.ink).lineLimit(2)
            Spacer(minLength: 8)
            Text(value).font(.khayt(13, .medium, relativeTo: .footnote)).foregroundStyle(tone).multilineTextAlignment(.trailing)
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
    }
}

/// Link this phone to a MakerRun account with the code from
/// makerrun.com/app-link (frame 294:3 · D), the Mac's way.
struct MakerRunConnectSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    let terms: PhoneMakerRunTerms?
    @State private var code = ""
    @State private var busy = false
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    V2Note(text: terms?.word("mr.signin_download") ?? "")
                    Button(L10n.tr("makerrun.code.open")) { openURL(MakerRun.signInURL()) }
                        .font(.khayt(15, .semibold, relativeTo: .body))
                    V2FieldCard {
                        V2Field(label: L10n.tr("makerrun.code.field"), last: true) {
                            SecureField(L10n.tr("makerrun.code.field"), text: $code)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                                .font(.khayt(16, relativeTo: .body))
                        }
                    }
                    if let problem { V2Note(text: problem, tone: KhaytDesign.late) }
                    V2PrimaryButton(title: terms?.word("mr.connect") ?? "", busy: busy,
                                    disabled: code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) {
                        Task { await connect() }
                    }
                }
                .padding(16)
            }
            .background(KhaytDesign.ground.ignoresSafeArea())
            .navigationTitle(terms?.word("mr.connect") ?? "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } } }
        }
    }

    private func connect() async {
        guard !busy else { return }
        busy = true; defer { busy = false }
        problem = nil
        do {
            try await PhoneMakerRun.client.link(code: code)
            code = ""
            CompanionHaptics.success()
            dismiss()
        } catch {
            code = ""
            problem = PhoneMakerRun.words(error, terms: terms)
            CompanionHaptics.warning()
        }
    }
}

/// Settings › MakerRun (frame 294:3 · E): this phone's link, and Disconnect.
struct SettingsMakerRunPage: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @State private var linked: Bool?
    @State private var terms: PhoneMakerRunTerms?
    @State private var connecting = false

    var body: some View {
        SettingsPage {
            SettingsPieces.eyebrow(L10n.tr("makerrun.title"))
            VStack(alignment: .leading, spacing: 10) {
                Text(L10n.tr(linked == true ? "makerrun.linked" : "makerrun.not_linked"))
                    .font(.khayt(15, .medium, relativeTo: .body)).foregroundStyle(KhaytDesign.ink)
                if linked == true {
                    Button(L10n.tr("makerrun.disconnect"), role: .destructive) {
                        Task { await PhoneMakerRun.client.unlink(); linked = false }
                    }
                    .font(.khayt(15, .semibold, relativeTo: .body))
                } else if linked == false {
                    Button(terms?.word("mr.connect") ?? "") { connecting = true }
                        .font(.khayt(15, .semibold, relativeTo: .body))
                }
            }
            .padding(16).frame(maxWidth: .infinity, alignment: .leading).card()
            SettingsPieces.foot(L10n.tr("makerrun.foot"))
        }
        .settingsPageTitle(L10n.tr("makerrun.title"))
        .sheet(isPresented: $connecting, onDismiss: { Task { linked = await PhoneMakerRun.client.isLinked() } }) {
            MakerRunConnectSheet(terms: terms)
        }
        .task {
            linked = await PhoneMakerRun.client.isLinked()
            terms = await PhoneMakerRun.terms(engine: try? await api.bookEngine(), language: L10n.engineLanguage)
        }
    }
}
