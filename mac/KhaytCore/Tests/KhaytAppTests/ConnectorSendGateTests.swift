import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// #3020 review 6: every send point is held shut BY BEHAVIOUR on a Mac that
/// has not confirmed — a stand-in for the network that must never be called
/// — and opens once it has. Khayt's signed Lamha sample, a made-up token, a
/// harness book; nothing leaves this machine.
/// In `LibraryEditPerfTests`, which is `@Suite(.serialized)`: a store-backed
/// shop sets the support folder, so no two of these may run at once.
extension LibraryEditPerfTests {

    final class GateCalls: @unchecked Sendable {
        private let lock = NSLock()
        private var n = 0
        func hit() { lock.lock(); n += 1; lock.unlock() }
        var count: Int { lock.lock(); defer { lock.unlock() }; return n }
    }

    static let gateLamhaId = "app.khayt.samples.lamha"

    /// A harness book with Lamha's job and customer; this Mac's yeses in a
    /// throwaway suite; the connectors switch on for this process only.
    /// Khayt's signed Discord sample, consented: it listens for events.
    static func gateDiscord() async throws -> JSONValue {
        let shop = await ConnectorInstallTests.shop()
        let engine = try #require(shop.engine)
        let manifest = try JSONDecoder().decode(JSONValue.self, from: try ConnectorInstallTests.sample("discord-notifier"))
        return try await engine.pluginConsentedEntry(prev: .null, manifest: manifest)
    }
    static let gateDiscordId = "app.khayt.samples.discord"

    static func gateWithLamha(gateOutbox: JSONValue = .array([]), refresh: Bool = false, events: Bool = false,
                          _ body: (Shop, JSONValue, GateCalls, URL) async throws -> Void) async throws {
        var (_, entry, _) = try await ConnectorActionTests.lamha()
        if events { entry = try await Self.gateDiscord() }
        if refresh, case .object(var e) = entry, case .object(var m)? = e["manifest"] {
            // A refresh the engine accepts is not what is under test here: the
            // gate stands before the engine is asked whether one is due.
            m["refresh"] = .object(["every": .number(60), "when": .string("open"), "url": .string("https://app.lamha.sa/api/v2/x"),
                                    "response": .object([:])])
            e["manifest"] = .object(m)
            entry = .object(e)
        }
        let suite = "khayt.test.gate.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        let hadSwitch = UserDefaults.standard.object(forKey: "KhaytConnectors")
        UserDefaults.standard.set(true, forKey: "KhaytConnectors")
        defer {
            if let hadSwitch { UserDefaults.standard.set(hadSwitch, forKey: "KhaytConnectors") }
            else { UserDefaults.standard.removeObject(forKey: "KhaytConnectors") }
            defaults.removePersistentDomain(forName: suite)
        }
        let root: [String: JSONValue] = [
            "printLog": .array([ConnectorActionTests.order]), "clients": .array([ConnectorActionTests.customer]),
            "settings": .object(["pluginOutbox": gateOutbox]),
        ]
        try await withPerfBook(root) { shop, url in
            let calls = GateCalls()
            shop.devConnectorDefaults = defaults
            shop.connectorSecrets = ConnectorMemorySecrets()
            await shop.connectorSecrets.set("test-token-not-real", pluginId: gateLamhaId, name: "apiToken")
            await shop.connectorSecrets.set("000/not-a-real-hook", pluginId: gateDiscordId, name: "webhookPath")
            shop.liveConnectorsForTests = [entry]
            shop.connectorPost = { _ in calls.hit(); return (200, Data(#"{"success":true,"order_id":"LM-1"}"#.utf8)) }
            try await body(shop, entry, calls, url)
        }
    }

    static func gateOutbox(_ url: URL) throws -> [[String: JSONValue]] {
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        guard case .object(let s)? = root["settings"], case .array(let list)? = s["pluginOutbox"] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    static let gateButton = ConnectorButton(entryId: gateLamhaId, actionId: "record", label: "Send", opensPage: false)

    @Test("a press on an unconfirmed Mac: refused, and nothing is posted; after the yes, it is")
    func connectorGatePressGate() async throws {
        try await Self.gateWithLamha { shop, entry, calls, _ in
            let before = await shop.pressConnector(Self.gateButton, jobId: "J-1", clientId: nil)
            #expect(before.ok == false && before.message == shop.words.callIt("plg.hold_row"))
            #expect(calls.count == 0, "an unconfirmed Mac posted")
            await shop.confirmConnector(entry)
            let after = await shop.pressConnector(Self.gateButton, jobId: "J-1", clientId: nil)
            #expect(calls.count == 1, "the yes did not let the press through: \(after)")
        }
    }

    @Test("an event on an unconfirmed Mac: held without a try, never posted; a confirm sends it at once")
    func connectorGateEventGate() async throws {
        try await Self.gateWithLamha(events: true) { shop, entry, calls, url in
            let item = ConnectorQueued(delivery: "dlv_g1", id: Self.gateDiscordId, event: "order_shipped", orderId: "J-1", attempt: 1)
            await shop.sendConnectorEvent(item)
            #expect(calls.count == 0, "an unconfirmed Mac posted an event")
            let held = try #require(try Self.gateOutbox(url).first)
            #expect(held["held"] != nil && held["attempt"] == .number(1))
            // Retrying does not get past the gate either.
            await shop.retryDueConnectorEvents()
            #expect(calls.count == 0)
            await shop.confirmConnector(entry)            // releases what was held, and sends it
            #expect(calls.count == 1, "a confirm did not send the held event")
            #expect(try Self.gateOutbox(url).isEmpty, "the sent event stayed in the outbox")
        }
    }

    @Test("held 48 h on an unconfirmed Mac: failed not_confirmed, in the failed list, never posted")
    func connectorGateHeldExpires() async throws {
        let since = Date(timeIntervalSinceNow: -49 * 3600)
        let old: JSONValue = .object([
            "delivery": .string("dlv_g2"), "id": .string(Self.gateDiscordId), "event": .string("order_shipped"),
            "orderId": .string("J-1"), "attempt": .number(1), "held": .object(["since": .string(StoreWriter.iso(since))]),
            "nextAttemptAt": .string(StoreWriter.iso(since.addingTimeInterval(48 * 3600))),
        ])
        try await Self.gateWithLamha(gateOutbox: .array([old]), events: true) { shop, _, calls, url in
            await shop.load(shop.source)
            await shop.retryDueConnectorEvents()
            #expect(calls.count == 0)
            let row = try #require(try Self.gateOutbox(url).first)
            guard case .object(let failed)? = row["failed"] else { Issue.record("not failed: \(row)"); return }
            #expect(failed["message"] == .string("not_confirmed"))
            #expect(ConnectorOutbox.failedQueued(.array([.object(row)])).count == 1, "not in the failed list")
        }
    }

    /// A made-up connector whose button and event both state what the customer owes.
    static func gatePays() async throws -> JSONValue {
        let shop = await ConnectorInstallTests.shop()
        let engine = try #require(shop.engine)
        let manifest = try JSONDecoder().decode(JSONValue.self, from: Data(#"""
        {"khayt": {"manifest": 1}, "id": "com.example.pays", "name": {"en": "Pays"}, "publisher": "Example Ltd",
         "version": "1.0.0", "domains": ["api.example.com"],
         "actions": [{"id": "link", "label": {"en": "Link"}, "placement": "order", "kind": "post",
                      "url": "https://api.example.com/link", "send": ["order.number", "order.total"]}],
         "events": [{"event": "order_shipped", "url": "https://api.example.com/shipped", "send": ["order.number", "order.total"]}],
         "scopes": []}
        """#.utf8))
        return try await engine.pluginConsentedEntry(prev: .null, manifest: manifest)
    }

    @Test("a job nobody has priced: the button names it in words, the event is kept as failed, and both go once it has a price")
    func connectorGateNoPrice() async throws {
        let entry = try await Self.gatePays()
        try await Self.gateWithLamha { shop, _, calls, url in
            shop.liveConnectorsForTests = [entry]
            await shop.confirmConnector(entry)
            let build = try #require(shop.source.build)
            func price(_ change: @escaping @Sendable (inout [String: JSONValue]) -> Void) async throws {
                try await StoreWriter.updateOffMain(build) { root in
                    guard case .array(var log)? = root["printLog"], case .object(var job)? = log.first else { return }
                    change(&job)
                    log[0] = .object(job)
                    root["printLog"] = .array(log)
                }
                await shop.load(shop.source)
            }
            try await price { $0["priceToSet"] = .bool(true); $0["price"] = .number(0); $0["priceSource"] = nil }
            let button = ConnectorButton(entryId: "com.example.pays", actionId: "link", label: "Link", opensPage: false)
            let said = await shop.pressConnector(button, jobId: "J-1", clientId: nil)
            let words = try #require(shop.priceNotSet("J-1"))
            #expect(!said.ok)
            #expect(said.message == words, "the shop reads a code: \(said.message)")

            let item = ConnectorQueued(delivery: "dlv_p1", id: "com.example.pays", event: "order_shipped", orderId: "J-1", attempt: 1)
            await shop.sendConnectorEvent(item)
            #expect(calls.count == 0, "an amount went out for a job with no price")
            let kept = await shop.failedConnectorEvents(pluginId: "com.example.pays")
            #expect(kept.map(\.delivery) == ["dlv_p1"], "the event was dropped: nobody is told, and nothing can be sent again")
            #expect(kept.first?.message == Shop.noPriceYet)
            #expect(shop.noPriceText("J-1") == words)

            try await price { $0["priceToSet"] = nil; $0["price"] = .number(120); $0["priceSource"] = .string("override") }
            await shop.retryFailedConnectorEvent(delivery: "dlv_p1")
            #expect(calls.count == 1, "Retry did not send it after the price was set")
            #expect(try Self.gateOutbox(url).isEmpty)
            #expect(await shop.pressConnector(button, jobId: "J-1", clientId: nil).ok)
        }
    }

    @Test("a refresh on an unconfirmed Mac neither posts nor counts as run")
    func connectorGateRefreshGate() async throws {
        try await Self.gateWithLamha(refresh: true) { shop, _, calls, _ in
            await shop.refreshConnectors()
            #expect(calls.count == 0, "an unconfirmed Mac refreshed")
            let runs = shop.devConnectorDefaults.dictionary(forKey: Shop.connectorRefreshRunsKey) as? [String: Double] ?? [:]
            #expect(runs[Self.gateLamhaId] == nil, "an unconfirmed Mac stamped a run")
        }
    }

    @Test("installing, or agreeing to an update, on this Mac is this Mac's yes")
    func connectorGateYesByInstallOrUpdate() throws {
        // The two places a yes is given in the app besides the sheet: pinned to
        // stay next to the write they follow.
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let install = try String(contentsOf: dir.appending(path: "Shop+Connectors.swift"), encoding: .utf8)
        #expect(install.contains("if ok, let entry = anyConnectorEntry(offer.manifestId) { await confirmConnector(entry) }"))
        let update = try String(contentsOf: dir.appending(path: "Shop+ConnectorUpdates.swift"), encoding: .utf8)
        #expect(update.contains("await confirmConnector(after)"))
    }
}
