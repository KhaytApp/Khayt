import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A customer paying a job off over months.
///
/// ── WHAT THIS SUITE IS GUARDING ───────────────────────────────────────────
///
/// Three rules with a history of destroying money, all of them shared and none
/// of them this app's to re-derive: what a job OWES, the schedule that covers
/// it, and what collecting a row does to the cash figures. This suite drives
/// each through the real engine — not a Swift restatement of what they ought to
/// return — and checks that the app reaches them.
@MainActor
struct PaymentPlanTests {

    static func order(_ id: String, price: Double, paid: Double = 0,
                      instalments: [JSONValue]? = nil, base: Double? = nil,
                      giftCardDiscount: Double? = nil) throws -> Order {
        var row: [String: JSONValue] = [
            "id": .string(id), "date": .string("2026-09-01"), "status": .string("pending"),
            "project": .string("P"), "client": .string("Acme"), "price": .number(price),
            "paidAmount": .number(paid), "paymentStatus": .string(paid > 0 ? "partial" : "unpaid"),
            "printTime": .number(1), "priority": .bool(false), "notes": .string(""),
        ]
        if let instalments { row["instalments"] = .array(instalments) }
        if let base { row["instalmentBase"] = .number(base) }
        if let giftCardDiscount { row["giftCardDiscount"] = .number(giftCardDiscount) }
        return try JSONDecoder().decode(Order.self, from: JSONEncoder().encode(row))
    }

    static func row(_ id: String, _ amount: Double, due: String, paid: Bool = false) -> JSONValue {
        .object(["id": .string(id), "amount": .number(amount), "dueDate": .string(due),
                 "note": .string(""), "paid": .bool(paid),
                 "paidAt": paid ? .string("2026-09-10") : .null])
    }

    // MARK: - The plan itself (PaymentPlanRules.monthly, native; amounts are the vectors')

    // The AMOUNTS of a schedule are `payment-plan-vectors.json`'s
    // (PaymentPlanRulesVectorTests), not restated here: the job-currency places
    // fix lands in KhaytCore through those vectors. These hold what no rounding
    // change may break.

    /// beta.46 review: a row's boxes bound BY POSITION (`$rows[i]`, `rows[i]` in a Binding) wrote once
    /// more after the row's Remove, which takes no focus: past the end (a crash) or onto the next row.
    @Test("the plan sheet's rows are found by id, never by position")
    func rowsByID() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp/PaymentPlanSheet.swift")
        let src = try String(contentsOf: url, encoding: .utf8)
        for bad in ["$rows[i]", "rows.remove(at:", "amountText(i)", "dayBinding(i)"] {
            #expect(!src.contains(bad), "PaymentPlanSheet.swift: \(bad)")
        }
        #expect(src.contains("amountText(row.id)") && src.contains("dayBinding(row.id)") && src.contains("noteText(row.id)"))
    }

    @Test("the offered plan is three payments, a month out then thirty days apart")
    func planDates() {
        let plan = PaymentPlanRules.monthly(owed: 900, today: "2026-05-10", digits: 2)
        #expect(plan.map(\.dueDate) == ["2026-06-10", "2026-07-10", "2026-08-09"])
    }

    @Test("a plan made on the 31st does not skip February")
    func monthLengthIsClamped() {
        #expect(PaymentPlanRules.monthly(owed: 300, today: "2026-01-31", digits: 2).first?.dueDate == "2026-02-28")
        #expect(PaymentPlanRules.monthly(owed: 300, today: "2028-01-31", digits: 2).first?.dueDate == "2028-02-29")
        #expect(PaymentPlanRules.monthly(owed: 300, today: "2026-03-31", digits: 2).first?.dueDate == "2026-04-30")
    }

    @Test("an awkward split still adds up to what is owed")
    func planSumsExactly() {
        let plan = PaymentPlanRules.monthly(owed: 1000.03, today: "2026-05-10", digits: 2)
        #expect(abs(plan.map(\.amount).reduce(0, +) - 1000.03) < 0.0005)
    }

    @Test("nothing owed is no plan, not a plan of zeroes")
    func nothingOwedIsNoPlan() {
        #expect(PaymentPlanRules.monthly(owed: 0, today: "2026-05-10", digits: 2).isEmpty)
    }

    // MARK: - What the plan is built ON

    @Test("what a job owes takes the gift card off as well as the cash")
    func owedIsTheSharedSubtraction() async throws {
        // A plan built on price − paidAmount bills a customer for a gift card
        // they have already been given. This app never does that subtraction
        // itself; it asks `orderOwedRaw`.
        let engine = try KhaytEngine()
        let job: JSONValue = .object([
            "id": .string("J1"), "status": .string("pending"), "price": .number(1000),
            "paidAmount": .number(250), "giftCardDiscount": .number(100),
        ])
        #expect(try await engine.owedRaw(order: job) == 650)
    }

    // MARK: - Collecting a payment
    //
    // A row is paid only by Record payment (`recordRowPayment`) or stamped by
    // `coverRow`; the old collect (tick a row, `collectionTotals` rewrites the
    // cash) is gone. Its cases are the shared vectors now:
    // PaymentPlanS1Tests (plan-chase + payment-plan-apply, through this app's
    // own write) and PaymentPlanRulesVectorTests.

    // MARK: - Reading a plan off the book

    @Test("a job's plan is read off the record, rows and base")
    func planDecodes() throws {
        let job = try Self.order("J1", price: 3000, paid: 1000,
                                 instalments: [Self.row("A", 666.67, due: "2026-10-01", paid: true),
                                               Self.row("B", 666.67, due: "2026-10-31")],
                                 base: 1000)
        #expect(job.instalments.count == 2)
        #expect(job.instalments[0].paid)
        #expect(job.instalments[0].paidAt == "2026-09-10")
        #expect(job.instalments[1].dueDate == "2026-10-31")
        #expect(job.instalmentBase == 1000)
    }

    @Test("a job with no plan reads as no plan, not as a refusal to decode")
    func noPlanDecodes() throws {
        // Every job in a shop that has never agreed a plan takes this path, so
        // a strict decode here would have emptied the whole jobs screen.
        let job = try Self.order("J1", price: 100)
        #expect(job.instalments.isEmpty)
        #expect(job.instalmentBase == nil)
    }

    @Test("a row written by an older build still decodes")
    func partialRowDecodes() throws {
        // A row typed into a build before ids were minted, or before `paidAt`
        // existed. A plan that will not decode is a plan this app would drop on
        // the next save.
        let job = try Self.order("J1", price: 100,
                                 instalments: [.object(["amount": .number(50)])])
        #expect(job.instalments.count == 1)
        #expect(job.instalments[0].id == "")
        #expect(job.instalments[0].amount == 50)
        #expect(job.instalments[0].paid == false)
        #expect(job.instalments[0].dueDate == "")
    }

    @Test("a price the book holds as a string is still a price")
    func aStringPriceIsStillAPrice() {
        // An imported record can carry "1500" rather than 1500, and reading
        // only `.number` calls that job priceless — which would refuse a plan
        // on it with "Set an order price first".
        //
        // `plainNumber` is the app's ONE reader for this and already did it.
        // The first version of this feature added a second one beside it,
        // which is the fault this book keeps finding in other people's code.
        #expect(Shop.plainNumber(.string("1500")) == 1500)
        #expect(Shop.plainNumber(.number(1500)) == 1500)
        #expect(Shop.plainNumber(nil) == nil)
        #expect(Shop.plainNumber(.null) == nil)
    }

    // MARK: - Wiring

    @Test("the app actually offers it")
    func theAppReachesTheRule() throws {
        // The fault this feature exists to fix is a correct rule with no
        // caller: `buildSchedule` sat in the engine, tested, for a year while
        // no screen could reach it. Delete either line below and this fails.
        let sources = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let menus = try String(contentsOf: sources.appending(path: "Menus.swift"), encoding: .utf8)
        let window = try String(contentsOf: sources.appending(path: "ShopWindow.swift"), encoding: .utf8)
        #expect(menus.contains("shop.planFor = one"), "no menu item opens the plan sheet")
        #expect(window.contains("PaymentPlanSheet(shop: shop, job:"), "the sheet is never presented")
    }

    @Test("an amount typed and clicked straight to Save reaches the draft: the box is text, read every keystroke")
    func typedAmountReachesTheDraft() throws {
        #expect(PaymentPlanSheet.amount(typed: "373.33") == 373.33)
        #expect(PaymentPlanSheet.amount(typed: "٣٧٣٫٣٣") == 373.33, "Arabic digits and decimal point")
        #expect(PaymentPlanSheet.amount(typed: "1,250.5") == 1250.5)
        #expect(PaymentPlanSheet.amount(typed: "5o") == 0, "unreadable is 0, which the rule refuses as bad_amount")
        #expect(PaymentPlanSheet.figure(10.345, digits: 3) == "10.345")
        #expect(PaymentPlanSheet.figure(373.3, digits: 2) == "373.3")
        let sheet = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp/PaymentPlanSheet.swift"), encoding: .utf8)
        #expect(!sheet.contains("TextField(\"\", value: $rows"), "a value-bound box commits only on Return or Tab")
        #expect(sheet.contains("rows[i].amount = Self.amount(typed: text)"), "the draft follows every keystroke")
    }

    @Test("Trim forgets what was typed: the box shows the trimmed figure Save will store")
    func trimForgetsTyped() {
        // Owed 1000; 1200 typed into row C; Trim.
        let before: [String: JSONValue] = ["id": .string("T"), "price": .number(1000), "paidAmount": .number(0),
                                           "instalmentBase": .number(0)]
        let c = PlanContext(before: before, owedNow: 1000, currency: "SAR")
        var rows = [PlanDraftRow(id: "C", amount: 1200, dueDate: "2027-01-01")]
        var typed = ["C": "1200"]
        PaymentPlanSheet.trim(&rows, typed: &typed, c)
        #expect(rows.count == 1 && rows[0].amount == 1000)
        #expect(typed.isEmpty)
        #expect(PaymentPlanSheet.boxText(rows[0], typed: typed, digits: 2) == "1000", "the box must read what Save stores")
        let sheet = try? String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp/PaymentPlanSheet.swift"), encoding: .utf8)
        #expect(sheet?.contains("Button(shop.words.callIt(\"ppd.trim\")) { Self.trim(&rows, typed: &typed, c) }") == true,
                "the Trim button must run the helper this test proves")
    }

    @Test("the sheet writes only through the S1 rule, and the plan has no JavaScript left")
    func sheetIsOnS1() throws {
        let sources = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources")
        let sheet = try String(contentsOf: sources.appending(path: "KhaytApp/PaymentPlanSheet.swift"), encoding: .utf8)
        for call in ["shop.savePlan(", "shop.recordPlanRow(", "shop.coverPlanRow("] {
            #expect(sheet.contains(call), "the sheet never calls \(call)")
        }
        for gone in ["shop.collect(", "shop.makePlan(", "shop.dropPlan("] {
            #expect(!sheet.contains(gone), "\(gone) ticks a row with no payment behind it")
        }
        let engine = try String(contentsOf: sources.appending(path: "KhaytCore/KhaytEngine.swift"), encoding: .utf8)
        #expect(!engine.contains("\"KhaytPaymentPlan\""), "a payment-plan crossing came back")
        #expect(!engine.contains("KhaytPaymentPlan.collectionTotals"))
    }
}
