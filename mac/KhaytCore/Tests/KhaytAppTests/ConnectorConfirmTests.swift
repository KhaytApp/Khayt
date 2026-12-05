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
        // 2 Dec 21:30 UTC is 3 Dec 00:30 in Riyadh: the shop's day, not UTC's.
        let line = Shop.agreedLine(Self.entry(grantedAt: "2026-12-02T21:30:00.000Z"), words: words, timeZone: riyadh)
        #expect(line != "plg.agreed_on", "the word is missing on the Mac")
        #expect((line.contains("3 Dec") || line.contains("Dec 3")) && !line.contains("2 Dec") && !line.contains("Dec 2"), Comment(rawValue: line))
        #expect(line.contains("2026") && line.contains("1.0.0"), Comment(rawValue: line))
        // West of UTC the same moment is still 2 Dec.
        let la = try #require(TimeZone(identifier: "America/Los_Angeles"))
        let west = Shop.agreedLine(Self.entry(grantedAt: "2026-12-02T21:30:00.000Z"), words: words, timeZone: la)
        #expect(west.contains("2 Dec") || west.contains("Dec 2"), Comment(rawValue: west))
        // Without fractional seconds it still reads.
        #expect(Shop.agreedLine(Self.entry(grantedAt: "2026-12-02T21:30:00Z"), words: words, timeZone: riyadh) == line)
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

    @Test("the first-send sheet names each key a grant sends, per host, by name only")
    func keyLines() {
        let granted: JSONValue = .object(["routes": .array([
            .string("app.lamha.sa order.number"), .string("app.lamha.sa secret:apiToken"),
            .string("hooks.example secret:path"), .string("app.lamha.sa secret:apiToken"),
            .string("app.lamha.sa secret:second"), .string("bad"), .string(" secret:x"), .string("h secret:"), .number(3),
        ])])
        let lines = Shop.connectorKeyLines(granted)
        #expect(lines.map(\.host) == ["app.lamha.sa", "hooks.example"])
        #expect(lines.first?.names == ["apiToken", "second"])
        #expect(lines.last?.names == ["path"])
        #expect(Shop.connectorKeyLines(.null).isEmpty)
    }

    @Test("the sidebar notice counts what waits for THIS Mac's yes, and stops once it is given")
    func awaitingYes() async throws {
        let e = Self.entry()
        let held: JSONValue = .object(["delivery": .string("d1"), "id": .string("com.example.courier"),
                                       "held": .object(["since": .string("2026-12-05T00:00:00.000Z")])])
        let failed: JSONValue = .object(["delivery": .string("d2"), "id": .string("com.example.courier"),
                                         "failed": .object(["at": .string("x"), "message": .string("not_confirmed")])])
        let other: JSONValue = .object(["delivery": .string("d3"), "id": .string("com.example.courier"),
                                        "failed": .object(["at": .string("x"), "message": .string("HTTP 500")])])
        let plain: JSONValue = .object(["delivery": .string("d4"), "id": .string("com.example.courier")])
        let suite = "khayt.test.notice.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        try await withPerfBook(["settings": .object(["pluginOutbox": .array([held, failed, other, plain]),
                                                     "plugins": .array([e])])]) { shop, _ in
            shop.devConnectorDefaults = defaults
            await shop.load(shop.source)
            guard shop.anyConnectorEntry("com.example.courier") != nil else {
                Issue.record("the harness book's connector is not read as installed"); return
            }
            #expect(shop.connectorEventsAwaitingYes == 2)
            await shop.confirmConnector(e)
            #expect(shop.connectorEventsAwaitingYes == 0, "a Mac that said yes is still asked")
        }
    }

    @Test("the sheet: keys, scopes and the refresh line are said; Cancel waits while it sends")
    func sheetSaysItAll() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let src = try String(contentsOf: dir.appending(path: "Shop+ConnectorConfirm.swift"), encoding: .utf8)
        let sheet = try #require(src.range(of: "struct ConnectorFirstSendSheet").map { String(src[$0.lowerBound...]) })
        for needle in [#"callIt("plg.first_keys""#, #"callIt("plg.consent_scopes")"#, "offer.refreshLine",
                       ".disabled(working)", "Shop.agreedLine(entry"] {
            #expect(sheet.contains(needle), Comment(rawValue: needle))
        }
    }
}
