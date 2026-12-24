import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The six small fixes from the design review (Dec 24), and the days in Arabic sentences.
@MainActor
struct DesignSmallFixesTests {
    static func order(_ fields: [String: JSONValue]) throws -> Order {
        let usual: [String: JSONValue] = [
            "id": .string("ORD-1"), "project": .string("Lamp"), "client": .string("C"), "date": .string("2026-09-01"),
            "currency": .string("SAR"), "price": .number(0), "paidAmount": .number(0), "costBasis": .number(0),
            "paymentStatus": .string("unpaid"), "printTime": .number(0), "priority": .bool(false),
            "notes": .string(""), "parts": .array([]),
        ]
        let row = usual.merging(fields) { _, new in new }
        return try JSONDecoder().decode(Order.self, from: JSONEncoder().encode(JSONValue.object(row)))
    }

    @Test("Settings and the papers read a missing ZATCA switch alike, and lost settings stay lost")
    func zatcaOneReading() throws {
        let older: [String: JSONValue] = ["currency": .string("SAR")]
        #expect(ShopSetup.zatcaReading(older))
        #expect(ShopSetup.withZatcaSaid(older)["enableZatca"] == .bool(true))
        let off: [String: JSONValue] = ["enableZatca": .bool(false)]
        #expect(!ShopSetup.zatcaReading(off))
        #expect(ShopSetup.withZatcaSaid(off) == off)
        #expect(ShopSetup.withZatcaSaid([:]).isEmpty, "nothing is known, so no code is printed")
        for (file, uses) in [("SettingsWindow.swift", "ShopSetup.zatcaReading("), ("Invoice.swift", "ShopSetup.withZatcaSaid("),
                             ("Shop+OrderTools.swift", "ShopSetup.withZatcaSaid(")] {
            #expect(try InvoiceBlockTests.source(file).contains(uses), Comment(rawValue: file))
        }
    }

    @Test("a shop charged by its tax profile sees VAT on, at that rate")
    func vatFromTheProfile() {
        func reader(_ s: [String: JSONValue]) -> SettingsReader { SettingsReader(settings: s) }
        let profile: JSONValue = .object(["rates": .array([.object(["percent": .number(5)])])])
        #expect(reader(["tax": profile]).chargesVat)
        #expect(reader(["tax": profile]).profileRate == 5)
        #expect(!reader(["tax": profile, "enableVat": .bool(false)]).chargesVat, "the switch's own word wins")
        #expect(!reader(["tax": .object(["rates": .array([])])]).chargesVat)
        #expect(!reader([:]).chargesVat)
    }

    @Test("a board card says what its amount is: owed, or a quote's total")
    func boardAmount() async throws {
        let shop = Shop(), engine = try KhaytEngine()
        await shop.words.load("en", engine: engine)
        let owing = try Self.order(["status": .string("pending"), "price": .number(541.23), "currency": .string("SAR")])
        #expect(shop.boardAmount(owing) == "Owed " + Money.text(owing.owedInOwnCurrency, "SAR"))
        let quote = try Self.order(["status": .string("quote"), "price": .number(80), "currency": .string("SAR")])
        #expect(shop.boardAmount(quote) == Money.text(80, "SAR"))
        #expect(shop.boardAmount(try Self.order(["status": .string("quote"), "price": .number(0)])) == nil)
        let paid = try Self.order(["status": .string("completed"), "price": .number(80), "paidAmount": .number(80),
                                   "paymentStatus": .string("paid")])
        #expect(shop.boardAmount(paid) == nil)
    }

    @Test("late jobs are counted in words, in Arabic's four forms too")
    func lateCounted() async throws {
        let engine = try KhaytEngine(), words = Words()
        await words.load("en", engine: engine)
        #expect(words.counting(1, "mac.jobs_late") == "1 job late")
        #expect(words.counting(6, "mac.jobs_late") == "6 jobs late")
        await words.load("ar", engine: engine)
        #expect(words.counting(1, "mac.jobs_late") == "طلب واحد متأخر")
        #expect(words.counting(2, "mac.jobs_late") == "طلبان متأخران")
        #expect(words.counting(6, "mac.jobs_late").hasSuffix("طلبات متأخرة"))
        #expect(words.counting(14, "mac.jobs_late").hasSuffix("طلبًا متأخرًا"))
    }

    @Test("a stored day in an Arabic sentence is said as a day, never as the reversed ISO form")
    func daysAreSaid() async throws {
        let engine = try KhaytEngine(), words = Words()
        await words.load("ar", engine: engine)
        let said = words.fullDay("2025-12-31")
        #expect(!said.contains("2025-12-31"))
        #expect(said.contains("ديسمبر"))
        #expect(words.fullDay("soon") == Figure.isolated("soon"), "what is no day is kept, left to right")
        #expect(try InvoiceBlockTests.source("LicenceWarning.swift").contains("shop.words.fullDay(p.until)"))
    }

    @Test("the net income card names its lines")
    func netIsNamed() throws {
        let reports = try InvoiceBlockTests.source("Reports.swift")
        let card = try #require(reports.range(of: "Text(Self.netHeading(shop.words, period: period))"))
        let after = String(reports[card.upperBound...].prefix(4500))
        #expect(after.contains(#"DetailLine(shop.words.callIt("an.revenue")"#))
        #expect(!reports.contains("arithmetic("), "figures with no word on them")
    }
}
