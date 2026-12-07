import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// The job card's "Shop keeps" and tax lines (`Invoice.cardSplit`, #3120): an
/// issued job's card shows the split its invoice was issued with, so the card,
/// a reprint and what is owed agree after the shop changes its rate; a job
/// with no stamp shows today's split, as before.
extension LibraryEditPerfTests {

    @Test("an issued job's card splits in the tax it was invoiced with, not today's; an unstamped job in today's")
    func cardSplitIsTheIssuedOne() async throws {
        let engine = try KhaytEngine()
        // A vector where the rate changed after the invoice was issued.
        let v = try #require(try InvoiceAsIssuedTests.vectors().first { v in
            guard let issued = v.issued, !issued.isEmpty, case .number(let later)? = v.later["vatRate"] else { return false }
            return v.later["enableVat"] == .bool(true) && abs(later - v.drawn.percent) > 0.5
        })
        var stamped = try await InvoiceAsIssuedTests.row(v, engine: engine)
        stamped["id"] = .string("a1b2c3")
        #expect(stamped["invoiceTax"] != nil, "the Mac's numbering stamped it")
        var unstamped = stamped
        unstamped["id"] = .string("a1b2c4")
        unstamped["invoiceTax"] = nil

        var book = PerfBook.synthesize(models: 1)
        book["settings"] = .object(v.later)
        book["printLog"] = .array([.object(stamped), .object(unstamped)])
        try await withPerfBook(book) { shop, _ in
            let issuedJob = try #require(shop.orders.first { $0.id == "a1b2c3" })
            let liveJob = try #require(shop.orders.first { $0.id == "a1b2c4" })
            let live = try #require(await shop.taxSplit(v.price), "today's settings are registered")

            let card = try #require(await Invoice.cardSplit(for: issuedJob, shop: shop))
            #expect(card.taxTotal == v.drawn.vat, "\(v.name): the card's tax is the issued invoice's")
            #expect(card.taxTotal != live.taxTotal, "and not today's rate's")

            let plain = try #require(await Invoice.cardSplit(for: liveJob, shop: shop))
            #expect(plain == live, "a job with no stamp: today's split, as before")
        }
    }
}
