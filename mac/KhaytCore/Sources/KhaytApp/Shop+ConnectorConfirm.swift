import Foundation
import CryptoKit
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
    /// Where this Mac keeps its yeses: book × connector → the grant it said
    /// yes to and when (#3020 review 13). "2": the v1 store, keyed by connector
    /// alone, let one book's yes cover another book's same connector; it is
    /// not read, so each book asks once.
    nonisolated static let connectorConfirmedKey = "KhaytConnectorConfirmed2"
    nonisolated static let connectorConfirmedOldKey = "KhaytConnectorConfirmed"
    /// The most yeses kept across every book, newest first.
    nonisolated static let connectorConfirmedKept = 200

    /// This SHOP, as the key's first half (#3020 re-review, Dev Hub's rule,
    /// shared with the desktop): `connectorShopKey` — the cloud shop when the
    /// book is signed in, else the book's own `settings.bookId` — hashed, so
    /// preferences hold no shop id or address. '' while the book has neither:
    /// nothing is confirmed then, and the first yes gives it a `bookId`. Not
    /// the path: every book on this Mac lives at the same one.
    var connectorBookKey: String {
        let key = ConnectorOutbox.connectorShopKey(.object(settingsDict))
        guard !key.isEmpty else { return "" }
        return SHA256.hash(data: Data(key.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    func connectorConfirmedKey(_ id: String) -> String { connectorBookKey + "|" + id }

    /// Gives the book its `settings.bookId` when it has no shop identity yet:
    /// once, a lowercase UUID, only where there is none (or only junk), never
    /// over a real one (`StoreWriter.keepBookId` holds it from then on).
    func ensureConnectorShopKey() async -> Bool {
        // lock: system — the book's own id, written once, for this Mac's yes to a connector
        if !connectorBookKey.isEmpty { return true }
        guard let build = source.build else { return false }
        do {
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                var settings = Self.settings(root)
                guard ConnectorOutbox.connectorShopKey(.object(settings)).isEmpty else { return }
                settings["bookId"] = .string(UUID().uuidString.lowercased())
                root["settings"] = .object(settings)
            }
            await load(source)
        } catch {
            return false
        }
        return !connectorBookKey.isEmpty
    }

    var connectorYeses: [String: [String: Any]] {
        devConnectorDefaults.dictionary(forKey: Self.connectorConfirmedKey) as? [String: [String: Any]] ?? [:]
    }

    /// A connector's grant, in the form every device confirms.
    func connectorCanonical(_ entry: JSONValue) async -> String {
        ConnectorOutbox.grantCanonical(Self.object(entry)["granted"] ?? .null)
    }

    /// Whether THIS Mac, for THIS book, has said yes to what the connector now
    /// sends: its grant asks for no more than the one confirmed (`grantWithin`
    /// — an update that narrows keeps the yes, one that widens asks again). A
    /// developer connector lives on this Mac only and was agreed here.
    func connectorConfirmed(_ entry: JSONValue) async -> Bool { connectorConfirmedNow(entry) }

    /// `connectorConfirmed`, for a view's body.
    func connectorConfirmedNow(_ entry: JSONValue) -> Bool {
        guard let id = Shop.plainString(Self.object(entry)["id"]) else { return false }
        if isDevConnector(id) { return true }
        let grant = Self.object(entry)["granted"] ?? .null
        guard !connectorBookKey.isEmpty, !ConnectorOutbox.grantCanonical(grant).isEmpty,
              let text = connectorYeses[connectorConfirmedKey(id)]?["grant"] as? String,
              let saved = confirmedGrant(text) else { return false }
        return ConnectorOutbox.grantWithin(grant, saved)
    }

    /// A stored yes's grant, decoded once per text (the sidebar asks on every
    /// render; #3020 re-review nit).
    func confirmedGrant(_ text: String) -> JSONValue? {
        if let hit = connectorYesCache[text] { return hit }
        guard let saved = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) else { return nil }
        if connectorYesCache.count > 64 { connectorYesCache.removeAll() }
        connectorYesCache[text] = saved
        return saved
    }

    /// This Mac says yes, for this book, to what the connector sends now; what
    /// waited for it goes now. Yeses for connectors no longer in this book go,
    /// and at most `connectorConfirmedKept` are kept.
    func confirmConnector(_ entry: JSONValue) async {
        guard let id = Shop.plainString(Self.object(entry)["id"]) else { return }
        let grant = Self.object(entry)["granted"] ?? .null
        guard !ConnectorOutbox.grantCanonical(grant).isEmpty,
              let data = try? JSONEncoder().encode(grant), let text = String(data: data, encoding: .utf8),
              await ensureConnectorShopKey() else { return }
        var mine = connectorYeses
        mine[connectorConfirmedKey(id)] = ["grant": text, "at": Date().timeIntervalSince1970]
        let live = Set(await liveConnectors().compactMap { Shop.plainString(Self.object($0)["id"]) }).union([id])
        devConnectorDefaults.set(Self.prunedYeses(mine, book: connectorBookKey, live: live), forKey: Self.connectorConfirmedKey)
        devConnectorDefaults.removeObject(forKey: Self.connectorConfirmedOldKey)
        devConnectorsRev += 1
        // What waited for this yes goes now, not when its hold runs out.
        await releaseHeldConnectorEvents(id)
        await retryDueConnectorEvents()
    }

    /// This book's yeses for connectors it no longer has go; then the newest
    /// `connectorConfirmedKept` of all books' are kept.
    nonisolated static func prunedYeses(_ all: [String: [String: Any]], book: String, live: Set<String>) -> [String: [String: Any]] {
        let mine = all.filter { key, _ in
            guard key.hasPrefix(book + "|") else { return true }
            return live.contains(String(key.dropFirst(book.count + 1)))
        }
        guard mine.count > connectorConfirmedKept else { return mine }
        let newest = mine.sorted { ($0.value["at"] as? Double ?? 0) > ($1.value["at"] as? Double ?? 0) }
            .prefix(connectorConfirmedKept)
        return Dictionary(uniqueKeysWithValues: newest.map { ($0.key, $0.value) })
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

    /// Events in the book's outbox waiting for THIS Mac's yes: held, or failed
    /// for want of it, for a connector this Mac has not confirmed (another
    /// Mac's held event, for a connector confirmed here, is not this Mac's to
    /// ask about). For the sidebar's notice (#3020 review 5).
    var connectorEventsAwaitingYes: Int {
        guard case .array(let outbox)? = settingsDict["pluginOutbox"] else { return 0 }
        var confirmed: [String: Bool] = [:]
        return outbox.reduce(0) { n, row in
            let o = Self.object(row)
            guard let id = Shop.plainString(o["id"]), !isDevConnector(id) else { return n }
            let failed = Self.object(o["failed"])
            let waiting = o["failed"] == nil ? Self.object(o["held"]).isEmpty == false
                                             : failed["message"] == .string("not_confirmed")
            guard waiting else { return n }
            if confirmed[id] == nil {
                confirmed[id] = anyConnectorEntry(id).map(connectorConfirmedNow) ?? true
            }
            return confirmed[id] == true ? n : n + 1
        }
    }

    func forgetConnectorConfirmation(_ id: String) {
        guard !connectorBookKey.isEmpty else { return }
        var mine = connectorYeses
        guard mine.removeValue(forKey: connectorConfirmedKey(id)) != nil else { return }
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

extension Shop {
    /// The keys a grant sends, by NAME (never a value), one line per host, in
    /// the grant's own order: from its routes as it MEANS them
    /// (`grantRouteList`, #3020 re-review) — "host secret:NAME", and for a
    /// grant with no routes list "host secret:*" for every domain, named "*"
    /// here and said as "any of its keys". A route that is not a key is a
    /// field, shown above.
    nonisolated static func connectorKeyLines(_ granted: JSONValue) -> [(host: String, names: [String])] {
        var out: [(host: String, names: [String])] = []
        for r in ConnectorOutbox.grantRouteList(granted) {
            guard let space = r.firstIndex(of: " ") else { continue }
            let host = String(r[..<space]), rest = r[r.index(after: space)...]
            guard rest.hasPrefix("secret:") else { continue }
            let name = String(rest.dropFirst("secret:".count))
            guard !host.isEmpty, !name.isEmpty else { continue }
            if let i = out.firstIndex(where: { $0.host == host }) {
                if !out[i].names.contains(name) { out[i].names.append(name) }
            } else {
                out.append((host, [name]))
            }
        }
        return out
    }
}

/// Frame B (299:221, as B-desktop): before the FIRST send from this Mac (a
/// button press), or from the row's Confirm… (frame E): what goes where, the
/// keys by name, what else it may do, the refresh, the maker's links, once
/// per computer. `send` runs the press after the yes; nil for confirm only.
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
                        // What this Mac is about to agree to send, host by host.
                        ForEach(offer.rows) { row in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(row.host).font(.body.monospaced().weight(.medium))
                                if row.fields.isEmpty {
                                    Text(shop.words.callIt("plg.consent_link_only")).font(.callout).foregroundStyle(.secondary)
                                } else {
                                    Text(row.fields.joined(separator: " · ")).font(.callout).foregroundStyle(.secondary)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                            .padding(10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Khayt.recessed, in: RoundedRectangle(cornerRadius: 10))
                        }
                    }
                }
                .frame(maxHeight: 200)
                // Its keys, by name only, and where each goes.
                ForEach(Shop.connectorKeyLines(Shop.object(entry)["granted"] ?? .null), id: \.host) { line in
                    Text(line.names.contains("*")
                         ? shop.words.callIt("plg.first_keys_any", ["host": .string(line.host)])
                         : shop.words.callIt("plg.first_keys", ["names": .string(line.names.map { "“\($0)”" }.joined(separator: ", ")),
                                                                "host": .string(line.host)]))
                        .font(.caption).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                // What else it may do: confirmed with the rest.
                if !offer.scopes.isEmpty {
                    Text(shop.words.callIt("plg.consent_scopes") + ": "
                         + offer.scopes.map { shop.words.callIt("plg.scope." + $0) }.joined(separator: ", "))
                        .font(.caption).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                // Confirming turns its refresh on, so it is said here too.
                if let line = offer.refreshLine {
                    Text(line).font(.caption).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                ConnectorPolicyLinks(shop: shop, name: offer.name, links: offer.policies)
            } else {
                ProgressView().controlSize(.small)
            }
            Text(shop.words.callIt("plg.first_once", ["name": .string(name)]) + " " + Shop.agreedLine(entry, words: shop.words))
                .font(.caption).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer()
                Button(shop.words.callIt("common.cancel")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                    .disabled(working)              // a yes on its way is not taken back half way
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
