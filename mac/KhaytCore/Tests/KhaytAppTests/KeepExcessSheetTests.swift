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
    /// Each run its own sheet keys: the Mac keeps its money idempotency pool across runs, so a fixed key
    /// is refused as a repeat the second time the suite runs.
    let run = UUID().uuidString
    func job(_ shop: Shop) -> Order? { shop.orders.first { $0.id == "J" } }
    func held(_ o: Order?) -> Double { max(0, (o?.overpaidIn ?? 0) - (o?.overpaidRefunded ?? 0)) }

    @Test("keep the rest, re-save untouched, refuse a new figure without the keep, lower into the sheet's own")
    func keepThenLower() async throws {
        try await withPerfBook(Self.book) { shop, _ in
            // B3: 1,200 typed on 1,150 owed, "Record 1,150 and keep 50 as owed back".
            #expect(await shop.recordPayment("J", amount: 1200, method: "cash", paidAt: Date(),
                                             opening: 0, key: "manual:t-" + run + ":1200", keepExcess: true))
            #expect(job(shop)?.paidAmount == 1150)
            #expect(abs(held(job(shop)) - 50) < 0.0005)
            #expect(abs((job(shop)?.overpaidMine ?? 0) - 50) < 0.0005, "the sheet's own kept money")

            // The sheet opened again opens at what is HELD, and an untouched save changes nothing.
            let opening = PaymentSheetPreflight.opening(paid: job(shop)?.paidAmount ?? 0, keptBack: held(job(shop)), digits: 2)
            #expect(opening == 1200)
            #expect(await shop.recordPayment("J", amount: 1200, method: "cash", paidAt: Date(),
                                             opening: opening, key: "manual:t2-" + run + ":1200"))
            #expect(job(shop)?.paidAmount == 1150 && abs(held(job(shop)) - 50) < 0.0005)

            // New money above the bill WITHOUT the keep: refused, with the figure owed; nothing changed.
            #expect(!(await shop.recordPayment("J", amount: 1300, method: "cash", paidAt: Date(),
                                               opening: opening, key: "manual:t2-" + run + ":1300")))
            #expect(shop.moveProblem?.contains("1,150") == true, "the refusal names the figure owed")
            #expect(job(shop)?.paidAmount == 1150 && abs(held(job(shop)) - 50) < 0.0005)

            // Lowering by 30 takes from the sheet's own kept money first: paid stays 1,150.
            #expect(PaymentSheetPreflight.state(typed: 1170, opening: opening, paidBefore: 1150, cap: 1150, keptBack: 50,
                                                keptMine: 50, digits: 2, live: true) == .none)
            #expect(await shop.recordPayment("J", amount: 1170, method: "cash", paidAt: Date(),
                                             opening: opening, key: "manual:t2-" + run + ":1170"))
            #expect(job(shop)?.paidAmount == 1150)
            #expect(abs(held(job(shop)) - 20) < 0.0005)

            // The portal's and the global flag stay off: only the manual sheet keeps overpaid money.
            #expect(Shop.overpaidWrites == false)
        }
    }

    static func bookWith(paid: Double, portalKept: Double) -> [String: JSONValue] {
        var receipts: [JSONValue] = []
        if portalKept > 0 {
            receipts = [.object(["key": .string("portal:p1"), "at": .string("2026-11-20"),
                                 "amount": .number(portalKept), "method": .string("cash")])]
        }
        return ["settings": .object(["currency": .string("SAR")]),
                "printLog": .array([.object([
                    "id": .string("J"), "status": .string("completed"), "date": .string("2026-11-01"),
                    "project": .string("Bracket"), "price": .number(1150), "paidAmount": .number(paid),
                    "paidAt": .string("2026-11-01"), "paidGross": .bool(true), "paymentMethod": .string("cash"),
                    "overpaid": .object(["receipts": .array(receipts), "refunds": .array([])]),
                ])])]
    }

    /// #3200 review 1: the sheet opened at 1,000; another device lowered paid to 900 while it was open. An
    /// untouched Save with the opening the sheet OPENED at changes nothing; re-reading the opening off the
    /// job at Save (900) would have written +100.
    @Test("a sync mid-sheet: the captured opening makes an untouched Save a no-op; a live one would have written")
    func syncMidSheet() async throws {
        try await withPerfBook(Self.bookWith(paid: 900, portalKept: 0)) { shop, _ in
            // Captured when the sheet opened, before the other device's change: 1,000. The box is untouched.
            #expect(await shop.recordPayment("J", amount: 1000, method: "cash", paidAt: Date(),
                                             opening: 1000, key: "manual:s-" + run + ":1000"))
            #expect(job(shop)?.paidAmount == 900, "the other device's 900 stands")
        }
        try await withPerfBook(Self.bookWith(paid: 900, portalKept: 0)) { shop, _ in
            // What the old code did: the opening re-read live (900) under the stale box (1,000).
            #expect(await shop.recordPayment("J", amount: 1000, method: "cash", paidAt: Date(),
                                             opening: 900, key: "manual:s-" + run + ":1000"))
            #expect(job(shop)?.paidAmount == 1000, "a live opening turns the untouched box into +100")
        }
        // And the sheet captures it once, re-opens on a change, and says so.
        let sheet = MenuCoverageTests.source("PaymentSheet.swift")
        #expect(sheet.contains("@State private var openedAt: Double?"))
        #expect(sheet.contains("private var opening: Double { openedAt ?? liveOpening }"))
        #expect(sheet.contains(".onChange(of: [job?.paidAmount ?? 0, held])"))
        #expect(sheet.contains("changedElsewhere = true"))
        #expect(sheet.contains("lowerConfirmed = false\n            changedElsewhere = true"))
    }

    /// #3200 review 2: without a cap (no engine answer) no opening is sent and lib reads the figure alone,
    /// so the box's kept money must not be sent as paid.
    @Test("no cap: the figure sent leaves the kept money out, so it is never paid twice")
    func noCapFigure() async throws {
        #expect(PaymentSheet.saveFigure(typed: 1200, held: 50, hasCap: false, cashDue: 1150) == 1150)
        #expect(PaymentSheet.saveFigure(typed: 1200, held: 50, hasCap: true, cashDue: 1150) == 1200)
        #expect(PaymentSheet.saveFigure(typed: 30, held: 50, hasCap: false, cashDue: 1150) == 0)
        // The book: PART-paid 1,000 with 50 kept online; the box opened at 1,050 and nothing was changed.
        // The old figure, min(1,050, 1,150), wrote paid 1,050: the kept 50 paid as well (r1 again).
        let oldFigure: Double = min(max(0, 1050), 1150)
        #expect(oldFigure == 1050, "what the old no-cap path sent")
        try await withPerfBook(Self.bookWith(paid: 1000, portalKept: 50)) { shop, _ in
            let figure = PaymentSheet.saveFigure(typed: 1050, held: 50, hasCap: false, cashDue: 1150)
            #expect(figure == 1000)
            _ = await shop.recordPayment("J", amount: figure, method: "cash", paidAt: Date())
            #expect(job(shop)?.paidAmount == 1000, "never paid + kept")
            #expect(abs(held(job(shop)) - 50) < 0.0005, "the kept money stays kept")
        }
    }

    @Test("the sheet passes the opening, the key and the keep, and the box opens at what is held")
    func sheetWiring() {
        let sheet = MenuCoverageTests.source("PaymentSheet.swift")
        #expect(sheet.contains("opening: open, key: key, keepExcess: keep)"))
        #expect(sheet.contains("amount = liveOpening"))
        #expect(sheet.contains("commit(keep: true)"))
        #expect(sheet.contains(".disabled((!asked && shop.engine != nil) || blocked)"))
        let money = MenuCoverageTests.source("Shop+Money.swift")
        // Record payment hands the sheet's opening, key and keep to the shared write (paymentInWrite,
        // plans S1), which passes them to the rule.
        #expect(money.contains("overpaidWrites: opening != nil, keepExcess: keepExcess,"))
        #expect(money.contains("paymentKey: key, opening: opening, answer: answer)"))
        #expect(money.contains("overpaidWrites: overpaidWrites, keepExcessAsOwedBack: keepExcess,"))
        #expect(money.contains("paymentKey: paymentKey, answer: answer, opening: opening,"))
    }
}
