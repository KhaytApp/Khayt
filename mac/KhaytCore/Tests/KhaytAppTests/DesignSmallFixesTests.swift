import Foundation
import Testing
@testable import KhaytCore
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

    nonisolated static let vatShop: [String: JSONValue] = [
        "currency": .string("SAR"), "enableVat": .bool(true), "vatRate": .number(15),
        "bizEn": .string("A shop"), "vat": .string("300000000000003")]

    @Test("a missing ZATCA switch is On only in a shop that charges VAT, and lost settings stay lost")
    func zatcaOneReading() {
        #expect(ShopSetup.zatcaReading(Self.vatShop))
        let said = ZatcaPaper.said(Self.vatShop)
        #expect(said?["enableZatca"] == .bool(true) && said?[ZatcaPaper.assumed] == .bool(true))
        #expect(said.flatMap(ZatcaPaper.said) == nil, "once")
        let still: [[String: JSONValue]] = [
            ["currency": .string("USD")], ["currency": .string("USD"), "enableVat": .bool(false), "vatRate": .number(15)],
            [:], ["invNumNext": .number(4)],
            Self.vatShop.merging(["settingsLostAt": .string("2026-12-01T00:00:00Z")]) { _, new in new },
            Self.vatShop.merging(["enableZatca": .bool(false)]) { _, new in new },
        ]
        for settings in still {
            #expect(!ShopSetup.zatcaReading(settings))
            #expect(ZatcaPaper.said(settings) == nil)
        }
    }

    @Test("an invoice given out without the code is printed again without it, its credit note too")
    func codeAsIssued() {
        let said = ZatcaPaper.said(Self.vatShop) ?? [:]
        let stored = Self.vatShop.merging(["enableZatca": .bool(true)]) { _, new in new }
        let bare: JSONValue = .object(["id": .string("A"), "invoiceNumber": .string("INV-1")])
        let kind: JSONValue = .object(["id": .string("A"), "invoiceNumber": .string("INV-1"), "invoiceType": .string("simplified")])
        let own: JSONValue = .object(["id": .string("B"), "invoiceNumber": .string("INV-2"),
                                      "invoiceTax": .object(["ownWords": .bool(true)])])
        #expect(!ZatcaPaper.prints(order: bare, settings: said), "issued by a Mac that read the missing switch as Off")
        #expect(ZatcaPaper.settings(said, for: bare)["enableZatca"] == .bool(false))
        #expect(ZatcaPaper.prints(order: kind, settings: said))
        #expect(ZatcaPaper.prints(order: .object([:]), settings: said), "the next one has it")
        #expect(ZatcaPaper.prints(order: bare, settings: stored), "a book that always said On printed it")
        #expect(!ZatcaPaper.prints(order: own, settings: stored), "issued before the switch went on")
    }

    @Test("an older book's next invoice is issued with the code")
    func issuedWithTheCode() async throws {
        let engine = try KhaytEngine()
        let quote: JSONValue = .object(["id": .string("QUO-2026-0003"), "status": .string("pending"),
                                        "quoteAcceptedAt": .string("2026-09-02"), "price": .number(115)])
        let out = try await engine.ensureInvoiceNumber(order: quote, settings: try #require(ZatcaPaper.said(Self.vatShop)), year: 2026)
        #expect(out.number != nil)
        guard case .object(let after) = out.settings else { Issue.record("no settings"); return }
        #expect(after[ZatcaPaper.assumed] == .bool(true), "what tells the earlier ones stays")
        #expect(ZatcaPaper.prints(order: out.order, settings: after))
    }

    @Test("VAT switched on in the setup never turns ZATCA on by itself")
    func setupSaysTheSwitch() async throws {
        let engine = try KhaytEngine()
        var root: [String: JSONValue] = ["settings": .object(["currency": .string("USD")])]
        var setup = ShopSetup()
        setup.currency = "USD"; setup.chargesVat = true; setup.vatRate = 8
        try await ShopSetup.apply(setup, to: &root, engine: engine, presetName: "Mine")
        #expect(Shop.settings(root)["enableVat"] == .bool(true))
        #expect(!ShopSetup.zatcaReading(Shop.settings(root)))
    }

    @Test("a shop charged by its tax profile sees VAT on, at that rate")
    func vatFromTheProfile() {
        func reader(_ s: [String: JSONValue]) -> SettingsReader { SettingsReader(settings: s) }
        let profile: JSONValue = .object(["rates": .array([.object(["percent": .number(5)])])])
        #expect(reader(["tax": profile]).vat.on)
        #expect(reader(["tax": profile]).vat.rate == 5)
        #expect(reader(["tax": profile, "enableVat": .bool(false)]).vat.on, "every bill carries it")
        #expect(!reader(["tax": .object(["rates": .array([])])]).vat.on)
        #expect(!reader([:]).vat.on)
        func rate(_ percent: JSONValue) -> JSONValue { .object(["rates": .array([.object(["percent": percent])])]) }
        #expect(reader(["tax": rate(.string("15"))]).vat.on, "a rate kept as text is charged")
        for none: JSONValue in [.string(""), .null, .string("abc"), .number(-1)] { #expect(!reader(["tax": rate(none)]).vat.on) }
    }

    @Test("VAT switched off in Settings is off on the papers as well, and on again")
    func switchedOffEverywhere() async throws {
        let engine = try KhaytEngine()
        var settings: [String: JSONValue] = ["enableZatca": .bool(true), "enableVat": .bool(true), "vatRate": .number(15),
                                             "tax": .object(["mode": .string("inclusive"), "rates": .array([.object(["percent": .number(15)])])])]
        for on in [false, true] {
            settings = try await engine.applySettings(settings, form: ["enableVat": .bool(on), "vatRate": .number(15)], year: 2026)
            #expect(SettingsReader(settings: settings).vat.on == on)
            #expect(ZatcaPaper.prints(order: .object([:]), settings: settings) == on)
        }
    }

    @Test("a Saudi shop's setup writes VAT as the desktop's does: the switch and the bills together")
    func setupWritesBoth() async throws {
        let engine = try KhaytEngine()
        let data = try Data(contentsOf: PrinterFinderTests.repoRoot.appending(path: "test/fixtures/vat-shown-vectors.json"))
        guard case .object(let v) = try JSONDecoder().decode(JSONValue.self, from: data),
              case .array(let set)? = v["set"], case .array(let saudi)? = v["saudi"] else { Issue.record("no cases"); return }
        // Off as the Settings switch writes it; on is Saudi Arabia's 15%, whatever rate was there before.
        let off = set.filter { if case .object(let c) = $0 { return c["on"] == .bool(false) }; return false }
        #expect(off.count >= 3 && saudi.count >= 7)
        for case .object(let c) in off + saudi {
            let on = c["on"] != .bool(false)
            guard case .object(let settings)? = c["settings"], case .array(let rates)? = c["rates"] else { Issue.record("a case is unreadable"); continue }
            var root: [String: JSONValue] = ["settings": .object(settings)]
            var setup = ShopSetup()
            setup.vatRate = ShopSetup.settingsReading(settings).vatRate   // as the sheet opens
            setup.vatRegisteredSA = on
            try await ShopSetup.apply(setup, to: &root, engine: engine, presetName: "Mine")
            let after = Shop.settings(root), profile = OrderFiguresRule.profileFromSettings(after)
            #expect(JSSemantics.truthy(after["enableVat"]) == on, "\(c["name"] ?? .null)")
            #expect(profile.rates.map { JSONValue.number($0.percent) } == rates, "\(c["name"] ?? .null)")
            #expect(VatShown(after).line == nil)
        }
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
