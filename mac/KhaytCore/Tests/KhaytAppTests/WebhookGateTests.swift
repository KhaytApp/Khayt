import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// "Make no internet calls" HOLDS a move's webhook; it does not fail it
/// (#2907 read, Dec 2). Refused by the gate, `deliver` threw and the refusal
/// was recorded as a failed try: the 48 h started at the move and a try was
/// used, so a shop that kept the switch on for three days had its webhook
/// given up at the first real failure after. In `LibraryEditPerfTests`
/// (`@Suite(.serialized)`): a store-backed shop sets the support folder.
extension LibraryEditPerfTests {

    @MainActor static func pending(_ url: URL) throws -> [[String: JSONValue]] {
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        guard case .object(let s)? = root["settings"], case .object(let wh)? = s["webhooks"],
              case .array(let list)? = wh["pending"] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    @MainActor static func logLines(_ url: URL) throws -> Int {
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        guard case .object(let s)? = root["settings"], case .object(let wh)? = s["webhooks"],
              case .array(let list)? = wh["deliveries"] else { return 0 }
        return list.count
    }

    @Test("switched off: a move's webhook is held on the queue as parked — no try used, no 48 h started, nothing logged")
    @MainActor func webhookHeldByTheSwitch() async throws {
        var root = MoveJobTests.book(settings: OwedWebhookTests.subscribed)
        let owed = try await MoveJobTests.moveFully(&root, "J1", .completed).webhooks
        let one = try #require(owed.first)
        try await withPerfBook(root) { shop, url in
            let gate = OutboundGate()
            gate.update(book: .settings(.object(["network": .object(["offline": .bool(true)])])))
            shop.outboundGate = gate
            let before = try Self.pending(url).first { MoveJobTests.string($0["id"]) == one.deliveryId }
            #expect(before != nil && before?["firstAttemptAt"] == nil, "parked by the move, not tried")
            await shop.fire(owed)
            let after = try Self.pending(url).first { MoveJobTests.string($0["id"]) == one.deliveryId }
            #expect(after?["firstAttemptAt"] == nil, "the switch started the 48 h: \(String(describing: after))")
            #expect(MoveJobTests.number(after?["attempt"]) == 1, "the switch used a try")
            #expect(try Self.logLines(url) == 0, "a held webhook was logged as a failure")
            #expect(shop.moveProblem == nil, "held by the switch is not a failed consumer")
            // A retry pass with the switch still on sends nothing and changes nothing.
            await shop.retryDueWebhooks()
            #expect(try Self.pending(url).first { MoveJobTests.string($0["id"]) == one.deliveryId }?["firstAttemptAt"] == nil)
            await shop.settleLibraryWrites()
        }
    }

    /// #2907 re-read: Resend under the switch said it had not gone, and
    /// parked it anyway, so it went out later on its own — and wrote the book
    /// for a button that did nothing.
    @Test("switched off: Resend writes nothing and parks nothing; the shop is told the switch is on")
    @MainActor func resendHeldWritesNothing() async throws {
        var settings = OwedWebhookTests.subscribed
        guard case .object(var wh)? = settings["webhooks"] else { Issue.record("no webhooks"); return }
        wh["deliveries"] = .array([.object([
            "id": .string("dlv_1"), "subscriptionId": .string("W1"), "event": .string("status_changed"),
            "at": .string("2026-12-02T10:00:00.000Z"), "status": .string("failed"), "httpStatus": .number(503),
            "attempts": .number(3), "error": .string("HTTP 503"), "payload": .object(["orderId": .string("J1")]),
        ])])
        settings["webhooks"] = .object(wh)
        let root = MoveJobTests.book(settings: settings)
        try await withPerfBook(root) { shop, url in
            let gate = OutboundGate()
            gate.update(book: .settings(.object(["network": .object(["offline": .bool(true)])])))
            shop.outboundGate = gate
            let line = try #require(shop.webhookLog.first)
            let bytes = try Data(contentsOf: url)
            let said = await shop.resendWebhook(line)
            #expect(said.hasPrefix("✗"), Comment(rawValue: said))
            #expect(said.contains(shop.words.callIt("mac.net_row_on")), "the shop is not told why")
            #expect(try Data(contentsOf: url) == bytes, "a Resend under the switch wrote the book")
            // Switched off and a pass run: nothing was left to go out on its own.
            gate.update(book: .settings(.object([:])))
            #expect(try Self.pending(url).isEmpty, "parked by a button the shop was told did nothing")
            await shop.settleLibraryWrites()
        }
    }

    @Test("switched off: a webhook not on the queue is parked there, with no 48 h")
    @MainActor func webhookNotQueuedIsParked() async throws {
        let root = MoveJobTests.book(settings: OwedWebhookTests.subscribed)
        let engine = try KhaytEngine()
        let owed = try await engine.webhookDeliveries(
            order: .object(["id": .string("J9")]),
            effects: [.init(kind: "webhook", event: "status_changed", newStatus: "completed")],
            settings: OwedWebhookTests.subscribed, shopName: "Acme", clientName: "", currency: "SAR",
            at: "2026-12-02T10:00:00.000Z", nowMs: Date().timeIntervalSince1970 * 1000)
        let one = try #require(owed.first)
        try await withPerfBook(root) { shop, url in
            let gate = OutboundGate()
            gate.update(book: .settings(.object(["network": .object(["offline": .bool(true)])])))
            shop.outboundGate = gate
            #expect(try Self.pending(url).isEmpty)
            await shop.fire(owed)
            let parked = try Self.pending(url).first { MoveJobTests.string($0["id"]) == one.deliveryId }
            #expect(parked != nil, "held and lost: not on the queue")
            #expect(parked?["firstAttemptAt"] == nil)
            await shop.settleLibraryWrites()
        }
    }
}
