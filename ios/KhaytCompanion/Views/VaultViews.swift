import SwiftUI
import UIKit
import UniformTypeIdentifiers
import KhaytCore

/// Khayt Vault (signed frame 290:117): the shop's sealed files, from
/// Library's toolbar. See `Services/PhoneVault.swift`.
struct VaultView: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @State private var state: PhoneVaultState?
    @State private var query = ""
    @State private var signingIn = false
    @State private var showLinks = false
    @State private var openFile: PhoneVaultFile?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                switch state {
                case nil:
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                case .signedOut?:
                    note(L10n.tr("vault.signed_out")) {
                        Button(L10n.tr("cloud.sign_in")) { signingIn = true }
                            .font(.khayt(15, .semibold, relativeTo: .body))
                    }
                case .off?:
                    note(L10n.tr("vault.off"), action: { EmptyView() })
                case .problem(let why)?:
                    note(why, action: { EmptyView() })
                case .ready(let used, let limit, let files)?:
                    usage(used: used, limit: limit, count: files.count)
                    let shown = Self.filter(files, query)
                    if files.isEmpty {
                        note(L10n.tr("vault.empty"), action: { EmptyView() })
                    } else if shown.isEmpty {
                        note(L10n.format("vault.no_match", query.trimmingCharacters(in: .whitespaces)), action: { EmptyView() })
                    } else {
                        VStack(spacing: 0) {
                            ForEach(Array(shown.enumerated()), id: \.element.id) { i, file in
                                if i > 0 { Divider().overlay(KhaytDesign.hairline) }
                                NavigationLink { VaultFilePage(file: file) } label: { row(file) }
                                    .buttonStyle(.plain)
                            }
                        }
                        .card()
                    }
                }
            }
            .padding(16)
        }
        .background(KhaytDesign.ground.ignoresSafeArea())
        .navigationTitle(L10n.tr("vault.title"))
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: Text(L10n.tr("vault.search")))
        .toolbar {
            if case .ready? = state {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showLinks = true } label: { Image(systemName: "link") }
                        .accessibilityLabel(L10n.tr("vault.links.title"))
                }
            }
        }
        .navigationDestination(isPresented: $showLinks) { VaultLinksPage(files: files) }
        .navigationDestination(item: $openFile) { VaultFilePage(file: $0) }
        .sheet(isPresented: $signingIn, onDismiss: { Task { state = await api.vaultState() } }) { CloudSignInSheet() }
        .task {
            state = await api.vaultState()
            #if DEBUG
            // `-KhaytVaultOpen file|link|links`: a page, for screenshots.
            switch UserDefaults.standard.string(forKey: "KhaytVaultOpen") {
            case "file"?, "link"?: openFile = files.first
            case "links"?: showLinks = true
            default: break
            }
            #endif
        }
        .refreshable { state = await api.vaultState() }
    }

    private var files: [PhoneVaultFile] { if case .ready(_, _, let f)? = state { return f }; return [] }

    nonisolated static func filter(_ files: [PhoneVaultFile], _ query: String) -> [PhoneVaultFile] {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return files }
        let keep = Set(SettingsSearch.matches(q, in: files.map { (id: $0.id, labels: [$0.name, $0.folder]) }))
        return files.filter { keep.contains($0.id) }
    }

    private func usage(used: Int, limit: Int, count: Int) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(L10n.tr("vault.sealed")).font(.khayt(12.5, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
            Text(L10n.format("vault.usage", Self.bytes(used), Self.bytes(limit), count))
                .font(.khayt(13.5, .medium, relativeTo: .subheadline)).foregroundStyle(KhaytDesign.ink)
            ProgressView(value: limit > 0 ? min(1, Double(used) / Double(limit)) : 0).tint(KhaytDesign.attention)
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .leading).card()
    }

    private func row(_ file: PhoneVaultFile) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(file.name).font(.khayt(14.5, .medium, relativeTo: .subheadline)).foregroundStyle(KhaytDesign.ink).lineLimit(2)
                Text(Self.subline(file)).font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
            }
            Spacer(minLength: 8)
            Text(Self.bytes(file.size)).font(.khayt(13, .semibold, relativeTo: .footnote).monospacedDigit()).foregroundStyle(KhaytDesign.note)
            Image(systemName: "chevron.forward").font(.system(size: 12, weight: .semibold)).foregroundStyle(KhaytDesign.note)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 14).frame(minHeight: 56).contentShape(Rectangle())
    }

    nonisolated static func subline(_ file: PhoneVaultFile) -> String {
        var parts: [String] = []
        if !file.folder.isEmpty { parts.append(file.folder) }
        parts.append(L10n.format(file.versions.count == 1 ? "vault.versions.one" : "vault.versions", file.versions.count))
        if let day = file.updatedAt.flatMap({ DueDateParser.display(String($0.prefix(10))) }) { parts.append(day) }
        return parts.joined(separator: " · ")
    }

    nonisolated static func bytes(_ n: Int) -> String {
        // In the app's own locale, so an Arabic phone reads the same digits as everywhere else here.
        Int64(n).formatted(.byteCount(style: .file).locale(L10n.locale))
    }

    private func note<A: View>(_ text: String, @ViewBuilder action: () -> A) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(text).font(.khayt(13.5, relativeTo: .subheadline)).foregroundStyle(KhaytDesign.note)
                .fixedSize(horizontal: false, vertical: true)
            action()
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading).card()
    }
}

/// One file: its versions, Save to Files, and a share link (frame 290:117 · B).
struct VaultFilePage: View {
    @EnvironmentObject private var api: KhaytAPIClient
    let file: PhoneVaultFile
    @State private var chosen: Int?
    @State private var saving = false
    @State private var saved: URL?
    /// The page has gone: a download that finishes later is deleted at once.
    @State private var gone = false
    @State private var problem: String?
    @State private var linking = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text([file.folder, VaultView.bytes(file.size)].filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.khayt(13.5, relativeTo: .subheadline)).foregroundStyle(KhaytDesign.note)
                Text(L10n.tr("vault.versions.title").uppercased())
                    .font(.khayt(10.5, .bold, relativeTo: .caption2)).khaytTracking(1.05).foregroundStyle(KhaytDesign.note)
                VStack(spacing: 0) {
                    ForEach(Array(file.versions.enumerated()), id: \.element.id) { i, v in
                        if i > 0 { Divider().overlay(KhaytDesign.hairline) }
                        Button { chosen = v.version } label: {
                            HStack(spacing: 12) {
                                Image(systemName: (chosen ?? file.head) == v.version ? "largecircle.fill.circle" : "circle")
                                    .foregroundStyle(KhaytDesign.brand)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(L10n.format("vault.version", v.version)).font(.khayt(14.5, .medium, relativeTo: .subheadline))
                                        .foregroundStyle(KhaytDesign.ink)
                                    if let day = v.createdAt.flatMap({ DueDateParser.display(String($0.prefix(10))) }) {
                                        Text(day).font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
                                    }
                                }
                                Spacer(minLength: 8)
                                if v.version == file.head {
                                    Text(L10n.tr("vault.current")).font(.khayt(12.5, .semibold, relativeTo: .caption)).foregroundStyle(KhaytDesign.done)
                                }
                            }
                            .padding(.horizontal, 14).frame(minHeight: 52).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .card()
                if let problem { V2Note(text: problem, tone: KhaytDesign.late) }
                if let saved {
                    ShareLink(item: saved) {
                        Label(L10n.tr("vault.share_file"), systemImage: "square.and.arrow.up")
                            .font(.khayt(17, .semibold, relativeTo: .headline)).foregroundStyle(KhaytDesign.onBrand)
                            .frame(maxWidth: .infinity, minHeight: 58)
                            .background(KhaytDesign.brand, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                    }
                } else {
                    V2PrimaryButton(title: L10n.tr("vault.save"), busy: saving, disabled: file.row == nil) { Task { await save() } }
                }
                Button { linking = true } label: {
                    Text(L10n.tr("vault.share_link")).font(.khayt(15, .semibold, relativeTo: .body)).frame(maxWidth: .infinity, minHeight: 46)
                }
                if file.row == nil { V2Note(text: L10n.tr("vault.sample")) }
            }
            .padding(16)
        }
        .background(KhaytDesign.ground.ignoresSafeArea())
        .navigationTitle(file.name)
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $linking) { VaultLinkSheet(file: file).presentationDetents([.medium, .large]) }
        .onChange(of: chosen) { _, _ in ShopTraces.removeDownloadFolder(holding: saved); saved = nil }
        .onAppear { gone = false }
        .onDisappear { gone = true; ShopTraces.removeDownloadFolder(holding: saved); saved = nil }
        #if DEBUG
        .task {
            // `-KhaytVaultOpen link`: the link sheet, for screenshots.
            if UserDefaults.standard.string(forKey: "KhaytVaultOpen") == "link" {
                try? await Task.sleep(for: .milliseconds(800)); linking = true
            }
        }
        #endif
    }

    private func save() async {
        guard !saving else { return }
        saving = true; defer { saving = false }
        problem = nil
        do {
            let version = chosen ?? file.head
            let url = try await api.vaultDownload(file, version: version)
            // Left, or another version chosen, while it downloaded: not kept.
            guard !gone, version == chosen ?? file.head else { ShopTraces.removeDownloadFolder(holding: url); return }
            saved = url
            CompanionHaptics.success()
        } catch {
            problem = error.localizedDescription
            CompanionHaptics.warning()
        }
    }
}

/// A private link to one file (frame 290:117 · C, D).
struct VaultLinkSheet: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    let file: PhoneVaultFile

    @State private var days: Int? = 7
    @State private var downloads: Int? = 5
    @State private var usePassword = false
    @State private var password = ""
    @State private var busy = false
    @State private var problem: String?
    @State private var made: VaultLink?
    @State private var copied = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(file.name).font(.khayt(13.5, relativeTo: .subheadline)).foregroundStyle(KhaytDesign.note)
                    if made != nil { ready } else { form }
                }
                .padding(16)
            }
            .background(KhaytDesign.ground.ignoresSafeArea())
            .navigationTitle(L10n.tr(made == nil ? "vault.link.title" : "vault.link.ready"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } } }
        }
    }

    @ViewBuilder private var form: some View {
        V2FieldCard {
            V2Field(label: L10n.tr("vault.link.expires")) {
                Picker(L10n.tr("vault.link.expires"), selection: $days) {
                    Text(L10n.tr("vault.link.days1")).tag(Int?.some(1))
                    Text(L10n.tr("vault.link.days7")).tag(Int?.some(7))
                    Text(L10n.tr("vault.link.days30")).tag(Int?.some(30))
                    Text(L10n.tr("vault.link.never")).tag(Int?.none)
                }
                .pickerStyle(.segmented)
            }
            V2Field(label: L10n.tr("vault.link.downloads")) {
                Picker(L10n.tr("vault.link.downloads"), selection: $downloads) {
                    Text(verbatim: "1").tag(Int?.some(1)); Text(verbatim: "5").tag(Int?.some(5)); Text(verbatim: "10").tag(Int?.some(10))
                    Text(L10n.tr("vault.link.any")).tag(Int?.none)
                }
                .pickerStyle(.segmented)
            }
            V2Field(label: L10n.tr("vault.link.password"), last: true) {
                Toggle(L10n.tr("vault.link.password.hint"), isOn: $usePassword).tint(KhaytDesign.brand)
                    .font(.khayt(14, relativeTo: .subheadline))
                if usePassword {
                    SecureField(L10n.tr("vault.link.password"), text: $password).textContentType(.newPassword)
                    if !password.isEmpty, !VaultCrypto.linkPasswordOk(password) {
                        Text(L10n.format("vault.err.weak_password", VaultCrypto.linkPasswordMinimum))
                            .font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.late)
                    }
                }
            }
        }
        if let problem { V2Note(text: problem, tone: KhaytDesign.late) }
        if file.row == nil { V2Note(text: L10n.tr("vault.sample")) }
        V2PrimaryButton(title: L10n.tr("vault.link.create"), busy: busy,
                        disabled: file.row == nil || (usePassword && !VaultCrypto.linkPasswordOk(password))) {
            Task { await create() }
        }
    }

    @ViewBuilder private var ready: some View {
        V2Note(text: L10n.tr("vault.link.ready.note"))
        V2PrimaryButton(title: L10n.tr(copied ? "vault.link.copied" : "vault.link.copy")) {
            if let made { VaultLinksPage.copySecret(made.url); copied = true; CompanionHaptics.success() }
        }
        Button {
            if let made, let url = VaultLinksPage.whatsApp(made) {
                // No WhatsApp on this phone: the link is copied instead, never
                // opened as a web page (that would send its secret to a server).
                openURL(url) { opened in
                    if !opened { VaultLinksPage.copySecret(made.url); copied = true }
                }
            }
        } label: {
            Text(L10n.tr("vault.link.whatsapp")).font(.khayt(15, .semibold, relativeTo: .body)).frame(maxWidth: .infinity, minHeight: 46)
        }
    }

    private func create() async {
        guard !busy else { return }
        busy = true; defer { busy = false }
        problem = nil
        do {
            made = try await api.makeVaultLink(file, options: KhaytAPIClient.vaultLinkOptions(
                expiresInDays: days, maxDownloads: downloads, password: usePassword ? password : nil))
            password = ""
            CompanionHaptics.success()
        } catch {
            problem = error.localizedDescription
            CompanionHaptics.warning()
        }
    }
}

/// Every link the shop made (frame 290:117 · E).
struct VaultLinksPage: View {
    @EnvironmentObject private var api: KhaytAPIClient
    let files: [PhoneVaultFile]
    @State private var links: [PhoneVaultLink]?
    @State private var problem: String?
    @State private var copiedId: String?
    @State private var confirming: PhoneVaultLink?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let problem { V2Note(text: problem, tone: KhaytDesign.late) }
                if let links {
                    if links.isEmpty {
                        V2Note(text: L10n.tr("vault.links.none"))
                    } else {
                        VStack(spacing: 0) {
                            ForEach(Array(links.enumerated()), id: \.element.id) { i, link in
                                if i > 0 { Divider().overlay(KhaytDesign.hairline) }
                                row(link)
                            }
                        }
                        .card()
                    }
                } else {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 30)
                }
            }
            .padding(16)
        }
        .background(KhaytDesign.ground.ignoresSafeArea())
        .navigationTitle(L10n.tr("vault.links.title"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        // As the Mac's Revoke: asked first, because it cannot be undone.
        .confirmationDialog(L10n.tr("vault.links.turn_off.title"),
                            isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
                            titleVisibility: .visible, presenting: confirming) { link in
            Button(L10n.tr("vault.links.turn_off"), role: .destructive) { Task { await turnOff(link) } }
            Button(L10n.tr("common.cancel"), role: .cancel) {}
        } message: { _ in
            Text(L10n.tr("vault.links.turn_off.explain"))
        }
    }

    private func load() async {
        do {
            links = try await api.vaultLinkList(names: Dictionary(files.map { ($0.fileId, $0.name) }, uniquingKeysWith: { a, _ in a }))
        } catch {
            problem = error.localizedDescription; links = []
        }
    }

    private func row(_ link: PhoneVaultLink) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(link.names.joined(separator: ", ")).font(.khayt(14.5, .medium, relativeTo: .subheadline)).foregroundStyle(KhaytDesign.ink)
                Text(Self.subline(link)).font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            if !Self.mayTurnOff(link) {
                Text(L10n.tr("vault.links.ended")).font(.khayt(13, .semibold, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
            } else {
                // Every live link can be turned off here, the one this phone
                // just made included (review Dec 2, #2863 MED-1).
                HStack(spacing: 14) {
                    if link.madeHere {
                        Button(L10n.tr(copiedId == link.grantId ? "vault.link.copied" : "vault.links.copy")) { Task { await copy(link) } }
                    }
                    Button(L10n.tr("vault.links.turn_off"), role: .destructive) { confirming = link }
                }
                .font(.khayt(13, .semibold, relativeTo: .footnote))
                .buttonStyle(.borderless)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
    }

    /// A link still live in the cloud (or half-made, which may be) can be turned off.
    nonisolated static func mayTurnOff(_ link: PhoneVaultLink) -> Bool { link.state == "ok" }

    nonisolated static func subline(_ link: PhoneVaultLink) -> String {
        var parts: [String] = []
        if let max = link.maxDownloads { parts.append(L10n.format("vault.links.used_of", link.used, max)) }
        else { parts.append(L10n.format("vault.links.used", link.used)) }
        switch link.state {
        case "used-up": parts.append(L10n.tr("vault.links.used_up"))
        case "expired": parts.append(L10n.tr("vault.links.expired"))
        case "revoked", "disabled": parts.append(L10n.tr("vault.links.off"))
        default:
            if let day = link.expiresAt.flatMap({ DueDateParser.display(String($0.prefix(10))) }) { parts.append(L10n.format("vault.links.expires", day)) }
        }
        parts.append(L10n.tr(link.halfMade ? "vault.links.half_made"
                             : link.madeHere ? "vault.links.made_here" : "vault.links.made_elsewhere"))
        return parts.joined(separator: " · ")
    }

    private func copy(_ link: PhoneVaultLink) async {
        guard let made = await api.vaultLink(link.grantId) else { problem = L10n.tr("vault.err.other_device"); return }
        Self.copySecret(made.url)
        copiedId = link.grantId
        CompanionHaptics.success()
    }

    private func turnOff(_ link: PhoneVaultLink) async {
        do { try await api.turnOffVaultLink(link.grantId); await load() } catch { problem = error.localizedDescription }
    }

    /// WhatsApp with the link as the message; the link is spelt out only here.
    /// THE APP'S OWN SCHEME, NEVER `wa.me`, as on the Mac: a
    /// `https://wa.me/?text=…` link is a web request, so the secret would sit in
    /// a URL sent to a web server whenever the app does not take the link.
    static func whatsApp(_ link: VaultLink) -> URL? {
        var unreserved = CharacterSet.alphanumerics
        unreserved.insert(charactersIn: "-._~")
        guard let text = link.url.addingPercentEncoding(withAllowedCharacters: unreserved) else { return nil }
        return URL(string: "whatsapp://send?text=" + text)
    }

    /// A link is a key to the files: copied for this phone only (never to the
    /// owner's other devices through Universal Clipboard), and gone from the
    /// pasteboard after five minutes, as the Mac marks its copy concealed and
    /// transient.
    static func copySecret(_ url: String, now: Date = Date()) {
        UIPasteboard.general.setItems([[UTType.plainText.identifier: url]],
                                      options: [.localOnly: true, .expirationDate: now.addingTimeInterval(300)])
    }
}
