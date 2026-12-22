import SwiftUI
import KhaytCore

/// Storefronts and payment systems, for the market the shop sells in.
///
/// ── WHAT A MAC-ONLY SHOP COULD NOT DO ─────────────────────────────────────
///
/// Connect a store at all. Khayt's cloud serves an import route per platform —
/// paste it into Salla or Shopify as an order webhook and new orders arrive in
/// Order requests — and a feed route that publishes the catalogue back. Both
/// URLs were built and shown only by `renderer/settings.js`, so a shop keeping
/// its book on this app had the cloud, had the shop id, and had no way to find
/// out what to paste.
///
/// ── AND WHY THE LIST IS CURATED RATHER THAN COMPLETE ──────────────────────
///
/// `lib/integrations-registry.js` holds a handful of storefronts and payment
/// systems per market. Not every platform in the world: the ones a shop in that
/// market is actually likely to be on. A Riyadh shop is shown Salla, Zid and
/// Mada rather than a scroll of two hundred entries it has to search, and the
/// market can still be switched — a shop selling into two of them exists, which
/// is exactly why saving must not switch the other one off.
struct IntegrationsPane: View {
    let shop: Shop
    @AppStorage(LiveActivityPush.optInKey) private var liveActivities = false
    /// The portal trial (`PortalTrialLine`), asked by the Form.
    @State private var portalGate: KhaytEngine.PortalTrialGate?

    /// The provider settings as the directory edits them.
    struct Draft: Equatable {
        /// Provider id → (on, the shop's own pay link).
        var providers: [String: PayProvider] = [:]

        struct PayProvider: Equatable {
            var enabled = false
            var payLink = ""
        }

        @MainActor static func read(_ settings: [String: JSONValue]) -> Draft {
            guard case .object(let map)? = settings["paymentProviders"] else { return Draft() }
            var out: [String: PayProvider] = [:]
            for (id, value) in map {
                guard case .object(let cfg) = value else { continue }
                out[id] = PayProvider(enabled: Shop.plainBool(cfg["enabled"]) ?? false,
                                      payLink: Shop.plainString(cfg["payLink"]) ?? "")
            }
            return Draft(providers: out)
        }

        /// EVERY provider, not the ones on screen.
        ///
        /// The directory shows one market at a time, and a shop selling into two
        /// has providers configured outside the visible list. Sending only what
        /// is drawn would look like a complete answer to the merge in
        /// `settings-edit.js` — which is why that merge keeps what it holds, and
        /// why this sends the whole map rather than relying on it to.
        func form() -> [String: JSONValue] {
            var map: [String: JSONValue] = [:]
            for (id, p) in providers {
                map[id] = .object(["enabled": .bool(p.enabled), "payLink": .string(p.payLink)])
            }
            return ["paymentProviders": .object(map)]
        }
    }

    @State private var draft = Draft()
    @State private var original = Draft()
    @State private var market: String?
    @State private var markets: [KhaytEngine.MarketChoice] = []
    @State private var showing: KhaytEngine.IntegrationMarket?
    @State private var copied: String?

    /// The market being looked at: where the shop SELLS until it picks one.
    ///
    /// It used to be the interface language, and those are different
    /// questions. A Riyadh shop running this app in English opened on the
    /// United States market — Shopify and Stripe instead of Salla, Zid, Mada,
    /// STC Pay and Tabby — while its own book said `country: "SA"`, its
    /// currency was SAR and its invoices carried a ZATCA QR.
    ///
    /// `home` is the shared rule's answer, resolved once the book is read; the
    /// language remains the fallback for a shop that has not said where it is.
    /// Either way the picker is still there, because a shop selling into two
    /// markets exists.
    private var viewing: String { market ?? home ?? shop.words.language }

    /// Where the shop sells, as the shared rule reads its book.
    @State private var home: String?

    /// Where this Mac signs in, in the menu's own words, so the hint cannot
    /// name an item that has been renamed.
    static func cloudHint(_ words: Words) -> String {
        let step = words.language == "ar" ? " ◂ " : " ▸ "
        let place = words.callIt("mac.menu_book") + step + words.callIt("mac.cloud_sign_in") + "\u{2026}"
        return words.callIt("mac.integ_cloud_hint", ["where": .string(place)])
    }

    var body: some View {
        VStack(spacing: 0) {
            Form {
                // Updates the shared outbox owes that only the desktop app runs
                // (webhooks, filament deductions, status pages): left for it,
                // never dropped, and said here (#2964).
                if shop.owedForDesktop > 0 {
                    Section {
                        Label(shop.words.callIt("mac.owed_for_desktop", ["n": .number(Double(shop.owedForDesktop))]),
                              systemImage: "tray.full")
                            .font(TypeScale.body())
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Section {
                    Picker(shop.words.callIt("integ.market"),
                           selection: Binding(get: { viewing }, set: { market = $0 })) {
                        ForEach(markets) { Text($0.title).tag($0.id) }
                    }
                }

                Section(shop.words.callIt("integ.storefronts")) {
                    if !shop.cloudConnected {
                        // The links are cloud routes and there is nothing to
                        // build one from. Said once, here, rather than as a
                        // disabled button on every row.
                        // NAMING THE REAL PLACE. The shared hint says
                        // "Settings → Cloud", which is the other app's pane —
                        // this Mac has none, and signs in from the Book menu.
                        Text(Self.cloudHint(shop.words))
                            .font(TypeScale.body()).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    ForEach(showing?.storefronts ?? []) { store in
                        StorefrontRow(shop: shop, store: store, copied: $copied)
                    }
                }

                // Proves an import came from the shop's own store, so the
                // cloud trusts its payment status. Cloud routes, so only once
                // the book is connected.
                if shop.cloudConnected {
                    ImportKeySection(shop: shop)
                    // Where the shop stands on the portal trial — only when
                    // there is one to show (`isTrialVisible`: started, or over).
                    PortalTrialLine(shop: shop, gate: portalGate)
                }

                // This Mac's own choice, OFF until the shop turns it on: the
                // printers' progress posted to Khayt Cloud for the iPhone's
                // Live Activities (LiveActivityPush). Not in the book.
                Section(shop.words.callIt("mac.la_section")) {
                    Toggle(shop.words.callIt("mac.la_toggle"), isOn: $liveActivities)
                    Text(shop.words.callIt("mac.la_hint"))
                        .font(TypeScale.body()).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }

                Section(shop.words.callIt("integ.payments")) {
                    ForEach(showing?.payments ?? []) { system in
                        VStack(alignment: .leading, spacing: 4) {
                            Toggle(system.name, isOn: enabled(system.id))
                            // The shop's own link, with {amount} put in by the
                            // invoice. Only worth asking for once the provider
                            // is on — an address for a service nobody uses is a
                            // field that can only be wrong.
                            if draft.providers[system.id]?.enabled == true {
                                TextField("", text: payLink(system.id),
                                          prompt: Text(shop.words.callIt("integ.pay_link_ph")))
                                    .textFieldStyle(.roundedBorder)
                                    .font(TypeScale.body())
                            }
                        }
                    }
                }

                // How the shop sends email, on the page where the rest of
                // reaching a customer lives. It saves ITSELF rather than
                // through the bar below, for the reason the templates do and
                // one more: two of its fields are sealed secrets, which have
                // to be encrypted at the moment of saving and never held in a
                // draft that a revert could write back.
                EmailSettings(shop: shop)

                // Which summary the shop gets by email: the KPI email this Mac
                // sends on its schedule, Khayt Cloud's weekly one, both or
                // neither. Below the mail settings it sends through.
                EmailSummarySettings(shop: shop)

                // And where the shop's own alerts go. Same defect as the email
                // settings above: this app has always SENT Telegram and never
                // been able to be set up for it.
                TelegramSettings(shop: shop)

                // And the customer's updates sent FOR the shop, through its
                // own WhatsApp Business account. Saves itself: a sealed token.
                WhatsAppBusinessSettings(shop: shop)

                // Texts through the shop's own SMS provider — Twilio, Unifonic
                // or its webhook — the desktop's `smsConfig`. Saves itself.
                SmsSettings(shop: shop)

                // A second way to reach a phone: ntfy, with no bot to set up.
                NtfySettings(shop: shop)

                // Which carriers the shop ships with, and the secret each signs
                // its status updates with. Saves itself, for the same reason.
                CarrierSettings(shop: shop)

                // Telling other software: the outgoing webhooks with their
                // delivery log, the signed event webhook, and paid invoices
                // pushed to the accounting system. Each saves itself.
                WebhookSettings(shop: shop)
                EventWebhookSettings(shop: shop)
                AccountingSyncSettings(shop: shop)

                // Connectors: other services, reached through a manifest Khayt
                // signed, with the shop's consent field by field. Saves itself:
                // the entry goes in the book, the keys in this Mac's Keychain.
                // Hidden until v1 goes live with /privacy (ConnectorsSwitch).
                if ConnectorsSwitch.isOn() {
                    ConnectorSettings(shop: shop)
                }

                // The shop's own messages, on the page where the rest of
                // reaching a customer lives. They are a COLLECTION rather than
                // a setting, so they save on their own rather than through the
                // bar below — a template written and then reverted with the
                // payment links would be a surprise.
                Section { TemplatesSection(shop: shop) }

                if let copied {
                    Section { Text(copied).font(TypeScale.body()).foregroundStyle(Khayt.done) }
                }
            }
            .formStyle(.grouped)
            // Loaded HERE, on a view that is always drawn, and handed down: a .task on the child's
            // `Group { if … }` never ran while the `if` was false, which it always was before the load,
            // so the section never appeared (TaskOnEmptyViewTests; measured in TaskAnchorTests).
            .task(id: shop.settingsValue) {
                var cloud: [String: JSONValue] = [:]
                if case .object(let c)? = shop.settingsDict["cloud"] { cloud = c }
                portalGate = try? await shop.engine?.portalTrialGate(cloud: cloud, now: Date())
            }
            SaveBar(shop: shop, dirty: draft != original,
                    save: { Task { await shop.saveSettings(draft.form(), opened: original.form()); reset() } },
                    revert: { draft = original })
        }
        .task(id: shop.settingsValue) {
            reset()
            // Asked of the book, every time the book changes: a shop that sets
            // its country in Settings → Business should find this directory
            // showing its own market afterwards, without relaunching.
            home = try? await shop.engine?.integrationMarketFor(
                country: Shop.plainString(shop.settingsDict["country"]) ?? "",
                currency: Shop.plainString(shop.settingsDict["currency"]) ?? "",
                language: shop.words.language)
        }
        .task(id: shop.words.language) {
            markets = (try? await shop.engine?.integrationMarkets(in: shop.words.language)) ?? []
        }
        .task(id: viewing) {
            showing = try? await shop.engine?.integrationMarket(viewing)
        }
    }

    private func reset() { original = .read(shop.settingsDict); draft = original }

    private func enabled(_ id: String) -> Binding<Bool> {
        Binding(
            get: { draft.providers[id]?.enabled ?? false },
            set: { on in
                var p = draft.providers[id] ?? Draft.PayProvider()
                p.enabled = on
                draft.providers[id] = p
            }
        )
    }

    private func payLink(_ id: String) -> Binding<String> {
        Binding(
            get: { draft.providers[id]?.payLink ?? "" },
            set: { link in
                var p = draft.providers[id] ?? Draft.PayProvider()
                p.payLink = link
                draft.providers[id] = p
            }
        )
    }
}

/// One storefront, and what the shop can take away from it.
private struct StorefrontRow: View {
    let shop: Shop
    let store: KhaytEngine.Storefront
    @Binding var copied: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline) {
                Text(store.name).font(TypeScale.body(weight: .medium))
                Spacer()
                Text(directions).font(TypeScale.caption()).foregroundStyle(.secondary)
            }
            if shop.cloudConnected {
                HStack(spacing: 8) {
                    if store.importsOrders {
                        Button(shop.words.callIt("integ.copy_import")) {
                            Task { await copyLink(feed: false) }
                        }
                    }
                    if store.publishesCatalogue {
                        Button(shop.words.callIt("integ.copy_feed")) {
                            Task { await copyLink(feed: true) }
                        }
                    }
                    // A platform with no webhook UI needs the CODE as well as
                    // the URL. Handing it only a link is handing it a URL with
                    // nowhere to paste it.
                    if store.needsSubscriberCode {
                        Button(shop.words.callIt("integ.copy_subscriber")) {
                            Task { await copySubscriber() }
                        }
                    }
                }
                .buttonStyle(.link)
                .font(TypeScale.body())
            }
        }
        .padding(.vertical, 2)
    }

    private var directions: String {
        store.dir.map {
            $0 == "in" ? shop.words.callIt("integ.import")
                       : shop.words.callIt("integ.publish")
        }.joined(separator: " · ")
    }

    private func copyLink(feed: Bool) async {
        guard let engine, let cloud = shop.cloudAddress else { return }
        let url = feed
            ? try? await engine.storefrontFeedURL(cloud: cloud.url, shopId: cloud.shopId, platform: store.id)
            : try? await engine.storefrontImportURL(cloud: cloud.url, shopId: cloud.shopId, platform: store.id)
        guard let url else { return }
        put(url)
        copied = feed
            ? shop.words.callIt("integ.feed_copied")
            : shop.words.callIt("integ.import_copied")
    }

    private func copySubscriber() async {
        guard let engine, let cloud = shop.cloudAddress,
              let url = try? await engine.storefrontImportURL(
                cloud: cloud.url, shopId: cloud.shopId, platform: store.id),
              let source = try? await engine.medusaSubscriber(importURL: url) else { return }
        put(source)
        // The shared string already names the file and where it goes —
        // `medusaSubscriberPath()` is there for a caller that needs the path
        // itself, and repeating it here would be the same sentence twice.
        copied = shop.words.callIt("integ.subscriber_copied")
    }

    private var engine: KhaytEngine? { shop.engine }

    private func put(_ text: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }
}

/// "N days left in your portal trial", or that it has ended. Nothing during
/// beta, for a subscriber, or before the first publish starts the clock.
struct PortalTrialLine: View {
    let shop: Shop
    /// Asked by `IntegrationsPane` (see there for why not here).
    let gate: KhaytEngine.PortalTrialGate?

    var body: some View {
        Group {
            if let s = gate?.state, s.state == "active" || s.state == "expired" {
                Section {
                    Text(s.state == "expired"
                         ? shop.words.callIt("trial.portal_over")
                         : shop.words.callIt("trial.portal_left", ["n": .number(s.daysLeft ?? 0)]))
                        .foregroundStyle(s.state == "expired" ? Khayt.late : Color.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }
}
