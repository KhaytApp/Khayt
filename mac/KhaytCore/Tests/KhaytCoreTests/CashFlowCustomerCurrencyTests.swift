import Foundation
import Testing
@testable import KhaytCore

/// Money fuzz r5 (Dec 9): the cash flow converts money paid before a void, after a void, and kept above
/// the bill with the order's rate into the shop's currency. A job with no `currency` of its own is in its
/// CUSTOMER's currency, which only the client record says, so that conversion needs the clients, as
/// revenue already had them (#3164). Without them 500 dinars read as 500 riyals, while the journal
/// booked them right. Repro: ~/Khayt-proposals/money-fuzz-dec9/repro/r5-cash-flow-customer-currency.js.
struct CashFlowCustomerCurrencyTests {
    static let settings: [String: JSONValue] = ["currency": .string("SAR"), "exchangeRates": .object(["KWD": .number(12.2)])]
    static let clients: [JSONValue] = [.object(["id": .string("c1"), "name": .string("Kuwait customer"), "currency": .string("KWD")])]

    @Test("500 KWD paid, then voided: the cash flow collects 6,100 SAR, not 500")
    func voidedInTheCustomersCurrency() async throws {
        let engine = try KhaytEngine()
        let order: JSONValue = .object([
            "id": .string("K"), "clientId": .string("c1"), "status": .string("completed"), "date": .string("2026-10-01"),
            "price": .number(500), "paidAmount": .number(500), "paidGross": .bool(true), "paidAt": .string("2026-10-03"),
        ])
        let voided = try await engine.voidInvoice(order, reason: "x", now: Date(timeIntervalSince1970: 1_792_486_800), logWaste: false,
                                            wasteId: "w", today: "2026-10-20", wasteNote: "")
        #expect(voided.ok)
        let flow = try await engine.cashFlow(orders: [voided.order], expenses: [], endMonth: "2026-12", months: 6,
                                       settings: Self.settings, clients: Self.clients)
        #expect(abs(flow.totals.collected + flow.totals.undated - 6100) < 0.005,
                "collected \(flow.totals.collected), undated \(flow.totals.undated)")
        let october = flow.rows.first { $0.month == "2026-10" }
        #expect(abs((october?.collected ?? 0) - 6100) < 0.005, "the payment is cash in its own month")
    }

    @Test("a job priced in the shop's own currency is unchanged")
    func shopCurrencyUnchanged() async throws {
        let engine = try KhaytEngine()
        let order: JSONValue = .object([
            "id": .string("S"), "status": .string("completed"), "date": .string("2026-10-01"),
            "price": .number(500), "paidAmount": .number(500), "paidGross": .bool(true), "paidAt": .string("2026-10-03"),
        ])
        let voided = try await engine.voidInvoice(order, reason: "x", now: Date(timeIntervalSince1970: 1_792_486_800), logWaste: false,
                                            wasteId: "w", today: "2026-10-20", wasteNote: "")
        let flow = try await engine.cashFlow(orders: [voided.order], expenses: [], endMonth: "2026-12", months: 6,
                                       settings: Self.settings, clients: Self.clients)
        #expect(abs(flow.totals.collected + flow.totals.undated - 500) < 0.005)
    }
}
