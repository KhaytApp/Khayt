import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Connectors v1.1, gap 3 (Figma 283:221 B, E): each Mac confirms before its
/// own first send; until it has, nothing leaves it — a button asks, an event
/// waits in the outbox, a refresh does not run.
@MainActor
@Suite(.serialized)
struct ConnectorConfirmTests {

    static func entry(fields: [String] = ["order.number"], version: String = "1.0.0", grantedAt: String? = nil) -> JSONValue {
        var o: [String: JSONValue] = [
            "id": .string("com.example.courier"), "version": .string(version),
            "granted": .object(["version": .string(version), "fields": .array(fields.map(JSONValue.string)),
                                "domains": .array([.string("api.example.com")]), "scopes": .array([])]),
        ]
        if let grantedAt { o["ext"] = .object(["grantedAt": .string(grantedAt)]) }
        return .object(o)
    }

    static func withDefaults(_ body: (Shop) async throws -> Void) async throws {
        let suite = "khayt.test.confirm.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let shop = Shop()
        shop.devConnectorDefaults = defaults
        try await body(shop)
    }

    @Test("this Mac confirms once; the same grant reordered or narrowed stays confirmed; a wider one asks again; removing forgets")
    func confirmPerMac() async throws {
        try await Self.withDefaults { shop in
            let e = Self.entry(fields: ["order.number", "customer.phone", "order.total"])
            #expect(!(await shop.connectorConfirmed(e)), "confirmed before anyone said yes")
            await shop.confirmConnector(e)
            #expect(await shop.connectorConfirmed(e))
            // The same grant, its list really in another order.
            #expect(await shop.connectorConfirmed(Self.entry(fields: ["order.total", "order.number", "customer.phone"])))
            // An update that NARROWS (grantAfterAuto): a new version, one field fewer — still this Mac's yes.
            #expect(await shop.connectorConfirmed(Self.entry(fields: ["order.number", "order.total"], version: "1.1.0")))
            // Widened: one more field. This Mac is asked again.
            #expect(!(await shop.connectorConfirmed(Self.entry(fields: ["order.number", "customer.phone", "order.total", "customer.email"]))))
            shop.forgetConnectorConfirmation("com.example.courier")
            #expect(!(await shop.connectorConfirmed(e)))
        }
    }

    @Test("a yes is this BOOK's: the same connector in another book on this Mac asks again")
    func confirmPerBook() async throws {
        let suite = "khayt.test.confirm.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let e = Self.entry()
        try await withPerfBook(PerfBook.synthesize(models: 0)) { shop, _ in
            shop.devConnectorDefaults = defaults
            await shop.confirmConnector(e)
            #expect(await shop.connectorConfirmed(e))
        }
        let other = Shop()                 // another book (here: none), the same Mac
        other.devConnectorDefaults = defaults
        #expect(!(await other.connectorConfirmed(e)), "one book's yes covered another's")
        // Nothing in preferences names the book's path.
        let stored = "\(defaults.dictionary(forKey: Shop.connectorConfirmedKey) ?? [:])"
        #expect(!stored.contains("/"), Comment(rawValue: stored))
    }

    @Test("yeses: this book's for connectors it no longer has go; the newest are kept, the rest go")
    func yesesPruned() {
        let book = "aaaa", other = "bbbb"
        var all: [String: [String: Any]] = [:]
        all[book + "|kept"] = ["grant": "{}", "at": 5.0]
        all[book + "|gone"] = ["grant": "{}", "at": 6.0]
        all[other + "|gone"] = ["grant": "{}", "at": 1.0]        // another book's: not this book's to judge
        let pruned = Shop.prunedYeses(all, book: book, live: ["kept"])
        #expect(Set(pruned.keys) == [book + "|kept", other + "|gone"])
        var many: [String: [String: Any]] = [:]
        for i in 0..<(Shop.connectorConfirmedKept + 5) { many["\(other)|c\(i)"] = ["grant": "{}", "at": Double(i)] }
        let capped = Shop.prunedYeses(many, book: book, live: [])
        #expect(capped.count == Shop.connectorConfirmedKept)
        #expect(capped[other + "|c0"] == nil && capped["\(other)|c\(Shop.connectorConfirmedKept + 4)"] != nil, "not the oldest that went")
    }

    @Test("an entry with no grant is never confirmed")
    func noGrantNeverConfirmed() async throws {
        try await Self.withDefaults { shop in
            let bare: JSONValue = .object(["id": .string("com.example.courier")])
            await shop.confirmConnector(bare)
            #expect(!(await shop.connectorConfirmed(bare)))
        }
    }

    @Test("an event for an unconfirmed Mac waits in the outbox, held, without spending a try, until its hold runs out")
    func eventHeld() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 0)) { shop, url in
            let item = ConnectorQueued(delivery: "dlv_1", id: "com.example.courier", event: "order_shipped", orderId: "J-1", attempt: 1)
            await shop.holdConnectorEvent(item)
            let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
            guard case .object(let settings)? = root["settings"], case .array(let outbox)? = settings["pluginOutbox"],
                  case .object(let held)? = outbox.first else { Issue.record("nothing in the outbox"); return }
            #expect(held["delivery"] == .string("dlv_1"))
            guard case .object(let h)? = held["held"], case .string(let since)? = h["since"] else { Issue.record("not held"); return }
            #expect(held["failed"] == nil)
            // Looked at again only when the hold runs out: one write, not one every 15 minutes.
            if case .string(let next)? = held["nextAttemptAt"],
               let n = ConnectorOutbox.parseMs(.string(next)), let s = ConnectorOutbox.parseMs(.string(since)) {
                #expect(n - s == ConnectorOutbox.holdMs)
            } else { Issue.record("no next attempt") }
        }
    }

    @Test("Agreed on: the shop's local day; the version alone before v1.1 kept when")
    func agreedLine() async throws {
        // A loaded shop's words: a bare Words() has no catalogue and says keys.
        let shop = Shop()
        await shop.load(.sample)
        let words = shop.words
        let riyadh = try #require(TimeZone(identifier: "Asia/Riyadh"))
        // 2 Dec 21:30 UTC is 3 Dec 00:30 in Riyadh.
        let line = Shop.agreedLine(Self.entry(grantedAt: "2026-12-02T21:30:00.000Z"), words: words, timeZone: riyadh)
        #expect(line != "plg.agreed_on", "the word is missing on the Mac")
        #expect(line.contains("3") && line.contains("1.0.0"), Comment(rawValue: line))
        #expect(Shop.agreedLine(Self.entry(), words: words) == words.callIt("plg.what_agreed", ["version": .string("1.0.0")]))
    }

    @Test("every send point asks first: a button refuses, an event is held, a refresh skips")
    func everySendPointAsks() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let actions = try String(contentsOf: dir.appending(path: "Shop+ConnectorActions.swift"), encoding: .utf8)
        #expect(actions.contains(#"guard await connectorConfirmed(entry) else { return (false, words.callIt("plg.hold_row")) }"#))
        #expect(actions.contains("await holdConnectorEvent(item)"))
        let refresh = try String(contentsOf: dir.appending(path: "Shop+ConnectorRefresh.swift"), encoding: .utf8)
        #expect(refresh.contains("guard await connectorConfirmed(entry) else { continue }"))
    }
}
