import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// The Record payment box is THIS payment, today's money (Turki, Dec 13, all apps; UI review on
/// PaymentSheet 120-150): typing 200 after 300 paid saved the job as 200 paid. The sheet now saves
/// total = opening + this payment, into the same rule as before, through the Mac's own write on a book.
@Suite(.serialized) @MainActor
struct ThisPaymentTests {
    /// Each run its own sheet keys: the money idempotency pool outlives a run.
    let run = UUID().uuidString
    func job(_ shop: Shop) -> Order? { shop.orders.first { $0.id == "J" } }

    static func book(price: Double, paid: Double, currency: String = "SAR") -> [String: JSONValue] {
        ["settings": .object(["currency": .string(currency)]),
         "printLog": .array([.object([
             "id": .string("J"), "status": .string("completed"), "date": .string("2026-11-01"),
             "project": .string("Bracket"), "price": .number(price), "paidAmount": .number(paid),
             "paidAt": .string("2026-11-01"), "paidGross": .bool(true), "paymentMethod": .string("cash"),
             "currency": .string(currency),
         ])])]
    }

    /// Kept money still held (`overpaid` receipts less refunds), as the sheet reads it.
    func held(_ shop: Shop) -> Double { max(0, (job(shop)?.overpaidIn ?? 0) - (job(shop)?.overpaidRefunded ?? 0)) }

    /// The sheet's save, as `commit` makes it: total = opening + this payment, opening passed. The opening
    /// is paid plus what the job still holds, as the sheet opens at it.
    func pay(_ shop: Shop, _ entry: Double, digits: Int, tag: String) async -> Bool {
        let opening = PaymentSheet.gridOpening(paid: job(shop)?.paidAmount ?? 0, held: held(shop), digits: digits)
        let total = PaymentSheet.total(opening: opening, entry: entry, digits: digits)
        return await shop.recordPayment("J", amount: total, method: "cash", paidAt: Date(), opening: opening,
                                        key: "manual:\(tag)-" + run + ":" + PaymentSheet.jsNumber(total))
    }

    @Test("300 paid, then 200 typed: the job is 500 paid, not 200")
    func threeHundredThenTwoHundred() async throws {
        #expect(PaymentSheet.total(opening: 300, entry: 200, digits: 2) == 500)
        #expect(PaymentSheet.total(opening: 300, entry: 200.1, digits: 2) == 500.1, "added in units, never 500.09999")
        try await withPerfBook(Self.book(price: 1150, paid: 300)) { shop, _ in
            #expect(await pay(shop, 200, digits: 2, tag: "a"))
            #expect(job(shop)?.paidAmount == 500)
            #expect(job(shop)?.paymentStatus == "partial")
        }
    }

    @Test("Paid in full fills owedNow, and saving it pays the bill exactly, with nothing asked")
    func paidInFullIsTheBill() async throws {
        try await withPerfBook(Self.book(price: 1150, paid: 300)) { shop, _ in
            let due = try #require(await shop.cashDue("J"))
            let owed = try #require(PaymentSheet.owedNow(cap: due.cap, paid: 300, digits: 2))
            #expect(owed == 850)
            #expect(PaymentSheet.after(owedNow: owed, entry: owed, digits: 2) == (0, 0))
            #expect(PaymentSheetPreflight.state(typed: PaymentSheet.total(opening: 300, entry: owed, digits: 2),
                                                opening: 300, paidBefore: 300, cap: try #require(due.cap),
                                                keptBack: 0, keptMine: 0, digits: 2, live: true) == .none,
                    "the save accepts it without asking")
            #expect(await pay(shop, owed, digits: 2, tag: "f"))
            #expect(job(shop)?.paidAmount == 1150)
            #expect(job(shop)?.paymentStatus == "paid")
        }
    }

    /// A job part-paid 1,000 of 1,150 that also holds 50 kept online (a portal payment above what it owed
    /// then). The sheet opens at 1,050 and owes 150 (the bill less PAID: kept money is not a payment).
    static let keptOnline: [String: JSONValue] = KeepExcessSheetTests.bookWith(paid: 1000, portalKept: 50)

    @Test("held money: the sheet opens at paid + held, and this payment moves paid by itself, the kept 50 untouched")
    func heldMoneyPartPayment() async throws {
        try await withPerfBook(Self.keptOnline) { shop, _ in
            #expect(abs(held(shop) - 50) < 0.0005)
            #expect(PaymentSheet.gridOpening(paid: 1000, held: held(shop), digits: 2) == 1050)
            let due = try #require(await shop.cashDue("J"))
            let owed = try #require(PaymentSheet.owedNow(cap: due.cap, paid: job(shop)?.paidAmount ?? 0, digits: 2))
            #expect(owed == 150)
            // What the sheet says before Save: 50 owed after this, nothing above the bill.
            #expect(PaymentSheet.after(owedNow: owed, entry: 100, digits: 2) == (50, 0))
            #expect(await pay(shop, 100, digits: 2, tag: "h1"))
            // And the book after it says the same.
            #expect(job(shop)?.paidAmount == 1100)
            #expect(abs(held(shop) - 50) < 0.0005, "the kept money stays kept")
            #expect(job(shop)?.paymentStatus == "partial")
        }
    }

    @Test("held money: Paid in full pays the bill exactly and leaves the kept money held")
    func heldMoneyPaidInFull() async throws {
        try await withPerfBook(Self.keptOnline) { shop, _ in
            let due = try #require(await shop.cashDue("J"))
            let owed = try #require(PaymentSheet.owedNow(cap: due.cap, paid: 1000, digits: 2))
            #expect(PaymentSheet.after(owedNow: owed, entry: owed, digits: 2) == (0, 0))
            #expect(PaymentSheetPreflight.state(typed: PaymentSheet.total(opening: 1050, entry: owed, digits: 2),
                                                opening: 1050, paidBefore: 1000, cap: try #require(due.cap),
                                                keptBack: 50, keptMine: 0, digits: 2, live: true) == .none,
                    "nothing asked: the kept 50 was there before this payment")
            #expect(await pay(shop, owed, digits: 2, tag: "h2"))
            #expect(job(shop)?.paidAmount == 1150)
            #expect(abs(held(shop) - 50) < 0.0005)
            #expect(job(shop)?.paymentStatus == "paid")
        }
    }

    @Test("held money on a job paid in full: nothing is owed, and new money is asked about, not taken")
    func heldMoneyNothingOwed() async throws {
        try await withPerfBook(KeepExcessSheetTests.bookWith(paid: 1150, portalKept: 50)) { shop, _ in
            let due = try #require(await shop.cashDue("J"))
            #expect(PaymentSheet.owedNow(cap: due.cap, paid: 1150, digits: 2) == 0)
            #expect(PaymentSheet.after(owedNow: 0, entry: 20, digits: 2) == (0, 20), "20 above the bill")
            #expect(PaymentSheetPreflight.state(typed: PaymentSheet.total(opening: 1200, entry: 20, digits: 2),
                                                opening: 1200, paidBefore: 1150, cap: try #require(due.cap),
                                                keptBack: 50, keptMine: 0, digits: 2, live: true) != .none,
                    "new money above the bill is asked about")
            #expect(!(await pay(shop, 20, digits: 2, tag: "h3")), "and the write refuses it without the keep")
            #expect(job(shop)?.paidAmount == 1150 && abs(held(shop) - 50) < 0.0005, "nothing changed")
        }
    }

    @Test("owed after this, and above the bill by the rest")
    func afterThis() {
        #expect(PaymentSheet.after(owedNow: 850, entry: 200, digits: 2) == (650, 0))
        #expect(PaymentSheet.after(owedNow: 850, entry: 900, digits: 2) == (0, 50))
        #expect(PaymentSheet.after(owedNow: 7.245, entry: 7.25, digits: 3) == (0, 0.005))
        #expect(PaymentSheet.owedNow(cap: nil, paid: 0, digits: 2) == nil, "nothing until the cap is known")
        #expect(PaymentSheet.owedNow(cap: 300, paid: 300.0001, digits: 2) == 0, "never below 0")
    }

    @Test("Save takes a payment above 0 at the currency's digits only")
    func onlyRealMoney() {
        #expect(!PaymentSheet.counts(nil, digits: 2), "empty")
        #expect(!PaymentSheet.counts(0, digits: 2))
        #expect(!PaymentSheet.counts(-5, digits: 2), "negative")
        #expect(!PaymentSheet.counts(0.004, digits: 2), "under a halala")
        #expect(PaymentSheet.counts(0.01, digits: 2))
        #expect(!PaymentSheet.counts(0.4, digits: 0), "under a yen")
        #expect(PaymentSheet.counts(1, digits: 0))
        #expect(PaymentSheet.counts(0.001, digits: 3), "a fils")
        #expect(!PaymentSheet.counts(.nan, digits: 2))
    }

    @Test("the correction box still lowers a mistaken total")
    func correctionLowers() async throws {
        try await withPerfBook(Self.book(price: 1150, paid: 500)) { shop, _ in
            // Correction mode is the old box: the total typed, read by its change from the opening.
            #expect(PaymentSheetPreflight.state(typed: 400, opening: 500, paidBefore: 500, cap: 1150, keptBack: 0,
                                                keptMine: 0, digits: 2, live: true) == .lowersPaid(amount: 100, keptStays: 0))
            #expect(await shop.recordPayment("J", amount: 400, method: "cash", paidAt: Date(), opening: 500,
                                             key: "manual:c-" + run + ":400"))
            #expect(job(shop)?.paidAmount == 400)
        }
    }

    @Test("fils: a dinar job paid in full to the fils")
    func fils() async throws {
        try await withPerfBook(Self.book(price: 10.345, paid: 3.1, currency: "KWD")) { shop, _ in
            let due = try #require(await shop.cashDue("J"))
            let owed = try #require(PaymentSheet.owedNow(cap: due.cap, paid: 3.1, digits: 3))
            #expect(owed == 7.245)
            #expect(PaymentSheet.total(opening: 3.1, entry: owed, digits: 3) == 10.345)
            #expect(await pay(shop, owed, digits: 3, tag: "k"))
            #expect(job(shop)?.paidAmount == 10.345)
        }
    }

    @Test("yen: whole yen added, and a yen job owing a fraction is still paid in full exactly")
    func yen() async throws {
        #expect(PaymentSheet.total(opening: 300, entry: 200, digits: 0) == 500)
        try await withPerfBook(Self.book(price: 211.6, paid: 100, currency: "JPY")) { shop, _ in
            let due = try #require(await shop.cashDue("J"))
            let owed = try #require(PaymentSheet.owedNow(cap: due.cap, paid: 100, digits: 0))
            #expect(owed == 111.6, "lib's owedNow, on its own grid")
            #expect(await pay(shop, owed, digits: 0, tag: "y"))
            #expect(job(shop)?.paidAmount == 211.6)
        }
    }

    static func taxOnTop(price: Double, paid: Double) -> [String: JSONValue] {
        var b = book(price: price, paid: paid, currency: "JPY")
        b["settings"] = .object(["currency": .string("JPY"), "tax": .object([
            "name": .string("Tax"), "mode": .string("exclusive"),
            "rates": .array([.object(["id": .string("t"), "label": .string("Tax"), "percent": .number(10)])])])])
        return b
    }

    /// Fable on #3289, hole 1: yen, 10% on top, so what is owed has half a yen. The delta rounded up to
    /// whole yen was compared with an unrounded cap and Paid in full asked "keep ¥1". Never asks here.
    @Test("Paid in full never asks: a yen job owing 1,105.5 and one owing 616.5")
    func paidInFullNeverAsks() async throws {
        for (price, paid) in [(1005.0, 0.0), (1015.0, 500.0)] {
            try await withPerfBook(Self.taxOnTop(price: price, paid: paid)) { shop, _ in
                let due = try #require(await shop.cashDue("J"))
                let cap = try #require(due.cap)
                let owed = try #require(PaymentSheet.owedNow(cap: cap, paid: paid, digits: 0))
                #expect(owed == (paid == 0 ? 1105.5 : 616.5), "\(price)")
                let opening = PaymentSheet.gridOpening(paid: paid, held: 0, digits: 0)
                let total = PaymentSheet.total(opening: opening, entry: owed, digits: 0)
                #expect(PaymentSheetPreflight.state(typed: total, opening: opening, paidBefore: paid, cap: cap,
                                                    keptBack: 0, keptMine: 0, digits: 0, live: true) == .none,
                        "\(price): Paid in full asks nothing")
                #expect(await pay(shop, owed, digits: 0, tag: "t\(Int(price))"), "\(price): saved without the keep")
                #expect(job(shop)?.overpaidIn ?? 0 == 0, "\(price): nothing kept as owed back")
                #expect(job(shop)?.paymentStatus == "paid", "\(price)")
            }
        }
    }

    /// Fable on #3289, hole 2: the opening stays on the grid. Rounded to the unit first, paid 211.6 + 50
    /// was sent as 262.
    @Test("the opening is never rounded to the unit before this payment is added")
    func openingOnTheGrid() async throws {
        #expect(PaymentSheet.gridOpening(paid: 211.6, held: 0, digits: 0) == 211.6)
        #expect(PaymentSheet.total(opening: PaymentSheet.gridOpening(paid: 211.6, held: 0, digits: 0), entry: 50, digits: 0) == 261.6)
        #expect(PaymentSheet.total(opening: PaymentSheet.gridOpening(paid: 133.335, held: 0, digits: 2), entry: 50, digits: 2) == 183.335)
        // What the BOOK keeps is lib's rule: recordPayment stores paidBefore + toPaid on the owedNow
        // grid (paymentDelta, #3305), so an off-unit paid stays off-unit after the next payment.
        try await withPerfBook(Self.book(price: 1000, paid: 211.6, currency: "JPY")) { shop, _ in
            #expect(await pay(shop, 50, digits: 0, tag: "g0"))
            #expect(job(shop)?.paidAmount == 261.6, "yen: lib writes on the grid")
        }
        try await withPerfBook(Self.book(price: 1000, paid: 133.335)) { shop, _ in
            #expect(await pay(shop, 50, digits: 2, tag: "g2"))
            #expect(job(shop)?.paidAmount == 183.335, "SAR: lib writes on the grid")
        }
    }

    /// A price cut below what was paid (1,150 paid, cut to 1,000): nothing is owed, so this payment has
    /// nothing to take, and Save on the empty box is off. The sheet ASKS instead (item 80 B, the desktop's
    /// card): the difference read when it opened, kept as owed back only when Keep is pressed.
    @Test("a price cut below what was paid: the sheet opens with no write, and Keep keeps exactly what it showed")
    func priceCutBelowPaid() async throws {
        try await withPerfBook(Self.book(price: 1000, paid: 1150)) { shop, _ in
            let store = try #require(shop.source.build?.storeURL)
            let before = try Data(contentsOf: store)
            // What the sheet reads as it opens: the engine's figures, and nothing else.
            let due = try #require(await shop.cashDue("J"))
            #expect(try Data(contentsOf: store) == before, "opening the sheet writes nothing")
            #expect(PaymentSheet.owedNow(cap: due.cap, paid: 1150, digits: 2) == 0, "nothing owed")
            let shown = try #require(PaymentSheet.cutToAsk(due.aboveBill, digits: 2))
            #expect(shown == 150, "the difference the card shows")
            // Keep with a figure that is not the one shown: refused, nothing written.
            #expect(!(await shop.recordPayment("J", amount: 1150, method: "cash", paidAt: Date(), opening: 1150,
                                               key: "manual:pc-" + run + ":1150",
                                               answer: .init(choice: .keep, excess: 140))))
            #expect(try Data(contentsOf: store) == before, "a moved figure writes nothing")
            // Keep with the figure shown: paid at the bill, exactly 150 kept as owed back.
            #expect(await shop.recordPayment("J", amount: 1150, method: "cash", paidAt: Date(), opening: 1150,
                                             key: "manual:pc-" + run + ":1150",
                                             answer: .init(choice: .keep, excess: shown)))
            #expect(job(shop)?.paidAmount == 1000)
            #expect(job(shop)?.overpaidIn == 150, "exactly the difference shown")
            let after = try #require(await shop.cashDue("J"))
            #expect(PaymentSheet.cutToAsk(after.aboveBill, digits: 2) == nil, "asked once")
        }
        #expect(PaymentSheet.cutToAsk(0.004, digits: 2) == nil, "under half a unit is nothing to ask")
        #expect(PaymentSheet.cutToAsk(nil, digits: 2) == nil)
        let sheet = MenuCoverageTests.source("PaymentSheet.swift")
        #expect(sheet.contains("answerPriceCut(id, paid: paid, excess: excess, choice: choice"), "Keep and Refund answer with the figure shown")
        #expect(sheet.contains("answerCut(excess, .keep)"))
        #expect(sheet.contains("return (due, cutToAsk(due?.aboveBill, digits: digits))"), "the card shows what readDue read")
        #expect(sheet.contains("if cutAsked { return true }"), "Save is off while the card asks")
    }

    /// A price cut below what was paid, on a job paid by a method the sheet's picker does not list, on its
    /// own day: what Keep and Refund must leave alone (#3333 review MED 1). `kept`: money already held.
    static func cutBook(price: Double, paid: Double, currency: String = "SAR", method: String = "tabby",
                        kept: Double = 0) -> [String: JSONValue] {
        var row: [String: JSONValue] = [
            "id": .string("J"), "status": .string("completed"), "date": .string("2026-11-01"),
            "project": .string("Bracket"), "price": .number(price), "paidAmount": .number(paid),
            "paidAt": .string("2026-11-01"), "paidGross": .bool(true), "paymentMethod": .string(method),
            "currency": .string(currency)]
        if kept > 0 {
            row["overpaid"] = .object(["receipts": .array([.object([
                "key": .string("portal:p1"), "at": .string("2026-11-20"), "amount": .number(kept),
                "method": .string("cash")])]), "refunds": .array([])])
        }
        return ["settings": .object(["currency": .string(currency)]), "printLog": .array([.object(row)])]
    }

    /// The card's answer as the sheet sends it (`answerCut`): what is paid, the difference SHOWN, the opening
    /// the sheet opened at, the sheet's cash and today (which the job's own method and day must win over),
    /// and no 350 ms wait.
    func answer(_ shop: Shop, _ choice: KhaytEngine.PriceCutAnswer.Choice, excess: Double, digits: Int,
                tag: String) async -> Bool {
        let paid = job(shop)?.paidAmount ?? 0
        let opening = PaymentSheet.gridOpening(paid: paid, held: held(shop), digits: digits)
        return await shop.answerPriceCut("J", paid: paid, excess: excess, choice: choice, method: "cash",
                                         paidAt: Date(), opening: opening,
                                         key: "manual:\(tag)-" + run + ":" + PaymentSheet.jsNumber(paid),
                                         project: "Bracket", settle: .zero)
    }

    /// Refund on the price-cut card (Above bill PR 2, the desktop's `_payRefundNow`): the same answer through
    /// the same write, `choice: refund`, which keeps the difference owed back exactly as Keep does (lib's
    /// resolvePaidAboveBill). Then "Record a refund you made" opens with lib's refund, as the desktop's
    /// openRecordRefund; only that sheet's own save records the refund, so cancelling it loses nothing.
    @Test("Refund on the price-cut card: kept owed back, the job's day and method kept, then the refund sheet")
    func priceCutRefund() async throws {
        try await withPerfBook(Self.cutBook(price: 1000, paid: 1150)) { shop, _ in
            let store = try #require(shop.source.build?.storeURL)
            let before = try Data(contentsOf: store)
            let due = try #require(await shop.cashDue("J"))
            let shown = try #require(PaymentSheet.cutToAsk(due.aboveBill, digits: 2))
            #expect(shown == 150)
            // A figure that is not the one shown: refused, nothing written, and NO refund sheet.
            #expect(!(await answer(shop, .refund, excess: 140, digits: 2, tag: "rf")))
            #expect(try Data(contentsOf: store) == before, "a moved figure writes nothing")
            #expect(shop.pendingRefundAfterVoid == nil, "a refused Refund opens nothing")
            // The figure shown: paid at the bill, the 150 kept owed back, nothing refunded YET.
            #expect(await answer(shop, .refund, excess: shown, digits: 2, tag: "rf"))
            #expect(job(shop)?.paidAmount == 1000)
            #expect(job(shop)?.overpaidIn == 150 && (job(shop)?.overpaidRefunded ?? -1) == 0,
                    "kept owed back: a cancelled refund sheet loses nothing")
            #expect(job(shop)?.paymentMethod == "tabby", "the job's own method, though the picker lacks it")
            #expect(Self.paidAt(store) == "2026-11-01", "the job's own payment day, not today")
            let after = try #require(await shop.cashDue("J"))
            #expect(PaymentSheet.cutToAsk(after.aboveBill, digits: 2) == nil, "asked once")
            // The refund sheet, opened with lib's refund.
            #expect(shop.pendingRefundAfterVoid?.id == "J" && shop.pendingRefundAfterVoid?.refundAmount == 150)
            shop.clearQuestion()
            #expect(shop.pendingRefundAfterVoid == nil, "Cancel: nothing recorded, the 150 still owed back")
            #expect(job(shop)?.overpaidIn == 150 && (job(shop)?.overpaidRefunded ?? -1) == 0)
            // The same answer again, as first sent (another window still on the old figures, same key): a
            // repeat, nothing kept, nothing opens.
            #expect(await shop.answerPriceCut("J", paid: 1150, excess: shown, choice: .refund, method: "cash",
                                              paidAt: Date(), opening: 1150, key: "manual:rf-" + run + ":1150",
                                              project: "Bracket", settle: .zero))
            #expect(job(shop)?.overpaidIn == 150, "kept once")
            #expect(shop.pendingRefundAfterVoid == nil, "a repeated answer opens nothing")

            // The refund sheet opens at exactly the difference, never above what is owed back.
            let job1 = try #require(job(shop))
            #expect(RefundAfterVoidSheet.owedBack(job1) == 150, "a live job's kept money is owed back")
            #expect(RefundAfterVoidSheet.startAt(asked: shown, owed: 150) == 150)
            #expect(RefundAfterVoidSheet.startAt(asked: 200, owed: 150) == 150, "never above what is owed back")
            #expect(RefundAfterVoidSheet.startAt(asked: nil, owed: 150) == 150)
            // Its save (the same writer as after a void: lib's recordRefund reads a live job's kept money).
            #expect(!(await shop.recordRefundAfterVoid("J", amount: 151, method: "transfer", on: Date())),
                    "above what is owed back: refused")
            #expect(await shop.recordRefundAfterVoid("J", amount: shown, method: "transfer", on: Date()))
            #expect(job(shop)?.overpaidRefunded == 150, "refunded, all of it")
            #expect(held(shop) < 0.0005, "nothing left owed back")
            #expect(job(shop)?.paidAmount == 1000, "paid is not touched by the refund")
        }
        let sheet = MenuCoverageTests.source("PaymentSheet.swift")
        #expect(sheet.contains("answerCut(excess, .refund)"))
        #expect(sheet.contains("await shop.answerPriceCut(id, paid: paid, excess: excess, choice: choice"))
    }

    /// The job's `paidAt` as written to disk.
    static func paidAt(_ store: URL) -> String? {
        guard let data = try? Data(contentsOf: store),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let rows = root["printLog"] as? [[String: Any]] else { return nil }
        return rows.first { $0["id"] as? String == "J" }?["paidAt"] as? String
    }

    @Test("Keep keeps the job's own payment day and method too; a job with none takes the sheet's")
    func priceCutKeepKeepsDayAndMethod() async throws {
        try await withPerfBook(Self.cutBook(price: 1000, paid: 1150)) { shop, _ in
            let store = try #require(shop.source.build?.storeURL)
            #expect(await answer(shop, .keep, excess: 150, digits: 2, tag: "kd"))
            #expect(job(shop)?.paidAmount == 1000 && job(shop)?.overpaidIn == 150)
            #expect(job(shop)?.paymentMethod == "tabby")
            #expect(Self.paidAt(store) == "2026-11-01")
            #expect(shop.pendingRefundAfterVoid == nil, "Keep opens no refund sheet")
        }
        #expect(Shop.keptMethod(["paymentMethod": .string("tabby")], else: "cash") == "tabby")
        #expect(Shop.keptMethod(["paymentMethod": .string("")], else: "cash") == "cash")
        #expect(Shop.keptMethod([:], else: "mada") == "mada")
        #expect(Shop.keptDay(["paidAt": .string("2026-11-01")]) == "2026-11-01")
        #expect(Shop.keptDay(["paidAt": .null]) == nil)
    }

    @Test("Refund with money already kept: 100 held + a 150 cut opens the refund sheet at 150, not 250")
    func priceCutRefundOverKept() async throws {
        try await withPerfBook(Self.cutBook(price: 1000, paid: 1150, kept: 100)) { shop, _ in
            #expect(abs(held(shop) - 100) < 0.0005)
            let due = try #require(await shop.cashDue("J"))
            let shown = try #require(PaymentSheet.cutToAsk(due.aboveBill, digits: 2))
            #expect(shown == 150)
            #expect(await answer(shop, .refund, excess: shown, digits: 2, tag: "ok"))
            #expect(abs(held(shop) - 250) < 0.0005, "the earlier 100 untouched, the 150 added")
            let asked = try #require(shop.pendingRefundAfterVoid?.refundAmount)
            #expect(asked == 150)
            let owed = RefundAfterVoidSheet.owedBack(try #require(job(shop)))
            #expect(abs(owed - 250) < 0.0005)
            #expect(RefundAfterVoidSheet.startAt(asked: asked, owed: owed) == 150, "the difference, not all owed back")
        }
    }

    @Test("Refund in yen and dinar: lib's refund at the currency's places, and the sheet types it exactly")
    func priceCutRefundDigits() async throws {
        try await withPerfBook(Self.cutBook(price: 1000, paid: 1150, currency: "JPY")) { shop, _ in
            let due = try #require(await shop.cashDue("J"))
            let shown = try #require(PaymentSheet.cutToAsk(due.aboveBill, digits: 0))
            #expect(shown == 150)
            #expect(await answer(shop, .refund, excess: shown, digits: 0, tag: "jp"))
            #expect(shop.pendingRefundAfterVoid?.refundAmount == 150)
            #expect(RefundAfterVoidSheet.typed(100.5, currency: "JPY") == 101, "no fraction of a yen")
            #expect(!(await shop.recordRefundAfterVoid("J", amount: 151, method: "transfer", on: Date())))
            #expect(await shop.recordRefundAfterVoid("J", amount: 150, method: "transfer", on: Date()))
            #expect(held(shop) < 0.5)
        }
        try await withPerfBook(Self.cutBook(price: 10, paid: 12.345, currency: "KWD")) { shop, _ in
            let due = try #require(await shop.cashDue("J"))
            let shown = try #require(PaymentSheet.cutToAsk(due.aboveBill, digits: 3))
            #expect(abs(shown - 2.345) < 0.00005)
            #expect(await answer(shop, .refund, excess: shown, digits: 3, tag: "kw"))
            let asked = try #require(shop.pendingRefundAfterVoid?.refundAmount)
            #expect(abs(asked - 2.345) < 0.00005)
            let typed = RefundAfterVoidSheet.typed(asked, currency: "KWD")
            #expect(abs(typed - 2.345) < 0.00005, "2.345 stays 2.345: never 2.35 or 2.34")
            #expect(await shop.recordRefundAfterVoid("J", amount: typed, method: "transfer", on: Date()))
            #expect(held(shop) < 0.0005, "nothing left owed back")
        }
        let sheet = MenuCoverageTests.source("RefundAfterVoidSheet.swift")
        #expect(sheet.contains(".precision(.fractionLength(0...digits))"), "the box at the currency's places")
        #expect(!sheet.contains("fractionLength(0...2)"))
    }

    @Test("the refund sheet opens only if nothing changed in the wait: the job, who is here, the lock, another question")
    func askRefundRechecks() async throws {
        #expect(Shop.mayAskRefund(jobThere: true, sameSession: true, needsSignIn: false, allowed: true, questionOpen: false))
        #expect(!Shop.mayAskRefund(jobThere: false, sameSession: true, needsSignIn: false, allowed: true, questionOpen: false))
        #expect(!Shop.mayAskRefund(jobThere: true, sameSession: false, needsSignIn: false, allowed: true, questionOpen: false))
        #expect(!Shop.mayAskRefund(jobThere: true, sameSession: true, needsSignIn: true, allowed: true, questionOpen: false))
        #expect(!Shop.mayAskRefund(jobThere: true, sameSession: true, needsSignIn: false, allowed: false, questionOpen: false))
        #expect(!Shop.mayAskRefund(jobThere: true, sameSession: true, needsSignIn: false, allowed: true, questionOpen: true))
        try await withPerfBook(Self.cutBook(price: 1000, paid: 1150)) { shop, _ in
            // Another question on screen by then: nothing opens over it.
            shop.pendingPayment = Shop.PendingHold(id: "J", project: "Bracket")
            #expect(shop.jobQuestionOpen)
            await shop.askRefund("J", project: "Bracket", amount: 150, settle: .zero)
            #expect(shop.pendingRefundAfterVoid == nil)
            shop.clearQuestion()
            #expect(!shop.jobQuestionOpen)
            // A job gone: nothing.
            await shop.askRefund("gone", project: "Bracket", amount: 150, settle: .zero)
            #expect(shop.pendingRefundAfterVoid == nil)
            await shop.askRefund("J", project: "Bracket", amount: 150, settle: .zero)
            #expect(shop.pendingRefundAfterVoid?.refundAmount == 150)
        }
    }

    @Test("what Save sends: opening + this payment, an empty box adds nothing, the correction box as typed")
    func whatSaveSends() {
        #expect(PaymentSheet.typedTotal(correcting: false, amount: 0, opening: 300, entry: 200, digits: 2) == 500)
        #expect(PaymentSheet.typedTotal(correcting: false, amount: 0, opening: 300, entry: nil, digits: 2) == 300,
                "an empty box is the opening: an untouched save changes nothing")
        #expect(PaymentSheet.typedTotal(correcting: true, amount: 250, opening: 300, entry: 200, digits: 2) == 250,
                "the correction box is the total, this payment ignored")
        #expect(PaymentSheet.typedTotal(correcting: false, amount: 0, opening: 261.6, entry: 50, digits: 0) == 311.6,
                "on lib's grid, never rounded to whole yen")
    }

    @Test("when Save waits: the card, no payment, over, below kept, plan floor, an unconfirmed take-back")
    func whenSaveWaits() {
        func waits(cut: Bool = false, correcting: Bool = false, entry: Double? = 100, digits: Int = 2,
                   _ state: PaymentSheetPreflight.State = .none, confirmed: Bool = false) -> Bool {
            PaymentSheet.saveWaits(cutAsked: cut, correcting: correcting, entry: entry, digits: digits,
                                   preflight: state, lowerConfirmed: confirmed)
        }
        #expect(!waits(), "100 typed, nothing to say: Save")
        #expect(waits(cut: true), "the price-cut card is asking")
        #expect(waits(entry: nil), "empty")
        #expect(waits(entry: 0) && waits(entry: -5), "0 or negative")
        #expect(waits(entry: 0.004) && !waits(entry: 0.005), "below half a fil is nothing, half is a fil")
        #expect(waits(entry: 0.4, digits: 0) && !waits(entry: 1, digits: 0), "yen are whole")
        #expect(!waits(correcting: true, entry: nil), "the correction box always counts")
        #expect(waits(.over(rest: 20)) && waits(.belowKept) && waits(.planRecorded(floor: 500)))
        #expect(waits(.lowersPaid(amount: 30, keptStays: 0)), "a take-back from paid waits for its confirm")
        #expect(!waits(.lowersPaid(amount: 30, keptStays: 0), confirmed: true))
    }

    @Test("the sheet runs those rules, opens empty, and keeps the correction box")
    func sheetWiring() {
        let sheet = MenuCoverageTests.source("PaymentSheet.swift")
        #expect(sheet.contains("@State private var entry: Double?"), "this payment opens EMPTY")
        // The view's figures are the rules tested above, not a copy of them.
        #expect(sheet.contains("Self.typedTotal(correcting: correcting, amount: amount, opening: opening, entry: entry, digits: digits)"))
        #expect(sheet.contains("Self.saveWaits(cutAsked: cutAsked, correcting: correcting, entry: entry, digits: digits,"))
        #expect(sheet.contains("return PaymentSheetPreflight.state(typed: total,"))
        #expect(sheet.contains("let paid = Self.saveFigure(typed: total, held: held,"))
        #expect(sheet.contains("if let rest { entry = rest }"), "Paid in full fills what is owed now")
        for key in ["pay.this_payment", "pay.paid_so_far", "pay.owed_after", "pay.above_bill_by", "pay.paid_in_full",
                    "pay.correct_total", "pay.total_paid_so_far", "pay.back_to_this_payment"] {
            #expect(sheet.contains("\"\(key)\""), "\(key)")
        }
        #expect(!sheet.contains("mac.paid_in_full"))
        // Correction opens on what is paid so far, never the bill (all apps, Dec 13).
        #expect(sheet.contains("correcting.toggle()\n                // What is paid so far"))
        #expect(sheet.contains("                amount = opening\n"))
    }
}
