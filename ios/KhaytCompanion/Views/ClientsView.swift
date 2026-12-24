import SwiftUI

/// The client directory. With the shop's book on the phone a client opens
/// their page (owed, jobs, agreed prices, messages); without one, the
/// one-tap call / WhatsApp / email it always had.
struct ClientsView: View {
    /// Opened over Today, where the bar has no Customers tab.
    var showsClose = false
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss

    @State private var clients: [Client] = []
    @State private var searchText = ""
    @State private var errorMessage: String?
    @State private var didLoad = false
    @State private var openByName: [String: Int] = [:]
    /// Every order per client — nil unless the phone holds the whole history,
    /// in which case the screen says "On the Mac" instead of a short count.
    @State private var totalsByName: [String: Int]?
    @State private var contactFor: Client?
    @Environment(\.openURL) private var openURL

    private var displayed: [Client] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let list = q.isEmpty ? clients : clients.filter {
            $0.displayName.lowercased().contains(q)
                || ($0.nameAr ?? "").lowercased().contains(q)
                || ($0.phone ?? "").contains(q)
                || ($0.email ?? "").lowercased().contains(q)
        }
        return list.sorted { $0.displayName.localizedCaseInsensitiveCompare($1.displayName) == .orderedAscending }
    }

    /// Two across in regular width (iPhone Duo's inner display), as Machines.
    @Environment(\.horizontalSizeClass) private var widthClass
    @State private var fold: FoldGap?
    private var columns: [GridItem] {
        FoldGap.columns(isSplit ? nil : fold, regularWidth: widthClass == .regular && !isSplit, spacing: 8)
    }

    /// Regular width (iPhone Duo unfolded, an iPad) with a book: the list and
    /// the open customer side by side, as Orders does. Without a book a tap
    /// only offers to call, so there is no page to put beside the list.
    private var isSplit: Bool { widthClass == .regular && api.holdsBook }
    @State private var openClientId: String?
    /// `-KhaytOpen statement:<client id>`: that customer's statement, for screenshots.
    @State private var statementFor: String?

    var body: some View {
        if isSplit {
            ListBesidePage {
                listPage
            } page: {
                NavigationStack {
                    if let id = openClientId, let client = clients.first(where: { $0.id == id }) {
                        CustomerPage(client: client).id(client.id)
                    } else {
                        ContentUnavailableView(L10n.tr("clients.pick"), systemImage: "person.2",
                                               description: Text(L10n.tr("clients.pick.sub")))
                            .background(KhaytDesign.ground.ignoresSafeArea())
                    }
                }
            }
        } else {
            NavigationStack { listPage }
        }
    }

    private var listPage: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                content
                if api.holdsAll("clients"), !clients.isEmpty {
                    windowLine
                }
            }
            .padding(.bottom, 18)
        }
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.immediately)
        .refreshable { await load() }
        // O1: the system search field, as Jobs has it (C4).
        .searchable(text: $searchText, placement: .navigationBarDrawer(displayMode: .automatic),
                    prompt: L10n.tr("clients.search"))
        .khaytScreen(title: L10n.tr("tab.clients"))
        .toolbar {
            if showsClose {
                ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } }
            }
        }
        .background(KhaytDesign.ground.ignoresSafeArea())
        .task {
            await load()
            didLoad = true
            #if DEBUG
            if let id = KhaytCompanionApp.ScreenshotOpen.take("statement:") { statementFor = id }
            #endif
        }
        .navigationDestination(isPresented: Binding(get: { statementFor != nil },
                                                    set: { if !$0 { statementFor = nil } })) {
            if let id = statementFor { ShopPaperPage(subject: .statement(clientId: id)) }
        }
        .confirmationDialog(contactFor?.displayName ?? "", isPresented: contactShown, titleVisibility: .visible,
                            presenting: contactFor) { client in
            if let dial = client.dialNumber, let url = URL(string: "tel:\(dial)") {
                Button(L10n.tr("clients.call")) { openURL(url) }
            }
            if let wa = client.whatsappNumber, let url = URL(string: "https://wa.me/\(wa)") {
                Button(L10n.tr("clients.whatsapp")) { openURL(url) }
            }
            if let email = client.email, !email.isEmpty, let url = URL(string: "mailto:\(email)") {
                Button(L10n.tr("clients.email")) { openURL(url) }
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        if clients.isEmpty && !didLoad && errorMessage == nil {
            ProgressView().frame(maxWidth: .infinity).padding(.vertical, 44)
        } else if clients.isEmpty, let errorMessage {
            LoadFailedView(message: errorMessage) { await load() }
        } else if displayed.isEmpty {
            VStack(spacing: 5) {
                Text(clients.isEmpty ? L10n.tr("clients.none") : L10n.tr("clients.no_match"))
                    .font(.khayt(15, .semibold, relativeTo: .headline))
                    .foregroundStyle(KhaytDesign.ink)
                Text((searchText.isEmpty ? L10n.tr("clients.none.sub")
                                      : L10n.format("clients.no_match.sub", searchText)))
                    .font(.khayt(13, relativeTo: .footnote))
                    .foregroundStyle(KhaytDesign.note)
            }
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 44).padding(.horizontal, 16)
        } else {
            LazyVGrid(columns: columns, spacing: 8) {
                ForEach(displayed) { client in
                    if isSplit {
                        Button { openClientId = client.id } label: {
                            ClientRow(client: client, open: count(openByName, client),
                                      total: totalsByName.map { count($0, client) })
                        }
                        .buttonStyle(.plain)
                        .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl).stroke(KhaytDesign.accent, lineWidth: 2)
                            .opacity(openClientId == client.id ? 1 : 0))
                    } else if api.holdsBook {
                        NavigationLink { CustomerPage(client: client) } label: {
                            ClientRow(client: client, open: count(openByName, client),
                                      total: totalsByName.map { count($0, client) })
                        }
                        .buttonStyle(.plain)
                    } else {
                        Button { if client.canBeContacted { contactFor = client } } label: {
                            ClientRow(client: client, open: count(openByName, client),
                                      total: totalsByName.map { count($0, client) })
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .readsFold($fold)
            .padding(.horizontal, 16)
        }
    }

    /// The design's closing line. Every client travels; their totals only when
    /// the whole order history did too.
    private var windowLine: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(L10n.format("clients.window.count", clients.count.formatted(.number.locale(L10n.locale))))
                .font(.khayt(12.5, .semibold, relativeTo: .footnote).monospacedDigit())
                .foregroundStyle(KhaytDesign.ink)
            if totalsByName == nil {
                Text(L10n.tr("clients.window.body"))
                    .font(.khayt(12, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 14)
        .overlay(alignment: .top) { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
        .padding(.horizontal, 16)
        .padding(.top, 18)
    }

    private var contactShown: Binding<Bool> {
        Binding(get: { contactFor != nil }, set: { if !$0 { contactFor = nil } })
    }

    /// Orders name their client by name, in whichever language it was typed —
    /// so a client is matched under both of theirs.
    private func count(_ table: [String: Int], _ client: Client) -> Int {
        let names = Set([client.displayName, client.secondaryName].compactMap { $0 })
        return names.reduce(0) { $0 + (table[$1] ?? 0) }
    }

    private func load() async {
        errorMessage = nil
        do {
            clients = try await api.fetchClients()
            let queue = (try? await api.fetchQueue()) ?? []
            openByName = Dictionary(grouping: queue.compactMap(\.client), by: { $0 }).mapValues(\.count)
            if api.holdsAll("printLog") {
                let all = (try? await api.fetchRecentOrders(limit: 1_000_000)) ?? []
                totalsByName = Dictionary(grouping: all.compactMap(\.client), by: { $0 }).mapValues(\.count)
            } else {
                totalsByName = nil
            }
        } catch {
            clients = []
            errorMessage = ErrorWords.say(error)
        }
    }
}

/// A client, as `design/ios-v2/` draws one: an initial, the name, how many of
/// their jobs are open — and, at the end, every order they have placed, or a
/// deferred dash when the phone holds only the newest history.
private struct ClientRow: View {
    let client: Client
    let open: Int
    let total: Int?

    private var initial: String { Initials.of(client.displayName) }

    var body: some View {
        HStack(spacing: 12) {
            Text(initial)
                .font(.khayt(14, .bold, relativeTo: .body))
                .foregroundStyle(KhaytDesign.brand)
                .frame(width: 42, height: 42)
                .background(KhaytDesign.brand.opacity(0.16), in: Circle())
            VStack(alignment: .leading, spacing: 3) {
                Text(client.displayName)
                    .font(.khayt(16, .semibold, relativeTo: .body))
                    .foregroundStyle(KhaytDesign.ink)
                    .lineLimit(1)
                Text(L10n.format("clients.open", open.formatted(.number.locale(L10n.locale))))
                    .font(.khayt(12.5, relativeTo: .footnote))
                    .foregroundStyle(KhaytDesign.note)
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 4) {
                Text(total.map { $0.formatted(.number.locale(L10n.locale)) } ?? "—")
                    .font(.khaytMono(15, .medium, relativeTo: .body))
                    .foregroundStyle(total == nil ? KhaytDesign.note : KhaytDesign.ink)
                Text(L10n.tr(total == nil ? "pulse.on_the_mac" : "clients.orders"))
                    .font(.khayt(10.5, relativeTo: .caption2))
                    .foregroundStyle(KhaytDesign.note)
            }
        }
        .padding(.vertical, 12).padding(.horizontal, 14)
        .frame(maxWidth: .infinity, minHeight: 68, alignment: .leading)
        .khaytCardChrome()
        .accessibilityElement(children: .combine)
    }
}

private extension Client {
    var canBeContacted: Bool {
        dialNumber != nil || whatsappNumber != nil || !(email ?? "").isEmpty
    }
}

/// Up to two initials for a person's or a shop's avatar: "Noura Al-Saud" is
/// "NA", "Acme" is "A". Letters, not punctuation, and in the name's own script.
enum Initials {
    static func of(_ name: String) -> String {
        let words = name.split(whereSeparator: { $0.isWhitespace || $0 == "-" })
            .compactMap { w in w.first(where: \.isLetter).map { String($0).uppercased() } }
        guard let first = words.first else { return "?" }
        return words.count > 1 ? first + words[1] : first
    }
}
