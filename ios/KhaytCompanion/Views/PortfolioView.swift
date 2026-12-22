import SwiftUI
import UIKit
import KhaytCore

/// One photo in the portfolio: a job's photo, with what the grid and the
/// viewer say about it.
struct PortfolioPhoto: Identifiable, Hashable {
    let orderId: String
    let project: String
    let client: String
    /// The job's finish day (or its date), `yyyy-MM-dd…`.
    let day: String
    let photo: JobPrintPhoto
    var id: String { "\(orderId)#\(photo.index)" }
    /// By id: two equal photos always share one.
    func hash(into hasher: inout Hasher) { hasher.combine(id) }
}

extension KhaytAPIClient {
    /// Every photo on every job in the phone's book, newest work first (the
    /// Mac's `Portfolio`, from the thumbnails inside the records).
    func portfolio() -> (photos: [PortfolioPhoto], partial: Bool) {
        guard let book, book.exists, let store = try? book.read() else { return ([], false) }
        return (Self.portfolio(in: store), !book.holdsAll("printLog"))
    }

    nonisolated static func portfolio(in store: [String: JSONValue]) -> [PortfolioPhoto] {
        guard case .array(let rows)? = store["printLog"] else { return [] }
        var out: [PortfolioPhoto] = []
        for row in rows {
            guard case .object(let job) = row, case .string(let id)? = job["id"],
                  case .array(let photos)? = job["printPhotos"], !photos.isEmpty else { continue }
            func text(_ k: String) -> String { if case .string(let s)? = job[k] { return s }; return "" }
            let project = text("project").trimmingCharacters(in: .whitespaces)
            let day = text("completedAt").isEmpty ? text("date") : text("completedAt")
            for p in printPhotos(in: store, orderId: id) {
                out.append(PortfolioPhoto(orderId: id, project: project.isEmpty ? id : project,
                                          client: text("client"), day: day, photo: p))
            }
        }
        // Newest work first; a job's own photos in the order they were taken.
        return out.enumerated().sorted { a, b in
            a.element.day != b.element.day ? a.element.day > b.element.day : a.offset < b.offset
        }.map(\.element)
    }

    /// The search: the job's name or its customer, folded like Settings' search.
    nonisolated static func portfolio(_ photos: [PortfolioPhoto], matching query: String) -> [PortfolioPhoto] {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return photos }
        let ids = SettingsSearch.matches(q, in: photos.map { (id: $0.id, labels: [$0.project, $0.client]) })
        let keep = Set(ids)
        return photos.filter { keep.contains($0.id) }
    }
}

/// Portfolio (signed frame 289:3): every photo on every job in one grid,
/// from the thumbnails already in the book, so it draws with no network.
struct PortfolioView: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.hidesClients) private var hidesClients
    @State private var photos: [PortfolioPhoto] = []
    @State private var partial = false
    @State private var loaded = false
    @State private var query = ""
    @State private var open: PortfolioPhoto?
    /// Each thumbnail decoded ONCE, when the book is read. Decoded in `body`,
    /// a new image every render kept the grid re-rendering at 100–300% CPU,
    /// a blank screen on most launches straight to it (Dec 9, measured: 5 of
    /// 6 launches spun; none with the cells drawn without their images).
    @State private var images: [String: UIImage] = [:]

    private var shown: [PortfolioPhoto] { KhaytAPIClient.portfolio(photos, matching: query) }
    /// Three flexible columns, never `.adaptive`: an adaptive grid in a
    /// scroll view picks its column count from its width and its width from
    /// its columns, and opened straight to the grid it spun in layout before
    /// the first frame (a blank screen at 280% CPU, Dec 9 screenshots).
    private let columns = Array(repeating: GridItem(.flexible(), spacing: 10), count: 3)

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if partial, !photos.isEmpty { V2Note(text: L10n.tr("portfolio.partial"), tone: KhaytDesign.attention) }
                if loaded, photos.isEmpty {
                    empty(L10n.tr("portfolio.empty.title"), L10n.tr("portfolio.empty.body"))
                } else if !query.trimmingCharacters(in: .whitespaces).isEmpty, shown.isEmpty {
                    empty(L10n.format("portfolio.no_match", query.trimmingCharacters(in: .whitespaces)), nil)
                } else {
                    LazyVGrid(columns: columns, spacing: 12) {
                        ForEach(shown) { item in
                            Button { open = item } label: { cell(item) }
                                .buttonStyle(.plain)
                        }
                    }
                }
            }
            .padding(16)
        }
        .background(KhaytDesign.ground.ignoresSafeArea())
        .navigationTitle(L10n.tr("portfolio.title"))
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: Text(L10n.tr(hidesClients ? "portfolio.search.jobs" : "portfolio.search")))
        .navigationDestination(item: $open) { start in
            PortfolioViewer(photos: shown, start: start, images: images)
        }
        .task {
            let p = api.portfolio()
            var decoded: [String: UIImage] = [:]
            for item in p.photos { decoded[item.id] = UIImage(data: item.photo.thumb) }
            images = decoded
            photos = p.photos; partial = p.partial; loaded = true
            #if DEBUG
            // `-KhaytPortfolio open`: the first photo, for screenshots.
            // After the grid has drawn, as a tap is: set in the same pass as
            // the photos, the viewer was built from an empty list.
            if UserDefaults.standard.string(forKey: "KhaytPortfolio") == "open" {
                try? await Task.sleep(for: .milliseconds(900))
                open = photos.first
            }
            #endif
        }
    }

    private func cell(_ item: PortfolioPhoto) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            // The square is the empty frame's; the image only fills it, so
            // its own size never reaches the grid's layout.
            Color.clear
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let image = images[item.id] {
                        Image(uiImage: image).resizable().scaledToFill()
                    } else {
                        KhaytDesign.surface
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl, style: .continuous))
            Text(item.project)
                .font(.khayt(12, .medium, relativeTo: .caption))
                .foregroundStyle(KhaytDesign.ink)
                .lineLimit(1)
        }
        // One element with its own label: the image is not read out.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(item.project)
        .accessibilityAddTraits(.isButton)
    }

    private func empty(_ title: String, _ body: String?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.khayt(16, .semibold, relativeTo: .headline)).foregroundStyle(KhaytDesign.ink)
                .fixedSize(horizontal: false, vertical: true)
            if let body {
                Text(body).font(.khayt(13.5, relativeTo: .subheadline)).foregroundStyle(KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading).card()
    }
}

/// One photo, large, with its job; swipe for the next (signed frame 289:3 · C).
/// The phone holds the book's 240 px thumbnail, so a photo shown this large
/// is soft; the full-size photo stays on the Mac (a route for it is agreed,
/// ~/Khayt-proposals/photo-full-size-route-contract.md).
struct PortfolioViewer: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.hidesClients) private var hidesClients
    let photos: [PortfolioPhoto]
    @State private var current: String
    @State private var job: QueueOrder?
    /// Decoded once, as the grid's are: never in `body`.
    @State private var images: [String: UIImage]

    init(photos: [PortfolioPhoto], start: PortfolioPhoto, images: [String: UIImage] = [:]) {
        self.photos = photos
        _current = State(initialValue: start.id)
        var all = images
        for item in photos where all[item.id] == nil { all[item.id] = UIImage(data: item.photo.thumb) }
        _images = State(initialValue: all)
    }

    var body: some View {
        TabView(selection: $current) {
            ForEach(photos) { item in
                VStack(alignment: .leading, spacing: 12) {
                    if let image = images[item.id] {
                        Image(uiImage: image).resizable().scaledToFit()
                            .frame(maxWidth: .infinity)
                            .clipShape(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl, style: .continuous))
                            .accessibilityLabel(item.project)
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        Text(item.project).font(.khaytDisplay(20, .bold, relativeTo: .title2)).foregroundStyle(KhaytDesign.ink)
                        Text(subline(item)).font(.khayt(13.5, relativeTo: .subheadline)).foregroundStyle(KhaytDesign.note)
                        if let source = item.photo.source {
                            Text(L10n.tr("portfolio.source.\(source.rawValue)"))
                                .font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
                        }
                    }
                    Button { Task { await openJob(item.orderId) } } label: {
                        Label(L10n.tr("portfolio.open_job"), systemImage: "chevron.forward")
                            .labelStyle(.titleOnly)
                            .font(.khayt(15, .semibold, relativeTo: .body))
                    }
                    Spacer(minLength: 0)
                }
                .padding(16)
                .tag(item.id)
            }
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
        .background(KhaytDesign.ground.ignoresSafeArea())
        .navigationTitle(photos.first { $0.id == current }?.project ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(item: $job) { order in
            OrderDetailPage(order: order, facts: nil) {}
        }
    }

    private func subline(_ item: PortfolioPhoto) -> String {
        var parts: [String] = []
        if !hidesClients, !item.client.isEmpty { parts.append(item.client) }
        if let day = DueDateParser.display(String(item.day.prefix(10))) { parts.append(L10n.format("portfolio.finished", day)) }
        return parts.joined(separator: " · ")
    }

    private func openJob(_ id: String) async {
        if let live = try? await api.fetchQueue().first(where: { $0.id == id }) { job = live; return }
        if let done = (try? await api.fetchRecentOrders(limit: 200))?.first(where: { $0.id == id }) { job = QueueOrder(entry: done) }
    }
}
