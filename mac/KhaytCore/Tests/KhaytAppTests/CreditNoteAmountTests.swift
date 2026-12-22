import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// An amount is required on a credit note (UI review Dec 13, the desktop's #3292): the Mac's sheet opened at
/// the whole room, so Generate credited the whole invoice by default. The box opens empty with "Up to X",
/// Generate is off until the amount is valid, and Credit in full is asked for by name (`full: true`).
@MainActor
struct CreditNoteAmountTests {

    static func file() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/credit-note-amount-vectors.json")
        guard case .object(let o) = try JSONValue.decode(JSONValue.self, from: Data(contentsOf: url)) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return o
    }

    static func number(_ v: JSONValue?) -> Double? {
        switch v {
        case .number(let n)?: return n
        case .string(let s)?: return Double(s.trimmingCharacters(in: .whitespaces))
        default: return nil
        }
    }

    /// `test/fixtures/credit-note-amount-vectors.json` through the engine's own crossing, the one the Mac's
    /// write uses. The crossing takes a number and a flag, so text that is no number and a missing amount
    /// both arrive as 0 (lib's `num` reads them as 0 too), and `full` is true only when the vector says true.
    @Test("every amount vector, through the engine the Mac issues with")
    func vectors() async throws {
        let engine = try KhaytEngine()
        guard case .array(let vectors)? = try Self.file()["vectors"] else { Issue.record("no vectors"); return }
        #expect(vectors.count >= 16)
        for case .object(let v) in vectors {
            let name: String = { if case .string(let s)? = v["name"] { return s }; return "?" }()
            guard case .object(let want)? = v["expect"], let price = Self.number(v["price"]) else { continue }
            var earlier: [JSONValue] = []
            if case .array(let a)? = v["earlier"] {
                earlier = a.enumerated().map { i, n in
                    .object(["id": .string("e\(i)"), "amount": n, "reason": .string(""), "issuedAt": .string("2026-06-01T00:00:00.000Z")])
                }
            }
            let order: JSONValue = .object(["id": .string("J1"), "price": .number(price), "status": .string("delivered"),
                                            "creditNotes": .array(earlier)])
            let amount = Self.number(v["amount"]) ?? 0
            let full = v["full"] == .bool(true)
            let out = try await engine.creditNote(order, amount: amount, reason: "x", now: Date(), id: "cn", full: full)
            #expect(.bool(out.ok) == want["ok"], "\(name): ok")
            if out.ok {
                if case .object(let note)? = out.note { #expect(note["amount"] == want["amount"], "\(name): amount") }
                else { Issue.record("\(name): no note") }
            } else {
                #expect(out.error.map(JSONValue.string) == want["error"], "\(name): error")
            }
        }
    }

    static func order(price: Double, earlier: JSONValue?) -> JSONValue {
        var notes: [JSONValue] = []
        if case .array(let a)? = earlier {
            notes = a.enumerated().map { i, n in
                .object(["id": .string("e\(i)"), "amount": n, "reason": .string(""), "issuedAt": .string("2026-06-01T00:00:00.000Z")])
            }
        }
        return .object(["id": .string("J1"), "price": .number(price), "status": .string("delivered"),
                        "creditNotes": .array(notes)])
    }

    /// The vectors' `seenRoom` section (#3317): what the sheet showed as "up to" goes with the write, and a
    /// job credited or repriced since is refused `changed`, with the room now, as the desktop and the phone.
    @Test("every seenRoom vector, through the engine the Mac issues with")
    func seenRoomVectors() async throws {
        let engine = try KhaytEngine()
        guard case .array(let vectors)? = try Self.file()["seenRoom"] else { Issue.record("no seenRoom section"); return }
        #expect(vectors.count >= 10)
        for case .object(let v) in vectors {
            let name: String = { if case .string(let s)? = v["name"] { return s }; return "?" }()
            guard case .object(let want)? = v["expect"], let price = Self.number(v["price"]) else {
                Issue.record("\(name): unreadable"); continue
            }
            let out = try await engine.creditNote(Self.order(price: price, earlier: v["earlier"]),
                                                  amount: Self.number(v["amount"]) ?? 0, reason: "x", now: Date(),
                                                  id: "cn", full: v["full"] == .bool(true),
                                                  seenRoom: Self.number(v["seenRoom"]))
            #expect(.bool(out.ok) == want["ok"], "\(name): ok")
            if out.ok {
                if case .object(let note)? = out.note { #expect(note["amount"] == want["amount"], "\(name): amount") }
                else { Issue.record("\(name): no note") }
            } else {
                #expect(out.error.map(JSONValue.string) == want["error"], "\(name): error")
                if let room = Self.number(want["room"]) { #expect(out.room == room, "\(name): room now") }
            }
        }
    }

    @Test("the write: a moved room is refused with the room now, and nothing is issued or numbered")
    func changedRefusal() async throws {
        let engine = try KhaytEngine()
        var root: [String: JSONValue] = ["printLog": .array([Self.order(price: 200, earlier: .array([.number(50)]))]),
                                         "settings": .object([:])]
        var c = DateComponents(); c.year = 2026; c.month = 6; c.day = 15
        let now = Calendar.book.date(from: c) ?? Date()
        do {
            _ = try await Shop.applyCredit(&root, id: "J1", amount: 100, reason: "x", engine: engine, now: now,
                                           noteId: "a", nothing: "none", gone: "gone", seenRoom: 200,
                                           changed: { "now \($0)" }, year: 2026)
            Issue.record("a moved room credited something")
        } catch let refused as Shop.MoveRefused {
            #expect(refused.sentence == "now 150.0")
        }
        #expect(Shop.settings(root)["cnNumNext"] == nil, "no number spent on a note never issued")
        // What it shows now goes through.
        let out = try await Shop.applyCredit(&root, id: "J1", amount: 100, reason: "x", engine: engine, now: now,
                                             noteId: "b", nothing: "none", gone: "gone", seenRoom: 150,
                                             changed: { "now \($0)" }, year: 2026)
        if case .object(let note)? = out.note { #expect(note["amount"] == .number(100)) } else { Issue.record("no note") }
        let tools = MenuCoverageTests.source("Shop+OrderTools.swift")
        #expect(tools.contains("words.callIt(\"cn.room_changed\""), "the sentence names the room now")
    }

    @Test("the sheet: Generate only for an amount of at least a cent within the room, or in full")
    func sheetRules() {
        #expect(!CreditNoteSheet.canIssue(nil, room: 200, places: 2, full: false), "empty")
        #expect(!CreditNoteSheet.canIssue(0, room: 200, places: 2, full: false))
        #expect(!CreditNoteSheet.canIssue(-5, room: 200, places: 2, full: false))
        #expect(!CreditNoteSheet.canIssue(0.004, room: 200, places: 2, full: false), "under half a cent")
        #expect(CreditNoteSheet.canIssue(0.005, room: 200, places: 2, full: false), "half a cent is a cent, as lib reads it")
        #expect(CreditNoteSheet.canIssue(60, room: 200, places: 2, full: false))
        #expect(CreditNoteSheet.canIssue(200, room: 200, places: 2, full: false))
        #expect(!CreditNoteSheet.canIssue(200.01, room: 200, places: 2, full: false), "above the room")
        #expect(CreditNoteSheet.over(200.01, room: 200, places: 2, full: false))
        #expect(!CreditNoteSheet.over(nil, room: 200, places: 2, full: false))
        #expect(CreditNoteSheet.canIssue(nil, room: 200, places: 2, full: true), "in full")
        #expect(!CreditNoteSheet.canIssue(nil, room: 0, places: 2, full: true), "nothing left")
    }

    @Test("the write: no amount is refused as no amount, never 'nothing left', and takes no number")
    func noAmountRefusal() async throws {
        let engine = try KhaytEngine()
        var root: [String: JSONValue] = ["printLog": .array([.object(["id": .string("J1"), "price": .number(200),
                                                                      "status": .string("delivered")])]),
                                         "settings": .object([:])]
        var c = DateComponents(); c.year = 2026; c.month = 6; c.day = 15
        let now = Calendar.book.date(from: c) ?? Date()
        do {
            _ = try await Shop.applyCredit(&root, id: "J1", amount: 0, reason: "x", engine: engine, now: now,
                                           noteId: "a", nothing: "none", gone: "gone", noAmount: "enter an amount",
                                           year: 2026)
            Issue.record("0 credited something")
        } catch let refused as Shop.MoveRefused {
            #expect(refused.sentence == "enter an amount")
        }
        #expect(CreditNoteNumberVectorTests.printedAll(root).isEmpty)
        #expect(Shop.settings(root)["cnNumNext"] == nil, "no number spent on a note never issued")
        // In full by name: the whole room.
        let out = try await Shop.applyCredit(&root, id: "J1", amount: 0, reason: "x", engine: engine, now: now,
                                             noteId: "b", nothing: "none", gone: "gone", full: true, year: 2026)
        if case .object(let note)? = out.note { #expect(note["amount"] == .number(200)) } else { Issue.record("no note") }
    }

    @Test("the sheet opens empty, says up to, and passes full to the write")
    func sheetWiring() {
        let sheet = MenuCoverageTests.source("ReversalSheets.swift")
        #expect(sheet.contains("@State private var amount: Double?"), "opens EMPTY")
        #expect(!sheet.contains("amount = left?.room\n            loaded = true"), "never prefilled with the room")
        #expect(sheet.contains("\"cn.up_to\"") && sheet.contains("\"cn.over_room\"") && sheet.contains("\"cn.credit_full\""))
        #expect(sheet.contains("shop.issueCreditNote(id, amount: inFull ? 0 : typed, reason: why, full: inFull,"))
        #expect(sheet.contains("seenRoom: left.room, seenPlaces: left.places)"), "the room the sheet SHOWED, not one read again at Generate")
        #expect(!sheet.contains("mac.credit_room"))
        let tools = MenuCoverageTests.source("Shop+OrderTools.swift")
        #expect(tools.contains("out.error == \"no_amount\" ? (noAmount ?? nothing) : nothing"))
        #expect(tools.contains("words.callIt(\"cn.no_amount\")"))
    }
}
