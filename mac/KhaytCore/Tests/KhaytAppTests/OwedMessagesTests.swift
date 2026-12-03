import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A move's CUSTOMER messages are AT LEAST ONCE (Turki, Nov 30: a duplicate is
/// better than a missed message): recorded in the move's own write
/// (`settings.lanOwed`, the shared outbox, `lib/lan-owed.js`), sent after it by
/// `drainOwedMessages`, marked done only once sent, and drained again at launch.
/// In `LibraryEditPerfTests`, which is `@Suite(.serialized)`: a store-backed
/// shop sets the support folder.
extension LibraryEditPerfTests {

    /// A book whose move to Completed owes a Telegram message, moved — the
    /// write as the move makes it, before anything is sent.
    @MainActor static func movedBook() async throws -> [String: JSONValue] {
        var root = TelegramTests.book(TelegramTests.configured)
        _ = try await TelegramTests.move(&root, .completed)
        return root
    }

    @MainActor static func owed(_ settings: [String: JSONValue]) -> [[String: JSONValue]] {
        guard case .array(let list)? = settings["lanOwed"] else { return [] }
        return list.compactMap { entry -> [[String: JSONValue]]? in
            guard case .object(let e) = entry, case .array(let effects)? = e["effects"] else { return nil }
            return effects.compactMap { if case .object(let o) = $0 { return o }; return nil }
        }.flatMap { $0 }
    }

    @MainActor static func settingsOnDisk(_ url: URL) throws -> [String: JSONValue] {
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        if case .object(let s)? = root["settings"] { return s }
        return [:]
    }

    @Test("a move records the customer's message in its own write, with the shared stable id")
    @MainActor func recordedInTheWrite() async throws {
        let root = try await Self.movedBook()
        guard case .object(let settings)? = root["settings"] else { Issue.record("no settings"); return }
        let effects = Self.owed(settings)
        let telegram = try #require(effects.first { MoveJobTests.string($0["type"]) == "telegram" })
        let job = try #require(MoveJobTests.row(root, "printLog", "J1"))
        let expected = try await KhaytEngine().owedEffectId(order: .object(job), type: "telegram", event: nil)
        #expect(MoveJobTests.string(telegram["id"]) == expected)
        #expect(MoveJobTests.string(telegram["newStatus"]) == "completed")
        // Only the kind and the status: no token, no message text, in a list a phone is handed.
        #expect(telegram["botToken"] == nil && telegram["message"] == nil)
    }

    @Test("a crash between the write and the send: the next launch's drain sends it once and marks it done")
    @MainActor func crashBetweenThenLaunch() async throws {
        let root = try await Self.movedBook()
        try await withPerfBook(root) { shop, url in
            // The app went away after the write: the book holds the owed message.
            let before = try Self.settingsOnDisk(url)
            #expect(!Self.owed(before).isEmpty)
            var sent: [String] = []
            await shop.drainOwedMessages { one in
                if case .telegram(let m) = one { sent.append(m.chatId) }
                return true
            }
            #expect(sent == ["-100123456"], Comment(rawValue: "\(sent)"))
            let after = try Self.settingsOnDisk(url)
            #expect(Self.owed(after).isEmpty, "sent, and still owed")
            await shop.settleLibraryWrites()
        }
    }

    @Test("what only the DESKTOP runs — a deduction, a webhook, any other type — survives a Mac drain, counted (#2964 read)")
    @MainActor func desktopTypesSurviveAMacDrain() async throws {
        var root = try await Self.movedBook()
        // Beside the Telegram message the move owes: a type the shared outbox
        // does not know, and two it owes that only the desktop's drain sends.
        guard case .object(var s)? = root["settings"], case .array(var list)? = s["lanOwed"],
              case .object(var entry)? = list.first, case .array(var effects)? = entry["effects"] else {
            Issue.record("the moved book owes nothing"); return
        }
        effects.append(.object(["id": .string("owed-accounting-1"), "type": .string("accounting")]))
        effects.append(.object(["id": .string("owed-deduct-1"), "type": .string("deduct_filament")]))
        effects.append(.object(["id": .string("owed-webhook-1"), "type": .string("order_webhook")]))
        entry["effects"] = .array(effects)
        list[0] = .object(entry)
        s["lanOwed"] = .array(list)
        root["settings"] = .object(s)
        try await withPerfBook(root) { shop, url in
            var kinds: [String] = []
            await shop.drainOwedMessages { one in
                if case .telegram = one { kinds.append("telegram") } else { kinds.append("other") }
                return true
            }
            #expect(kinds == ["telegram"], Comment(rawValue: "\(kinds)"))
            let after = try Self.settingsOnDisk(url)
            // Telegram went; everything else is the desktop's, untouched and counted.
            let left = Set(Self.owed(after).compactMap { Shop.plainString($0["id"]) })
            #expect(left == ["owed-accounting-1", "owed-deduct-1", "owed-webhook-1"],
                    Comment(rawValue: "a Mac drain dropped what the desktop delivers: \(left)"))
            #expect(Self.owed(after).allSatisfy { $0["retry"] == nil && $0["failed"] == nil },
                    "a Mac drain used a try on what it never runs")
            #expect(shop.owedForDesktop == 3)
            await shop.settleLibraryWrites()
        }
    }

    @Test("two drains at once send it once; one after it is done sends nothing")
    @MainActor func doubleDrain() async throws {
        let root = try await Self.movedBook()
        try await withPerfBook(root) { shop, url in
            var sends = 0
            let send: @MainActor (Shop.OwedSend) async -> Bool = { _ in
                sends += 1
                try? await Task.sleep(for: .milliseconds(50))
                return true
            }
            // Two drains at once, as a move's and a pass's can be.
            let first = Task { await shop.drainOwedMessages(send: send) }
            let second = Task { await shop.drainOwedMessages(send: send) }
            await first.value
            await second.value
            #expect(sends == 1, "a message was sent twice by two drains")
            await shop.load(shop.source)
            await shop.drainOwedMessages(send: send)
            #expect(sends == 1, "a message marked done was sent again")
            let after = try Self.settingsOnDisk(url)
            #expect(Self.owed(after).isEmpty)
            await shop.settleLibraryWrites()
        }
    }

    @Test("an older owed message is dropped when a newer move owes the same channel: never an old one after a new one")
    @MainActor func olderIsSuperseded() async throws {
        var root = try await Self.movedBook()
        // An OLDER owed move of the same job and channel, as a crash before
        // its drain would have left it: an earlier completion (the job was
        // reopened and completed again) — a message this bot DOES send, so
        // only the rule keeps it from going (`notifyOnComplete` only: an
        // older Printing would build no message at all and prove nothing).
        guard case .object(var settings)? = root["settings"], case .array(var list)? = settings["lanOwed"],
              case .object(let newer)? = list.first else { Issue.record("nothing owed"); return }
        var older = newer
        older["id"] = .string("J1:completed@2000-01-01T00-00-00.000Z")
        older["transition"] = .string("completed@2000-01-01T00-00-00.000Z")
        older["effects"] = .array([.object(["type": .string("telegram"), "newStatus": .string("completed"),
                                            "id": .string("owed_J1_completed@2000-01-01T00-00-00.000Z_telegram")])])
        list.insert(.object(older), at: 0)
        settings["lanOwed"] = .array(list)
        root["settings"] = .object(settings)
        try await withPerfBook(root) { shop, url in
            var said: [String] = []
            await shop.drainOwedMessages { one in
                if case .telegram(let m) = one { said.append(m.message) }
                return true
            }
            #expect(said.count == 1, "the superseded older message was sent too: \(said)")
            let after = try Self.settingsOnDisk(url)
            #expect(Self.owed(after).isEmpty, "the superseded one is still owed")
            await shop.settleLibraryWrites()
        }
    }

    /// The shared rule (`lib/lan-owed.js dropAsSuperseded`, #2831), as the
    /// desktop's drain asks it: a move the job has moved on from owes no
    /// message — not one with the old status, and not one with the new.
    @Test("a message owed by a move the job has since moved on from is dropped unsent, and no longer owed")
    @MainActor func movedOnIsDropped() async throws {
        var root = try await Self.movedBook()
        // Moved on since, by something that owed no Telegram: the job now says Shipped.
        root["printLog"] = .array(Shop.rows(root, "printLog").map { row in
            guard case .object(var o) = row, MoveJobTests.string(o["id"]) == "J1" else { return row }
            o["status"] = .string("shipped")
            return .object(o)
        })
        try await withPerfBook(root) { shop, url in
            var said: [String] = []
            await shop.drainOwedMessages { one in
                if case .telegram(let m) = one { said.append(m.message) }
                return true
            }
            #expect(said.isEmpty, "a stale message went: \(said)")
            let after = try Self.settingsOnDisk(url)
            #expect(Self.owed(after).isEmpty, "the dropped one is still owed")
            await shop.settleLibraryWrites()
        }
    }

    static func telegramOwed(_ url: URL) throws -> [[String: JSONValue]] {
        owed(try settingsOnDisk(url)).filter { MoveJobTests.string($0["type"]) == "telegram" }
    }

    /// Delivery audit M4 (Dec 3): the Mac gave up after five passes, about
    /// 25 minutes; the shared ladder (`lib/lan-owed.js recordFailure`) gives
    /// it 48 hours, as the desktop does.
    @Test("a failing send climbs the shared ladder and is given up 48 h after its first failure, not 25 minutes")
    @MainActor func failureStaysOwed() async throws {
        let root = try await Self.movedBook()
        try await withPerfBook(root) { shop, url in
            let start = Date()
            var clock = start
            shop.owedNow = { clock }
            var tries = 0
            // The first failure: one try, next in 1 minute, clock started.
            await shop.drainOwedMessages { _ in tries += 1; return false }
            await shop.load(shop.source)
            var left = try Self.telegramOwed(url)
            guard case .object(let retry)? = left.first?["retry"] else { Issue.record("no retry: \(left)"); return }
            #expect(MoveJobTests.number(retry["tries"]) == 1 && retry["firstAt"] != nil && retry["nextAt"] != nil)
            // A whole day of failures, each tried the moment its rung comes:
            // far past the old five tries, and still owed, never given up.
            let iso = ISO8601DateFormatter()
            iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            while clock < start.addingTimeInterval(24 * 3600) {
                await shop.load(shop.source)
                left = try Self.telegramOwed(url)
                guard left.first?["failed"] == nil else {
                    Issue.record("given up after \(tries) tries, \(Int(clock.timeIntervalSince(start) / 60)) min"); return
                }
                guard case .object(let r)? = left.first?["retry"], let at = MoveJobTests.string(r["nextAt"]),
                      let next = iso.date(from: at) else { Issue.record("no next try: \(left)"); return }
                clock = next.addingTimeInterval(1)
                await shop.drainOwedMessages { _ in tries += 1; return false }
            }
            #expect(tries >= 7, "only \(tries) tries in a day")
            // Two days on: the next failed try gives it up, said and kept.
            clock = start.addingTimeInterval(48 * 3600 + 60)
            await shop.drainOwedMessages { _ in tries += 1; return false }
            await shop.load(shop.source)
            left = try Self.telegramOwed(url)
            guard case .object(let failed)? = left.first?["failed"] else { Issue.record("not given up: \(left)"); return }
            #expect(MoveJobTests.string(failed["reason"]) == "expired")
            #expect(shop.moveProblem != nil, "given up silently")
            // A failed one is not tried again by later drains.
            clock = clock.addingTimeInterval(7 * 3600)
            let before = tries
            await shop.drainOwedMessages { _ in tries += 1; return true }
            #expect(tries == before)
            await shop.settleLibraryWrites()
        }
    }

    /// #2899 review A: an id left `owedInFlight` after its send but before
    /// the write marking it done, so a drain starting in that window — a
    /// move's, or the five-minute pass — read the stale list and sent it again.
    @Test("a drain that starts after a send but before it is written done does not send it again")
    @MainActor func noSecondSendBeforeTheWrite() async throws {
        let root = try await Self.movedBook()
        try await withPerfBook(root) { shop, url in
            var sends = 0
            var second: Task<Void, Never>?
            var send: (@MainActor (Shop.OwedSend) async -> Bool)!
            send = { _ in
                sends += 1
                // Sent. The next drain starts NOW, before this one writes it done.
                if second == nil { second = Task { await shop.drainOwedMessages(send: send) } }
                return true
            }
            await shop.drainOwedMessages(send: send)
            await second?.value
            #expect(sends == 1, "sent again by a drain that read the list before it was written done")
            let left = try Self.settingsOnDisk(url)
            #expect(Self.owed(left).isEmpty)
            await shop.settleLibraryWrites()
        }
    }

    /// #2899 review B: with "Make no internet calls" on, every send was
    /// refused and each refusal used a try, so the switch gave messages up.
    @Test("switched off: nothing is sent and no try is used; switched back on: sent once")
    @MainActor func waitsForTheSwitch() async throws {
        let root = try await Self.movedBook()
        try await withPerfBook(root) { shop, url in
            let gate = OutboundGate()
            gate.update(book: .settings(.object(["network": .object(["offline": .bool(true)])])))
            shop.outboundGate = gate
            var sends = 0
            for _ in 0..<6 {
                await shop.drainOwedMessages { _ in sends += 1; return true }
            }
            #expect(sends == 0, "sent with the switch on")
            let held = Self.owed(try Self.settingsOnDisk(url)).filter { MoveJobTests.string($0["type"]) == "telegram" }
            #expect(held.count == 1 && held.first?["retry"] == nil && held.first?["failed"] == nil,
                    Comment(rawValue: "\(held)"))
            gate.update(book: .settings(.object([:])))
            await shop.drainOwedMessages { _ in sends += 1; return true }
            #expect(sends == 1)
            let left = try Self.settingsOnDisk(url)
            #expect(Self.owed(left).isEmpty)
            await shop.settleLibraryWrites()
        }
    }

    /// #2926 read, 4: the switch turned on DURING a send. The sender's refusal
    /// is the switch's, not the provider's: held, no try used.
    @Test("the switch flips on during a send: the message stays owed and no try is used")
    @MainActor func gateFlipsDuringSend() async throws {
        let root = try await Self.movedBook()
        try await withPerfBook(root) { shop, url in
            let gate = OutboundGate()
            gate.update(book: .settings(.object([:])))
            shop.outboundGate = gate
            await shop.drainOwedMessages { _ in
                // The shop turns "Make no internet calls" on while this goes out.
                gate.update(book: .settings(.object(["network": .object(["offline": .bool(true)])])))
                return false
            }
            let held = Self.owed(try Self.settingsOnDisk(url)).filter { MoveJobTests.string($0["type"]) == "telegram" }
            #expect(held.count == 1, "the message was dropped")
            #expect(held.first?["retry"] == nil && held.first?["failed"] == nil,
                    Comment(rawValue: "a try was used on the switch's refusal: \(held)"))
            await shop.settleLibraryWrites()
        }
    }

    /// #2899 third read, 2: every move drains everything, so a burst of moves
    /// must not spend a message's tries. On the ladder a failed message waits
    /// its rung (1 minute after the first failure) whatever drains meanwhile.
    @Test("a failed message waits its rung: drains in quick succession neither send nor count it again")
    @MainActor func oneTryPerPass() async throws {
        let root = try await Self.movedBook()
        try await withPerfBook(root) { shop, url in
            var clock = Date()
            shop.owedNow = { clock }
            var tries = 0
            for _ in 0..<4 { await shop.drainOwedMessages { _ in tries += 1; return false } }
            #expect(tries == 1, "tried again before its next rung")
            var left = try Self.telegramOwed(url)
            if case .object(let retry)? = left.first?["retry"] { #expect(MoveJobTests.number(retry["tries"]) == 1) }
            else { Issue.record("no retry: \(left)") }
            clock = clock.addingTimeInterval(61)
            await shop.drainOwedMessages { _ in tries += 1; return true }
            #expect(tries == 2)
            left = try Self.telegramOwed(url)
            #expect(left.isEmpty)
            await shop.settleLibraryWrites()
        }
    }

    /// #2899 third read, 1: drain D claims p and is slow; drain A skips p,
    /// sends i, writes it done and lets it go; D walks on to i in the list
    /// it read at the start and found it unclaimed.
    @Test("a slow drain does not send what a faster one has sent and written done meanwhile")
    @MainActor func staleListDoesNotResend() async throws {
        var root = try await Self.movedBook()
        // A second owed message, i, after the first, p, in the same book.
        guard case .object(var settings)? = root["settings"], case .array(var list)? = settings["lanOwed"],
              case .object(let first)? = list.first else { Issue.record("nothing owed"); return }
        var second = first
        second["id"] = .string("J1:second")
        second["effects"] = .array([.object(["type": .string("telegram"), "newStatus": .string("completed"),
                                             "id": .string("owed_second_telegram")])])
        list.append(.object(second))
        settings["lanOwed"] = .array(list)
        root["settings"] = .object(settings)
        try await withPerfBook(root) { shop, url in
            var sent: [Int] = []
            var faster: Task<Void, Never>?
            var n = 0
            var slow: (@MainActor (Shop.OwedSend) async -> Bool)!
            slow = { _ in
                n += 1
                let mine = n
                sent.append(mine)
                if faster == nil {
                    // Drain A runs to the end while D is still on p.
                    faster = Task { await shop.drainOwedMessages { _ in n += 1; sent.append(n); return true } }
                    await faster?.value
                }
                return true
            }
            await shop.drainOwedMessages(send: slow)
            #expect(sent.count == 2, "a message was sent twice: \(sent)")
            let after = try Self.settingsOnDisk(url)
            #expect(Self.owed(after).isEmpty)
            await shop.settleLibraryWrites()
        }
    }

    /// #2926 read, 3 and 5: the early rungs need a wake, ONE for a burst,
    /// timed from the write, and a test must never arm a real one.
    @Test("a failure arms one wake at its first rung, timed from the write; a burst arms no second")
    @MainActor func oneWakeAtTheRung() async throws {
        let root = try await Self.movedBook()
        try await withPerfBook(root) { shop, _ in
            let start = Date()
            var clock = start
            shop.owedNow = { clock }
            var waits: [Double] = []
            shop.owedWakeScheduler = { ms, _ in waits.append(ms) }
            await shop.drainOwedMessages { _ in false }
            #expect(waits.count == 1, "no wake for the 1-minute rung: \(waits)")
            if let w = waits.first { #expect(w >= 60_000 && w <= 61_000, "wait \(w)") }
            // A burst of moves draining inside that minute: no second wake.
            for _ in 0..<3 {
                clock = clock.addingTimeInterval(5)
                await shop.drainOwedMessages { _ in false }
            }
            #expect(waits.count == 1, "a wake per drain: \(waits)")
            await shop.settleLibraryWrites()
        }
    }

    @Test("one pending wake: the same or a later due time arms nothing new; an earlier one does")
    @MainActor func wakeIsDeduplicated() async {
        let shop = Shop()
        var waits: [Double] = []
        shop.owedWakeScheduler = { ms, _ in waits.append(ms) }
        shop.wakeOwedDrain(at: 60_000, now: 0)
        shop.wakeOwedDrain(at: 60_000, now: 1_000)
        shop.wakeOwedDrain(at: 300_000, now: 2_000)
        #expect(waits.count == 1, "\(waits)")
        shop.wakeOwedDrain(at: 30_000, now: 3_000)
        #expect(waits.count == 2, "an earlier rung must still get its wake: \(waits)")
    }

    /// #2926 read, 5: isDue must read the effect as the book holds it NOW.
    /// Drain D is slow on p; meanwhile drain A fails i (its next rung a
    /// minute away); D reaches i in the list it began with, where i still
    /// looks due, and must not send it.
    @Test("isDue reads the live effect: a message another drain just failed is not sent again at once")
    @MainActor func isDueReadsLive() async throws {
        var root = try await Self.movedBook()
        guard case .object(var settings)? = root["settings"], case .array(var list)? = settings["lanOwed"],
              case .object(let first)? = list.first else { Issue.record("nothing owed"); return }
        var second = first
        second["id"] = .string("J1:second")
        second["effects"] = .array([.object(["type": .string("telegram"), "newStatus": .string("completed"),
                                             "id": .string("owed_second_telegram")])])
        list.append(.object(second))
        settings["lanOwed"] = .array(list)
        root["settings"] = .object(settings)
        try await withPerfBook(root) { shop, _ in
            var sends = 0
            var other: Task<Void, Never>?
            var slow: (@MainActor (Shop.OwedSend) async -> Bool)!
            slow = { _ in
                sends += 1
                if other == nil {
                    // Drain A fails everything it can reach (i), while D is on p.
                    other = Task { await shop.drainOwedMessages { _ in sends += 1; return false } }
                    await other?.value
                }
                return true
            }
            await shop.drainOwedMessages(send: slow)
            #expect(sends == 2, "i was sent again inside its first rung: \(sends) sends")
            await shop.settleLibraryWrites()
        }
    }

    @Test("an owed WhatsApp update keeps only what its milestone reads of the old job, not the job")
    func whatsAppKeepsFourFields() {
        let job: JSONValue = .object(["id": .string("J1"), "status": .string("printing"), "clientName": .string("Nouf"),
                                      "phone": .string("0500000000"), "total": .number(99), "shippedAt": .string("x")])
        #expect(Shop.milestoneFields(job) == .object(["status": .string("printing"), "shippedAt": .string("x")]))
    }
}
