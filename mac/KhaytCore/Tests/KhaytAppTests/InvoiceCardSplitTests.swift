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
            #expect(card.split.taxTotal == v.drawn.vat, "\(v.name): the card's tax is the issued invoice's")
            #expect(card.split.taxTotal != live.taxTotal, "and not today's rate's")

            let plain = try #require(await Invoice.cardSplit(for: liveJob, shop: shop))
            #expect(plain.split == live, "a job with no stamp: today's split, as before")
            #expect(plain.taxName == nil && plain.taxSummary == nil, "and the shop's own name and rule")
        }
    }
}

/// The card for a stamped job, on the sample shop holding a vector's later
/// settings (review of #3133).
@MainActor
struct InvoiceCardSplitStampTests {

    static func vector(_ named: String) throws -> InvoiceAsIssuedTests.Vector {
        try #require(try InvoiceAsIssuedTests.vectors().first { $0.name.hasPrefix(named) })
    }

    @Test("an unregistered shop's stamped job (no rate) shows no split, though the shop is registered now")
    func unregisteredStampGivesNoSplit() async throws {
        let engine = try KhaytEngine()
        let v = try Self.vector("not registered when issued")
        let row = try await InvoiceAsIssuedTests.row(v, engine: engine)
        guard case .object(let stamp)? = row["invoiceTax"] else { Issue.record("not stamped"); return }
        #expect(stamp["rates"] == .array([]), "stamped with no rate")
        let (shop, job) = try await InvoiceAsIssuedTests.shop(v, row: row)
        #expect(await shop.taxSplit(job.price) != nil, "today's settings are registered")
        #expect(await Invoice.cardSplit(for: job, shop: shop) == nil,
                "no zero-rate VAT line: the card says nothing, as for an unregistered shop")
    }

    @Test("a 15% stamped job in a now-20% shop: the card's tax rule says 15, not 20")
    func issuedRuleOnTheCard() async throws {
        let engine = try KhaytEngine()
        let v = try Self.vector("the rate moved from 15% to 20%")
        let row = try await InvoiceAsIssuedTests.row(v, engine: engine)
        let (shop, job) = try await InvoiceAsIssuedTests.shop(v, row: row)
        let card = try #require(await Invoice.cardSplit(for: job, shop: shop))
        #expect(card.split.taxTotal == v.drawn.vat)
        #expect(card.taxName != nil)
        let summary = try #require(card.taxSummary)
        #expect(summary.contains("15"), Comment(rawValue: summary))
        #expect(!summary.contains("20"), Comment(rawValue: summary))
        let today = try #require(await shop.describeTax(shop.settingsValue))
        #expect(today.contains("20"), "the shop's own rule is today's: \(today)")
    }

    @Test("a three-digit job (#3122): the paper and the card are split and printed to the fils, stamped or not")
    func threeDigitPaperAndCard() async throws {
        let tax: JSONValue = .object([
            "name": .string("VAT"), "mode": .string("inclusive"), "registration": .string("VAT No."),
            "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"), "percent": .number(10)])]),
        ])
        let stamp: JSONValue = .object([
            "name": .string("VAT"), "mode": .string("inclusive"), "registration": .string("VAT No."),
            "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"),
                                      "percent": .number(10), "compound": .bool(false)])]),
            "vatNumber": .string("300000000000003"), "seller": .object(["bizEn": .string("Al-Athar")]),
            "digits": .number(3),
        ])
        var book = PerfBook.synthesize(models: 1)
        book["settings"] = .object(["currency": .string("BHD"), "enableVat": .bool(true), "vatRate": .number(10),
                                    "tax": tax, "bizEn": .string("Al-Athar"), "vat": .string("300000000000003")])
        book["printLog"] = .array([
            // Issued: the fixture's BHD story (three-digit-vectors.json, first case).
            .object(["id": .string("a1b2d1"), "project": .string("Bracket"), "status": .string("completed"),
                     "price": .number(12.345), "moneyDigits": .number(3), "currency": .string("BHD"),
                     "invoiceNumber": .string("INV-2026-0001"), "invoiceTax": stamp]),
            // A quote: no stamp, its own frozen moneyDigits.
            .object(["id": .string("a1b2d2"), "project": .string("Plate"), "status": .string("quote"),
                     "price": .number(12.345), "moneyDigits": .number(3), "currency": .string("BHD")]),
        ])
        try await withPerfBook(book) { shop, _ in
            let issued = try #require(shop.orders.first { $0.id == "a1b2d1" })
            let paper = try #require(await Invoice.ingredients(for: issued, shop: shop))
            #expect(paper.digits == 3)
            #expect(abs(paper.subtotal - 11.223) < 1e-9, "net \(paper.subtotal)")
            #expect(abs(paper.taxTotal - 1.122) < 1e-9, "vat \(paper.taxTotal)")
            #expect(Invoice.amount(paper.subtotal + paper.taxTotal, digits: paper.digits) == "12.345")
            #expect(Invoice.amount(paper.taxTotal, digits: paper.digits) == "1.122")
            let card = try #require(await Invoice.cardSplit(for: issued, shop: shop))
            #expect(abs(card.split.taxTotal - 1.122) < 1e-9, "card vat \(card.split.taxTotal)")

            let quote = try #require(shop.orders.first { $0.id == "a1b2d2" })
            let quotePaper = try #require(await Invoice.ingredients(for: quote, shop: shop, proforma: true))
            #expect(quotePaper.digits == 3, "a quote's own moneyDigits")
            #expect(abs(quotePaper.taxTotal - 1.122) < 1e-9, "quote vat \(quotePaper.taxTotal)")
        }
        // A proforma is not issued (#3136 re-review): a job stamped at three but
        // with no moneyDigits of its own prints its proforma at two, as the
        // desktop does, while its invoice keeps the stamp's three.
        var stampedOnly = book
        if case .array(var o)? = stampedOnly["printLog"], case .object(var j) = o[0] {
            j["moneyDigits"] = nil; o[0] = .object(j); stampedOnly["printLog"] = .array(o)
        }
        try await withPerfBook(stampedOnly) { shop, _ in
            let job = try #require(shop.orders.first { $0.id == "a1b2d1" })
            let invoice = try #require(await Invoice.ingredients(for: job, shop: shop))
            let proforma = try #require(await Invoice.ingredients(for: job, shop: shop, proforma: true))
            #expect(invoice.digits == 3)
            #expect(proforma.digits == 2)
        }
        // Two-digit money is printed as it always was.
        #expect(Invoice.amount(12.5) == "12.50")
        #expect(Invoice.amount(12.5, digits: 2) == "12.50")
    }

    @Test("a stamp with no seller name, in a shop named since: the invoice's seller is empty, never today's name")
    func stampWithoutSellerNeverBorrowsTodaysName() async throws {
        let engine = try KhaytEngine()
        let v = try Self.vector("the rate moved from 15% to 20%")
        var row = try await InvoiceAsIssuedTests.row(v, engine: engine)
        guard case .object(var stamp)? = row["invoiceTax"] else { Issue.record("not stamped"); return }
        stamp["seller"] = .object([:])
        row["invoiceTax"] = .object(stamp)
        let (shop, job) = try await InvoiceAsIssuedTests.shop(v, row: row)
        #expect(!shop.shopName.isEmpty, "the shop has a name today: \(shop.shopName)")
        let paper = try #require(await Invoice.ingredients(for: job, shop: shop))
        // The desktop refuses the ZATCA QR for it (no seller); the Mac's QR
        // and readiness check read this same name.
        #expect(paper.sellerName == "", Comment(rawValue: paper.sellerName))
        // A proforma is not issued: today's name.
        let proforma = try #require(await Invoice.ingredients(for: job, shop: shop, proforma: true))
        #expect(proforma.sellerName == shop.shopName)
    }
}
