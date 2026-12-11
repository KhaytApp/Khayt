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

    // MARK: - The job and its cards are one unit to an undo (#3244 review, HIGH)

    /// Void ORD-1 on `root`, and the undo as it would be registered (sealed, as the write seals it).
    static func voided(_ root: inout [String: JSONValue]) async throws -> [Shop.ChangedRecord] {
        let engine = try KhaytEngine()
        var undo = try await Shop.applyVoid(&root, id: "ORD-1", reason: "", logWaste: false,
                                            engine: engine, now: Date(), wasteId: "W-1", today: "2026-11-05",
                                            wasteNote: "", refused: "no", gone: "gone", unreturned: Shop.GiftUnreturned())
        Shop.sealUndo(&undo, in: root)
        return undo
    }

    @Test("undo after the card was spent on another job: refused whole, nothing changes")
    func undoAfterSpentElsewhereIsRefused() async throws {
        var root = Self.book()
        let undo = try await Self.voided(&root)
        #expect(Self.card(root)["balance"] == .number(100))
        // The customer spends 60 of the 100 on ORD-2, synced in: 40 left.
        var card = Self.card(root)
        card["balance"] = .number(40)
        if case .array(let r)? = card["redeemedOrders"] {
            card["redeemedOrders"] = .array(r + [.object(["orderId": .string("ORD-2"), "amount": .number(60),
                                                          "at": .string("2026-11-06T10:00:00Z")])])
        }
        root["giftCards"] = .array([.object(card)])
        let before = root
        let outcome = Shop.undoing(undo, in: &root)
        #expect(outcome.refusedCards == ["GIFT1"])
        #expect(outcome.redo.isEmpty)
        #expect(root == before, "the job keeps its void and the card its 40: nothing is written")
        #expect(OrderToolsTests.job(root)["voidedAt"] != nil)
    }

    @Test("undo after the card's restore entry was taken out elsewhere: refused whole")
    func undoAfterEntryGoneIsRefused() async throws {
        var root = Self.book()
        let undo = try await Self.voided(&root)
        var card = Self.card(root)
        if case .array(let r)? = card["redeemedOrders"] {
            card["redeemedOrders"] = .array(r.filter { if case .object(let o) = $0 { return o["restored"] != .bool(true) }; return true })
        }
        root["giftCards"] = .array([.object(card)])
        let before = root
        #expect(Shop.undoing(undo, in: &root).refusedCards == ["GIFT1"])
        #expect(root == before)
    }

    @Test("a clean undo puts the job and the card back together; redo gives the 100 back again")
    func cleanUndoThenRedo() async throws {
        var root = Self.book()
        let undo = try await Self.voided(&root)
        let undone = Shop.undoing(undo, in: &root)
        #expect(undone.refusedCards.isEmpty)
        #expect(undone.notUndone.isEmpty)
        let job = OrderToolsTests.job(root)
        #expect(job["voidedAt"] == nil || job["voidedAt"] == .null)
        #expect(job["giftCardRestored"] == nil)
        #expect(Self.card(root)["balance"] == .number(0))
        if case .array(let r)? = Self.card(root)["redeemedOrders"] { #expect(r.count == 1, "the restore entry is out") }
        let redone = Shop.undoing(undone.redo, in: &root)
        #expect(redone.refusedCards.isEmpty)
        #expect(OrderToolsTests.job(root)["voidedAt"] != nil)
        #expect(OrderToolsTests.job(root)["giftCardRestored"] == .number(100))
        #expect(Self.card(root)["balance"] == .number(100))
    }

    @Test("void then a credit in full on the same job: the card is given its 100 once, not twice")
    func voidThenCreditGivesBackOnce() async throws {
        let engine = try KhaytEngine()
        var root = Self.book()
        _ = try await Self.voided(&root)
        _ = try? await Shop.applyCredit(&root, id: "ORD-1", amount: 10_000, reason: "", engine: engine,
                                        now: Date(), noteId: "CN-a", nothing: "none", gone: "gone")
        #expect(Self.card(root)["balance"] == .number(100))
        if case .array(let r)? = Self.card(root)["redeemedOrders"] {
            #expect(r.filter { if case .object(let o) = $0 { return o["restored"] == .bool(true) }; return false }.count == 1)
        }
        #expect(OrderToolsTests.job(root)["giftCardRestored"] == .number(100))
    }

    // MARK: - Review LOW and MED

    @Test("a card the book cannot name alone (a number for an id): nothing written, the job not stamped, the 100 said")
    func unnamedCardIsNotWritten() async throws {
        let engine = try KhaytEngine()
        var root = Self.book()
        var card = Self.card(root)
        card["id"] = .number(7)
        root["giftCards"] = .array([.object(card)])
        let left = Shop.GiftUnreturned()
        _ = try await Shop.applyVoid(&root, id: "ORD-1", reason: "", logWaste: false,
                                     engine: engine, now: Date(), wasteId: "W-1", today: "2026-11-05",
                                     wasteNote: "", refused: "no", gone: "gone", unreturned: left)
        #expect(OrderToolsTests.job(root)["voidedAt"] != nil)
        #expect(OrderToolsTests.job(root)["giftCardRestored"] == nil)
        #expect(Self.card(root)["balance"] == .number(0))
        #expect(left.amount == 100)
    }

    @Test("two cards sharing an id: neither is written, and the job is not stamped")
    func sharedIdIsNotWritten() async throws {
        let engine = try KhaytEngine()
        var root = Self.book()
        let card = Self.card(root)
        var twin = card
        twin["code"] = .string("GIFT1-B")
        twin["redeemedOrders"] = .array([])
        root["giftCards"] = .array([.object(card), .object(twin)])
        let left = Shop.GiftUnreturned()
        _ = try await Shop.applyVoid(&root, id: "ORD-1", reason: "", logWaste: false,
                                     engine: engine, now: Date(), wasteId: "W-1", today: "2026-11-05",
                                     wasteNote: "", refused: "no", gone: "gone", unreturned: left)
        #expect(OrderToolsTests.job(root)["giftCardRestored"] == nil)
        #expect(Self.card(root)["balance"] == .number(0))
        #expect(left.amount == 100)
    }

    @Test("what could not go back is said at the currency's own places: a dinar's three")
    func unreturnedSaidInKWD() async throws {
        let shop = Shop()
        // `gc.*` is the shared table's: loaded through the engine, as the app loads it.
        await shop.words.load("en", engine: try KhaytEngine())
        let left = Shop.GiftUnreturned()
        left.amount = 12.345
        left.currency = "KWD"
        shop.moveNotices = []
        shop.sayGiftUnreturned(left)
        let said = shop.moveNotices.joined()
        #expect(said.contains(Money.text(12.345, "KWD", digits: 3)), Comment(rawValue: said))
        #expect(said.contains("12.345"), Comment(rawValue: said))
    }
}
