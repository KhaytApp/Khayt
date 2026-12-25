import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The Mac's credit-note sheet at the job's own places (#3513): a job of 1.234
/// for a KWD customer in a SAR shop was offered 1.23, credited 1.23 and closed.
/// The rule and its vectors are lib's (`CreditNotePlacesVectorTests`); these
/// hold what the screen shows, takes and hands to the write.
@MainActor
struct CreditNotePlacesMacTests {

    /// A SAR shop, a KWD customer, and a job with no currency of its own.
    static func book(price: Double = 1.234, currency: String = "KWD", notes: [JSONValue] = []) -> [String: JSONValue] {
        ["settings": .object(["currency": .string("SAR")]),
         "clients": .array([.object(["id": .string("c1"), "nameEn": .string("Example"), "currency": .string(currency)])]),
         "printLog": .array([.object(["id": .string("J1"), "status": .string("delivered"), "price": .number(price),
                                      "clientId": .string("c1"), "date": .string("2026-12-01"),
                                      "creditNotes": .array(notes)])])]
    }

    static func amount(_ note: JSONValue?) -> Double? {
        guard case .object(let n)? = note, case .number(let a)? = n["amount"] else { return nil }
        return a
    }

    @Test("the write credits a KWD customer's 1.234 in full, at 1.234")
    func fullAtThreePlaces() async throws {
        let engine = try KhaytEngine()
        var root = Self.book()
        let out = try await Shop.applyCredit(&root, id: "J1", amount: 0, reason: "", engine: engine, now: Date(),
                                             noteId: "a", nothing: "none", gone: "gone", full: true,
                                             seenRoom: 1.234, seenPlaces: 3)
        #expect(Self.amount(out.note) == 1.234)
    }

    @Test("a typed fils is credited, and what is left after it can be too")
    func typedFils() async throws {
        let engine = try KhaytEngine()
        var root = Self.book()
        let first = try await Shop.applyCredit(&root, id: "J1", amount: 1.23, reason: "", engine: engine, now: Date(),
                                               noteId: "a", nothing: "none", gone: "gone", seenRoom: 1.234, seenPlaces: 3)
        #expect(Self.amount(first.note) == 1.23)
        let rest = try await Shop.applyCredit(&root, id: "J1", amount: 0.004, reason: "", engine: engine, now: Date(),
                                              noteId: "b", nothing: "none", gone: "gone", seenRoom: 0.004, seenPlaces: 3)
        #expect(Self.amount(rest.note) == 0.004)
    }

    @Test("a room that moved by a few fils is refused: the sheet showed fils, so it gets no cent of grace")
    func movedByFils() async throws {
        let engine = try KhaytEngine()
        var root = Self.book(price: 5, notes: [.object(["id": .string("x"), "amount": .number(0.004), "reason": .string(""),
                                                        "issuedAt": .string("2026-12-02T09:00:00.000Z")])])
        do {
            _ = try await Shop.applyCredit(&root, id: "J1", amount: 5, reason: "", engine: engine, now: Date(),
                                           noteId: "a", nothing: "none", gone: "gone", seenRoom: 5, seenPlaces: 3,
                                           changed: { "now \($0)" })
            Issue.record("a moved room credited something")
        } catch let refused as Shop.MoveRefused {
            #expect(refused.sentence == "now 4.996")
        }
    }

    @Test("a yen job is credited in whole yen")
    func yen() async throws {
        let engine = try KhaytEngine()
        var root = Self.book(price: 1000, currency: "JPY")
        let out = try await Shop.applyCredit(&root, id: "J1", amount: 250.4, reason: "", engine: engine, now: Date(),
                                             noteId: "a", nothing: "none", gone: "gone", seenRoom: 1000, seenPlaces: 0)
        #expect(Self.amount(out.note) == 250)
    }

    @Test("Generate and the 'more than is left' line, at each currency's places")
    func sheetRules() {
        #expect(CreditNoteSheet.typed(1.2344, places: 3) == 1.234)
        #expect(CreditNoteSheet.canIssue(0.004, room: 1.234, places: 3, full: false))
        #expect(!CreditNoteSheet.canIssue(0.0004, room: 1.234, places: 3, full: false))
        #expect(CreditNoteSheet.canIssue(1.234, room: 1.234, places: 3, full: false))
        #expect(CreditNoteSheet.over(1.235, room: 1.234, places: 3, full: false))
        #expect(CreditNoteSheet.canIssue(nil, room: 0.004, places: 3, full: true), "fils left can be credited in full")
        #expect(!CreditNoteSheet.canIssue(0.4, room: 1000, places: 0, full: false), "under half a yen")
        #expect(CreditNoteSheet.canIssue(1, room: 1000, places: 0, full: false))
        #expect(CreditNoteSheet.over(1001, room: 1000, places: 0, full: false))
    }

    @Test("what is left is written at its places")
    func said() {
        let kwd = Shop.CreditRoom(room: 1.234, code: "KWD", places: 3)
        #expect(kwd.text(kwd.room).contains("1.234"))
        #expect(kwd.any)
        #expect(!Shop.CreditRoom(room: 0, code: "KWD", places: 3).any)
        #expect(Shop.CreditRoom(room: 0.004, code: "KWD", places: 3).any)
    }

    @Test("the paper prints the customer's places")
    func paper() async throws {
        let engine = try KhaytEngine()
        let book = Self.book()
        // From 21 Dec 2026 on: an older note kept two decimals (`noteFromBeforePlaces`).
        let note: JSONValue = .object(["id": .string("a"), "amount": .number(1.234), "reason": .string(""),
                                       "issuedAt": .string("2026-12-22T09:00:00.000Z")])
        let doc = try await engine.creditNoteHtml(
            order: Shop.rows(book, "printLog")[0], note: note, settings: Shop.settings(book), language: "en",
            shopName: "Example", currencySymbol: "KWD", invoiceNumber: "INV-1", jobRef: "J1", clientName: "Example",
            clientSub: "", today: "2026-12-22", clients: Shop.rows(book, "clients"))
        #expect(doc.html.contains("1.234"))
    }
}
