import Foundation
import Testing
@testable import KhaytCore

/// Clear payment on a job that KEPT money above its bill as owed back (#3097 money review).
/// That money can have been CARRIED to another job, and only the book shows it: clearing without the
/// book deleted the kept receipt while the other job was still paid through the carry (money created).
/// The shared rule refuses (`owed_back_moved`) unless the book holding this job is passed, and an
/// empty book is no book. The same cases are vectors 37 and 48 in test/fixtures/overpaid-vectors.json.
struct ClearPaymentBookTests {
    static func json(_ s: String) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: Data(s.utf8))
    }
    /// A: paid 1150 on 1150, 50 kept as owed back by the Record payment sheet (a `manual:` receipt).
    static func jobA() throws -> JSONValue {
        try json(#"""
        {"id":"A","status":"completed","price":1150,"currency":"SAR","paidAmount":1150,"paymentStatus":"paid",
         "paidGross":true,"date":"2026-11-01",
         "overpaid":{"receipts":[{"key":"manual:x","at":"2026-11-03","amount":50,"method":"cash"}],"refunds":[]}}
        """#)
    }
    /// B: carries A's 50 (made from overpaid money).
    static func jobB() throws -> JSONValue {
        try json(#"""
        {"id":"B","status":"completed","price":200,"currency":"SAR","paidAmount":0,"paymentStatus":"unpaid",
         "paidGross":true,"date":"2026-11-02",
         "carriedFrom":{"jobId":"A","id":"c1","amount":50,"at":"2026-11-04","currency":"SAR","sourceKind":"overpaid"}}
        """#)
    }

    @Test("a kept excess carried to another job is never cleared: with the book, without it, or with an empty one")
    func carriedIsRefused() async throws {
        let engine = try KhaytEngine()
        let a = try Self.jobA(), b = try Self.jobB()
        let shapes: [(String, [JSONValue]?)] = [("the book", [a, b]), ("no book", nil), ("an empty book", [])]
        for (label, orders) in shapes {
            let out = try await engine.clearPayment(order: a, orders: orders)
            #expect(out.refused == "owed_back_moved", Comment(rawValue: "\(label): \(out.refused ?? "nil")"))
            #expect(out.order == a, Comment(rawValue: "\(label): a refused clear changed the job"))
        }
    }

    @Test("with the book and nothing carried, Clear payment takes the kept money with it")
    func notCarriedClears() async throws {
        let engine = try KhaytEngine()
        let a = try Self.jobA()
        let out = try await engine.clearPayment(order: a, orders: [a])
        #expect(out.refused == nil)
        guard case .object(let o) = out.order else { Issue.record("no order"); return }
        #expect(o["paidAmount"] == .number(0))
        // The sheet's kept money goes with the payment, as a DATED REVERSAL (#3108 phase 1): the receipt
        // stays on its day at amount 0 with what it first received (`gross`), and `reversals` holds the
        // correction, so a journal export that already covered the receipt's day never changes.
        guard case .object(let op)? = o["overpaid"],
              case .array(let receipts)? = op["receipts"], case .object(let r)? = receipts.first,
              case .array(let reversals)? = op["reversals"], case .object(let rev)? = reversals.first
        else { Issue.record("no overpaid receipts or reversals"); return }
        #expect(r["amount"] == .number(0), "nothing is still kept")
        #expect(r["gross"] == .number(50), "what it first received")
        #expect(r["at"] == .string("2026-11-03"), "the receipt keeps its own day")
        #expect(reversals.count == 1)
        #expect(rev["why"] == .string("cleared"))
        #expect(rev["amount"] == .number(50))
        #expect(rev["of"] == .string("manual:x"))
        // Every reader of what is kept (CashFlow.overpaidReceipts skips a receipt at 0) reads nothing kept.
        #expect(CashFlow.overpaidReceipts(o).isEmpty, "owed back 0")
    }
}
