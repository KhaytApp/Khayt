import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// #2941's read, D1: a payment, a parcel and a "shipped" from a phone owe what
/// the owner path's own buttons send — and the LAN write dropped all of it.
/// These go through `Shop.lanRestWrite` on a real book, as the app runs it,
/// and look at what reached the delivery machinery: with "Make no internet
/// calls" on, a webhook is parked on the book's queue (`waitingOnGate`)
/// rather than sent, which is something a test can read back. In
/// `LibraryEditPerfTests` (`@Suite(.serialized)`): a store-backed shop sets
/// the support folder.
extension LibraryEditPerfTests {

    static let paymentAndShipHooks: [String: JSONValue] = [
        "autoDeduct": .bool(true),
        "webhooks": .object([
            "enabled": .bool(true),
            "subscriptions": .array([.object([
                "id": .string("W1"), "url": .string("https://example.test/hook"),
                "events": .array([.string("payment_received"), .string("order_shipped")]),
                "enabled": .bool(true),
            ])]),
        ]),
    ]

    @MainActor static func lanCtx(_ rand: String) -> JSONValue {
        let now = Date()
        return .object([
            "nowMs": .number((now.timeIntervalSince1970 * 1000).rounded()),
            "nowIso": .string(StoreWriter.iso(now)),
            "today": .string(Shop.localDay(now)),
            "rand": .string(rand),
            "actor": .object(["device": .string("dev-mgr"), "role": .string("manager")]),
        ])
    }

    @MainActor static func queuedEvents(_ url: URL) throws -> [String] {
        try pending(url).compactMap { MoveJobTests.string($0["event"]) }
    }

    @MainActor static func offline(_ shop: Shop) {
        let gate = OutboundGate()
        gate.update(book: .settings(.object(["network": .object(["offline": .bool(true)])])))
        shop.outboundGate = gate
    }

    @Test("a payment from a phone delivers its payment_received webhook, once per payment")
    @MainActor func lanPaymentDelivers() async throws {
        let root = MoveJobTests.book(settings: Self.paymentAndShipHooks)
        try await withPerfBook(root) { shop, url in
            Self.offline(shop)
            let pay: JSONValue = .object(["amount": .number(100), "method": .string("cash")])
            let out = try await shop.lanRestWrite("orderPayment", args: [.string("J1"), pay, Self.lanCtx("ab12")])
            #expect(out.status == 200, Comment(rawValue: "\(out.body)"))
            await shop.settleLanOutward()
            let afterOne = try Self.queuedEvents(url)
            #expect(afterOne.filter { $0 == "payment_received" }.count == 1,
                    "the payment's webhook never reached the delivery queue: \(afterOne)")
            // A second payment is a second delivery; a refused one is none.
            _ = try await shop.lanRestWrite("orderPayment", args: [.string("J1"), pay, Self.lanCtx("cd34")])
            let refused = try await shop.lanRestWrite("orderPayment",
                                                      args: [.string("J1"), .object(["amount": .number(9_999)]), Self.lanCtx("ef56")])
            #expect(refused.status == 409)
            await shop.settleLanOutward()
            let afterThree = try Self.queuedEvents(url)
            #expect(afterThree.filter { $0 == "payment_received" }.count == 2, Comment(rawValue: "\(afterThree)"))
            await shop.settleLibraryWrites()
        }
    }

    @Test("a phone's ship and mark shipped deliver order_shipped once, on the edge into shipped")
    @MainActor func lanShipDeliversOnce() async throws {
        var root = MoveJobTests.book(settings: Self.paymentAndShipHooks)
        if case .array(var jobs)? = root["printLog"], case .object(var j)? = jobs.first {
            j["status"] = .string("completed")
            jobs[0] = .object(j)
            root["printLog"] = .array(jobs)
        }
        try await withPerfBook(root) { shop, url in
            Self.offline(shop)
            let first = try await shop.lanRestWrite("orderShipped", args: [.string("J1"), Self.lanCtx("ab12")])
            #expect(first.status == 200, Comment(rawValue: "\(first.body)"))
            await shop.settleLanOutward()
            let shippedOnce = try Self.queuedEvents(url)
            #expect(shippedOnce.filter { $0 == "order_shipped" }.count == 1, "mark shipped sent nothing: \(shippedOnce)")
            // Shipped again, and a tracking number added: not a second parcel.
            _ = try await shop.lanRestWrite("orderShipped", args: [.string("J1"), Self.lanCtx("cd34")])
            _ = try await shop.lanRestWrite("orderShip", args: [
                .string("J1"), .object(["carrier": .string("smsa"), "tracking": .string("T1")]), Self.lanCtx("ef56")])
            await shop.settleLanOutward()
            let stillOnce = try Self.queuedEvents(url)
            #expect(stillOnce.filter { $0 == "order_shipped" }.count == 1,
                    "a job already in the post was announced again: \(stillOnce)")
            await shop.settleLibraryWrites()
        }
    }

}
