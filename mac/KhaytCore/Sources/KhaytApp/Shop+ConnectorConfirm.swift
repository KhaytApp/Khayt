import Foundation
import SwiftUI
import KhaytCore

/// Each computer confirms before its own first send (v1.1, gap 3; Figma
/// 283:221 B and E). The shop's consent is the book's; THIS Mac's yes is its
/// own, kept in its preferences (never the book), as the grant's canonical
/// form (`KhaytPluginManifest.grantCanonical`, the iPhone's rule since v1). A
/// grant that asks for more reads differently, so every device asks again.
///
/// Dev Hub (a): NOTHING leaves an unconfirmed Mac — a button asks first; an
/// event waits in the outbox without spending a try and, after 48 h, shows as
/// failed "Not sent: this computer wasn't confirmed"; refresh does not run.
/// Installing or agreeing on this Mac is this Mac's yes, given there and then.
extension Shop {
    nonisolated static let connectorConfirmedKey = "KhaytConnectorConfirmed"

    /// A connector's grant, in the form every device confirms.
    func connectorCanonical(_ entry: JSONValue) async -> String {
        ConnectorOutbox.grantCanonical(Self.object(entry)["granted"] ?? .null)
    }

    /// Whether THIS Mac has confirmed what the connector now sends. A
    /// developer connector lives on this Mac only and was agreed here.
    func connectorConfirmed(_ entry: JSONValue) async -> Bool {
        guard let id = Shop.plainString(Self.object(entry)["id"]) else { return false }
        if isDevConnector(id) { return true }
        let canonical = await connectorCanonical(entry)
        guard !canonical.isEmpty else { return false }
        let mine = devConnectorDefaults.dictionary(forKey: Self.connectorConfirmedKey) as? [String: String] ?? [:]
        return mine[id] == canonical
    }

    /// This Mac says yes to what the connector sends now.
    func confirmConnector(_ entry: JSONValue) async {
        guard let id = Shop.plainString(Self.object(entry)["id"]) else { return }
        let canonical = await connectorCanonical(entry)
        guard !canonical.isEmpty else { return }
        var mine = devConnectorDefaults.dictionary(forKey: Self.connectorConfirmedKey) as? [String: String] ?? [:]
        mine[id] = canonical
        devConnectorDefaults.set(mine, forKey: Self.connectorConfirmedKey)
        devConnectorsRev += 1
        // What waited for this yes goes now, not when its hold runs out.
        await releaseHeldConnectorEvents(id)
        await retryDueConnectorEvents()
    }

    /// Every event held for `id` becomes due now (`withHeldDue`). One write,
    /// and only when something is held.
    func releaseHeldConnectorEvents(_ id: String) async {
        // lock: system — making the shop's own held events due, after this Mac's yes
        guard let build = source.build else { return }
        let outbox = settingsDict["pluginOutbox"] ?? .array([])
        let now = StoreWriter.iso(Date())
        guard ConnectorOutbox.withHeldDue(outbox, id: id, nowIso: now) != outbox else { return }
        do {
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                var settings = Self.settings(root)
                settings["pluginOutbox"] = ConnectorOutbox.withHeldDue(settings["pluginOutbox"] ?? .array([]), id: id, nowIso: now)
                root["settings"] = .object(settings)
            }
            await load(source)
        } catch {
            return
        }
    }

    func forgetConnectorConfirmation(_ id: String) {
        var mine = devConnectorDefaults.dictionary(forKey: Self.connectorConfirmedKey) as? [String: String] ?? [:]
        guard mine.removeValue(forKey: id) != nil else { return }
        devConnectorDefaults.set(mine, forKey: Self.connectorConfirmedKey)
    }

    /// The live entry behind a button, when this Mac has NOT confirmed it yet
    /// — the sheet to show before the press. Nil: press away.
    func connectorNeedingConfirmation(_ entryId: String) async -> JSONValue? {
        guard let entry = await liveConnectors().first(where: { Self.object($0)["id"] == .string(entryId) }) else { return nil }
        return await connectorConfirmed(entry) ? nil : entry
    }

    /// An event this Mac may not send yet: kept in the outbox without spending
    /// a try (`withHeld`), looked at again only when its 48 h run out (one
    /// write, #3020 review); then failed `not_confirmed`, never dropped.
    func holdConnectorEvent(_ item: ConnectorQueued) async {
        // lock: system — keeping an event the shop's own action raised, unsent, until this Mac is confirmed
        if isDevConnector(item.id) { return }
        guard let build = source.build else { return }
        do {
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                var settings = Self.settings(root)
                let held = ConnectorOutbox.withHeld(settings["pluginOutbox"] ?? .array([]), item: item.json,
                                                    nowMs: Date().timeIntervalSince1970 * 1000)
                settings["pluginOutbox"] = held.list
                root["settings"] = .object(settings)
            }
            await load(source)
        } catch {
            return
        }
    }

    /// "Agreed on 2 Dec · version 1.1.1" — `ext.grantedAt` as the shop's LOCAL
    /// day; the version alone for an entry agreed before v1.1 recorded when.
    @MainActor
    static func agreedLine(_ entry: JSONValue, words: Words, timeZone: TimeZone = .current) -> String {
        let version = Shop.plainString(object(entry)["version"]) ?? ""
        let ext = object(object(entry)["ext"])
        guard let at = Shop.plainString(ext["grantedAt"]),
              let date = (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(at))
                ?? (try? Date.ISO8601FormatStyle().parse(at)) else {
            return words.callIt("plg.what_agreed", ["version": .string(version)])
        }
        var day = Date.FormatStyle.dateTime.day().month(.abbreviated).year()
        day.timeZone = timeZone
        day.calendar = .book
        return words.callIt("plg.agreed_on", ["date": .string(words.say(date, day)), "version": .string(version)])
    }
}

/// Frame B: before the FIRST send from this Mac (a button press), or from the
/// row's Confirm… (frame E): what goes where, the maker's links, once per
/// computer. `send` runs the press after the yes; nil for confirm only.
struct ConnectorFirstSendSheet: View {
    let shop: Shop
    let entry: JSONValue
    let name: String
    let send: (() async -> Void)?

    @Environment(\.dismiss) private var dismiss
    @State private var offer: ConnectorOffer?
    @State private var working = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(shop.words.callIt("plg.first_title", ["name": .string(name)])).font(.headline)
            Text(shop.words.callIt("plg.first_lead", ["name": .string(name)])).font(.callout)
                .fixedSize(horizontal: false, vertical: true)
            if let offer {
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        // The same rows as "What it sends", keys and all (#3010
                        // review): what this Mac is about to agree to send.
                        ForEach(ConnectorWhatItSendsSheet.hostLines(offer, words: shop.words), id: \.host) { row in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(row.host).font(.body.monospaced().weight(.medium))
                                if row.fields.isEmpty && row.keys.isEmpty {
                                    Text(shop.words.callIt("plg.consent_link_only")).font(.callout).foregroundStyle(.secondary)
                                } else {
                                    ForEach(row.fields, id: \.self) { f in Text("• " + f).font(.callout) }
                                    ForEach(row.keys, id: \.self) { k in
                                        Label(shop.words.callIt("mac.plg_sends_key", ["name": .string(k)]), systemImage: "key")
                                            .font(.callout)
                                    }
                                }
                            }
                            .padding(10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Khayt.recessed, in: RoundedRectangle(cornerRadius: 10))
                        }
                    }
                }
                .frame(maxHeight: 240)
                ConnectorPolicyLinks(shop: shop, name: offer.name, links: offer.policies)
            } else {
                ProgressView().controlSize(.small)
            }
            Text(shop.words.callIt("plg.first_once", ["name": .string(name)]))
                .font(.caption).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer()
                Button(shop.words.callIt("common.cancel")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt(send == nil ? "plg.first_confirm" : "plg.first_send")) {
                    working = true
                    Task {
                        await shop.confirmConnector(entry)
                        await send?()
                        working = false
                        dismiss()
                    }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(working || offer == nil)
            }
        }
        .padding(20)
        .frame(width: 460)
        .task {
            let manifest = Shop.object(entry)["manifest"] ?? .null
            let id = Shop.plainString(Shop.object(entry)["id"]) ?? ""
            offer = await shop.makeConnectorOffer(manifest, id: id, reviewer: nil, dev: false)
        }
    }
}
