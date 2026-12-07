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
        #expect(o["overpaid"] == nil, "the sheet's kept money went with the payment")
    }
}
