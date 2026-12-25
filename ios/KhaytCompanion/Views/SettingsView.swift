import SwiftUI
import UIKit
import KhaytCore

/// Settings, in four groups (This phone, Shop, Connected, About), each row a
/// page of its own (`SettingsRoute`). A search on top finds a row by its
/// label or by what its page holds. Nothing here is saved by a button: every
/// control takes effect as it changes.
struct SettingsView: View {
    /// A sheet (from Home's gear) draws Close; the regular-width tab does not.
    var showsClose = false

    @EnvironmentObject private var settings: ConnectionSettings
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var health: ConnectionHealth
    @Environment(\.dismiss) private var dismiss

    @State private var path: [SettingsRoute] = []
    @State private var query = ""
    @State private var connectors: [Connector] = []
    @State private var connectorsLoaded = false
    @State private var showDiagnostics = false
    @State private var showReport = false
    @Environment(\.openURL) private var openURL

    var body: some View {
        NavigationStack(path: $path) {
            SettingsPage {
                KhaytSearchField(text: $query, prompt: L10n.tr("settings.search"))
                    .padding(.bottom, 4)
                if SettingsSearch.fold(query).isEmpty {
                    ForEach(SettingsRoute.Group.allCases, id: \.self) { group in
                        let rows = SettingsRoute.rows(in: group, showsConnectors: showsConnectors, showsTeam: api.showsTeam)
                        if !rows.isEmpty {
                            SettingsPieces.eyebrow(L10n.tr(group.titleKey))
                            card(rows)
                        }
                    }
                } else {
                    searchResults
                }
                versionLine
            }
            .scrollDismissesKeyboard(.interactively)
            .khaytScreen(title: L10n.tr("tab.settings"))
            .background(KhaytDesign.ground.ignoresSafeArea())
            .toolbar {
                if showsClose {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(L10n.tr("common.close")) { dismiss() }
                            .foregroundStyle(KhaytDesign.brand)
                    }
                }
            }
            .navigationDestination(for: SettingsRoute.self) { page(for: $0) }
            .sheet(isPresented: $showDiagnostics) { DiagnosticsSheet() }
            .sheet(isPresented: $showReport) { BetaReportSheet() }
            .task(id: ConnectorsReload(synced: api.syncLanded, holdsBook: api.holdsBook)) {
                connectors = await api.connectors()
                connectorsLoaded = true
            }
            #if DEBUG
            .onAppear {
                // `-KhaytSettingsPage mac`: straight to a page, for screenshots.
                if path.isEmpty, let v = UserDefaults.standard.string(forKey: "KhaytSettingsPage"),
                   let route = SettingsRoute(rawValue: v) {
                    path = [route]
                }
                // `-KhaytBetaReportShot first|later|sent|shot|open`: the report sheet
                // with sample answers, for screenshots (`open`: the row only).
                if let shot = BetaReportSheet.debugShot {
                    if shot == "open" { query = L10n.tr("beta.row") } else { showReport = true }
                }
            }
            #endif
        }
    }

    private struct ConnectorsReload: Equatable {
        let synced: [Date]
        let holdsBook: Bool
    }

    /// The Connectors row is there when its page would draw something: a
    /// connector, or the one line saying they come from the Mac.
    private var showsConnectors: Bool {
        guard api.holdsBook else { return false }
        return !connectors.isEmpty
            || (connectorsLoaded && ConnectorLaunch.showsMacHint(cloud: api.cloud != nil, macSettingsAt: api.macSettingsAt,
                                                                  connectorsEmpty: true, holdsBook: api.holdsBook))
    }

    // MARK: - Rows

    private func card(_ rows: [SettingsRoute]) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.element) { i, route in
                link(route, last: i == rows.count - 1)
            }
        }
        .card()
    }

    @ViewBuilder
    private func link(_ route: SettingsRoute, last: Bool) -> some View {
        let row = SettingsRow(title: L10n.tr(route.titleKey), subtitle: subtitle(route), state: state(route),
                              subtitleLines: route == .shop ? 3 : (route == .notifications ? 2 : 1), external: opensSafari(route), last: last)
        switch route.destination {
        case .page:
            NavigationLink(value: route) { row }.buttonStyle(.plain)
        case .link(let url):
            Link(destination: url) { row }.buttonStyle(.plain)
        case .sheet:
            // Signed in to Khayt Cloud: the sheet. Signed out, or held below
            // the cloud account (`BetaThanks.mayUseCloud`): the web page.
            Button {
                if let cloud = api.cloud, BetaThanks.mayUseCloud(acting: settings.effectiveRole, cloudRole: cloud.role) {
                    showReport = true
                } else { openURL(BetaThanks.webURL()) }
            } label: { row }.buttonStyle(.plain)
        }
    }

    /// A link, or the report row while signed out (it opens the web page).
    private func opensSafari(_ route: SettingsRoute) -> Bool {
        switch route.destination {
        case .page: return false
        case .link: return true
        case .sheet:
            #if DEBUG
            if BetaReportSheet.debugShot != nil { return false }
            #endif
            return api.cloud == nil
        }
    }

    private var searchResults: some View {
        let shown = SettingsRoute.shown(showsConnectors: showsConnectors, showsTeam: api.showsTeam)
        let found = SettingsSearch.matches(query, in: shown.map { (id: $0, labels: $0.searchLabels(extra: extraLabels($0))) })
        return Group {
            if found.isEmpty {
                Text(L10n.format("settings.search.none", query.trimmingCharacters(in: .whitespacesAndNewlines)))
                    .font(.khayt(13, relativeTo: .footnote))
                    .foregroundStyle(KhaytDesign.note)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 2).padding(.top, 18)
            } else {
                card(found).padding(.top, 14)
            }
        }
    }

    /// What only the screen knows: the shop's name, the language names.
    private func extraLabels(_ route: SettingsRoute) -> [String] {
        switch route {
        case .shop: return [settings.shopLabel, settings.host]
        case .appearance: return AppLanguage.allCases.map(\.label)
        case .connectors: return connectors.map(\.name)
        default: return []
        }
    }

    private func subtitle(_ route: SettingsRoute) -> String? {
        switch route {
        case .appearance: return settings.appLanguage.label
        case .notifications:
            let on = [(settings.notifyPrintDone, "settings.notify.print_done"), (settings.liveActivities, "settings.live_activities"),
                      (settings.notifyQueueChanges, "settings.notify.queue"), (settings.notifyLowStock, "settings.notify.low_stock"),
                      (settings.notifyOverdue, "settings.notify.overdue"), (settings.notifyConnection, "settings.notify.connection")]
                .filter(\.0).map { L10n.tr($0.1) }
            return on.isEmpty ? L10n.tr("state.off") : ListFormatter.localizedString(byJoining: on)
        case .privacy:
            return ActiveCountSender.ready ? nil : L10n.tr("settings.privacy_policy")
        case .security: return nil
        case .shop:
            // The shop's name on its own line, then what this page is.
            let name = settings.shopLabel
            return (name.isEmpty ? "" : PrintedOutside.isolated(name) + "\n") + L10n.tr("settings.shop.readonly")
        case .mac:
            return settings.macAddress
        case .internet: return L10n.tr("internet.switch")
        case .payLink: return L10n.tr("paylink.sub")
        case .team: return L10n.tr("cloud.team.sub")
        case .cloud: return L10n.tr("settings.cloud.sub")
        case .connectors:
            let names = connectors.map(\.name)
            return names.isEmpty ? nil : ListFormatter.localizedString(byJoining: names)
        case .makerrun: return L10n.tr("makerrun.sub")
        case .help: return "khaytapp.com"
        case .community: return "Discord"
        case .report: return L10n.tr("beta.row.sub")
        case .diagnostics: return L10n.tr("settings.diag.sub")
        }
    }

    private func state(_ route: SettingsRoute) -> SettingsState? {
        switch route {
        case .privacy:
            return ActiveCountSender.ready ? (settings.countInstall ? .on : .off) : nil
        case .internet:
            return OutboundGate.shared.isShopOffline ? .on : .off
        case .mac:
            return SettingsState.mac(paired: settings.isPaired && settings.isConfigured,
                                     inReach: health.macInReach, unproven: settings.moveUnproven, sampleShop: settings.isSampleShop)
        case .cloud:
            return SettingsState.cloud(signedIn: api.cloud != nil, needsSignIn: api.cloudNeedsSignIn)
        case .connectors:
            return connectors.isEmpty ? nil : .count(connectors.count)
        default: return nil
        }
    }

    /// The app's version. A long press opens Diagnostics' sync sheet, as before;
    /// the Diagnostics row is the way most people get there.
    private var versionLine: some View {
        Text(L10n.format("settings.version", DiagnosticsSheet.version, DiagnosticsSheet.build))
            .font(.khayt(11.5, relativeTo: .caption2))
            .foregroundStyle(KhaytDesign.note)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .padding(.horizontal, 2).padding(.top, 12)
            .contentShape(Rectangle())
            .onLongPressGesture { showDiagnostics = true }
            .accessibilityAction(named: L10n.tr("diag.title")) { showDiagnostics = true }
    }

    // MARK: - Pages

    @ViewBuilder
    private func page(for route: SettingsRoute) -> some View {
        switch route {
        case .appearance: SettingsAppearancePage()
        case .notifications: SettingsNotificationsPage()
        case .privacy: SettingsPrivacyPage()
        case .security: SettingsSecurityPage()
        case .shop: SettingsShopPage()
        case .internet: SettingsInternetUsePage()
        case .payLink: SettingsPayLinkPage()
        case .team: SettingsTeamPage()
        case .mac: SettingsMacPage()
        case .cloud: SettingsCloudPage()
        case .connectors:
            SettingsPage {
                ConnectorsSettingsSection { EmptyView() }.padding(.top, 8)
                // Which slicers may see prices, for the owner to look at (frame 268:28),
                // once the slicer can show them (plugin v1.1).
                if OwnerViews.slicerPricesShipped { SlicerPricesSection() }
            }
                .settingsPageTitle(L10n.tr("connectors.title"))
        case .makerrun: SettingsMakerRunPage()
        case .help, .community, .report: EmptyView()   // a link or a sheet, never pushed
        case .diagnostics: SettingsDiagnosticsPage()
        }
    }
}

extension ConnectionSettings {
    /// The Mac's address as a row says it, or nothing: `displayURL` draws
    /// "—" for a phone with no address (the sample shop, a cloud-only phone).
    var macAddress: String? {
        let a = displayURL
        return a.isEmpty || a == "—" ? nil : a
    }
}

// MARK: - States

/// A row's state, in the same words and colours everywhere: Connected / On /
/// Paired green, Needs sign-in steel, Off and Away neutral. Amber is never a
/// setting's state.
enum SettingsState: Equatable {
    case paired, away, notPaired, sampleShop
    /// Moved by hand to an address that has not proved the pinned Mac key
    /// (`moveUnproven`): something answers, but it may not be the Mac.
    case unproven
    case signedIn, needsSignIn
    case on, off
    case count(Int)

    enum Tone { case good, waiting, neutral }

    /// The sample shop has no Mac, so it is never "Paired".
    static func mac(paired: Bool, inReach: Bool, unproven: Bool = false, sampleShop: Bool = false) -> SettingsState {
        if sampleShop { return .sampleShop }
        if paired, unproven { return .unproven }
        return !paired ? .notPaired : (inReach ? .paired : .away)
    }

    static func cloud(signedIn: Bool, needsSignIn: Bool) -> SettingsState {
        needsSignIn ? .needsSignIn : (signedIn ? .signedIn : .off)
    }

    var label: String {
        switch self {
        case .paired: return L10n.tr("state.paired")
        case .away: return L10n.tr("state.away")
        case .unproven: return L10n.tr("state.unproven")
        case .notPaired: return L10n.tr("state.not_paired")
        case .sampleShop: return L10n.tr("sample.banner")
        case .signedIn: return L10n.tr("state.signed_in")
        case .needsSignIn: return L10n.tr("state.needs_sign_in")
        case .on: return L10n.tr("state.on")
        case .off: return L10n.tr("state.off")
        case .count(let n): return n.formatted(.number.locale(L10n.locale))
        }
    }

    var tone: Tone {
        switch self {
        case .paired, .signedIn, .on: return .good
        case .needsSignIn, .unproven: return .waiting
        case .away, .notPaired, .sampleShop, .off, .count: return .neutral
        }
    }
}

struct SettingsStateChip: View {
    let state: SettingsState

    /// Waiting on someone else: steel (the design's `pending`).
    static let steel = Color(light: 0x5E6C84, dark: 0xA9B8CF)
    static let steelWash = Color(light: 0xEDF0F4, dark: 0x3A4658)

    private var colors: (text: Color, dot: Color, wash: Color) {
        switch state.tone {
        case .good: return (KhaytDesign.done, KhaytDesign.done, KhaytDesign.done.opacity(0.14))
        case .waiting: return (Self.steel, Self.steel, Self.steelWash)
        case .neutral: return (KhaytDesign.note, KhaytDesign.note.opacity(0.7), KhaytDesign.sunk)
        }
    }

    var body: some View {
        HStack(spacing: 6) {
            if case .count = state {} else {
                Circle().fill(colors.dot).frame(width: 6, height: 6)
            }
            Text(state.label)
                .font(.khayt(12, .semibold, relativeTo: .caption))
                .lineLimit(1)
        }
        .foregroundStyle(colors.text)
        .padding(.horizontal, 10).padding(.vertical, 5)
        .background(colors.wash, in: Capsule())
        .fixedSize()
    }
}

// MARK: - Pieces

/// One row of the groups: label, a line under it, a state chip, a chevron.
struct SettingsRow: View {
    let title: String
    var subtitle: String?
    var state: SettingsState?
    var subtitleLines = 1
    var external = false
    var last = false

    var body: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.khayt(15.5, .semibold, relativeTo: .body))
                    .foregroundStyle(KhaytDesign.ink)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.khayt(12.5, relativeTo: .footnote))
                        .foregroundStyle(KhaytDesign.note)
                        .lineLimit(subtitleLines)
                }
            }
            Spacer(minLength: 8)
            if let state { SettingsStateChip(state: state) }
            Image(systemName: external ? "arrow.up.forward" : "chevron.forward")
                .font(.caption.weight(.semibold))
                .foregroundStyle(KhaytDesign.note)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 16).padding(.vertical, 11)
        .frame(minHeight: 58)
        .contentShape(Rectangle())
        .overlay(alignment: .bottom) {
            if !last { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
        }
        .accessibilityElement(children: .combine)
    }
}

/// A Settings page: the ground, the 640 pt reading width (a toggle a full
/// 7.6-inch width from its label, iPhone Duo unfolded, is hard to pair with it).
struct SettingsPage<Content: View>: View {
    @ViewBuilder var content: () -> Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) { content() }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 24)
                .frame(maxWidth: 640)
                .frame(maxWidth: .infinity)
        }
        .scrollIndicators(.hidden)
        .background(KhaytDesign.ground.ignoresSafeArea())
    }
}

extension View {
    func settingsPageTitle(_ title: String) -> some View {
        navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .background(KhaytDesign.ground.ignoresSafeArea())
    }
}

enum SettingsPieces {
    static func eyebrow(_ text: String) -> some View {
        Text(text.uppercased())
            .font(.khayt(10.5, .bold, relativeTo: .caption2))
            .khaytTracking(1.05)
            .foregroundStyle(KhaytDesign.note)
            .padding(.horizontal, 2)
            .padding(.top, 20)
            .padding(.bottom, 9)
    }

    static func foot(_ text: String) -> some View {
        Text(text)
            .font(.khayt(12, relativeTo: .caption))
            .foregroundStyle(KhaytDesign.note)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 2)
            .padding(.top, 9)
    }

    static func row<V: View>(_ label: String, last: Bool = false, @ViewBuilder value: () -> V) -> some View {
        HStack(spacing: 12) {
            Text(label)
                .font(.khayt(14.5, relativeTo: .subheadline))
                .foregroundStyle(KhaytDesign.ink)
                .lineLimit(1)
            Spacer(minLength: 12)
            value()
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 50)
        .contentShape(Rectangle())
        .overlay(alignment: .bottom) {
            if !last { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
        }
    }

    static func toggle(_ label: String, _ isOn: Binding<Bool>, last: Bool = false) -> some View {
        Toggle(isOn: isOn) {
            Text(label)
                .font(.khayt(14.5, relativeTo: .subheadline))
                .foregroundStyle(KhaytDesign.ink)
        }
        .tint(KhaytDesign.done)
        .padding(.horizontal, 16)
        .frame(minHeight: 52)
        .overlay(alignment: .bottom) {
            if !last { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
        }
    }

    static func value(_ text: String) -> some View {
        Text(text)
            .font(.khayt(14, .medium, relativeTo: .subheadline))
            .foregroundStyle(KhaytDesign.note)
            .lineLimit(1)
    }

    static var chevron: some View {
        Image(systemName: "chevron.forward").font(.caption.weight(.semibold)).foregroundStyle(KhaytDesign.note)
    }
}

// MARK: - This phone

struct SettingsAppearancePage: View {
    @EnvironmentObject private var settings: ConnectionSettings

    var body: some View {
        SettingsPage {
            SettingsPieces.eyebrow(L10n.tr("settings.language"))
            // One row that opens a menu, not a segmented strip: the strip was
            // three choices (System, English, Arabic) and held them; at ten
            // (#2181) every name broke across three lines.
            Menu {
                Picker(selection: $settings.appLanguage) {
                    ForEach(AppLanguage.allCases) { lang in
                        Text(lang.label).tag(lang)
                    }
                } label: { EmptyView() }
            } label: {
                SettingsPieces.row(settings.appLanguage.label, last: true) {
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(KhaytDesign.note)
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.tr("settings.language"))
            .accessibilityValue(settings.appLanguage.label)
            .card()
        }
        .settingsPageTitle(L10n.tr("settings.appearance"))
    }
}

struct SettingsNotificationsPage: View {
    @EnvironmentObject private var settings: ConnectionSettings
    @EnvironmentObject private var api: KhaytAPIClient

    var body: some View {
        SettingsPage {
            VStack(spacing: 0) {
                SettingsPieces.toggle(L10n.tr("settings.notify.print_done"), $settings.notifyPrintDone)
                SettingsPieces.toggle(L10n.tr("settings.live_activities"), $settings.liveActivities)
                SettingsPieces.toggle(L10n.tr("settings.notify.queue"), $settings.notifyQueueChanges)
                SettingsPieces.toggle(L10n.tr("settings.notify.low_stock"), $settings.notifyLowStock)
                SettingsPieces.toggle(L10n.tr("settings.notify.overdue"), $settings.notifyOverdue)
                SettingsPieces.toggle(L10n.tr("settings.notify.connection"), $settings.notifyConnection)
                Button {
                    Task { await CompanionNotifications.shared.requestAuthorizationIfNeeded() }
                } label: {
                    SettingsPieces.row(L10n.tr("settings.notifications.allow"), last: true) { SettingsPieces.chevron }
                }
                .buttonStyle(.plain)
                // Quiet, never a pop-up: the cloud refused this phone's token or
                // iOS gave none. Gone once a registration is accepted.
                if let problem = api.pushProblem {
                    Label(problem, systemImage: "bell.slash")
                        .font(.khayt(13, relativeTo: .footnote))
                        .foregroundStyle(KhaytDesign.note)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 16).padding(.vertical, 12)
                        .accessibilityIdentifier("settings.push_problem")
                }
            }
            .card()
            .padding(.top, 12)
            if settings.liveActivities {
                // The Mac sends print progress for a closed app only when
                // its owner opts in there, off by default (matches /privacy).
                SettingsPieces.foot(L10n.tr("settings.live_activities.mac"))
            }
        }
        .settingsPageTitle(L10n.tr("settings.notifications"))
    }
}

struct SettingsPrivacyPage: View {
    @EnvironmentObject private var settings: ConnectionSettings

    /// Anyone may turn the install count OFF; only the owner may turn it ON
    /// (Turki, Nov 22). Saying no is never gated; saying yes for the shop is
    /// the owner's.
    static func ownerMayChange(_ effectiveRole: String) -> Bool { effectiveRole == "owner" }
    static func mayTurn(on: Bool, role effectiveRole: String) -> Bool { !on || ownerMayChange(effectiveRole) }

    /// The toggle's binding: a switch to ON below owner is refused (the
    /// toggle is disabled then anyway); a switch to OFF always goes through.
    private var countInstall: Binding<Bool> {
        Binding(get: { settings.countInstall },
                set: { on in if Self.mayTurn(on: on, role: settings.effectiveRole) { settings.countInstall = on } })
    }

    var body: some View {
        SettingsPage {
            if ActiveCountSender.ready {
                // Off for anyone, on for the owner only (Turki, Nov 22; the
                // desktop's and the Mac's are owner-only, #2636/#2642). It
                // stays a value of this phone.
                let owner = Self.ownerMayChange(settings.effectiveRole)
                VStack(spacing: 0) {
                    SettingsPieces.toggle(L10n.tr("settings.count_install"), countInstall, last: true)
                        .disabled(!owner && !settings.countInstall)
                }
                .card()
                .padding(.top, 12)
                SettingsPieces.foot(L10n.tr("settings.count_install.hint"))
                if !owner {
                    SettingsPieces.foot(L10n.tr("settings.count_install.owner_only"))
                }
            }
            // One page for both languages: each section has its Arabic beside it.
            Link(destination: SettingsRoute.privacyURL) {
                SettingsPieces.row(L10n.tr("settings.privacy_policy"), last: true) {
                    Image(systemName: "arrow.up.forward").font(.caption.weight(.semibold)).foregroundStyle(KhaytDesign.note)
                }
            }
            .buttonStyle(.plain)
            .card()
            .padding(.top, 16)
        }
        .settingsPageTitle(L10n.tr("settings.privacy"))
    }
}

// MARK: - Shop

struct SettingsShopPage: View {
    @EnvironmentObject private var settings: ConnectionSettings
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var health: ConnectionHealth

    var body: some View {
        SettingsPage {
            connectionCard.padding(.top, 12)
            SettingsPieces.foot(L10n.tr("settings.shop.readonly"))
        }
        .settingsPageTitle(L10n.tr("settings.shop_details"))
    }

    /// The connection, said once: green when the Mac is in reach, quiet when it
    /// is away and the phone has its book, red only when it has neither.
    private var connectionCard: some View {
        let proved = health.macInReach && !settings.moveUnproven
        let tone = proved ? KhaytDesign.done : (api.holdsBook ? KhaytDesign.note : KhaytDesign.late)
        let headline: String
        if settings.moveUnproven, settings.isPaired {
            // macAnswers() is unauthenticated: an answer is not the Mac.
            headline = L10n.tr("settings.mac_unproven")
        } else if health.macInReach {
            headline = L10n.tr("settings.mac_in_reach")
        } else if let asOf = api.bookAsOf {
            headline = L10n.format("settings.mac_away_since", asOf.formatted(Date.FormatStyle(date: .omitted, time: .shortened).locale(L10n.locale).gregorian()))
        } else {
            headline = L10n.tr("settings.mac_away")
        }
        let shop = settings.shopLabel.isEmpty ? settings.host : settings.shopLabel
        let detail = [shop, L10n.tr(api.holdsBook ? "settings.from_book" : "connection.live_only")]
            .filter { !$0.isEmpty }.joined(separator: " · ")
        return HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                Text(headline)
                    .font(.khayt(15.5, .semibold, relativeTo: .headline))
                    .foregroundStyle(tone)
                Text(detail)
                    .font(.khayt(13, relativeTo: .footnote))
                    .foregroundStyle(KhaytDesign.note)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            // The shop's mode beside its name, read from the book (SIMPLE_MAP
            // `modeBadge`), here in Shop details as #2445 planned.
            if api.holdsBook { ShopModeBadge(mode: api.shopMode) }
        }
        .padding(.vertical, 14).padding(.leading, 18).padding(.trailing, 15)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(KhaytDesign.surface)
        .overlay(alignment: .leading) { Rectangle().fill(tone).frame(width: 3) }
        .khaytCardChrome(clips: true)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Connected

struct SettingsMacPage: View {
    @EnvironmentObject private var settings: ConnectionSettings
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var health: ConnectionHealth

    @State private var testResult: String?
    @State private var isTesting = false
    @State private var testOK = false
    @State private var showConnection = false
    @State private var securing = false
    @State private var secureAnswer: String?
    /// A Mac that pairs by number only (item 48 option B): securing this
    /// phone is pairing it by number, never the PIN again.
    @State private var securingByNumber = false
    @State private var confirmUnpair = false
    /// Edits on this phone the Mac does not have yet, counted as Sign out is
    /// tapped: signing out deletes them with the book (frame 330:22).
    @State private var unsentAtSignOut: Int? = 0

    var body: some View {
        SettingsPage {
            macCard.padding(.top, 12)
            if api.lastEnrolment == .closed || api.lastEnrolment == .locked, settings.device == nil, settings.isPaired, !settings.isSampleShop {
                secureCard
            }
            unpairButton
            SettingsPieces.foot(L10n.tr("settings.unpair.footer"))
            // The shop's phones, for the owner to look at (frame 268:7).
            PairedPhonesSection()
        }
        .settingsPageTitle(L10n.tr("settings.phones_wifi"))
        .confirmationDialog(L10n.tr("settings.unpair.title"), isPresented: $confirmUnpair, titleVisibility: .visible) {
            Button(Self.signOutLabel(unsent: unsentAtSignOut), role: .destructive) { api.unpair() }
        } message: {
            Text(Self.signOutMessage(unsent: unsentAtSignOut, held: api.heldAtSignOut) + api.moneyListedLine)
        }
        #if DEBUG
        .onAppear {
            // `-KhaytSignOutShot 3`: the dialog as it shows with 3 edits
            // unsent, for the screenshot against frame 330:22.
            let n = UserDefaults.standard.integer(forKey: "KhaytSignOutShot")
            // `-KhaytSignOutHeldShot 2` with it: 2 of them with the owner (frame 339:60).
            if UserDefaults.standard.object(forKey: "KhaytSignOutHeldShot") != nil {
                api.heldAtSignOut = UserDefaults.standard.integer(forKey: "KhaytSignOutHeldShot")
            }
            if n > 0 { unsentAtSignOut = n; confirmUnpair = true }
        }
        #endif
    }

    /// The Mac's address and PIN, folded away: set once at pairing, and only
    /// opened when the shop's network changes.
    private var macCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { withAnimation { showConnection.toggle() } } label: {
                SettingsPieces.row(settings.macAddress ?? L10n.tr("settings.host"),
                                   last: !showConnection) {
                    SettingsStateChip(state: SettingsState.mac(paired: settings.isPaired && settings.isConfigured,
                                                               inReach: health.macInReach, unproven: settings.moveUnproven, sampleShop: settings.isSampleShop))
                    Image(systemName: showConnection ? "chevron.up" : "chevron.down")
                        .font(.caption.weight(.semibold)).foregroundStyle(KhaytDesign.note)
                }
            }
            .buttonStyle(.plain)
            if showConnection {
                VStack(alignment: .leading, spacing: 10) {
                    TextField(L10n.tr("settings.shop_name"), text: $settings.shopLabel, prompt: .hint(L10n.tr("settings.shop_name")))
                    TextField(L10n.tr("settings.host"), text: $settings.host, prompt: .hint(L10n.tr("settings.host")))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                    if let err = settings.hostValidationError {
                        Text(err).font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.late)
                    }
                    // A port is part of an address, written as the IP beside it is: Western digits.
                    Stepper(String(format: L10n.tr("settings.port"), locale: Locale(identifier: "en_US_POSIX"), settings.port), value: $settings.port, in: 1024...65535)
                    // Only before a Mac key is pinned (#3149 Fable): a PIN typed
                    // here goes out in clear on the next poll, to wherever the
                    // phone points. With a key pinned, a move unproven, or
                    // "Pair again" showing, the phone pairs again instead.
                    if Self.showsPinField(keyPinned: !settings.macIdentityKey.isEmpty,
                                          moveUnproven: settings.moveUnproven,
                                          needsPairAgain: settings.needsPairAgain) {
                        SecureField(L10n.tr("settings.pin"), text: $settings.pin)
                            .pinEntry()
                    }
                    Button {
                        Task { await testConnection() }
                    } label: {
                        HStack {
                            Text(L10n.tr("settings.retest"))
                            Spacer()
                            if isTesting { ProgressView() }
                        }
                        .foregroundStyle(KhaytDesign.brand)
                        .frame(minHeight: 44)
                    }
                    if let testResult {
                        Text(testResult)
                            .font(.khayt(12.5, relativeTo: .footnote))
                            .foregroundStyle(testOK ? KhaytDesign.done : KhaytDesign.late)
                    }
                    Text(L10n.tr("settings.connection.footer"))
                        .font(.khayt(12, relativeTo: .caption))
                        .foregroundStyle(KhaytDesign.note)
                }
                .font(.khayt(15, relativeTo: .body))
                .textFieldStyle(.roundedBorder)
                .padding(16)
            }
        }
        .card()
    }

    /// A phone that still signs in with the owner PIN, because the Mac's
    /// "Pair a phone" window was shut when it tried: how to give it a key.
    private var secureCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(L10n.tr("settings.secure.body"), systemImage: "lock.open")
                .font(.khayt(13.5, relativeTo: .footnote)).foregroundStyle(KhaytDesign.ink)
            if let secureAnswer {
                Text(secureAnswer).font(.khayt(12.5, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
            }
            Button {
                // Also while the Mac asks this phone to pair by number (its
                // 401 holds the PIN): the PIN would only be refused there.
                if settings.pairsByNumberOnly || settings.pinHeld() || settings.pairByDate != nil {
                    securingByNumber = true; return
                }
                Task {
                    securing = true
                    defer { securing = false }
                    switch await api.secureThisPhone(name: settings.nameToSend) {
                    case .enrolled: secureAnswer = L10n.tr("settings.secure.done")
                    case .closed: secureAnswer = L10n.tr("settings.secure.closed")
                    case .locked: secureAnswer = L10n.tr("pair.window_locked")
                    case .unsupported, .failed: secureAnswer = L10n.tr("settings.secure.failed")
                    case .retired: securingByNumber = true
                    }
                }
            } label: {
                Text(L10n.tr("settings.secure.button")).font(.khayt(15, .semibold, relativeTo: .body))
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.bordered).tint(KhaytDesign.brand)
            .disabled(securing)
        }
        .padding(14).card().padding(.top, 10)
        .sheet(isPresented: $securingByNumber) {
            PairingView(onDone: {
                securingByNumber = false
                if settings.device != nil { secureAnswer = L10n.tr("settings.secure.done") }
            })
        }
    }

    private var unpairButton: some View {
        Button(role: .destructive) {
            Task {
                unsentAtSignOut = await api.unsentBeforeSignOut()
                confirmUnpair = true
            }
        } label: {
            Text(L10n.tr("settings.unpair"))
                .font(.khayt(15.5, .semibold, relativeTo: .body))
                .foregroundStyle(KhaytDesign.late)
                .frame(maxWidth: .infinity, minHeight: 54)
                .background(KhaytDesign.late.opacity(0.1), in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl).strokeBorder(KhaytDesign.late.opacity(0.4), lineWidth: 1))
        }
        .buttonStyle(.plain)
        .disabled(api.cloudRoundRunning)
        .padding(.top, 22)
    }

    /// The dialog's destructive button: says what it deletes when edits are
    /// waiting, so nobody taps "Sign out" and loses them unawares.
    /// `unsent` nil: the count could not be read, which is not "nothing".
    /// The Settings PIN field, only while no Mac key is pinned and the phone
    /// is not waiting on a move or "Pair again" (#3149 Fable, 1).
    static func showsPinField(keyPinned: Bool, moveUnproven: Bool, needsPairAgain: Bool) -> Bool {
        !keyPinned && !moveUnproven && !needsPairAgain
    }

    static func signOutLabel(unsent: Int?) -> String {
        guard let unsent, unsent > 0 else { return L10n.tr("settings.unpair") }
        return L10n.count("settings.unpair.delete_n", unsent)
    }

    static func signOutMessage(unsent: Int?, held: Int = 0) -> String {
        let what = L10n.tr("settings.unpair.footer")
        guard let unsent else { return what + "\n\n" + L10n.tr("settings.unpair.unsent_unknown") }
        return unsent > 0 ? what + "\n\n" + L10n.count("settings.unpair.unsent", unsent) + heldLine(held) : what
    }

    /// Of the edits a Sign out deletes, those handed to the owner on the Mac
    /// and not decided yet (item 12, frame 339:60): their own line.
    static func heldLine(_ held: Int) -> String {
        held > 0 ? "\n" + L10n.count("settings.unpair.held", held) : ""
    }

    private func testConnection() async {
        isTesting = true
        defer { isTesting = false }
        do {
            let status = try await api.validatePairing()
            testOK = true
            testResult = L10n.format("pair.verify.ok", status.queued)
            await health.refresh()
        } catch {
            testOK = false
            testResult = ErrorWords.say(error)
        }
    }
}

/// Khayt Cloud: how this phone keeps in step when the Mac is elsewhere.
struct SettingsCloudPage: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @State private var showCloudSignIn = false
    @State private var comparingShops = false
    @State private var cloudSyncing = false
    /// A phone with no Mac leaving the shop: asked first (frame 333:2).
    @State private var confirmLeave = false
    @State private var unsentAtLeave: Int? = 0

    var body: some View {
        SettingsPage {
            VStack(spacing: 0) {
                if let session = api.cloud {
                    SettingsPieces.row(L10n.tr("cloud.shop")) { SettingsPieces.value(session.shopId) }
                    SettingsPieces.row(L10n.tr("cloud.role")) { SettingsPieces.value(session.role) }
                    if let mark = api.lastSync {
                        SettingsPieces.row(L10n.tr("cloud.last_sync")) {
                            SettingsPieces.value(L10n.format(mark.route == .cloud ? "cloud.via_cloud" : "cloud.via_mac", mark.at.formatted(Date.FormatStyle(date: .omitted, time: .shortened).locale(L10n.locale).gregorian())))
                        }
                    }
                    if let problem = api.cloudProblem {
                        Text(problem)
                            .font(.khayt(12.5, relativeTo: .footnote))
                            .foregroundStyle(KhaytDesign.attention)
                            .padding(.horizontal, 16).padding(.vertical, 10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .overlay(alignment: .bottom) { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
                    }
                    if api.cloudQuestion != nil {
                        Button { comparingShops = true } label: {
                            SettingsPieces.row(L10n.tr("cloud.ask.compare")) {
                                Image(systemName: "chevron.forward").font(.caption.weight(.semibold))
                            }
                            .foregroundStyle(KhaytDesign.brand)
                        }
                        .buttonStyle(.plain)
                    }
                    if api.cloudNeedsSignIn {
                        Button { showCloudSignIn = true } label: {
                            SettingsPieces.row(L10n.tr("cloud.sign_in_again")) {
                                SettingsStateChip(state: .needsSignIn)
                                Image(systemName: "chevron.forward").font(.caption.weight(.semibold))
                            }
                            .foregroundStyle(KhaytDesign.brand)
                        }
                        .buttonStyle(.plain)
                    }
                    Button {
                        Task {
                            cloudSyncing = true
                            await api.syncThroughCloud(byHand: true)
                            cloudSyncing = false
                        }
                    } label: {
                        SettingsPieces.row(L10n.tr("cloud.sync_now")) {
                            if cloudSyncing { ProgressView() }
                        }
                        .foregroundStyle(KhaytDesign.brand)
                    }
                    .buttonStyle(.plain)
                    .disabled(cloudSyncing)
                    Button {
                        // With no Mac paired the cloud is this phone's only link to
                        // the shop: signing out leaves it, book and all, so it asks.
                        // Paired with a Mac too, the book stays for the Mac.
                        if api.cloudSignOutLeavesShop {
                            Task {
                                unsentAtLeave = await api.unsentBeforeSignOut()
                                confirmLeave = true
                            }
                        } else {
                            api.signOutOfCloud()
                        }
                    } label: {
                        SettingsPieces.row(L10n.tr("cloud.sign_out"), last: true) { EmptyView() }
                    }
                    .buttonStyle(.plain)
                    .disabled(cloudSyncing || api.cloudRoundRunning)
                } else {
                    Button { showCloudSignIn = true } label: {
                        SettingsPieces.row(L10n.tr("cloud.sign_in"), last: true) { SettingsPieces.chevron }
                    }
                    .buttonStyle(.plain)
                }
            }
            .card()
            .padding(.top, 12)
            SettingsPieces.foot(L10n.tr(api.cloud == nil ? "cloud.footer.off" : "cloud.footer.on"))
        }
        .settingsPageTitle(L10n.tr("cloud.title"))
        .sheet(isPresented: $showCloudSignIn) { CloudSignInSheet() }
        .sheet(isPresented: $comparingShops) { CloudSignInSheet(comparing: true) }
        .confirmationDialog(L10n.tr("cloud.leave.title"), isPresented: $confirmLeave, titleVisibility: .visible) {
            Button(SettingsMacPage.signOutLabel(unsent: unsentAtLeave), role: .destructive) { api.leaveCloud(saidItWipes: true) }
        } message: {
            Text(Self.leaveMessage(unsent: unsentAtLeave, held: api.heldAtSignOut) + api.moneyListedLine)
        }
        #if DEBUG
        .onAppear {
            // `-KhaytLeaveCloudShot 3`: the dialog with 3 edits unsent (frame 333:2).
            let n = UserDefaults.standard.integer(forKey: "KhaytLeaveCloudShot")
            if n > 0 { unsentAtLeave = n; confirmLeave = true }
        }
        #endif
    }

    static func leaveMessage(unsent: Int?, held: Int = 0) -> String {
        let what = L10n.tr("cloud.leave.message")
        guard let unsent else { return what + "\n\n" + L10n.tr("cloud.leave.unsent_unknown") }
        return unsent > 0 ? what + "\n\n" + L10n.count("cloud.leave.unsent", unsent) + SettingsMacPage.heldLine(held) : what
    }
}

// MARK: - About

/// What this phone holds, collection by collection, and the way to what its
/// syncs last did (`DiagnosticsSheet`).
struct SettingsDiagnosticsPage: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @State private var showSheet = false

    var body: some View {
        SettingsPage {
            SettingsPieces.eyebrow(L10n.tr("settings.holds"))
            holdsCard
            if let line = omittedLine {
                SettingsPieces.foot(line)
            }
            Button { showSheet = true } label: {
                SettingsPieces.row(L10n.tr("settings.diag.syncs"), last: true) { SettingsPieces.chevron }
            }
            .buttonStyle(.plain)
            .card()
            .padding(.top, 20)
        }
        .settingsPageTitle(L10n.tr("diag.title"))
        .sheet(isPresented: $showSheet) { DiagnosticsSheet() }
    }

    /// A windowed collection reads "200 / 3,140" in the attention colour:
    /// the phone has the newest, not all.
    @ViewBuilder
    private var holdsCard: some View {
        let rows: [(String, String)] = [
            ("printLog", L10n.tr("tab.orders")), ("clients", L10n.tr("tab.clients")),
            ("inventory", L10n.tr("tab.inventory")), ("machines", L10n.tr("tab.machines")),
            ("waitingList", L10n.tr("intake.title")),
        ]
        if let scope = api.bookScope {
            let shown = rows.filter { scope.collections[$0.0] != nil }
            VStack(spacing: 0) {
                ForEach(Array(shown.enumerated()), id: \.offset) { i, row in
                    let held = scope.collections[row.0]!
                    SettingsPieces.row(row.1, last: i == shown.count - 1) {
                        Text(held.whole || held.available == nil
                             ? held.sent.formatted(.number.locale(L10n.locale))
                             : "\(held.sent.formatted(.number.locale(L10n.locale))) / \(held.available!.formatted(.number.locale(L10n.locale)))")
                            .font(.khayt(14, .medium, relativeTo: .subheadline).monospacedDigit())
                            .foregroundStyle(held.whole ? KhaytDesign.ink : KhaytDesign.attention)
                            .environment(\.layoutDirection, .leftToRight)
                    }
                }
            }
            .card()
        } else {
            Text(L10n.tr("connection.live_only"))
                .font(.khayt(13, relativeTo: .footnote))
                .foregroundStyle(KhaytDesign.note)
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .card()
        }
    }

    /// "Not sent: expenses, print files, products…" — the collections the
    /// book left on the Mac, named in the shop's language where the app knows
    /// the name, and plainly where it does not.
    private var omittedLine: String? {
        guard let omitted = api.bookScope?.omitted, !omitted.isEmpty else { return nil }
        let names = omitted.map { key -> String in
            let k = "book.collection.\(key)"
            let t = L10n.tr(k)
            if t != k { return t }
            return key.replacingOccurrences(of: "([a-z])([A-Z])", with: "$1 $2", options: .regularExpression).lowercased()
        }
        return L10n.format("settings.not_sent", ListFormatter.localizedString(byJoining: names))
    }
}

/// "Simple" or "Professional", beside the shop's name: a neutral chip, read
/// only. The mode is set on the Mac; the phone has no switch.
struct ShopModeBadge: View {
    let mode: ShopMode
    var body: some View {
        let word = L10n.tr(mode.badgeKey)
        HStack(spacing: 5) {
            Circle().fill(KhaytDesign.note).frame(width: 6, height: 6)
            Text(word)
                .font(.khayt(12.5, .medium, relativeTo: .caption))
                .foregroundStyle(KhaytDesign.ink)
                .lineLimit(1)
        }
        .padding(.horizontal, 10).padding(.vertical, 5)
        .background(KhaytDesign.sunk, in: Capsule())
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L10n.format("mode.badge.a11y", word))
    }
}
