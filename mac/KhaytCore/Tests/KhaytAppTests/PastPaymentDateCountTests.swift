import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// Today's "{n} past payment date" and the toolbar's "{n} late" over ONE book where the old counts
/// disagreed (the Dec 14 CI capture: "10 overdue" on the card, "6 late" on the pill). The card used
/// to count the payment-reminder queue; it now counts `PastPaymentDate`. The pill was always the
/// attention engine's delivery lateness, and stays.
///
/// | job | what it is                                         | late (pill) | old card | past payment (card) |
/// |-----|----------------------------------------------------|-------------|----------|---------------------|
/// | D   | delivered 40 days ago, unpaid                      | no          | yes      | yes                 |
/// | R   | delivered 20 days ago, unpaid, reminded yesterday  | no          | NO       | yes                 |
/// | U   | pending, due for delivery yesterday, unpaid        | yes         | NO       | yes                 |
/// | P   | printing, due for delivery 3 days ago, paid        | yes         | no       | NO                  |
/// | T   | net-30 customer, booked 10 days ago, unpaid        | no          | no       | not yet (day 21)    |
@MainActor
@Suite(.serialized)
struct PastPaymentDateCountTests {

    static func day(_ offset: Int, from now: Date = Date()) -> String {
        Calendar.book.dayString(Calendar.book.date(byAdding: .day, value: offset, to: now) ?? now)
    }

    /// Dates relative to today, so the book never ages out of the case (no fixed date to expire).
    static func book() -> [String: JSONValue] {
        func job(_ id: String, _ status: String, date: Int, due: Int? = nil, price: Double, paid: Double = 0,
                 extra: [String: JSONValue] = [:]) -> JSONValue {
            var o: [String: JSONValue] = ["id": .string(id), "status": .string(status), "date": .string(day(date)),
                                          "project": .string("Job " + id), "price": .number(price),
                                          "paidAmount": .number(paid), "currency": .string("SAR")]
            if let due { o["dueDate"] = .string(day(due)) }
            if paid > 0 { o["paidAt"] = .string(day(date)); o["paymentMethod"] = .string("cash"); o["paidGross"] = .bool(true) }
            for (k, v) in extra { o[k] = v }
            return .object(o)
        }
        let yesterday = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-86_400))
        return [
            "settings": .object(["currency": .string("SAR"),
                                 "paymentReminder": .object(["enabled": .bool(true)])]),
            "clients": .array([.object(["id": .string("c30"), "nameEn": .string("Net Thirty Co"),
                                        "paymentTermsDays": .number(30)])]),
            "printLog": .array([
                job("D", "delivered", date: -40, due: -35, price: 640),
                job("R", "delivered", date: -20, due: -15, price: 300,
                    extra: ["payRemindedAt": .string(yesterday), "payReminderCount": .number(1)]),
                job("U", "pending", date: -2, due: -1, price: 100),
                job("P", "printing", date: -10, due: -3, price: 200, paid: 200),
                job("T", "delivered", date: -10, price: 500, extra: ["clientId": .string("c30")]),
            ]),
        ]
    }

    @Test("one book: the card counts jobs past their PAYMENT date, the pill unfinished jobs past DELIVERY")
    func oneBookTwoQuestions() async throws {
        try await withPerfBook(Self.book()) { shop, _ in
            // The old card: the reminder queue, which leaves out R (reminded yesterday) and U (inside the
            // three grace days). Kept as the record of what the card used to say.
            #expect(Set(shop.invoicesToChase.map(\.id)) == ["D"], "old card: 1 overdue")
            // The new card.
            #expect(shop.pastPaymentDateIds == ["D", "R", "U"], "new card: 3 past payment date")
            // The pill, unchanged: unfinished work past its delivery date.
            #expect(shop.overdueCount == 2)
            #expect(Set(shop.orders.filter { $0.isOverdue() }.map(\.id)) == ["P", "U"])
            // Net 30 from ten days ago falls due on day 20 and is past on day 21, not before.
            shop.resolvePastPaymentDate(today: Self.day(20))
            #expect(!shop.pastPaymentDateIds.contains("T"), "due on day 20 is not past")
            shop.resolvePastPaymentDate(today: Self.day(21))
            #expect(shop.pastPaymentDateIds.contains("T"))
            shop.resolvePastPaymentDate()
            #expect(shop.pastPaymentDateIds == ["D", "R", "U"])
        }
    }

    @Test("switching reminders off empties the reminder queue, not the count of money past due")
    func remindersOffCountsTheSame() async throws {
        var book = Self.book()
        book["settings"] = .object(["currency": .string("SAR"), "paymentReminder": .object(["enabled": .bool(false)])])
        try await withPerfBook(book) { shop, _ in
            #expect(shop.invoicesToChase.isEmpty)
            #expect(shop.pastPaymentDateIds == ["D", "R", "U"])
        }
    }

    @Test("Chase: the Jobs list it opens is exactly the jobs the card counts, archived ones that owe included")
    func chaseListMatchesTheCount() async throws {
        var book = Self.book()
        guard case .array(var log)? = book["printLog"] else { Issue.record("no printLog"); return }
        // Archived on the desktop and still unpaid: counted there, so listed here.
        log.append(.object(["id": .string("A"), "status": .string("delivered"), "date": .string(Self.day(-30)),
                            "dueDate": .string(Self.day(-25)), "project": .string("Job A"),
                            "price": .number(90), "paidAmount": .number(0), "currency": .string("SAR"),
                            "archived": .bool(true)]))
        book["printLog"] = .array(log)
        try await withPerfBook(book) { shop, _ in
            #expect(shop.pastPaymentDateIds == ["A", "D", "R", "U"])
            // Narrowings a shop may have left on: Chase clears them.
            shop.search = "nothing matches this"
            shop.paidAfterVoidOnly = true
            shop.chasePastPayment()
            #expect(shop.pastPaymentOnly)
            #expect(shop.search.isEmpty)
            #expect(shop.shelf == .jobs(nil))
            let listed = shop.shown
            #expect(listed.count == TodayMoneyCard.pastPayment(shop), "the list is as long as the button says")
            #expect(Set(listed.map(\.id)) == ["A", "D", "R", "U"])
            shop.pastPaymentOnly = false
        }
    }

    @Test("the card reads the new count and word; the pill's tooltip says delivery")
    func wiring() {
        // The Money card (C3) holds the figure now.
        let card = MenuCoverageTests.source("TodayCards.swift")
        #expect(card.contains("shop.orders.count { shop.pastPaymentDateIds.contains($0.id) && shop.inSite($0) }"))
        #expect(card.contains("\"mac.today_past_payment\""))
        #expect(!card.contains("invoicesToChase"))
        #expect(!MenuCoverageTests.source("Dashboard.swift").contains("shop.invoicesToChase.count"))
        let words = Words()   // English until a language is loaded
        #expect(words.callIt("mac.today_past_payment", ["n": .number(3)]) == "3 past payment date")
        #expect(words.callIt("mac.overdue_jobs", ["n": .number(2)]) == "2 jobs not finished by their delivery date")
    }
}
