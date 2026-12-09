import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The job's red "paid after void" line shows what is still OWED BACK
/// (`owedBackOf`: amount − refunded), and goes when that reaches nothing
/// (#2960 second read).
struct PaidAfterVoidLineTests {
    static func job(_ flag: [String: JSONValue]) throws -> Order {
        let row: JSONValue = .object([
            "id": .string("J1"), "status": .string("completed"), "price": .number(500),
            "paidAmount": .number(800), "voidedAt": .string("2026-12-01"),
            "paidAfterVoid": .object(flag),
        ])
        return try JSONDecoder().decode(Order.self, from: JSONEncoder().encode(row))
    }

    @Test("owed back is the amount less what was refunded; nothing owed shows no line")
    func owedBack() throws {
        #expect(try Self.job(["amount": .number(300)]).paidAfterVoid == 300)
        #expect(try Self.job(["amount": .number(300), "refunded": .number(200)]).paidAfterVoid == 100)
        #expect(try Self.job(["amount": .number(300), "refunded": .number(300)]).paidAfterVoid == nil)
        #expect(try Self.job(["amount": .number(0)]).paidAfterVoid == nil)
    }

    /// The line says what CAME IN and when (`jp.pav_line`), not what is left.
    @Test("the line reads what was received and its day — kept even with nothing owed back (an excess shows it)")
    func receivedAndDay() throws {
        let part = try Self.job(["amount": .number(300), "refunded": .number(100), "at": .string("2026-12-02")])
        #expect(part.paidAfterVoidReceived == 300)
        #expect(part.paidAfterVoidAt == "2026-12-02")
        #expect(part.paidAfterVoidReceipts == 1)
        let done = try Self.job(["amount": .number(300), "refunded": .number(300), "at": .string("2026-12-02")])
        #expect(done.paidAfterVoid == nil, "nothing owed back still shows as owed")
        #expect(done.paidAfterVoidReceived == 300)
    }

    /// The desktop's `pavLine`: several payments say how many, and the LAST day.
    @Test("several receipts: how many, and the last day")
    func manyReceipts() throws {
        let job = try Self.job(["amount": .number(400), "at": .string("2026-11-28"), "receipts": .array([
            .object(["at": .string("2026-11-28"), "amount": .number(100)]),
            .object(["at": .string("2026-12-02"), "amount": .number(300)]),
        ])])
        #expect(job.paidAfterVoidReceipts == 2)
        #expect(job.paidAfterVoidAt == "2026-12-02")
    }

    /// Every word the screens use is the desktop's own, listed as borrowed
    /// so `WordsTests` proves it in every language.
    @Test("the screens' words are borrowed from the desktop")
    @MainActor func wordsAreBorrowed() {
        for key in ["jp.pav_line", "jp.pav_refund", "jp.pav_new_invoice", "log.paid_after_void", "an.owed_back",
                    "pav.refund_title", "pav.refund_save", "pav.bad_amount", "jp.pav_line_many",
                    "pav.carry_btn", "pav.carry_note", "pav.carry_excess", "pav.carry_fix", "pav.carried_from",
                    "pav.carry_remove", "pav.reinvoice_then_carry"] {
            #expect(Words.borrowed.contains(key), Comment(rawValue: key))
        }
    }
}
