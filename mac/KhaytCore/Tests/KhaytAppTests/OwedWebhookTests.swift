import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A webhook a move owes is ON THE RETRY QUEUE in the move's own write, with
/// the move's stable id (`lib/lan-owed.js`, the desktop's #2804), so a quit or
/// a crash between the write and the send loses nothing: the next launch
/// sends it, with the same body id, and a receiver dedupes on that id
/// (at least once — Dev Hub, Nov 30).
@MainActor
struct OwedWebhookTests {

    static let subscribed: [String: JSONValue] = [
        "autoDeduct": .bool(true),
        "webhooks": .object([
            "enabled": .bool(true),
            "subscriptions": .array([.object([
                "id": .string("W1"), "url": .string("https://example.test/hook"),
                "events": .array([.string("status_changed")]), "enabled": .bool(true),
            ])]),
        ]),
    ]

    @Test("the shared id is the desktop's pinned vector")
    func desktopVector() async throws {
        let engine = try KhaytEngine()
        // test/lan-owed.test.js: INV-2026-0042, printing → completed at 2026-11-30T10:00:00Z.
        let order: JSONValue = .object([
            "id": .string("INV-2026-0042"), "status": .string("completed"),
            "statusHistory": .array([.object(["status": .string("printing"), "at": .string("2026-11-29T08:00:00.000Z")]),
                                     .object(["status": .string("completed"), "at": .string("2026-11-30T10:00:00.000Z")])]),
        ])
        let id = try await engine.owedEffectId(order: order, type: "webhook", event: "status_changed")
        #expect(id == "owed_INV-2026-0042_completed@2026-11-30T10-00-00.000Z_webhook-status_changed")
    }

    @Test("a move's webhook carries the move's stable id and is on the queue in the same write")
    func owedInTheWrite() async throws {
        var root = MoveJobTests.book(settings: Self.subscribed)
        let owed = try await MoveJobTests.moveFully(&root, "J1", .completed).webhooks
        let job = try #require(MoveJobTests.row(root, "printLog", "J1"))
        let expected = try await KhaytEngine().owedEffectId(order: .object(job), type: "webhook", event: "status_changed") + "_W1"
        #expect(expected.hasPrefix("owed_J1_completed@"), Comment(rawValue: expected))
        let one = try #require(owed.first)
        #expect(one.deliveryId == expected)
        // The wire body carries the same id: it is what a receiver dedupes on.
        let wire = String(decoding: try JSONEncoder().encode(one.body), as: UTF8.self)
        #expect(wire.contains(expected), Comment(rawValue: wire))
        // ON THE QUEUE, written by the move itself.
        guard case .object(let settings)? = root["settings"], case .object(let wh)? = settings["webhooks"],
              case .array(let pending)? = wh["pending"] else { Issue.record("nothing owed on the queue"); return }
        #expect(pending.contains { if case .object(let p) = $0 { return MoveJobTests.string(p["id"]) == expected }; return false })
    }

    @Test("a crash between the write and the send: the next launch sends it, with the same id")
    func crashBetween() async throws {
        let engine = try KhaytEngine()
        var root = MoveJobTests.book(settings: Self.subscribed)
        let owed = try await MoveJobTests.moveFully(&root, "J1", .completed).webhooks
        let id = try #require(owed.first?.deliveryId)
        guard case .object(let settings)? = root["settings"] else { Issue.record("no settings"); return }
        // Nothing was sent (the app went away). Not due yet in this session…
        let now = Date().timeIntervalSince1970 * 1000
        #expect(try await engine.webhookDue(settings["webhooks"] ?? .null, nowMs: now).isEmpty,
                "the sweep would race this session's own send")
        // …and due at the next launch, rebuilt with THE SAME id.
        let due = try await engine.webhookDue(settings["webhooks"] ?? .null, nowMs: now + Shop.owedWebhookGraceMs + 1000)
        let entry = try #require(due.first)
        let again = try #require(try await engine.webhookRedelivery(entry, settings: settings, resend: false,
                                                                    nowMs: now, at: "2026-11-30T10:05:00.000Z"))
        #expect(again.deliveryId == id)
    }

    @Test("a customer's quote approval: its webhook is owed in the approval's write, with its stable id")
    func approvalOwed() async throws {
        let engine = try KhaytEngine()
        var settings = Self.subscribed
        settings["webhooks"] = .object([
            "enabled": .bool(true),
            "subscriptions": .array([.object([
                "id": .string("W1"), "url": .string("https://example.test/hook"),
                "events": .array([.string("quote_approved")]), "enabled": .bool(true),
            ])]),
        ])
        var root = MoveJobTests.book(settings: settings)
        // The job as a quote the customer can approve.
        root["printLog"] = .array(Shop.rows(root, "printLog").map { row in
            guard case .object(var o) = row, MoveJobTests.string(o["id"]) == "J1" else { return row }
            o["status"] = .string("quote")
            return .object(o)
        })
        let approved = try await LanServerHost.approve(&root, engine: engine)
        guard case .object(let job)? = approved else { Issue.record("the rule refused the approval"); return }
        let expected = try await engine.owedEffectId(order: .object(job), type: "quote_approved", event: nil) + "_W1"
        #expect(expected.hasPrefix("owed_J1_pending@") && expected.hasSuffix("_quote_approved_W1"), Comment(rawValue: expected))
        guard case .object(let s)? = root["settings"], case .object(let wh)? = s["webhooks"],
              case .array(let pending)? = wh["pending"] else { Issue.record("nothing owed on the queue"); return }
        #expect(pending.contains { if case .object(let p) = $0 { return MoveJobTests.string(p["id"]) == expected }; return false })
        // What `afterLanApproval` sends is that same delivery.
        let sent = await Shop.approvalWebhooks(job: job, settings: s, clients: Shop.rows(root, "clients"), engine: engine)
        #expect(sent.map(\.deliveryId) == [expected])
    }

    @Test("sent in this session: the attempt clears it from the queue")
    func sentClears() async throws {
        let engine = try KhaytEngine()
        var root = MoveJobTests.book(settings: Self.subscribed)
        let owed = try await MoveJobTests.moveFully(&root, "J1", .completed).webhooks
        let one = try #require(owed.first)
        guard case .object(let settings)? = root["settings"] else { Issue.record("no settings"); return }
        let after = try await engine.webhookAttempt(webhooks: settings["webhooks"] ?? .null, delivery: one, status: 200,
                                                    error: nil, nowMs: Date().timeIntervalSince1970 * 1000,
                                                    at: "2026-11-30T10:00:01.000Z")
        guard case .object(let wh) = after.webhooks else { Issue.record("shape"); return }
        let left: [JSONValue] = { if case .array(let a)? = wh["pending"] { return a }; return [] }()
        #expect(left.isEmpty, "a delivered webhook is still owed and would be sent again")
    }
}

/// The approval write, as both LAN routes make it.
enum LanServerHost {
    @MainActor static func approve(_ root: inout [String: JSONValue], engine: KhaytEngine) async throws -> JSONValue? {
        try await Shop.applyQuoteApproval(into: &root, engine: engine, jobId: "J1", nowIso: "2026-11-30T10:00:00.000Z")
    }
}
