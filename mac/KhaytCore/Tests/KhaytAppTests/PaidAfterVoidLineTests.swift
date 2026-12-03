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
}
