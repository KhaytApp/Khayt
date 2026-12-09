import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Connectors v1.1, gap 5 (Figma 283:221 C/D): each connector says when it
/// last sent from this Mac, as a LOCAL day and time (Dev Hub: never UTC), and
/// opens "What it sends" — the consent sheet's own rows, read-only.
@MainActor
struct ConnectorLastSentTests {
    static func source(_ name: String) throws -> String {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        return try String(contentsOf: dir.appending(path: name), encoding: .utf8)
    }

    @Test("today or another day, on the shop's local clock — 00:30 in Riyadh is today there, not yesterday in UTC")
    func localDayAndTime() throws {
        let riyadh = try #require(TimeZone(identifier: "Asia/Riyadh"))
        let words = Words()
        // 4 Dec 00:30 in Riyadh is 3 Dec 21:30 UTC.
        let sent = try #require(ISO8601DateFormatter().date(from: "2026-12-03T21:30:00Z"))
        let laterThatDay = try #require(ISO8601DateFormatter().date(from: "2026-12-04T09:00:00Z"))
        func text(_ v: JSONValue?) -> String { if case .string(let s)? = v { return s }; return "" }
        let today = Shop.lastSentLine(sent, words: words, now: laterThatDay, timeZone: riyadh)
        #expect(today.key == "plg.last_sent_today", "not read as today in Riyadh")
        let clock = text(today.params["time"])
        #expect(clock.contains("00:30") || clock.contains("12:30"), Comment(rawValue: clock))
        // In UTC the same instant is the evening before: another day, at 21:30.
        let utc = try #require(TimeZone(identifier: "UTC"))
        let other = Shop.lastSentLine(sent, words: words, now: laterThatDay, timeZone: utc)
        #expect(other.key == "plg.last_sent")
        let utcClock = text(other.params["time"])
        #expect(utcClock.contains("21:30") || utcClock.contains("9:30"), Comment(rawValue: utcClock))
        #expect(!text(other.params["date"]).isEmpty)
        #expect(Shop.lastSentLine(nil, words: words).key == "plg.never_sent")
    }

    @Test("kept in this Mac's preferences, never the book; removing a connector forgets it")
    func storedOnThisMac() async throws {
        let shop = Shop()
        let suite = "khayt.test.lastsent.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        shop.devConnectorDefaults = defaults
        #expect(shop.connectorLastSent("app.khayt.lamha") == nil)
        let at = Date(timeIntervalSince1970: 1_796_000_000)
        shop.noteConnectorSent("app.khayt.lamha", at: at)
        #expect(shop.connectorLastSent("app.khayt.lamha") == at)
        #expect(shop.connectorLastSent("other") == nil)
        shop.forgetConnectorSent("app.khayt.lamha")
        #expect(shop.connectorLastSent("app.khayt.lamha") == nil)
    }

    /// A shop with its own preferences suite, and the made-up courier of
    /// `ConnectorReplyVerdictTests` sent through a stand-in for the network.
    static func send(status: Int, reply: String, shop: Shop) async throws -> Shop.ConnectorOutcome {
        let engine = try #require(shop.engine)
        let entry = try await engine.pluginConsentedEntry(prev: .null, manifest: ConnectorReplyVerdictTests.manifest)
        return await Shop.connectorSend(entry: entry, trigger: .action("book"), order: ConnectorReplyVerdictTests.job,
                                        customer: nil, settings: nil, secrets: ["apiKey": "test-token-not-real"],
                                        engine: engine, post: { _ in (status, Data(reply.utf8)) }, now: Date(),
                                        delivery: "dlv_ls")
    }

    @Test("through the stand-in: failed and declined write no time; sent and unconfirmed do")
    func onlyWhatWentIsRecorded() async throws {
        let shop = await ConnectorInstallTests.shop()
        let suite = "khayt.test.lastsent.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        shop.devConnectorDefaults = defaults
        let id = "com.example.courier"

        let failed = try await Self.send(status: 500, reply: "", shop: shop)
        guard case .failed = failed else { Issue.record("not failed: \(failed)"); return }
        shop.recordConnectorSend(failed, id: id)
        let declined = try await Self.send(status: 200, reply: #"{"success":false,"msg":"no"}"#, shop: shop)
        #expect(declined == .declined("no"))
        shop.recordConnectorSend(declined, id: id)
        #expect(shop.connectorLastSent(id) == nil, "a failed or declined send wrote a time")

        let unconfirmed = try await Self.send(status: 200, reply: #"{"success":true}"#, shop: shop)
        #expect(unconfirmed == .unconfirmed(["ref"]))
        shop.recordConnectorSend(unconfirmed, id: id)
        #expect(shop.connectorLastSent(id) != nil, "accepted without the field: the data still went")

        shop.forgetConnectorSent(id)
        let sent = try await Self.send(status: 200, reply: #"{"order_id":7}"#, shop: shop)
        #expect(sent == .sent(.object(["ref": .string("7")])))
        let rev = shop.connectorSentRev, devRev = shop.devConnectorsRev
        shop.recordConnectorSend(sent, id: id)
        #expect(shop.connectorLastSent(id) != nil)
        #expect(shop.connectorSentRev == rev + 1 && shop.devConnectorsRev == devRev,
                "a time bumps its own counter, never devConnectorsRev (which reloads the whole list)")
    }

    @Test("every send point goes through the one rule; a refresh run stamps once, after its loop")
    func everySendPoint() throws {
        let actions = try Self.source("Shop+ConnectorActions.swift")
        #expect(actions.contains("recordConnectorSend(.sent(values), id: button.entryId)"))
        #expect(actions.contains("recordConnectorSend(.unconfirmed(keys), id: button.entryId)"))
        #expect(actions.contains("recordConnectorSend(outcome, id: item.id)"))
        let refresh = try Self.source("Shop+ConnectorRefresh.swift")
        #expect(refresh.contains("if Self.countsAsSent(outcome) { sentAny = true }"))
        #expect(refresh.contains("if sentAny { noteConnectorSent(id) }"))
        #expect(!refresh.contains("noteConnectorSent(id) }\n        }"), "a stamp inside the per-job loop")
        // No send point writes a time directly any more.
        #expect(!actions.contains("noteConnectorSent("))
        #expect(try Self.source("Shop+Connectors.swift").contains("if ok { forgetConnectorSent(id)"), "removing a connector no longer forgets its time")
    }

    @Test("What it sends names the shop's key with the host it goes to, never its value")
    func keysAreListed() async throws {
        let shop = await ConnectorInstallTests.shop()
        let offer = try #require(await shop.makeConnectorOffer(ConnectorReplyVerdictTests.manifest,
                                                               id: "com.example.courier", reviewer: nil, dev: false))
        let lines = ConnectorWhatItSendsSheet.hostLines(offer, words: shop.words)
        let api = try #require(lines.first { $0.host == "api.example.com" })
        #expect(api.keys == ["API key"], "the courier's API key goes to api.example.com: \(api.keys)")
        #expect(!api.fields.isEmpty, "and the order fields still do")
        #expect(!lines.contains { $0.keys.contains("test-token-not-real") })
    }

    @Test("a key sent to a host no field goes to still gets a row")
    func keyOnlyHost() async throws {
        let shop = await ConnectorInstallTests.shop()
        guard case .object(var m) = ConnectorReplyVerdictTests.manifest else { Issue.record("manifest"); return }
        m["domains"] = .array([.string("api.example.com"), .string("auth.example.com")])
        m["events"] = .array([.object(["event": .string("order_shipped"),
                                       "url": .string("https://auth.example.com/ping/{secret.apiKey}")])])
        let offer = try #require(await shop.makeConnectorOffer(.object(m), id: "com.example.courier", reviewer: nil, dev: false))
        let lines = ConnectorWhatItSendsSheet.hostLines(offer, words: shop.words)
        #expect(lines.first { $0.host == "auth.example.com" }?.keys == ["API key"], "\(lines)")
    }

    @Test("book A's time survives book B (no connectors) visiting Connectors on the same Mac")
    func anotherBookErasesNothing() async throws {
        let suite = "khayt.test.lastsent.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        // Book A sends.
        let a = Shop()
        a.devConnectorDefaults = defaults
        let at = Date(timeIntervalSince1970: 1_796_000_000)
        a.noteConnectorSent("app.khayt.lamha", at: at)
        // Book B — a book with no connectors — loads its Connectors list.
        let b = await ConnectorInstallTests.shop()
        b.devConnectorDefaults = defaults
        #expect(await b.connectorRows().isEmpty)
        #expect(b.connectorLastSent("app.khayt.lamha") == at, "book B's empty list erased book A's time")
        // And the list's reload never prunes.
        let settings = try Self.source("ConnectorSettings.swift")
        #expect(settings.contains("rows = await shop.connectorRows()"))
        #expect(!settings.contains("pruneConnectorSent"), "the list's reload prunes times again")
        #expect(!settings.contains("forgetConnectorSent"), "the settings list forgets a connector's last-sent time; only removing the connector may")
        #expect(!(try Self.source("Shop+ConnectorLastSent.swift")).contains("func pruneConnectorSent"))
    }

    @Test("What it sends opens on a missing connector and on no engine with a closable note, not a spinner")
    func notAvailable() throws {
        let sheet = try Self.source("Shop+ConnectorLastSent.swift")
        #expect(sheet.contains("let entry: JSONValue?"))
        #expect(sheet.contains("defer { loaded = true }"))
        #expect(sheet.contains("} else if loaded {"))
        #expect(try Self.source("ConnectorSettings.swift")
            .contains("ConnectorWhatItSendsSheet(shop: shop, entry: shop.anyConnectorEntry(row.id), name: row.name, id: row.id)"))
    }

    @Test("What it sends and the consent sheet are one construction")
    func oneConstruction() throws {
        let connectors = try Self.source("Shop+Connectors.swift")
        #expect(connectors.contains("connectorOffer = await makeConnectorOffer(manifest, id: id, reviewer: reviewer, dev: dev)"))
        let sheet = try Self.source("Shop+ConnectorLastSent.swift")
        #expect(sheet.contains("await shop.makeConnectorOffer(manifest, id: id, reviewer: nil, dev: false)"))
        #expect(sheet.contains("ConnectorPolicyLinks(shop: shop, name: offer.name, links: offer.policies)"))
    }
}
