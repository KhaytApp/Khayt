import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Connectors v1.1, gap 3 (Figma 283:221 B, E): each Mac confirms before its
/// own first send; until it has, nothing leaves it — a button asks, an event
/// waits in the outbox, a refresh does not run.
/// In `LibraryEditPerfTests`, which is `@Suite(.serialized)`: a store-backed
/// shop sets the support folder, so no two of these may run at once.
extension LibraryEditPerfTests {

    static func confirmEntry(fields: [String] = ["order.number"], version: String = "1.0.0", grantedAt: String? = nil) -> JSONValue {
        var o: [String: JSONValue] = [
            "id": .string("com.example.courier"), "version": .string(version),
            "granted": .object(["version": .string(version), "fields": .array(fields.map(JSONValue.string)),
                                "domains": .array([.string("api.example.com")]), "scopes": .array([])]),
        ]
        if let grantedAt { o["ext"] = .object(["grantedAt": .string(grantedAt)]) }
        return .object(o)
    }

    /// A harness book (a yes needs a book: it is the shop's), and this Mac's
    /// yeses in a throwaway suite.
    static func confirmWithDefaults(_ body: (Shop) async throws -> Void) async throws {
        let suite = "khayt.test.confirm.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        try await withPerfBook(PerfBook.synthesize(models: 0)) { shop, _ in
            shop.devConnectorDefaults = defaults
            try await body(shop)
        }
    }

    static let confirmBookA = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa"
    static let confirmBookB = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb"

    /// The book at `url` rewritten with `settings.bookId` = `id` (nil: none).
    static func confirmRewrite(_ url: URL, bookId id: String?, cloud: JSONValue? = nil) throws {
        var root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        var settings: [String: JSONValue] = { if case .object(let o)? = root["settings"] { return o }; return [:] }()
        settings["bookId"] = id.map(JSONValue.string)
        settings["cloud"] = cloud
        root["settings"] = .object(settings)
        try JSONEncoder().encode(root).write(to: url, options: .atomic)
        // Its own modification time, a second on from the last: two books of
        // the same size written in the same second read as one unchanged book.
        confirmStamp += 1
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: Double(confirmStamp))], ofItemAtPath: url.path)
    }
    nonisolated(unsafe) static var confirmStamp = 0

    static func confirmBookId(_ url: URL) throws -> JSONValue? {
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        guard case .object(let s)? = root["settings"] else { return nil }
        return s["bookId"]
    }

    @Test("this Mac confirms once; the same grant reordered or narrowed stays confirmed; a wider one asks again; removing forgets")
    func connectorConfirmPerMac() async throws {
        try await Self.confirmWithDefaults { shop in
            let e = Self.confirmEntry(fields: ["order.number", "customer.phone", "order.total"])
            #expect(!(await shop.connectorConfirmed(e)), "confirmed before anyone said yes")
            await shop.confirmConnector(e)
            #expect(await shop.connectorConfirmed(e))
            // The same grant, its list really in another order.
            #expect(await shop.connectorConfirmed(Self.confirmEntry(fields: ["order.total", "order.number", "customer.phone"])))
            // An update that NARROWS (grantAfterAuto): a new version, one field fewer — still this Mac's yes.
            #expect(await shop.connectorConfirmed(Self.confirmEntry(fields: ["order.number", "order.total"], version: "1.1.0")))
            // Widened: one more field. This Mac is asked again.
            #expect(!(await shop.connectorConfirmed(Self.confirmEntry(fields: ["order.number", "customer.phone", "order.total", "customer.email"]))))
            shop.forgetConnectorConfirmation("com.example.courier")
            #expect(!(await shop.connectorConfirmed(e)))
        }
    }

    @Test("a yes is this SHOP's: another shop's book at the SAME path asks again; the same shop's copy keeps it")
    func connectorConfirmPerShop() async throws {
        let e = Self.confirmEntry()
        try await Self.confirmWithDefaults { shop in
            let url = try #require(shop.source.build?.storeURL)
            try Self.confirmRewrite(url, bookId: Self.confirmBookA)
            await shop.load(shop.source)
            await shop.confirmConnector(e)
            #expect(await shop.connectorConfirmed(e))
            // Another shop's book, put where this one was (every book on a Mac lives there).
            try Self.confirmRewrite(url, bookId: Self.confirmBookB)
            await shop.load(shop.source)
            #expect(!(await shop.connectorConfirmed(e)), "another shop's book inherited the yes")
            // This shop's book again (a restored or synced copy): the yes is still there.
            try Self.confirmRewrite(url, bookId: Self.confirmBookA)
            await shop.load(shop.source)
            #expect(await shop.connectorConfirmed(e))
            // Signed in to Khayt Cloud: the cloud shop is the identity, whatever the book's id.
            try Self.confirmRewrite(url, bookId: Self.confirmBookB, cloud: .object(["url": .string("https://cloud.example.com"), "shopId": .string("S-1")]))
            await shop.load(shop.source)
            #expect(!(await shop.connectorConfirmed(e)))
            await shop.confirmConnector(e)
            try Self.confirmRewrite(url, bookId: Self.confirmBookA, cloud: .object(["url": .string("https://Cloud.Example.com/"), "shopId": .string("S-1")]))
            await shop.load(shop.source)
            #expect(await shop.connectorConfirmed(e), "the same cloud shop lost its yes")
            // Nothing in preferences names the shop or the cloud.
            let stored = "\(shop.devConnectorDefaults.dictionary(forKey: Shop.connectorConfirmedKey) ?? [:])"
            #expect(!stored.contains("S-1") && !stored.contains("cloud.example") && !stored.contains(Self.confirmBookA), Comment(rawValue: stored))
        }
    }

    @Test("a book with no id gets one on the first yes, once; a junk id is not a shop and is replaced")
    func connectorBookIdWrittenOnce() async throws {
        let e = Self.confirmEntry()
        try await Self.confirmWithDefaults { shop in
            let url = try #require(shop.source.build?.storeURL)
            try Self.confirmRewrite(url, bookId: nil)
            await shop.load(shop.source)
            #expect(shop.connectorBookKey.isEmpty)
            #expect(!(await shop.connectorConfirmed(e)), "confirmed with no shop to belong to")
            await shop.confirmConnector(e)
            guard case .string(let id)? = try Self.confirmBookId(url) else { Issue.record("no bookId written"); return }
            #expect(id == id.lowercased() && UUID(uuidString: id) != nil)
            await shop.confirmConnector(e)
            #expect(try Self.confirmBookId(url) == .string(id), "a second yes replaced the book's id")
            try Self.confirmRewrite(url, bookId: "x")
            await shop.load(shop.source)
            await shop.confirmConnector(e)
            guard case .string(let fixed)? = try Self.confirmBookId(url) else { Issue.record("junk left"); return }
            #expect(fixed != "x" && UUID(uuidString: fixed) != nil)
        }
    }

    @Test("no write drops or changes the book's id, whatever it does to settings")
    func connectorBookIdKeptByEveryWrite() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 0)) { shop, url in
            try Self.confirmRewrite(url, bookId: Self.confirmBookA)
            let build = try #require(shop.source.build)
            // A writer that rebuilds settings without it (a lib rule, a merge, a window's save).
            try await StoreWriter.update(storeURL: url, owns: { StoreLock.weOwnIt(build) }, whoHasIt: { nil }) { root in
                root["settings"] = .object(["currency": .string("SAR")])
            }
            #expect(try Self.confirmBookId(url) == .string(Self.confirmBookA))
            // One that tries to change it.
            try await StoreWriter.update(storeURL: url, owns: { StoreLock.weOwnIt(build) }, whoHasIt: { nil }) { root in
                root["settings"] = .object(["bookId": .string(Self.confirmBookB)])
            }
            #expect(try Self.confirmBookId(url) == .string(Self.confirmBookA))
            // The write chain's other door.
            _ = try await StoreWriter.updateOffMain(storeURL: url, owns: { StoreLock.weOwnIt(build) }, whoHasIt: { nil }) { root -> Bool in
                root["settings"] = .object([:])
                return true
            }
            #expect(try Self.confirmBookId(url) == .string(Self.confirmBookA))
            // And the rule itself: none or junk going in may be filled; a real one stays.
            var after: [String: JSONValue] = ["settings": .object(["bookId": .string(Self.confirmBookB)])]
            StoreWriter.keepBookId(before: ["settings": .object(["bookId": .string("x")])], after: &after)
            #expect(after["settings"] == .object(["bookId": .string(Self.confirmBookB)]))
        }
    }

    @Test("a restore takes the BACKUP's id, never this book's: another shop's id is not carried over")
    func connectorRestoreTakesBackupsId() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 0)) { shop, url in
            let engine = try #require(shop.engine)
            try Self.confirmRewrite(url, bookId: Self.confirmBookA)
            let dir = FileManager.default.temporaryDirectory.appending(path: "khayt-restore-\(UUID().uuidString)")
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: dir) }
            for (name, id) in [("with-id.json", Self.confirmBookB as String?), ("before-ids.json", nil)] {
                let backup = dir.appending(path: name)
                try FileManager.default.copyItem(at: url, to: backup)
                try Self.confirmRewrite(backup, bookId: id)
                try Self.confirmRewrite(url, bookId: Self.confirmBookA)
                _ = try await Restore.restore(backup: backup, storeURL: url, owns: { true }, whoHasIt: { nil },
                                              protect: {}, forgetCloudView: {}, engine: engine)
                #expect(try Self.confirmBookId(url) == id.map(JSONValue.string), "\(name): the replaced book's id was carried over")
            }
        }
    }

    @Test("yeses: this book's for connectors it no longer has go; the newest are kept, the rest go")
    func connectorYesesPruned() {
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
    func connectorNoGrantNeverConfirmed() async throws {
        try await Self.confirmWithDefaults { shop in
            let bare: JSONValue = .object(["id": .string("com.example.courier")])
            await shop.confirmConnector(bare)
            #expect(!(await shop.connectorConfirmed(bare)))
        }
    }

    @Test("an event for an unconfirmed Mac waits in the outbox, held, without spending a try, until its hold runs out")
    func connectorEventHeld() async throws {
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
    func connectorAgreedLine() async throws {
        // A loaded shop's words: a bare Words() has no catalogue and says keys.
        let shop = Shop()
        await shop.load(.sample)
        let words = shop.words
        let riyadh = try #require(TimeZone(identifier: "Asia/Riyadh"))
        // 2 Dec 21:30 UTC is 3 Dec 00:30 in Riyadh: the shop's day, not UTC's.
        let line = Shop.agreedLine(Self.confirmEntry(grantedAt: "2026-12-02T21:30:00.000Z"), words: words, timeZone: riyadh)
        #expect(line != "plg.agreed_on", "the word is missing on the Mac")
        #expect((line.contains("3 Dec") || line.contains("Dec 3")) && !line.contains("2 Dec") && !line.contains("Dec 2"), Comment(rawValue: line))
        #expect(line.contains("2026") && line.contains("1.0.0"), Comment(rawValue: line))
        // West of UTC the same moment is still 2 Dec.
        let la = try #require(TimeZone(identifier: "America/Los_Angeles"))
        let west = Shop.agreedLine(Self.confirmEntry(grantedAt: "2026-12-02T21:30:00.000Z"), words: words, timeZone: la)
        #expect(west.contains("2 Dec") || west.contains("Dec 2"), Comment(rawValue: west))
        // Without fractional seconds it still reads.
        #expect(Shop.agreedLine(Self.confirmEntry(grantedAt: "2026-12-02T21:30:00Z"), words: words, timeZone: riyadh) == line)
        #expect(Shop.agreedLine(Self.confirmEntry(), words: words) == words.callIt("plg.what_agreed", ["version": .string("1.0.0")]))
    }

    @Test("every send point asks first: a button refuses, an event is held, a refresh skips")
    func connectorEverySendPointAsks() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let actions = try String(contentsOf: dir.appending(path: "Shop+ConnectorActions.swift"), encoding: .utf8)
        #expect(actions.contains(#"guard await connectorConfirmed(entry) else { return (false, words.callIt("plg.hold_row")) }"#))
        #expect(actions.contains("await holdConnectorEvent(item)"))
        let refresh = try String(contentsOf: dir.appending(path: "Shop+ConnectorRefresh.swift"), encoding: .utf8)
        #expect(refresh.contains("guard await connectorConfirmed(entry) else { continue }"))
    }

    @Test("the first-send sheet names each key a grant sends, per host, by name only")
    func connectorKeyLines() {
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
        // A grant with NO routes sends any key to every domain: said, never left out.
        let routeless: JSONValue = .object(["fields": .array([.string("a")]),
                                            "domains": .array([.string("x.example"), .string("y.example")])])
        let wide = Shop.connectorKeyLines(routeless)
        #expect(wide.map(\.host) == ["x.example", "y.example"] && wide.allSatisfy { $0.names == ["*"] })
    }

    @Test("the sidebar notice counts what waits for THIS Mac's yes, and stops once it is given")
    func connectorAwaitingYes() async throws {
        let e = Self.confirmEntry()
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
    func connectorSheetSaysItAll() throws {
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
