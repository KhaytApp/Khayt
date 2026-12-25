import SwiftUI
import UniformTypeIdentifiers
import KhaytCore

/// Settings ▸ Integrations ▸ Connectors: the connectors this shop installed,
/// each one's state and keys, and installing one from a file Khayt signed.
///
/// The words are the desktop's (`plg.*`, nine languages), so the two apps
/// describe a connector — and what it sends — in the same sentences.
struct ConnectorSettings: View {
    let shop: Shop

    @State private var rows: [ConnectorRow] = []
    @State private var importing = false
    /// The open-file panel is for a `.khaytplugin` (developer mode), not a signed file.
    @State private var importingDev = false
    @AppStorage(DevConnectors.modeKey) private var devMode = false
    /// The hidden setting that shows the switch (`DevConnectors.revealKey`).
    @AppStorage(DevConnectors.revealKey) private var revealDev = false
    @State private var result: String?
    @State private var keys: [String: [String: String]] = [:]
    @State private var removing: ConnectorRow?
    /// The installed connector whose "What it sends" is open.
    @State private var whatItSends: ConnectorRow?
    /// Connectors this Mac has not confirmed (v1.1, gap 3), and the one whose
    /// Confirm… is open.
    @State private var unconfirmed: Set<String> = []
    @State private var confirming: ConnectorRow?
    /// Settings being typed, per connector: key → text ("true"/"" for a box).
    @State private var drafts: [String: [String: String]] = [:]
    /// The update sheet, opened only from Review update.
    @State private var reviewing: ConnectorUpdateReview?
    /// Each connector's turned-down events (`ConnectorFailedEvents`), by plugin id.
    @State private var failed: [String: [ConnectorFailedEvents.Item]] = [:]
    private struct FailedAsk: Equatable { let settings: JSONValue; let ids: [String] }

    private var mayWrite: Bool { shop.lockAllows("settings", "edit") && shop.source.build != nil }

    var body: some View {
        Section(shop.words.callIt("plg.title")) {
            Text(shop.words.callIt("plg.hint")).font(TypeScale.body()).foregroundStyle(.secondary)
            if rows.isEmpty {
                Text(shop.words.callIt("plg.none")).foregroundStyle(.secondary)
            }
            ForEach(rows) { row in connector(row) }
            HStack {
                Button(shop.words.callIt("plg.install")) { importingDev = false; importing = true }
                if devMode {
                    Button(shop.words.callIt("plg.dev_load")) { importingDev = true; importing = true }
                }
                if let result { Text(result).font(TypeScale.body()).foregroundStyle(.secondary) }
                Spacer()
            }
            // Developers only (item 25): shown when the hidden setting is on,
            // or while developer mode itself is on so it can be turned off.
            if revealDev || devMode || DevConnectors.revealed() {
                Toggle(shop.words.callIt("plg.dev_mode"), isOn: $devMode)
                Text(shop.words.callIt("plg.dev_hint")).font(TypeScale.caption()).foregroundStyle(.secondary)
            }
        }
        .disabled(!mayWrite)
        // Loaded HERE, on a view that is always drawn, and handed down: a .task on the child's
        // `Group { if … }` never ran while the `if` was false, which it always was before the load,
        // so the section never appeared (TaskOnEmptyViewTests; measured in TaskAnchorTests).
        .task(id: FailedAsk(settings: shop.settingsValue, ids: rows.map(\.id))) {
            var all: [String: [ConnectorFailedEvents.Item]] = [:]
            for id in rows.map(\.id) { all[id] = await shop.failedConnectorEvents(pluginId: id) }
            failed = all
        }
        .fileImporter(isPresented: $importing,
                      allowedContentTypes: importingDev ? Self.devTypes : [.json]) { picked in
            guard case .success(let url) = picked else { return }
            let dev = importingDev
            Task { result = await offer(url, dev: dev) }
        }
        .shopSheet(item: Binding(get: { shop.connectorOffer }, set: { if $0 == nil { shop.connectorOffer = nil } })) { offer in
            ConnectorConsentSheet(shop: shop, offer: offer) { said in
                result = said
                Task { await reload() }
            }
        }
        .shopSheet(item: $reviewing) { review in
            ConnectorUpdateSheet(shop: shop, review: review) { said in
                result = said
                Task { await reload() }
            }
        }
        .confirmationDialog(
            removing.map { shop.words.callIt("plg.remove_q").replacingOccurrences(of: "{name}", with: $0.name) } ?? "",
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } })
        ) {
            Button(shop.words.callIt("plg.remove"), role: .destructive) {
                guard let row = removing else { return }
                Task {
                    await shop.removeConnector(row.id)
                    result = shop.words.callIt("plg.removed")
                    await reload()
                }
            }
        }
        .shopSheet(item: $confirming) { row in
            if let entry = shop.anyConnectorEntry(row.id) {
                ConnectorFirstSendSheet(shop: shop, entry: entry, name: row.name, send: nil)
            }
        }
        .shopSheet(item: $whatItSends) { row in
            ConnectorWhatItSendsSheet(shop: shop, entry: shop.anyConnectorEntry(row.id), name: row.name, id: row.id)
        }
        .task(id: shop.settingsValue) { await reload() }
        .onChange(of: shop.devConnectorsRev) { Task { await reload() } }
        .onChange(of: devMode) { Task { await reload() } }
    }

    /// A `.khaytplugin`, or the plain `.json` it was written as.
    static var devTypes: [UTType] {
        [UTType(filenameExtension: DevConnectors.fileExtension, conformingTo: .json), .json].compactMap { $0 }
    }

    @ViewBuilder
    private func connector(_ row: ConnectorRow) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(row.name).font(TypeScale.body(weight: .medium))
                Text(row.version).font(TypeScale.caption()).foregroundStyle(.secondary)
                if row.update.waiting != nil {
                    Text(shop.words.callIt("plg.update_waiting"))
                        .font(TypeScale.caption(weight: .medium))
                        .foregroundStyle(Khayt.pending)
                        .padding(.horizontal, 7).padding(.vertical, 2)
                        .background(Khayt.pendingWash, in: Capsule())
                }
                Spacer()
                Text(shop.words.callIt("plg.state_" + row.state))
                    .font(TypeScale.caption())
                    .foregroundStyle(row.state == "on" ? Khayt.done : row.state == "off" ? Khayt.note : Khayt.attention)
            }
            if row.dev {
                Label(shop.words.callIt("plg.dev_badge"), systemImage: "exclamationmark.triangle")
                    .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
            }
            // Not confirmed on this Mac yet (v1.1, Figma 283:221 E): nothing
            // leaves it, events wait — and one press confirms.
            if unconfirmed.contains(row.id), row.state == "on" {
                HStack(spacing: 10) {
                    Text(shop.words.callIt("plg.hold_row"))
                        .font(TypeScale.caption(weight: .medium)).foregroundStyle(Khayt.attention)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer()
                    Button(shop.words.callIt("plg.hold_confirm")) { confirming = row }
                        .controlSize(.small)
                }
                .padding(8)
                .background(Khayt.recessed, in: RoundedRectangle(cornerRadius: 8))
            }
            // When it last sent from this Mac, and what it sends, read-only
            // (v1.1, Figma 283:221 C/D).
            HStack(spacing: 10) {
                Text(Shop.lastSentText(shop.connectorLastSent(row.id), words: shop.words))
                    .font(TypeScale.caption(weight: .medium)).foregroundStyle(.secondary)
                Spacer()
                if row.state != "invalid" {
                    Button(shop.words.callIt("plg.what_it_sends")) { whatItSends = row }
                        .controlSize(.small)
                }
            }
            if let w = row.update.withdrawn {
                Text(shop.words.callIt("plg.upd_revoked", ["v": .string(w.version)]) + (w.reason.isEmpty ? "" : " " + w.reason))
                    .font(TypeScale.caption()).foregroundStyle(Khayt.late)
            }
            if let from = row.update.updatedFrom {
                Text(shop.words.callIt("plg.upd_updated_note", ["from": .string(from), "to": .string(row.version)]))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
            } else if let gone = row.update.revertWithdrawn {
                Text(shop.words.callIt("plg.upd_revert_withdrawn", ["v": .string(gone)]))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
            }
            // Events this connector's service turned down: kept, with its words,
            // until the shop retries or dismisses them (`withFailed`).
            ConnectorFailedEvents(shop: shop, items: failed[row.id] ?? []) {
                failed[row.id] = await shop.failedConnectorEvents(pluginId: row.id)
            }
            if row.state == "on" || row.state == "off" {
                if row.keysMissing {
                    Text(shop.words.callIt("plg.keys_missing")).font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                }
                ForEach(row.secrets) { secret in
                    SecureField(secret.label, text: keyBinding(row.id, secret.name),
                                prompt: Text(secret.held ? "••••••••" : shop.words.callIt("plg.secret_ph")))
                        .textFieldStyle(.roundedBorder)
                }
            }
            if row.state == "on" || row.state == "off", !row.settings.isEmpty {
                ForEach(row.settings) { st in setting(row, st) }
                HStack(spacing: 12) {
                    Button(shop.words.callIt("common.save")) {
                        Task {
                            let draft = drafts[row.id] ?? [:]
                            var texts: [String: String] = [:], ticks: [String: Bool] = [:]
                            for st in row.settings {
                                guard let v = draft[st.key] else { continue }
                                if st.type == "bool" { ticks[st.key] = v == "true" } else { texts[st.key] = v }
                            }
                            if await shop.saveConnectorSettings(row.id, texts, ticks: ticks) {
                                drafts[row.id] = nil
                                result = shop.words.callIt("plib.saved")
                                await reload()
                            }
                        }
                    }
                    .disabled((drafts[row.id] ?? [:]).isEmpty)
                    if let missing = row.settings.first(where: { $0.required && $0.value.isEmpty }) {
                        Text(shop.words.callIt("plg.err_setting", ["name": .string(missing.label)]))
                            .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                    }
                    Spacer()
                }
                .font(TypeScale.body())
            }
            HStack(spacing: 12) {
                if !row.secrets.isEmpty, row.state == "on" || row.state == "off" {
                    Button(shop.words.callIt("plg.save_keys")) {
                        Task {
                            if await shop.saveConnectorKeys(row.id, keys[row.id] ?? [:]) {
                                keys[row.id] = nil
                                result = shop.words.callIt("plg.keys_saved")
                                await reload()
                            }
                        }
                    }
                    .disabled((keys[row.id] ?? [:]).values.allSatisfy { $0.trimmingCharacters(in: .whitespaces).isEmpty })
                }
                if row.update.waiting != nil {
                    Button(shop.words.callIt("plg.review_update")) {
                        Task { reviewing = await shop.connectorUpdateReview(row.id) }
                    }
                    .buttonStyle(.borderedProminent)
                }
                if let back = row.update.revertTo {
                    Button(shop.words.callIt("plg.upd_revert", ["v": .string(back)])) {
                        Task {
                            result = await shop.revertConnectorUpdate(row.id)
                            await reload()
                        }
                    }
                }
                if row.state == "on" || row.state == "off" {
                    // While withdrawn the entry is off whatever the shop chose;
                    // the button says what the shop chose (kept for the fix).
                    let on = row.update.switchedOn ?? (row.state == "on")
                    Button(shop.words.callIt(on ? "plg.turn_off" : "plg.turn_on")) {
                        Task {
                            await shop.setConnector(row.id, enabled: !on)
                            await reload()
                        }
                    }
                }
                if row.state == "paused", let manifest = manifest(row.id) {
                    // Asks for more than was agreed: show it again and ask.
                    Button(shop.words.callIt("plg.review_agree")) {
                        Task { result = await offer(manifest, dev: row.dev) }
                    }
                }
                Button(shop.words.callIt("plg.remove"), role: .destructive) { removing = row }
                    .buttonStyle(.link)
                    .foregroundStyle(Khayt.late)
                Spacer()
            }
            .font(TypeScale.body())
        }
        .padding(.vertical, 2)
    }

    @ViewBuilder
    private func setting(_ row: ConnectorRow, _ st: ConnectorRow.Setting) -> some View {
        let text = Binding<String>(get: { drafts[row.id]?[st.key] ?? st.value },
                                   set: { drafts[row.id, default: [:]][st.key] = $0 })
        let title = st.required ? "\(st.label) (\(shop.words.callIt("common.required")))" : st.label
        switch st.type {
        case "bool":
            Toggle(title, isOn: Binding(get: { text.wrappedValue == "true" }, set: { text.wrappedValue = $0 ? "true" : "" }))
        case "enum":
            Picker(title, selection: text) {
                Text("").tag("")
                ForEach(st.options, id: \.value) { Text($0.label).tag($0.value) }
            }
        default:
            TextField(title, text: text, prompt: Text(st.label))
                .textFieldStyle(.roundedBorder)
        }
    }

    private func keyBinding(_ id: String, _ name: String) -> Binding<String> {
        Binding(get: { keys[id]?[name] ?? "" }, set: { keys[id, default: [:]][name] = $0 })
    }

    private func manifest(_ id: String) -> JSONValue? {
        shop.anyConnectorEntry(id).map { Shop.object($0)["manifest"] ?? .null }
    }

    private func offer(_ url: URL, dev: Bool) async -> String? {
        let opened = url.startAccessingSecurityScopedResource()
        defer { if opened { url.stopAccessingSecurityScopedResource() } }
        // A manifest is small; anything big is not one.
        guard let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 256 * 1024,
              let data = try? Data(contentsOf: url) else { return shop.words.callIt("plg.err_invalid") }
        return await shop.offerConnector(data, dev: dev)
    }

    private func offer(_ manifest: JSONValue, dev: Bool) async -> String? {
        guard let data = try? JSONEncoder().encode(manifest) else { return shop.words.callIt("plg.err_invalid") }
        return await shop.offerConnector(data, dev: dev)
    }

    private func reload() async {
        rows = await shop.connectorRows()
        var waiting = Set<String>()
        for row in rows {
            guard let entry = shop.anyConnectorEntry(row.id), !(await shop.connectorConfirmed(entry)) else { continue }
            waiting.insert(row.id)
        }
        unconfirmed = waiting
    }
}

/// What a connector will send, and where, before it is installed: one row per
/// address with the fields that go there and the kind of data each is.
struct ConnectorConsentSheet: View {
    /// "Updates version 1.0.0 …" when this installs over a version the shop
    /// already has, nil for a first install or the same version again.
    static func updatesLine(_ offer: ConnectorOffer, words: Words) -> String? {
        guard let from = offer.replacing, !from.isEmpty, from != offer.version else { return nil }
        return words.callIt("plg.consent_updates", ["from": .string(from)])
    }

    let shop: Shop
    let offer: ConnectorOffer
    let done: (String?) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var installing = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .firstTextBaseline) {
                Text(offer.name).font(TypeScale.title(weight: .semibold))
                Text(offer.version).foregroundStyle(.secondary)
                Spacer()
                if offer.dev {
                    Label(shop.words.callIt("plg.dev_badge"), systemImage: "exclamationmark.triangle")
                        .font(TypeScale.body()).foregroundStyle(Khayt.attention)
                } else {
                    Label(shop.words.callIt("plg.reviewed_by_khayt"), systemImage: "checkmark.seal")
                        .font(TypeScale.body()).foregroundStyle(Khayt.done)
                }
            }
            if offer.dev {
                Text(shop.words.callIt("plg.dev_warning")).font(TypeScale.body()).foregroundStyle(Khayt.attention)
            }
            // Installing over a version the shop has: say so, or the sheet
            // reads like a first install (Lamha 1.0.0 → 1.1.1, Nov 10).
            if let line = Self.updatesLine(offer, words: shop.words) {
                Text(line).font(TypeScale.body()).foregroundStyle(.secondary)
            }
            ConnectorPolicyLinks(shop: shop, name: offer.name, links: offer.policies)
            Text(shop.words.callIt("plg.consent_lead")).font(TypeScale.body())
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(offer.rows) { row in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(row.host).font(TypeScale.body().monospaced().weight(.medium))
                            if row.fields.isEmpty {
                                Text(shop.words.callIt("plg.consent_link_only")).font(TypeScale.body()).foregroundStyle(.secondary)
                            } else {
                                ForEach(row.fields, id: \.self) { f in
                                    Text("• " + f).font(TypeScale.body())
                                }
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(minHeight: 120, maxHeight: 320)
            if !offer.scopes.isEmpty {
                Text(shop.words.callIt("plg.consent_scopes") + ": "
                     + offer.scopes.map { shop.words.callIt("plg.scope." + $0) }.joined(separator: ", "))
                    .font(TypeScale.body())
            }
            if let line = offer.refreshLine {
                Label(line, systemImage: "arrow.triangle.2.circlepath").font(TypeScale.body())
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text(shop.words.callIt("plg.consent_keys_here")).font(TypeScale.caption()).foregroundStyle(.secondary)
            HStack {
                Spacer()
                Button(shop.words.callIt("common.cancel")) { shop.connectorOffer = nil; dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("plg.agree_install")) {
                    installing = true
                    Task {
                        let said = await shop.installOfferedConnector()
                        installing = false
                        done(said)
                        dismiss()
                    }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(installing)
            }
        }
        .padding(20)
        .frame(width: 480)
    }
}

/// Connectors stay hidden from shops until v1 ships on all three apps the same
/// day as the /privacy page that describes them. The desktop's switch is
/// `KHAYT_CONNECTORS=1`; the Mac takes the same variable, or
/// `defaults write <bundle id> KhaytConnectors -bool YES` for a build opened
/// from Finder. Remove this gate on launch day.
enum ConnectorsSwitch {
    nonisolated static func isOn(environment: [String: String] = ProcessInfo.processInfo.environment,
                                 defaults: UserDefaults = .standard) -> Bool {
        environment["KHAYT_CONNECTORS"] == "1" || defaults.bool(forKey: "KhaytConnectors")
    }
}

/// The events a connector's service turned down (`success: false`), each with
/// what the service said, Retry and Dismiss. Never retried on their own: the
/// same request would be turned down the same way until the shop fixes why.
struct ConnectorFailedEvents: View {
    typealias Item = (delivery: String, event: String, orderId: String, at: String, message: String)
    let shop: Shop
    /// Loaded by `ConnectorSettings` (see there for why not here).
    let items: [Item]
    let reload: @MainActor () async -> Void

    var body: some View {
        Group {
            if !items.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text(shop.words.callIt("plg.failed_title")).font(TypeScale.caption(weight: .semibold))
                        .foregroundStyle(Khayt.attention)
                    ForEach(items, id: \.delivery) { item in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.event + " · " + item.orderId).font(TypeScale.caption())
                                Text(item.message.isEmpty ? shop.words.callIt("plg.failed_nomsg")
                                     : item.message == "not_confirmed" ? shop.words.callIt("plg.not_confirmed_failed") : item.message == Shop.noPriceYet ? shop.noPriceText(item.orderId) : item.message)
                                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            Spacer()
                            Button(shop.words.callIt("plg.failed_retry")) {
                                Task { await shop.retryFailedConnectorEvent(delivery: item.delivery); await reload() }
                            }
                            Button(shop.words.callIt("plg.failed_dismiss")) {
                                Task { await shop.dismissFailedConnectorEvent(delivery: item.delivery); await reload() }
                            }
                        }
                        .controlSize(.small)
                    }
                }
            }
        }
    }
}

/// The connector update sheet (Figma 70:284; the desktop's is 52:2434, from
/// it). Opened only from Review update. What is NEW comes first, host by
/// host, each line tagged; what the shop already agreed to after, quieter.
/// "Not now" changes nothing: the installed version keeps running and the
/// badge stays. "Agree and update" is the default button; nothing is accepted
/// for the shop, and there is no timer. The order is `sheetFor`'s, the words
/// the desktop's (`plg.upd_*`), so both apps say the same thing.
struct ConnectorUpdateSheet: View {
    let shop: Shop
    let review: ConnectorUpdateReview
    let done: (String?) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var agreeing = false

    private var sheet: KhaytEngine.PluginUpdateSheet { review.sheet }
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text(review.name).font(TypeScale.title(weight: .semibold))
                Text(sheet.to).foregroundStyle(.secondary)
                Spacer()
                if review.reviewed {
                    Label(shop.words.callIt("plg.reviewed_by_khayt"), systemImage: "checkmark")
                        .font(TypeScale.body()).foregroundStyle(Khayt.done)
                }
            }
            Text(shop.words.callIt("plg.upd_updates", ["v": .string(sheet.from)]))
                .font(TypeScale.body()).foregroundStyle(.secondary)
            if sheet.asksMore {
                Text(shop.words.callIt("plg.upd_asks_more")).fixedSize(horizontal: false, vertical: true)
            }
            ScrollView {
                ConnectorUpdateLists(shop: shop, review: review)
            }
            .frame(minHeight: 140, maxHeight: 380)
            Text(shop.words.callIt("plg.upd_footer", ["v": .string(sheet.from)]))
                .font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer()
                Button(shop.words.callIt("plg.upd_not_now")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("plg.upd_agree")) {
                    agreeing = true
                    Task {
                        let said = await shop.agreeConnectorUpdate(review.id)
                        agreeing = false
                        done(said)
                        dismiss()
                    }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(agreeing)
            }
        }
        .padding(20)
        .frame(width: 480)
    }

}

/// The sheet's two lists: New in this version (tagged, on the steel wash) and
/// Already agreed (quieter). Its own view so a snapshot can draw it: an
/// `ImageRenderer` leaves a ScrollView's contents blank.
struct ConnectorUpdateLists: View {
    let shop: Shop
    let review: ConnectorUpdateReview

    private var sheet: KhaytEngine.PluginUpdateSheet { review.sheet }
    private var hasNew: Bool { !sheet.fresh.isEmpty || !sheet.scopes.isEmpty || sheet.refresh > 0 }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if hasNew {
                VStack(alignment: .leading, spacing: 8) {
                    label("plg.upd_new_head", [:])
                    ForEach(sheet.fresh) { host in hostRows(host, fresh: true) }
                    if !sheet.scopes.isEmpty {
                        HStack(spacing: 6) {
                            Text(shop.words.callIt("plg.consent_scopes") + ": "
                                 + sheet.scopes.map { shop.words.callIt("plg.scope." + $0) }.joined(separator: ", "))
                            tag("new")
                        }
                    }
                    if sheet.refresh > 0 {
                        HStack(spacing: 6) {
                            Text(shop.words.callIt("plg.upd_refresh", ["n": .string(String(Int(saturating: sheet.refresh)))]))
                            tag("new")
                        }
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Khayt.pendingWash, in: RoundedRectangle(cornerRadius: 10))
            }
            if !sheet.agreed.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    label("plg.upd_agreed_head", ["v": .string(sheet.from)])
                    ForEach(sheet.agreed) { host in hostRows(host, fresh: false) }
                }
                .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func label(_ key: String, _ args: [String: JSONValue]) -> some View {
        Text(shop.words.callIt(key, args))
            .textCase(.uppercase)
            .font(TypeScale.caption().monospaced())
            .foregroundStyle(.secondary)
    }

    @ViewBuilder
    private func hostRows(_ host: KhaytEngine.PluginUpdateSheet.Host, fresh: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            // A host is Latin whatever the language: it reads left to right.
            Text(host.host).font(TypeScale.body(weight: .medium))
                .environment(\.layoutDirection, .leftToRight)
            ForEach(host.items, id: \.self) { item in
                HStack(spacing: 6) {
                    Text("• " + shop.connectorUpdateItemName(item, manifest: review.manifest))
                    if fresh, let t = item.tag { tag(t) }
                }
                .font(TypeScale.body())
            }
        }
    }

    private func tag(_ which: String) -> some View {
        Text(shop.words.callIt(which == "new" ? "plg.upd_tag_new" : "plg.upd_tag_new_place"))
            .font(TypeScale.caption(weight: .medium))
            .foregroundStyle(Khayt.pending)
            .padding(.horizontal, 6).padding(.vertical, 1)
            .background(Color.primary.opacity(0.06), in: Capsule())
    }
}


/// "How Lamha handles what it receives: Privacy policy ↗ · Terms ↗" — the
/// maker's own pages, above what a connector sends (v1.1, Figma 283:221 A).
/// A manifest signed before the fields existed says its maker gave none,
/// rather than being refused (Dev Hub, Dec 4). Links open in the browser.
struct ConnectorPolicyLinks: View {
    let shop: Shop
    let name: String
    let links: KhaytEngine.PolicyLinks?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let links, links.given {
                Text(shop.words.callIt("plg.policy_lead", ["name": .string(name)]))
                    .font(TypeScale.body(weight: .medium)).foregroundStyle(.secondary)
                HStack(spacing: 14) {
                    if let url = links.privacy.flatMap(Self.https) {
                        Link(shop.words.callIt("plg.policy_privacy") + " \u{2197}", destination: url)
                    }
                    if let url = links.terms.flatMap(Self.https) {
                        Link(shop.words.callIt("plg.policy_terms") + " \u{2197}", destination: url)
                    }
                }
                .font(TypeScale.body(weight: .medium))
            } else {
                Text(shop.words.callIt("plg.policy_none"))
                    .font(TypeScale.body()).foregroundStyle(.secondary)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Khayt.recessed, in: RoundedRectangle(cornerRadius: 10))
    }

    /// Only an https page is ever opened — the lib checked it, and this is
    /// the second lock on the same door.
    static func https(_ s: String) -> URL? {
        guard let url = URL(string: s), url.scheme == "https", url.host != nil else { return nil }
        return url
    }
}
