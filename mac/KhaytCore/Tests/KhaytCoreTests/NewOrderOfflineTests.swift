import Foundation
import Testing
@testable import KhaytCore

/// `newOrder(offline:)` through the engine (`ctx.offline`, lib/order-new.js).
/// The rule's cases are `test/order-new-offline.test.js`; this holds the
/// crossing: the flag reaches the rule, and leaving it out changes nothing.
struct NewOrderOfflineTests {

    static let now = Date(timeIntervalSince1970: 1_800_000_000)
    static let settings: [String: JSONValue] = ["invNumNext": .number(42), "invNumYear": .number(2027),
                                                "quoteNumNext": .number(7), "quoteNumYear": .number(2027)]
    static func input(quote: Bool) -> [String: JSONValue] {
        ["asQuote": .bool(quote), "project": .string("Bracket"), "margin": .number(50),
         "parts": .array([.object(["name": .string("A"), "material": .string("PLA"), "baseCost": .number(80),
                                   "printTime": .number(2), "qty": .number(1)])])]
    }

    func make(_ engine: KhaytEngine, quote: Bool, offline: Bool?) async throws -> NewOrder {
        let tokens = (tracking: [UInt8](repeating: 7, count: 16), quoteApproval: [UInt8](repeating: 9, count: 16))
        if let offline {
            return try await engine.newOrder(Self.input(quote: quote), orders: [], settings: Self.settings, now: Self.now,
                                             tokens: tokens, idTag: [0x0f, 0xa1, 2, 3], offline: offline)
        }
        return try await engine.newOrder(Self.input(quote: quote), orders: [], settings: Self.settings, now: Self.now,
                                         tokens: tokens, idTag: [0x0f, 0xa1, 2, 3])
    }

    @Test("offline: the phone's id form, no number, the settings handed back as they came")
    func offline() async throws {
        let engine = try KhaytEngine()
        for quote in [false, true] {
            let made = try await make(engine, quote: quote, offline: true)
            guard case .object(let o) = made.order else { Issue.record("no order"); return }
            #expect(o["id"] == .string("\(quote ? "QUO" : "INV")-2027-1800000000000-0fa1"))
            #expect(o["jobNumber"] == nil)
            #expect(o["invoiceNumber"] == .null)
            #expect(made.settings == Self.settings, "no counter moved")
        }
    }

    @Test("leaving the flag out is offline: false, and a number is allocated as before")
    func defaultUnchanged() async throws {
        let engine = try KhaytEngine()
        for quote in [false, true] {
            let a = try await make(engine, quote: quote, offline: nil)
            let b = try await make(engine, quote: quote, offline: false)
            #expect(a.order == b.order)
            #expect(a.settings == b.settings)
        }
        let order = try await make(engine, quote: false, offline: nil)
        guard case .object(let o) = order.order else { Issue.record("no order"); return }
        #expect(o["invoiceNumber"] == .string("INV-2027-0042"))
        #expect(order.settings["invNumNext"] == .number(43))
    }
}
