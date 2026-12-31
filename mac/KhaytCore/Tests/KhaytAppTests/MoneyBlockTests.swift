import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// UI review C1, approved Dec 14 2026 (Figma page 51, frame 409:224): a job's
/// money as one headline. Display only, so the tests pin WHICH figure each
/// state shows and that it is the figure the shared rules already gave.
@MainActor
struct MoneyBlockTests {

    static func job(_ json: String) throws -> Order {
        try JSONDecoder().decode(Order.self, from: Data(json.utf8))
    }

    @Test("no price set yet: said in words; a price typed later, or a free job's 0, is a price")
    func priceToBeSet() throws {
        let waits = try Self.job(#"{"id":"J1","status":"pending","price":0,"priceToSet":true}"#)
        #expect(waits.needsPrice && MoneyBlock.state(of: waits) == .toSet)
        let quote = try Self.job(#"{"id":"J1","status":"quote","price":0,"priceToSet":true}"#)
        #expect(MoneyBlock.state(of: quote) == .toSet)
        let typed = try Self.job(#"{"id":"J1","status":"pending","price":50,"priceToSet":true,"priceSource":"override"}"#)
        #expect(!typed.needsPrice)
        #expect(try !Self.job(#"{"id":"J1","status":"pending","price":0}"#).needsPrice)
        // 4.0.0-beta.49 worked it out from the parts and kept the mark; a gift-wrap line alone is no price.
        let marked = #"{"id":"J1","status":"pending","price":40,"priceToSet":true,"parts":[{"id":"p1","name":"Shade","qty":1,"printTime":2,"printWeight":50,"baseCost":40}],"editHistory":[{"fields":{"parts":{"from":"a","to":"b"}"#
        #expect(try !Self.job(marked + #","price":{"from":0,"to":40}}}]}"#).needsPrice)
        #expect(try Self.job(marked + "}}]}").needsPrice)
    }

    /// The frame's sample: a 468.52 job, half paid.
    @Test("price to be set: a capital where it is the headline, small letters in a row")
    func toSetHeadline() async throws {
        let engine = try await KhaytEngine()
        let words = Words()
        await words.load("en", engine: engine)
        #expect(MoneyBlock.toSetHeadline(words) == "Price to be set")
        #expect(words.callIt("job.price_tbd") == "price to be set")
        await words.load("ar", engine: engine)
        #expect(MoneyBlock.toSetHeadline(words) == words.callIt("job.price_tbd"))
    }

    @Test("part paid: Owed is the headline, the bar is half, the line says paid of total")
    func partPaid() async throws {
        let json = #"{"id":"J1","status":"printing","price":468.52,"paidAmount":234.26,"currency":"SAR"}"#
        var order = try Self.job(json)
        // The figures the inspector reads, from the shared money rule.
        order.figures = try await KhaytEngine().orderFigures([JSONValue.decode(JSONValue.self, from: Data(json.utf8))],
                                                             settings: [:], clients: [])["J1"]
        let state = MoneyBlock.state(of: order)
        guard case .owed(let owed, let paid, let billed, let fraction) = state else {
            Issue.record("expected owed, got \(state)"); return
        }
        #expect(abs(owed - 234.26) < 0.001 && paid == 234.26 && abs(billed - 468.52) < 0.001)
        #expect(abs(fraction - 0.5) < 0.001)
        #expect(MoneyBlock.headlineFigure(state) == owed)
        #expect(MoneyBlock.bar(state)?.fill == fraction)
        let line = MoneyBlock.detailLine(state, job: order, words: Words())
        #expect(line?.contains("234.26") == true && line?.contains("468.52") == true && line?.contains("paid of") == true)
    }

    @Test("paid in full: the bill is the headline, the bar is full, the day and method follow")
    func paidInFull() throws {
        let order = try Self.job(#"{"id":"J2","status":"delivered","price":468.52,"paidAmount":468.52,"currency":"SAR","paymentMethod":"cash","paidAt":"2026-12-12"}"#)
        let state = MoneyBlock.state(of: order)
        #expect(state == .paidInFull(billed: 468.52))
        #expect(MoneyBlock.bar(state)?.fill == 1)
        #expect(order.paidAt == "2026-12-12")
        let line = MoneyBlock.detailLine(state, job: order, words: Words())
        #expect(line?.hasPrefix("Paid ") == true && line?.contains("·") == true)
        // A job paid before the stamp existed says nothing rather than guess.
        let old = try Self.job(#"{"id":"J3","status":"delivered","price":10,"paidAmount":10,"currency":"SAR"}"#)
        #expect(MoneyBlock.detailLine(MoneyBlock.state(of: old), job: old, words: Words()) == nil)
    }

    @Test("a quote owes nothing: its total, no bar, and the deposit if one was taken")
    func quote() throws {
        let order = try Self.job(#"{"id":"Q1","status":"quote","price":82.82,"currency":"SAR"}"#)
        let state = MoneyBlock.state(of: order)
        #expect(state == .quote(total: 82.82, paid: 0))
        #expect(MoneyBlock.bar(state) == nil)
        #expect(MoneyBlock.detailLine(state, job: order, words: Words())
                == "Not a job yet: nothing is owed")
        let deposit = try Self.job(#"{"id":"Q2","status":"quote","price":100,"paidAmount":20,"currency":"SAR"}"#)
        #expect(MoneyBlock.detailLine(MoneyBlock.state(of: deposit), job: deposit, words: Words())?
                .contains("paid of") == true)
    }

    @Test("paid above the bill: what is owed back is the headline, in the alarm colour, with an overhang")
    func owedBack() throws {
        var order = try Self.job(#"{"id":"J4","status":"delivered","price":468.52,"paidAmount":468.52,"currency":"SAR"}"#)
        order.paidAfterVoid = 50
        order.overpaidIn = 50
        let state = MoneyBlock.state(of: order)
        #expect(state == .owedBack(amount: 50, received: 518.52, billed: 468.52))
        #expect(MoneyBlock.headlineIsAlarm(state))
        let bar = try #require(MoneyBlock.bar(state))
        #expect(bar.fill == 1 && abs(bar.over - 50 / 468.52) < 0.0001)
    }

    @Test("after a void: what came in after it, no bar; a void with nothing owed back shows its total")
    func afterVoid() throws {
        var order = try Self.job(#"{"id":"J5","status":"delivered","price":300,"paidAmount":0,"currency":"SAR","voidedAt":"2026-12-01"}"#)
        #expect(MoneyBlock.state(of: order) == .closed(billed: 300))
        order.paidAfterVoid = 120
        let state = MoneyBlock.state(of: order)
        #expect(state == .paidAfterVoid(amount: 120))
        #expect(MoneyBlock.bar(state) == nil)
        #expect(MoneyBlock.headlineIsAlarm(state))
        let cancelled = try Self.job(#"{"id":"J6","status":"cancelled","price":40,"currency":"SAR"}"#)
        #expect(MoneyBlock.state(of: cancelled) == .closed(billed: 40))
    }

    @Test("every word the block says exists in both languages, with matching placeholders")
    func words() throws {
        let keys = ["mac.money_paid_full", "mac.money_quote_total", "mac.money_paid_after_void",
                    "mac.money_make_job", "mac.money_paid_of", "mac.money_paid_on", "mac.money_paid_day",
                    "mac.money_no_job", "mac.money_received_for", "mac.money_split"]
        let holes = try Regex(#"\{[a-z]+\}"#)
        for key in keys {
            let row = try #require(Words.own[key], "\(key) is missing")
            let en = try #require(row["en"]), ar = try #require(row["ar"])
            #expect(Set(en.matches(of: holes).map { String(en[$0.range]) })
                    == Set(ar.matches(of: holes).map { String(ar[$0.range]) }), "\(key)")
        }
        #expect(Words.own["mac.shop_keeps"] == nil, "\"Shop keeps\" became \"Before VAT\"")
    }

    @Test("the inspector shows the block in place of the five equal rows")
    func inspectorWiring() {
        let source = MenuCoverageTests.source("OrderInspector.swift")
        #expect(source.contains("MoneyBlock(shop: shop, job: job, split: split)"))
        #expect(!source.contains("mac.shop_keeps"))
        let sheet = MenuCoverageTests.source("PaymentSheet.swift")
        #expect(sheet.contains("MoneyBlock(shop: shop, job: job, showsAction: false)"))
    }

    @Test("the tax line names the rate (frame 409:224: VAT 15% 61.11), and the bar's colours follow the frame")
    func rateAndColours() {
        #expect(MoneyBlock.percentText(15) == "15%")
        #expect(MoneyBlock.percentText(7.25) == "7.25%")
        let line = Words().callIt("mac.money_split", ["tax": .string("VAT"), "taxRate": .string("VAT 15%"),
                                                      "net": .string("407.41"), "vat": .string("61.11")])
        #expect(line == "Before VAT 407.41 · VAT 15% 61.11")
        let source = MenuCoverageTests.source("MoneyBlock.swift")
        #expect(source.contains("fill >= 1 ? Khayt.done : Khayt.brand"), "paid in full is done-green")
        #expect(source.contains("Capsule().fill(Khayt.late).frame(width: geo.size.width - width)"),
                "past the bill is late-red")
    }
}
