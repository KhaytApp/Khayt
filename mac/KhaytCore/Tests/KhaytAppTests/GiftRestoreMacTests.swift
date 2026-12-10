import Foundation
import Testing
@testable import KhaytApp
import KhaytCore

/// The Mac's void and credit-note writes give the job's gift-card money back to its cards (#3211),
/// in the same write and the same undo, through `GiftCardRestore` (held to lib's vectors on its own).
@MainActor @Suite struct GiftRestoreMacTests {

    /// ORD-1 (230 + 30 shipping), 100 of it paid by gift card GIFT1.
    static func book(withCard: Bool = true) -> [String: JSONValue] {
        var root = OrderToolsTests.book()
        var jobs = Shop.rows(root, "printLog")
        if case .object(var o) = jobs[0] {
            o["giftCardCode"] = .string("GIFT1")
            o["giftCardDiscount"] = .number(100)
            jobs[0] = .object(o)
        }
        root["printLog"] = .array(jobs)
        root["giftCards"] = .array(withCard ? [.object([
            "id": .string("GIFT1"), "code": .string("GIFT1"), "initialBalance": .number(100),
            "balance": .number(0), "expiresAt": .null,
            "redeemedOrders": .array([.object(["orderId": .string("ORD-1"), "amount": .number(100),
                                               "at": .string("2026-11-02T09:00:00Z")])]),
        ])] : [])
        return root
    }

    static func card(_ root: [String: JSONValue]) -> [String: JSONValue] {
        Shop.rows(root, "giftCards").first.flatMap(Shop.asObject) ?? [:]
    }

    @Test("a void gives the card its 100 back, records it on the job, and both are in the undo")
    func voidRestores() async throws {
        let engine = try KhaytEngine()
        var root = Self.book()
        let left = Shop.GiftUnreturned()
        let undo = try await Shop.applyVoid(&root, id: "ORD-1", reason: "cancelled", logWaste: false,
                                            engine: engine, now: Date(), wasteId: "W-1", today: "2026-11-05",
                                            wasteNote: "", refused: "no", gone: "gone", unreturned: left)
        #expect(Self.card(root)["balance"] == .number(100))
        let job = OrderToolsTests.job(root)
        #expect(job["voidedAt"] != nil)
        #expect(job["giftCardRestored"] == .number(100))
        #expect(job["giftCardRestoredAt"] != nil)
        #expect(left.amount == 0)
        #expect(undo.contains { $0.collection == "giftCards" && $0.id == "GIFT1" })
        #expect(undo.filter { $0.collection == "printLog" }.count == 1, "the job is written once")
    }

    @Test("a part credit gives nothing back; the note that credits the rest in full does")
    func creditInFullRestores() async throws {
        let engine = try KhaytEngine()
        var root = Self.book()
        _ = try await Shop.applyCredit(&root, id: "ORD-1", amount: 50, reason: "", engine: engine,
                                       now: Date(), noteId: "CN-a", nothing: "none", gone: "gone")
        #expect(Self.card(root)["balance"] == .number(0), "a part credit reversed nothing")
        #expect(OrderToolsTests.job(root)["giftCardRestored"] == nil)
        _ = try await Shop.applyCredit(&root, id: "ORD-1", amount: 10_000, reason: "", engine: engine,
                                       now: Date(), noteId: "CN-b", nothing: "none", gone: "gone")
        #expect(OrderToolsTests.job(root)["creditedAt"] != nil)
        #expect(Self.card(root)["balance"] == .number(100))
        #expect(OrderToolsTests.job(root)["giftCardRestored"] == .number(100))
    }

    @Test("a card deleted since it paid: nothing goes back, the void still stands, and the 100 is said")
    func cardGoneIsSaid() async throws {
        let engine = try KhaytEngine()
        var root = Self.book(withCard: false)
        let left = Shop.GiftUnreturned()
        _ = try await Shop.applyVoid(&root, id: "ORD-1", reason: "", logWaste: false,
                                     engine: engine, now: Date(), wasteId: "W-1", today: "2026-11-05",
                                     wasteNote: "", refused: "no", gone: "gone", unreturned: left)
        #expect(OrderToolsTests.job(root)["voidedAt"] != nil)
        #expect(OrderToolsTests.job(root)["giftCardRestored"] == nil)
        #expect(left.amount == 100)
        #expect(!left.currency.isEmpty)
    }
}
