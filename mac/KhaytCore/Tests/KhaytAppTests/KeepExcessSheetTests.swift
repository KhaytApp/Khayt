import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// The Record payment sheet's keep-the-rest and delta rule (#3097, money fuzz r1 #3187; Figma 38 B3–B5),
/// through the Mac's own write (`Shop.recordPayment` with the sheet's opening, key and keep) on a book.
@Suite(.serialized) @MainActor
struct KeepExcessSheetTests {
    static let book: [String: JSONValue] = [
        "settings": .object(["currency": .string("SAR")]),
        "printLog": .array([.object([
            "id": .string("J"), "status": .string("completed"), "date": .string("2026-11-01"),
            "project": .string("Bracket"), "price": .number(1150), "paidAmount": .number(0),
            "paidGross": .bool(true), "paymentMethod": .string("cash"),
        ])]),
    ]
    func job(_ shop: Shop) -> Order? { shop.orders.first { $0.id == "J" } }
    func held(_ o: Order?) -> Double { max(0, (o?.overpaidIn ?? 0) - (o?.overpaidRefunded ?? 0)) }

    @Test("keep the rest, re-save untouched, refuse a new figure without the keep, lower into the sheet's own")
    func keepThenLower() async throws {
        try await withPerfBook(Self.book) { shop, _ in
            // B3: 1,200 typed on 1,150 owed, "Record 1,150 and keep 50 as owed back".
            #expect(await shop.recordPayment("J", amount: 1200, method: "cash", paidAt: Date(),
                                             opening: 0, key: "manual:t:1200", keepExcess: true))
            #expect(job(shop)?.paidAmount == 1150)
            #expect(abs(held(job(shop)) - 50) < 0.0005)
            #expect(abs((job(shop)?.overpaidMine ?? 0) - 50) < 0.0005, "the sheet's own kept money")

            // The sheet opened again opens at what is HELD, and an untouched save changes nothing.
            let opening = PaymentSheetPreflight.opening(paid: job(shop)?.paidAmount ?? 0, keptBack: held(job(shop)), digits: 2)
            #expect(opening == 1200)
            #expect(await shop.recordPayment("J", amount: 1200, method: "cash", paidAt: Date(),
                                             opening: opening, key: "manual:t2:1200"))
            #expect(job(shop)?.paidAmount == 1150 && abs(held(job(shop)) - 50) < 0.0005)

            // New money above the bill WITHOUT the keep: refused, with the figure owed; nothing changed.
            #expect(!(await shop.recordPayment("J", amount: 1300, method: "cash", paidAt: Date(),
                                               opening: opening, key: "manual:t2:1300")))
            #expect(shop.moveProblem?.contains("1,150") == true, "the refusal names the figure owed")
            #expect(job(shop)?.paidAmount == 1150 && abs(held(job(shop)) - 50) < 0.0005)

            // Lowering by 30 takes from the sheet's own kept money first: paid stays 1,150.
            #expect(PaymentSheetPreflight.state(typed: 1170, opening: opening, paidBefore: 1150, cap: 1150, keptBack: 50,
                                                keptMine: 50, digits: 2, live: true) == .none)
            #expect(await shop.recordPayment("J", amount: 1170, method: "cash", paidAt: Date(),
                                             opening: opening, key: "manual:t2:1170"))
            #expect(job(shop)?.paidAmount == 1150)
            #expect(abs(held(job(shop)) - 20) < 0.0005)

            // The portal's and the global flag stay off: only the manual sheet keeps overpaid money.
            #expect(Shop.overpaidWrites == false)
        }
    }

    @Test("the sheet passes the opening, the key and the keep, and the box opens at what is held")
    func sheetWiring() {
        let sheet = MenuCoverageTests.source("PaymentSheet.swift")
        #expect(sheet.contains("opening: open, key: key, keepExcess: keep)"))
        #expect(sheet.contains("amount = opening"))
        #expect(sheet.contains("commit(keep: true)"))
        #expect(sheet.contains(".disabled((!asked && shop.engine != nil) || blocked)"))
        let money = MenuCoverageTests.source("Shop+Money.swift")
        #expect(money.contains("overpaidWrites: opening != nil, keepExcessAsOwedBack: keepExcess"))
    }
}
