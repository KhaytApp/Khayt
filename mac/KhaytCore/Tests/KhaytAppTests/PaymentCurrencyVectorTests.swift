import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// test/fixtures/payment-currency-vectors.json through the Mac's own path: what a pay-later link asks
/// (`bnplCheckoutArgs`), what it leaves on the job (`bnplAddLink`), and what is booked when it is paid
/// (`bnplApplyCheck`, `bnplApplyHeld`). A 100 USD job asked for 100 SAR, and 100 SAR was booked as 100 USD.
@Suite(.serialized)
struct PaymentCurrencyVectorTests {
    typealias Row = [String: JSONValue]

    static func fixture() throws -> Row {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/payment-currency-vectors.json")
        return try #require(object(try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url))))
    }
    static func object(_ v: JSONValue?) -> Row? { if case .object(let o)? = v { return o }; return nil }
    static func rows(_ v: JSONValue?) -> [Row] {
        guard case .array(let a)? = v else { return [] }
        return a.compactMap { object($0) }
    }
    static func note(_ v: Row, _ said: String) -> Comment { Comment(rawValue: JSSemantics.text(v["name"]) + ": " + said) }

    @Test("what a link asks, and what it leaves on the job for an older app to book")
    func asks() async throws {
        let engine = try KhaytEngine()
        let all = Self.rows(try Self.fixture()["ask"])
        #expect(all.count >= 10)
        for v in all {
            let job = try #require(v["job"])
            let expect = try #require(Self.object(v["expect"]))
            var settings = try #require(Self.object(v["settings"]))
            settings["bnpl"] = .object(["tabby": .object(["currency": v["currency"] ?? .null])])
            let args = try await engine.bnplCheckoutArgs(order: job, provider: "tabby", settings: settings,
                                                         clients: [], buyerName: "")
            let got = try #require(Self.object(args))
            for (k, want) in expect { #expect(got[k] == want, Self.note(v, k)) }
            if expect["refused"] != nil { continue }

            let made = BnplResult(ok: true, url: "https://x.test", paymentId: "pay-12345678")
            let written = try await engine.bnplAddLink(order: job, provider: "tabby", created: made, asked: args,
                                                       at: "2026-12-24T10:00:00.000Z")
            let links = Self.rows(Self.object(written)?["bnplLinks"])
            let link = try #require(links.first)
            #expect(link["amount"] == expect["jobAmount"], Self.note(v, "an older app adds this to the job as it is"))
            #expect(link["askedAmount"] == expect["amount"], Self.note(v, "asked"))
            #expect(link["currency"] == expect["currency"], Self.note(v, "currency"))
            #expect(link["jobCurrency"] == expect["jobCurrency"], Self.note(v, "job currency"))
            #expect(link["rate"] == expect["rate"], Self.note(v, "rate"))
        }
    }

    @Test("what comes in is booked in the job's currency, or held; Apply cannot guess it either")
    func books() async throws {
        let engine = try KhaytEngine()
        let root = try Self.fixture()
        let settings = try #require(Self.object(root["settings"]))
        let today = JSSemantics.text(root["today"])
        let all = Self.rows(root["book"])
        #expect(all.count >= 19)
        for v in all {
            let expect = try #require(Self.object(v["expect"]))
            var job = try #require(Self.object(v["job"]))
            var links = [try #require(Self.object(v["link"]))]
            if let second = Self.object(v["second"]) { links.append(second) }
            // The vectors hold links as `settle` leaves them; a check starts from an open one.
            job["bnplLinks"] = .array(links.map { l in var o = l; o["state"] = .string("open"); return .object(o) })
            var order = JSONValue.object(job)

            func check(_ link: Row, received: JSONValue?) async throws -> KhaytEngine.BnplChecked {
                let paid = BnplResult(ok: true, state: "paid", remoteStatus: JSSemantics.text(link["remoteStatus"]),
                                      received: received)
                return try await engine.bnplApplyCheck(
                    order: order, provider: JSSemantics.text(link["provider"]), id: JSSemantics.text(link["id"]),
                    result: paid, today: today, at: "2026-12-24T10:00:00Z", settings: settings, orders: [order])
            }
            let first = try await check(links[0], received: v["received"])
            #expect(first.outcome == "paid", Self.note(v, first.outcome))
            #expect(first.heldFor == Shop.plainString(expect["heldFor"]), Self.note(v, "held"))
            #expect((first.askedShort != nil) == (expect["askedShort"] == .bool(true)), Self.note(v, "asked too little"))
            if let short = first.askedShort { #expect(JSONValue.number(short) == expect["owed"], Self.note(v, "the rest")) }
            order = first.order
            if v["twice"] == .bool(true) {
                let again = try await check(links[0], received: v["received"])
                #expect(again.order == order, Self.note(v, "said twice changed the job"))
            }
            if links.count > 1 {
                let second = try await check(links[1], received: nil)
                #expect(JSONValue.bool(second.recorded?.unapplied == true) == expect["secondUnapplied"], Self.note(v, "second"))
                order = second.order
            }
            let left = try await engine.owedForTests(order, settings: settings)
            #expect(Self.object(order)?["paidAmount"] == expect["paid"], Self.note(v, "paid"))
            #expect(left.back == BnplVectorTests.num(expect["owedBack"]), Self.note(v, "owed back \(left.back)"))
            #expect(left.owed == BnplVectorTests.num(expect["owed"]), Self.note(v, "owed \(left.owed)"))

            guard let why = Shop.plainString(expect["heldFor"]) else { continue }
            #expect(Shop.bnplHeldKey(why) != nil, Self.note(v, "no sentence for \(why)"))
            let applied = try await engine.bnplApplyHeld(order: order, linkId: JSSemantics.text(links[0]["id"]), today: today,
                                                         settings: settings, orders: [order])
            #expect(applied.outcome == "refused", Self.note(v, applied.outcome))
            #expect(applied.recorded?.refused == why, Self.note(v, "Apply's reason"))
            #expect(applied.order == order, Self.note(v, "a refused Apply changed the job"))
        }
    }

    @Test("payments an older version booked at the bare number are listed until the shop has checked them")
    func bookedBare() throws {
        let all = Self.rows(try Self.fixture()["bare"])
        #expect(all.count >= 5)
        for v in all {
            let raw = try #require(v["job"])
            let job = try JSONDecoder().decode(Order.self, from: JSONEncoder().encode(raw))
            let shop = Shop.plainString(Self.object(v["settings"])?["currency"]) ?? "SAR"
            let money = BnplReview.Money(job: job.currency.isEmpty ? shop : job.currency, shop: shop, fxRate: job.payLaterRate ?? 0)
            let got = BnplReview.bookedBare(job.payLater, money: money)
            let want = Self.rows(v["expect"])
            #expect(got.count == want.count, Self.note(v, "\(got.count) listed"))
            for (g, w) in zip(got, want) {
                #expect(JSONValue.number(g.got) == Self.object(w["got"])?["amount"], Self.note(v, "came in"))
                #expect(JSONValue.string(g.gotCurrency) == Self.object(w["got"])?["currency"], Self.note(v, "came in, in"))
                #expect(JSONValue.number(g.booked) == Self.object(w["booked"])?["amount"], Self.note(v, "booked"))
                #expect(g.worth.map(JSONValue.number) ?? .null == w["worth"], Self.note(v, "worth"))
                let after = try #require(BnplReview.reviewed(raw, linkId: g.id, now: "2026-12-24"))
                let left = BnplReview.bookedBare(Self.rows(Self.object(after)?["bnplLinks"]), money: money)
                #expect(left.isEmpty, Self.note(v, "still listed"))
                #expect(Self.object(after)?["paidAmount"] == Self.object(raw)?["paidAmount"], Self.note(v, "money moved"))
                #expect(BnplReview.reviewed(after, linkId: g.id, now: "2026-12-25") == nil, "once")
            }
        }
    }

    @Test("a link its provider took only a part of shows no worth, as on the desktop")
    func partTakenHasNoWorth() {
        let money = BnplReview.Money(job: "USD", shop: "SAR", fxRate: 3.75)
        func worth(_ more: [String: JSONValue]) -> Double? {
            let link: [String: JSONValue] = ["id": .string("L"), "provider": .string("tamara"), "state": .string("paid"),
                                             "amount": .number(100), "currency": .string("SAR")]
            return BnplReview.bookedBare([link.merging(more) { $1 }], money: money).first?.worth
        }
        #expect(worth([:]) == 26.67)
        #expect(worth(["remoteStatus": .string("partially_captured")]) == nil)
        #expect(worth(["heldFor": .string("amount")]) == nil)
        #expect(worth(["received": .null]) == nil)
        #expect(worth(["received": .null, "remoteStatus": .string("fully_captured")]) == 26.67)
    }

    @Test("a refund is said in the money that came in, only when one such payment is on the job")
    func refundHint() throws {
        for v in Self.rows(try Self.fixture()["refund"]) {
            var link = try #require(Self.object(v["link"]))
            link["recordedAt"] = .string("2026-12-24")
            let back = BnplReview.refundHint([link], amount: try #require(BnplVectorTests.num(v["amount"])))
            #expect(back.map { JSONValue.number($0.amount) } == Self.object(v["expect"])?["amount"], Self.note(v, "amount"))
            #expect(back.map { JSONValue.string($0.currency) } == Self.object(v["expect"])?["currency"], Self.note(v, "currency"))
        }
        let l: Row = ["recordedAt": .string("2026-12-24"), "recordedAmount": .number(100), "recordedRate": .number(3.75),
                      "received": .object(["amount": .number(375), "currency": .string("SAR")])]
        #expect(BnplReview.refundHint([l], amount: 20)?.amount == 75)
        #expect(BnplReview.refundHint([l, l], amount: 20) == nil)
        #expect(BnplReview.refundHint([l], amount: 120) == nil, "more than it paid")
    }

    @Test("Apply is offered on a held payment only where it can work")
    func canApply() {
        let rated = BnplReview.Money(job: "USD", shop: "SAR", fxRate: 3.75)
        let unrated = BnplReview.Money(job: "USD", shop: "SAR", fxRate: 0)
        #expect(BnplReview.canApply(heldFor: nil, amount: 100, currency: "SAR", money: unrated), "a job already paid")
        #expect(!BnplReview.canApply(heldFor: "no_rate", amount: 100, currency: "SAR", money: unrated))
        #expect(BnplReview.canApply(heldFor: "no_rate", amount: 100, currency: "SAR", money: rated), "the job has a rate now")
        #expect(!BnplReview.canApply(heldFor: "no_rate", amount: 100, currency: "AED", money: rated))
        #expect(!BnplReview.canApply(heldFor: "amount", amount: 375, currency: "SAR", money: rated))
        #expect(!BnplReview.canApply(heldFor: "currency", amount: 375, currency: "", money: rated))
    }

    @Test("a payment is shown in the currency it came in, never the job's symbol beside an unknown one")
    func shown() throws {
        let raw = #"{"id":"J","status":"pending","price":100,"currency":"USD","bnplLinks":[{"provider":"tabby","id":"a","amount":100,"askedAmount":375,"currency":"SAR","unapplied":true},{"provider":"tamara","id":"b","amount":100,"askedAmount":375,"currency":"SAR","unapplied":true,"heldFor":"currency","received":{"amount":370,"currency":""}}]}"#
        let job = try JSONDecoder().decode(Order.self, from: Data(raw.utf8))
        #expect(job.heldBnpl.count == 2)
        let asked = try #require(job.heldBnpl.first)
        #expect(asked.amount == 375 && asked.currency == "SAR" && asked.heldFor == nil)
        let unread = try #require(job.heldBnpl.last)
        #expect(unread.heldFor == "currency")
        #expect(Shop.bnplPaidText(unread.amount, unread.currency) == "370")
        #expect(Shop.bnplPaidText(375, "SAR") == Money.text(375, "SAR"))
    }

    @Test("a provider that did not say how much is null all the way to the rule, never absent")
    func notSaid() throws {
        let said = try JSONDecoder().decode(BnplResult.self, from: Data(#"{"ok":true,"state":"paid","received":null}"#.utf8))
        #expect(said.received == .null)
        #expect(Self.object(said.json)?["received"] == .null)
        let absent = try JSONDecoder().decode(BnplResult.self, from: Data(#"{"ok":true,"state":"open"}"#.utf8))
        #expect(absent.received == nil)
        #expect(Self.object(absent.json)?["received"] == nil)
    }
}

extension KhaytEngine {
    /// Test-only: what the job still owes and what it owes back, as test/payment-currency.test.js asks.
    func owedForTests(_ order: JSONValue, settings: [String: JSONValue]) throws -> (owed: Double, back: Double) {
        let both = try runtime.call2("""
            [Math.round(KhaytOrderPayment.manualCap(ARG0, { settings: ARG1, orders: [ARG0] }).owedNow * 100) / 100,
             KhaytOrderPayment.owedBackOf(ARG0, [ARG0], { settings: ARG1 })]
            """, [order, .object(settings)], as: [Double].self)
        return (both[0], both[1])
    }
}

/// On a real book in a temp folder, with the suite that owns that folder.
extension LibraryEditPerfTests {
    static let dollars: [String: JSONValue] = ["price": .number(100), "currency": .string("USD")]

    @Test("a 100 USD job asks its customer for 375 SAR, and the link keeps both")
    func bnpl_asksInTheProvidersCurrency() async throws {
        let fake = BnplTests.Fake(["POST https://api.tamara.co/checkout":
            (200, #"{"checkout_url":"https://checkout.tamara.co/x","checkout_id":"chk-1","order_id":"ord-12345678"}"#)])
        let kept = Shop.bnplFetch
        Shop.bnplFetch = fake.fetch
        defer { Shop.bnplFetch = kept }
        let rated = Self.dollars.merging(["fxRate": .number(3.75)]) { a, _ in a }
        try await withPerfBook(BnplTests.book([BnplTests.job("J1", extra: rated), BnplTests.job("J2", extra: Self.dollars)])) { shop, url in
            shop.stopWatchingBnpl()
            let out = await shop.makeBnplLink("J1", provider: "tamara")
            #expect(out.watched, Comment(rawValue: out.problem ?? ""))
            #expect(out.asks == Money.text(375, "SAR"), "the sheet says what the customer is asked for")
            let disk = try DepositsAndRemindersTests.onDisk(url, "J1")
            let link = try #require(BnplTests.links(disk).first)
            #expect(link["amount"] == .number(100))
            #expect(link["askedAmount"] == .number(375))
            #expect(link["jobCurrency"] == .string("USD"))
            #expect(link["rate"] == .number(3.75))
            guard case .object(let body)? = fake.seen.first?.body else { Issue.record("no body"); return }
            #expect(body["total_amount"] == .object(["amount": .string("375.00"), "currency": .string("SAR")]))

            // No saved rate: no link, nothing sent, and the reason is not "nothing owed".
            let sent = fake.seen.count
            let none = await shop.makeBnplLink("J2", provider: "tamara")
            #expect(none.url == nil)
            #expect(none.problem == shop.words.callIt("bnpl.no_rate", [
                "job": .string("USD"), "currency": .string("SAR"), "service": .string("Tamara")]))
            #expect(fake.seen.count == sent)
        }
    }

    @Test("a payment whose worth is not known is held and said so; Apply says why and changes nothing")
    func bnpl_heldPaymentSaysWhy() async throws {
        let fake = BnplTests.Fake([
            "GET https://api.tabby.sa/api/v2/payments/pay-12345678": (200, #"{"status":"CLOSED","amount":"100.00","currency":"SAR","captures":[{"amount":"100.00"}]}"#)])
        let kept = Shop.bnplFetch
        Shop.bnplFetch = fake.fetch
        defer { Shop.bnplFetch = kept }
        let old = BnplTests.link("tabby", "pay-12345678", extra: ["amount": .number(100)])
        try await withPerfBook(BnplTests.book([BnplTests.job("J1", links: [old], extra: Self.dollars)])) { shop, url in
            shop.stopWatchingBnpl()
            await shop.checkBnplNow()
            let said = shop.words.callIt("bnpl.held", ["service": .string("Tabby"), "project": .string("Lamp"),
                                                       "amount": .string(Money.text(100, "SAR"))])
            #expect(shop.moveNotices.contains(said), Comment(rawValue: shop.moveNotices.joined(separator: " / ")))
            #expect(!shop.moveNotices.contains(shop.words.callIt("bnpl.confirmed", [
                "service": .string("Tabby"), "project": .string("Lamp")])))
            let before = try DepositsAndRemindersTests.onDisk(url, "J1")
            #expect(before["paidAmount"] == .number(0))

            await shop.applyHeldBnpl("J1", linkId: "pay-12345678")
            #expect(shop.moveProblem == said, Comment(rawValue: shop.moveProblem ?? "nothing said"))
            let after = try DepositsAndRemindersTests.onDisk(url, "J1")
            #expect(after == before)

            await shop.dismissHeldBnpl("J1", linkId: "pay-12345678")
            let done = try DepositsAndRemindersTests.onDisk(url, "J1")
            #expect(BnplHeld.links(.object(done)).isEmpty)
            #expect(done["paidAmount"] == .number(0))
            #expect(!shop.moveNotices.contains(shop.words.callIt("bnpl.dismissed")), "it was not the same payment")
        }
    }

    @Test("an older link that asked too little: what came in is booked, and the rest is said")
    func bnpl_askedShortIsSaid() async throws {
        let fake = BnplTests.Fake([
            "GET https://api.tabby.sa/api/v2/payments/pay-12345678": (200, #"{"status":"CLOSED","amount":"100.00","currency":"SAR","captures":[{"amount":"100.00"}]}"#)])
        let kept = Shop.bnplFetch
        Shop.bnplFetch = fake.fetch
        defer { Shop.bnplFetch = kept }
        let old = BnplTests.link("tabby", "pay-12345678", extra: ["amount": .number(100)])
        let rated = Self.dollars.merging(["fxRate": .number(3.75)]) { a, _ in a }
        try await withPerfBook(BnplTests.book([BnplTests.job("J1", links: [old], extra: rated)])) { shop, url in
            shop.stopWatchingBnpl()
            await shop.checkBnplNow()
            let disk = try DepositsAndRemindersTests.onDisk(url, "J1")
            #expect(disk["paidAmount"] == .number(26.67))
            #expect(shop.moveNotices.contains(shop.words.callIt("bnpl.asked_short", [
                "service": .string("Tabby"), "project": .string("Lamp"), "amount": .string(Money.text(100, "SAR")),
                "owed": .string(Money.text(73.33, "USD"))])), Comment(rawValue: shop.moveNotices.joined(separator: " / ")))
        }
    }
}
