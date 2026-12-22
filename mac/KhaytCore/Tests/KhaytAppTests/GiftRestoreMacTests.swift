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

    // MARK: - #3243: the shop's day, the reopen, and the host's merge

    /// The book with GIFT1 expired on Oct 5.
    static func expiredBook() -> [String: JSONValue] {
        var root = Self.book()
        var card = Self.card(root)
        card["expiresAt"] = .string("2026-10-05")
        root["giftCards"] = .array([.object(card)])
        return root
    }

    @Test("a void after the card expired: the 100 goes back and the card is good for 90 days from the shop's day")
    func voidReopensAnExpiredCard() async throws {
        var root = Self.expiredBook()
        let undo = try await Self.voided(&root)   // today 2026-11-05
        let card = Self.card(root)
        #expect(card["balance"] == .number(100))
        #expect(card["expiresAt"] == .string("2027-02-03"))
        if case .array(let notes)? = card["reopens"], case .object(let n)? = notes.first {
            #expect(n["from"] == .string("2026-10-05") && n["to"] == .string("2027-02-03"))
            #expect(n["why"] == .string("void") && n["orderId"] == .string("ORD-1") && n["at"] == .string("2026-11-05"))
        } else { Issue.record("no reopen note") }
        // A clean undo takes the reopen back with the money.
        let undone = Shop.undoing(undo, in: &root)
        #expect(undone.refusedCards.isEmpty)
        #expect(Self.card(root)["expiresAt"] == .string("2026-10-05"))
        #expect(Self.card(root)["reopens"] == nil)
        #expect(Self.card(root)["balance"] == .number(0))
    }

    @Test("undo after the reopened card's expiry was moved again: refused whole, nothing changes")
    func undoAfterExpiryMovedIsRefused() async throws {
        var root = Self.expiredBook()
        let undo = try await Self.voided(&root)
        var card = Self.card(root)
        card["expiresAt"] = .string("2027-06-30")   // the owner extended it since
        root["giftCards"] = .array([.object(card)])
        let before = root
        #expect(Shop.undoing(undo, in: &root).refusedCards == ["GIFT1"])
        #expect(root == before)
    }

    @Test("a credit in full reads the shop's day it is given: the reopen runs from it, not from the UTC day")
    func creditTakesTheShopsDay() async throws {
        let engine = try KhaytEngine()
        var root = Self.expiredBook()
        // 23:30 UTC on Nov 5 is already Nov 6 at the shop.
        let now = try #require(ISO8601DateFormatter().date(from: "2026-11-05T23:30:00Z"))
        _ = try await Shop.applyCredit(&root, id: "ORD-1", amount: 10_000, reason: "", engine: engine,
                                       now: now, noteId: "CN-a", nothing: "none", gone: "gone", today: "2026-11-06")
        #expect(Self.card(root)["balance"] == .number(100))
        #expect(Self.card(root)["expiresAt"] == .string("2027-02-04"), "90 days from Nov 6, the shop's day")
    }

    /// A merge brought ORD-1 in voided from another device that did not hold the card.
    static func merged() -> (before: [String: JSONValue], after: [String: JSONValue]) {
        let before = Self.book()
        var after = before
        var jobs = Shop.rows(after, "printLog")
        if case .object(var o) = jobs[0] {
            o["voidedAt"] = .string("2026-12-17T08:00:00.000Z")
            o["rev"] = .number(7)
            jobs[0] = .object(o)
        }
        after["printLog"] = .array(jobs)
        return (before, after)
    }

    @Test("a job voided elsewhere comes in by merge: this Mac gives the card its 100 back, and both are stamped to send")
    func mergeRestores() {
        var (before, after) = Self.merged()
        let said = Shop.restoreGiftCardsAfterMerge(before: before, merged: &after, sweep: false, now: Date(),
                                                   today: "2026-12-17")
        #expect(said.count == 1 && said.first?.reason == nil)
        #expect(Self.card(after)["balance"] == .number(100))
        let job = OrderToolsTests.job(after)
        #expect(job["giftCardRestored"] == .number(100))
        #expect(job["giftCardRestorePending"] == nil)
        #expect(job["rev"] == .number(8), "the restore is this Mac's edit: stamped so it is sent")
        #expect(Self.card(after)["updatedAt"] != nil)
        // Run again on its own result (a retried pull): nothing more.
        let again = Shop.restoreGiftCardsAfterMerge(before: before, merged: &after, sweep: false, now: Date(),
                                                    today: "2026-12-17")
        #expect(again.isEmpty)
        #expect(Self.card(after)["balance"] == .number(100))
        _ = before
    }

    @Test("a merge's voided job whose card is gone: marked giftCardRestorePending and the 100 said, not given")
    func mergeMarksPending() {
        var (before, after) = Self.merged()
        after["giftCards"] = .array([])
        before["giftCards"] = .array([])
        let said = Shop.restoreGiftCardsAfterMerge(before: before, merged: &after, sweep: false, now: Date(),
                                                   today: "2026-12-17")
        #expect(said.first?.reason == "cardGone")
        #expect(said.first?.unreturned == 100)
        #expect(OrderToolsTests.job(after)["giftCardRestorePending"] == .bool(true))
    }

    @Test("a void from before restores began (Dec 11) is not refunded by a merge touching it")
    func oldVoidIsLeftAlone() {
        var (before, after) = Self.merged()
        var jobs = Shop.rows(after, "printLog")
        if case .object(var o) = jobs[0] { o["voidedAt"] = .string("2026-12-10T08:00:00.000Z"); jobs[0] = .object(o) }
        after["printLog"] = .array(jobs)
        let was = after
        #expect(Shop.restoreGiftCardsAfterMerge(before: before, merged: &after, sweep: true, now: Date(),
                                                today: "2026-12-17").isEmpty)
        #expect(after == was)
        _ = before
    }

    @Test("the one-time sweep rebuilds a job that lost its restore fields though the merge left it as it was")
    func sweepRebuildsAnUnsettledJob() {
        // The card holds the restore; the job (voided after the cutoff) lost its fields to an older copy.
        var book = Self.book()
        var jobs = Shop.rows(book, "printLog")
        if case .object(var o) = jobs[0] { o["voidedAt"] = .string("2026-12-17T08:00:00.000Z"); jobs[0] = .object(o) }
        book["printLog"] = .array(jobs)
        var card = Self.card(book)
        card["balance"] = .number(100)
        if case .array(let r)? = card["redeemedOrders"] {
            card["redeemedOrders"] = .array(r + [.object(["orderId": .string("ORD-1"), "amount": .number(-100),
                                                          "at": .string("2026-12-17T09:00:00.000Z"), "restored": .bool(true)])])
        }
        book["giftCards"] = .array([.object(card)])
        var unswept = book
        #expect(Shop.restoreGiftCardsAfterMerge(before: book, merged: &unswept, sweep: false, now: Date(),
                                                today: "2026-12-17").isEmpty, "not this merge's, and no sweep")
        var swept = book
        let said = Shop.restoreGiftCardsAfterMerge(before: book, merged: &swept, sweep: true, now: Date(),
                                                   today: "2026-12-17")
        #expect(said.first?.reason == "rebuilt")
        #expect(OrderToolsTests.job(swept)["giftCardRestored"] == .number(100))
        #expect(Self.card(swept)["balance"] == .number(100), "nothing goes back twice")
    }

    @Test("the sweep's mark is per cloud and shop")
    func sweepKey() {
        let a: [String: JSONValue] = ["cloud": .object(["url": .string("https://c"), "shopId": .string("S1")])]
        let b: [String: JSONValue] = ["cloud": .object(["url": .string("https://c"), "shopId": .string("S2")])]
        #expect(Shop.giftSweepKey(a) == "khayt.giftRestoreSweep.v1.https://c|S1")
        #expect(Shop.giftSweepKey(a) != Shop.giftSweepKey(b))
    }

    @Test("a job waiting for its card keeps giftCardRestorePending through a payment written on this Mac")
    func pendingSurvivesAWrite() async throws {
        var root = Self.book()
        var jobs = Shop.rows(root, "printLog")
        if case .object(var o) = jobs[0] { o["giftCardRestorePending"] = .bool(true); jobs[0] = .object(o) }
        root["printLog"] = .array(jobs)
        try await withPerfBook(root) { shop, url in
            #expect(await shop.recordPayment("ORD-1", amount: 10, method: "cash", paidAt: Date()))
            let (_, after) = try StoreWriter.readBook(url)
            #expect(OrderToolsTests.job(after)["giftCardRestorePending"] == .bool(true))
        }
    }
}
