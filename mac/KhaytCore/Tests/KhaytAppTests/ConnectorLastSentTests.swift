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

    @Test("a send is recorded where each kind succeeds: button, event, refresh; removal forgets")
    func recordedAtEverySend() throws {
        let actions = try Self.source("Shop+ConnectorActions.swift")
        #expect(actions.contains("case .sent(let values):\n            noteConnectorSent(button.entryId)"))
        #expect(actions.contains("if case .sent = outcome { noteConnectorSent(item.id) }"))
        #expect(try Self.source("Shop+ConnectorRefresh.swift").contains("if case .sent = outcome { noteConnectorSent(id) }"))
        #expect(try Self.source("Shop+Connectors.swift").contains("if ok { forgetConnectorSent(id) }"))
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
