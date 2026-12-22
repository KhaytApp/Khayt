import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// The Record payment sheet read what is due and the price cut once, as it opened. When another device
/// changed what the job holds, the box re-opened at the new figure but the price-cut card and the due
/// still described the job as it was (#3304 review, LOW). `PaymentSheet.readDue` is now the one read,
/// run again on that change; this runs it against a real book, before and after such a change.
@Suite(.serialized) @MainActor
struct PaymentSheetRereadTests {
    static let book: [String: JSONValue] = [
        "settings": .object(["currency": .string("SAR")]),
        "printLog": .array([.object([
            "id": .string("J"), "status": .string("completed"), "date": .string("2026-11-01"),
            "project": .string("Bracket"), "price": .number(1000), "paidAmount": .number(1150),
            "paidGross": .bool(true), "paymentMethod": .string("cash"),
        ])]),
    ]
    let run = UUID().uuidString

    @Test("read again after another write, the cut and the due are the job's now, not as the sheet opened")
    func rereadAfterAChange() async throws {
        try await withPerfBook(Self.book) { shop, _ in
            let opened = await PaymentSheet.readDue(shop, "J", digits: 2)
            #expect(opened.cut.map { abs($0 - 150) < 0.0005 } == true, "paid 1,150 on a 1,000 bill: 150 to ask about")

            // Another device takes the paid figure down to the bill.
            #expect(await shop.recordPayment("J", amount: 1000, method: "cash", paidAt: Date(),
                                             opening: 1150, key: "manual:reread-" + run + ":1000"))
            #expect(shop.orders.first { $0.id == "J" }?.paidAmount == 1000)

            let now = await PaymentSheet.readDue(shop, "J", digits: 2)
            #expect(now.cut == nil, "nothing above the bill now: no price-cut card")
            #expect(now.due?.aboveBill.map { $0 < 0.005 } ?? true)
        }
    }

    @Test("the sheet reads it on open, on a refused save, and on a change from another device")
    func readInAllThreePlaces() {
        let sheet = MenuCoverageTests.source("PaymentSheet.swift")
        #expect(sheet.components(separatedBy: "await Self.readDue(shop, ").count - 1 == 3)
        #expect(sheet.components(separatedBy: "shop.cashDue(").count - 1 == 1, "the helper is the only read")
        let change = try? #require(sheet.range(of: "changedElsewhere = true"))
        let reread = sheet.range(of: "Task { (due, shownCut) = await Self.readDue(shop, id, digits: digits) }")
        #expect(change != nil && reread != nil && change!.lowerBound < reread!.lowerBound)
    }
}
