import Foundation
import SwiftUI
import KhaytCore

/// When each connector last sent successfully FROM THIS MAC — a button,
/// an event or a refresh the service answered (v1.1, gap 5; Figma 283:221 C).
///
/// Kept in this Mac's own preferences, never in the book: a send is this
/// computer's act, and a time written into the book would sync a fact about
/// one computer to every other. Nothing about what was sent is kept, only when.
extension Shop {
    nonisolated static let connectorLastSentKey = "KhaytConnectorLastSent"

    func noteConnectorSent(_ id: String, at date: Date = Date()) {
        var sent = devConnectorDefaults.dictionary(forKey: Self.connectorLastSentKey) as? [String: Double] ?? [:]
        sent[id] = date.timeIntervalSince1970 * 1000
        devConnectorDefaults.set(sent, forKey: Self.connectorLastSentKey)
        // Its own counter: `devConnectorsRev` means "dev connectors written"
        // and reloads the whole list; a time only redraws the rows reading it.
        connectorSentRev += 1
    }

    /// Whether a send counts as SENT for "Last sent": the data left this Mac
    /// and the service took it. `.unconfirmed` counts — the reply did not fill
    /// the field the button promised, but what was sent went (#3010 review:
    /// decided on purpose). Failed, declined, refused or a link opened do not.
    nonisolated static func countsAsSent(_ outcome: ConnectorOutcome) -> Bool {
        switch outcome {
        case .sent, .unconfirmed: return true
        default: return false
        }
    }

    /// The one call at each send point: a button press and an event delivery.
    /// (A refresh run stamps once, after its loop.)
    func recordConnectorSend(_ outcome: ConnectorOutcome, id: String) {
        if Self.countsAsSent(outcome) { noteConnectorSent(id) }
    }

    /// Times for connectors no longer in the list (removed on another
    /// computer) are dropped when the list loads. Only with a book loaded, so
    /// an empty list from a book still opening wipes nothing.
    func pruneConnectorSent(keeping ids: Set<String>) {
        guard source.build != nil else { return }
        let sent = devConnectorDefaults.dictionary(forKey: Self.connectorLastSentKey) as? [String: Double] ?? [:]
        let kept = sent.filter { ids.contains($0.key) }
        guard kept.count != sent.count else { return }
        devConnectorDefaults.set(kept, forKey: Self.connectorLastSentKey)
        connectorSentRev += 1
    }

    func connectorLastSent(_ id: String) -> Date? {
        _ = connectorSentRev   // a view that reads a time redraws when one is written
        let sent = devConnectorDefaults.dictionary(forKey: Self.connectorLastSentKey) as? [String: Double] ?? [:]
        guard let ms = sent[id], ms.isFinite, ms > 0 else { return nil }
        return Date(timeIntervalSince1970: ms / 1000)
    }

    /// Removing a connector forgets when it last sent, with everything else
    /// this Mac held for it.
    func forgetConnectorSent(_ id: String) {
        var sent = devConnectorDefaults.dictionary(forKey: Self.connectorLastSentKey) as? [String: Double] ?? [:]
        guard sent.removeValue(forKey: id) != nil else { return }
        devConnectorDefaults.set(sent, forKey: Self.connectorLastSentKey)
    }

    /// "Last sent today, 10:42" / "Last sent 2 Dec, 10:42" / "Not sent yet" —
    /// the shop's LOCAL day and time (Dev Hub: never UTC), in the book's
    /// calendar and the shop's language.
    @MainActor
    static func lastSentText(_ date: Date?, words: Words, now: Date = Date(),
                             timeZone: TimeZone = .current) -> String {
        let said = lastSentLine(date, words: words, now: now, timeZone: timeZone)
        return words.callIt(said.key, said.params)
    }

    /// Which line, with which day and time — apart from its translation, so a
    /// test can ask it whatever catalogue is loaded.
    @MainActor
    static func lastSentLine(_ date: Date?, words: Words, now: Date = Date(),
                             timeZone: TimeZone = .current) -> (key: String, params: [String: JSONValue]) {
        guard let date else { return ("plg.never_sent", [:]) }
        var calendar = Calendar.book
        calendar.timeZone = timeZone
        var time = Date.FormatStyle.dateTime.hour().minute()
        time.timeZone = timeZone
        time.calendar = .book
        let clock = words.say(date, time)
        if calendar.isDate(date, inSameDayAs: now) {
            return ("plg.last_sent_today", ["time": .string(clock)])
        }
        var day = Date.FormatStyle.dateTime.day().month(.abbreviated)
        day.timeZone = timeZone
        day.calendar = .book
        return ("plg.last_sent", ["date": .string(words.say(date, day)), "time": .string(clock)])
    }
}

/// "What {name} sends, and where" — read-only, for a connector already
/// installed (Figma 283:221 D): its maker's policy links and the very rows the
/// consent sheet showed, from the same construction (`makeConnectorOffer`).
struct ConnectorWhatItSendsSheet: View {
    let shop: Shop
    /// Nil when the connector is gone from the list (removed elsewhere): the
    /// sheet says so and closes, rather than opening empty.
    let entry: JSONValue?
    let name: String
    let id: String

    @Environment(\.dismiss) private var dismiss
    @State private var offer: ConnectorOffer?
    /// The offer was asked for and came back, or could not be (no engine).
    @State private var loaded = false

    /// The hosts in the order the sheet shows them (the consent rows first,
    /// then any host that is sent only a key), each with its fields and the
    /// shop's keys that go there: named, never shown (#3010 review).
    static func hostLines(_ offer: ConnectorOffer, words: Words) -> [HostLine] {
        let routes = ConnectorKeyRoutes.of(offer.manifest)
        var labels: [String: JSONValue?] = [:]
        for s in Shop.connectorSecretsDeclared(offer.manifest) where labels[s.name] == nil { labels[s.name] = s.label }
        func keys(_ host: String) -> [String] {
            routes.filter { $0.host == host && !$0.key.isEmpty }
                .map { Shop.connectorLabel(labels[$0.key] ?? nil, words.language, fallback: $0.key) }
        }
        var out = offer.rows.map { HostLine(host: $0.host, fields: $0.fields, keys: keys($0.host)) }
        for host in routes.map(\.host) where !out.contains(where: { $0.host == host }) {
            let k = keys(host)
            if !k.isEmpty { out.append(HostLine(host: host, fields: [], keys: k)) }
        }
        return out
    }
    struct HostLine: Equatable { let host: String; let fields: [String]; let keys: [String] }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(shop.words.callIt("plg.what_title", ["name": .string(name)])).font(.title3.weight(.semibold))
            if let offer {
                Text(shop.words.callIt("plg.what_agreed", ["version": .string(offer.version)]))
                    .font(.callout).foregroundStyle(.secondary)
                ConnectorPolicyLinks(shop: shop, name: offer.name, links: offer.policies)
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(Self.hostLines(offer, words: shop.words), id: \.host) { row in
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
                .frame(maxHeight: 280)
                if !offer.scopes.isEmpty {
                    Text(shop.words.callIt("plg.consent_scopes") + ": "
                         + offer.scopes.map { shop.words.callIt("plg.scope." + $0) }.joined(separator: ", "))
                        .font(.callout).foregroundStyle(.secondary)
                }
                if let line = offer.refreshLine {
                    Label(line, systemImage: "arrow.triangle.2.circlepath").font(.callout)
                }
            } else if loaded {
                Text(shop.words.callIt("mac.plg_what_unavailable")).font(.callout).foregroundStyle(.secondary)
            } else {
                ProgressView().controlSize(.small)
            }
            Text(Shop.lastSentText(shop.connectorLastSent(id), words: shop.words))
                .font(.callout.weight(.medium)).foregroundStyle(.secondary)
            HStack {
                Spacer()
                Button(shop.words.callIt("common.close")) { dismiss() }
                    .keyboardShortcut(.defaultAction)
            }
        }
        .padding(20)
        .frame(width: 480)
        .task {
            defer { loaded = true }
            guard let entry else { return }
            let manifest = Shop.object(entry)["manifest"] ?? .null
            offer = await shop.makeConnectorOffer(manifest, id: id, reviewer: nil, dev: false)
        }
    }
}
