import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Credit notes at the job's own places (#3513, the iPhone port): the phone's
/// writer replays the desk's vectors (test/fixtures/credit-note-places-vectors.json)
/// with the shop's settings and customers, and the sheet types, shows and
/// sends the job's places (`seenPlaces`), as the desktop's does.
final class CreditNotePlacesTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var reader: BookReader!
    private static let sharedEngine = Result { try KhaytEngine() }
    private var engine: KhaytEngine!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "cn-places-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        reader = BookReader(book: book)
        engine = try Self.sharedEngine.get()
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private var writer: BookWriter { BookWriter(book: book) }

    private func root() throws -> [String: JSONValue] {
        let url = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/credit-note-places-vectors.json")
        guard case .object(let r) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)) else {
            throw XCTSkip("no vectors")
        }
        return r
    }

    private func job() throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()["printLog"] else { return [:] }
        for case .object(let o) in rows where o["id"] == .string("o1") { return o }
        return [:]
    }

    private func number(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n } else { return nil } }

    /// One step: the options as the phone's writer takes them, and what came of it.
    private func run(_ name: String, _ op: [String: JSONValue], _ e: [String: JSONValue], now: Date) async throws {
        let full = op["full"] == .bool(true)
        let seenPlaces = number(op["seenPlaces"]).map { Int($0) }
        do {
            let out = try await writer.issueCreditNote(orderId: "o1", amount: number(op["amount"]) ?? 0, reason: "r",
                                                       engine: engine, nothingLeft: "nothing_to_credit",
                                                       noAmount: "no_amount", full: full, seenRoom: number(op["seenRoom"]),
                                                       seenPlaces: seenPlaces, now: now)
            XCTAssertEqual(e["ok"], .bool(true), "\(name): issued")
            guard case .object(let note)? = out.note else { return XCTFail("\(name): no note") }
            XCTAssertEqual(number(note["amount"]) ?? -1, number(e["amount"]) ?? -2, accuracy: 1e-9, "\(name): amount")
        } catch BookWriter.CreditChanged.room(let room) {
            XCTAssertEqual(e["error"], .string("changed"), "\(name): changed")
            XCTAssertEqual(room, number(e["room"]) ?? -1, accuracy: 1e-9, "\(name): room now")
        } catch let refused as BookWriter.ReversalRefused {
            XCTAssertEqual(e["error"], .string(refused.sentence), name)
        }
        let o = try job()
        let closed = o["creditedAt"].map { $0 != .null } ?? false
        XCTAssertEqual(closed, e["closed"] == .bool(true), "\(name): closed")
        let state = try await reader.reversalState(orderId: "o1")
        XCTAssertEqual(state?.room ?? -1, number(e["room_after"]) ?? -2, accuracy: 1e-9, "\(name): room after")
    }

    /// The vectors are the contract. `noClients` cases describe the call
    /// before this port; the phone passes the customers, so they are not its.
    func testThePhonesWriterKeepsTheVectors() async throws {
        let r = try root()
        guard case .array(let cases)? = r["cases"], case .string(let iso)? = r["now"],
              let now = ISO8601DateFormatter.withFractions.date(from: iso) else { throw XCTSkip("no cases") }
        var ran = 0
        for case .object(let c) in cases where c["noClients"] != .bool(true) {
            guard case .string(let name)? = c["name"], case .object(let b)? = c["book"] else { continue }
            try book.replace(with: b, scope: nil)
            if case .array(let steps)? = c["steps"] {
                for (i, step) in steps.enumerated() {
                    guard case .object(let s) = step, case .object(let op)? = s["op"],
                          case .object(let e)? = s["expect"] else { continue }
                    try await run("\(name) #\(i + 1)", op, e, now: now.addingTimeInterval(Double(i)))
                }
            } else if case .object(let op)? = c["op"], case .object(let e)? = c["expect"] {
                try await run(name, op, e, now: now)
            }
            ran += 1
        }
        XCTAssertGreaterThan(ran, 30, "every case ran")
    }

    /// A KWD customer's job in a SAR shop, as the sheet sees it: to the fils.
    private func kwdCustomerShop() -> [String: JSONValue] {
        ["settings": .object(["currency": .string("SAR")]),
         "clients": .array([.object(["id": .string("c1"), "currency": .string("KWD")])]),
         "printLog": .array([.object(["id": .string("o1"), "status": .string("completed"),
                                      "invoiceNumber": .string("INV-2026-0001"), "invoiceNum": .string("INV-2026-0001"),
                                      "price": .number(1.234), "clientId": .string("c1")])])]
    }

    func testTheOrderPageReadsTheJobsPlaces() async throws {
        try book.replace(with: kwdCustomerShop(), scope: nil)
        let read = try await reader.reversalState(orderId: "o1")
        let s = try XCTUnwrap(read)
        XCTAssertEqual(s.places, 3, "the customer's KWD, not the shop's SAR")
        XCTAssertEqual(s.room, 1.234, accuracy: 1e-9, "never 1.23")
        XCTAssertTrue(s.mayCredit)
        XCTAssertEqual(Money.text(s.room, "KWD", places: s.places).hasPrefix("1.234"), true)
    }

    /// Screen level: what the sheet shows ("up to", Credit in full's box) and
    /// sends (the typed amount, seenRoom, seenPlaces) reaches the rule, which
    /// issues 1.234 and closes the job, as the desktop's sheet does.
    func testTheSheetsValuesReachTheRule() async throws {
        try book.replace(with: kwdCustomerShop(), scope: nil)
        let read = try await reader.reversalState(orderId: "o1")
        let s = try XCTUnwrap(read)
        let box = CreditNoteSheet.boxText(s.room, places: s.places)
        XCTAssertEqual(box, "1.234", "Credit in full fills the fils")
        let typed = try XCTUnwrap(SpoolDraft.price(box))
        XCTAssertTrue(CreditNoteSheet.mayIssue(typed: typed, room: s.room, full: false, places: s.places))
        let out = try await writer.issueCreditNote(orderId: "o1", amount: typed, reason: "", engine: engine,
                                                   nothingLeft: "nothing", seenRoom: s.room, seenPlaces: s.places)
        guard case .object(let note)? = out.note else { return XCTFail("no note") }
        XCTAssertEqual(number(note["amount"]) ?? 0, 1.234, accuracy: 1e-9)
        XCTAssertNotNil(try job()["creditedAt"], "closed")
        let readAfter = try await reader.reversalState(orderId: "o1")
        let after = try XCTUnwrap(readAfter)
        XCTAssertFalse(after.mayCredit, "nothing left")
    }

    /// The sheet saw 1.234; a phone since credited one fils. Seen at the job's
    /// places, any move refuses: never a different note than the one typed.
    func testASheetAtTheJobsPlacesIsJudgedExactly() async throws {
        try book.replace(with: kwdCustomerShop(), scope: nil)
        _ = try await writer.issueCreditNote(orderId: "o1", amount: 0.001, reason: "", engine: engine, nothingLeft: "nothing")
        do {
            _ = try await writer.issueCreditNote(orderId: "o1", amount: 1.234, reason: "", engine: engine,
                                                 nothingLeft: "nothing", seenRoom: 1.234, seenPlaces: 3)
            XCTFail("issued against a room that moved")
        } catch BookWriter.CreditChanged.room(let room) {
            XCTAssertEqual(room, 1.233, accuracy: 1e-9)
        }
    }

    func testTheSheetTypesAtTheJobsPlaces() {
        let may = CreditNoteSheet.mayIssue
        XCTAssertTrue(may(0.001, 1.234, false, 3), "one fils is an amount")
        XCTAssertFalse(may(0.0004, 1.234, false, 3), "under half a fils is not")
        XCTAssertTrue(may(1.234, 1.234, false, 3))
        XCTAssertFalse(may(1.235, 1.234, false, 3), "above what is left")
        XCTAssertTrue(may(nil, 0.001, true, 3), "one fils left can be credited in full")
        XCTAssertFalse(may(nil, 0.0004, true, 3))
        XCTAssertTrue(CreditNoteSheet.overRoom(typed: 1.235, room: 1.234, places: 3))
        XCTAssertFalse(CreditNoteSheet.overRoom(typed: 1.2344, room: 1.234, places: 3))
        XCTAssertTrue(may(1, 1500, false, 0), "a whole yen")
        XCTAssertFalse(may(0.4, 1500, false, 0))
        XCTAssertEqual(CreditNoteSheet.boxText(1500, places: 0), "1500")
        XCTAssertEqual(CreditNoteSheet.boxText(140, places: 2), "140.00")
    }
}
