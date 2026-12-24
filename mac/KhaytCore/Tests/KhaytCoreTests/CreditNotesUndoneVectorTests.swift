import Foundation
import Testing
@testable import KhaytCore

/// A credit note taken back stays taken back: `CreditNotesUndone` and `InvoiceNumberOwed.keepNumbers` against
/// test/fixtures/credit-note-undone-vectors.json, run as test/credit-note-undone.test.js runs it.
@Suite struct CreditNotesUndoneVectorTests {
    typealias V = DuplicateJobVectorTests

    static func cases(_ block: String, _ count: Int) throws -> [[String: JSONValue]] {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("credit-note-undone-vectors.json"))
        let file = V.obj(try JSONDecoder().decode(JSONValue.self, from: data))
        let rows = V.rows(file[block]).map { V.obj($0) }
        #expect(rows.count == count, "\(block)")
        return rows
    }

    @Test("the undone list an undo writes")
    func undo() throws {
        for c in try Self.cases("undo", 6) {
            var order = V.obj(c["after"])
            CreditNotesUndone.keep(&order, was: V.obj(c["before"]), now: V.str(c["now"]), currency: V.str(c["currency"]))
            #expect((order[CreditNotesUndone.key] ?? .null) == c["want"], "\(V.str(c["name"]))")
        }
    }

    @Test("two copies met, one with the note and one without")
    func merges() throws {
        let fields = ["creditNotes", "creditNotesUndone", "creditedAt", "paidAtVoid", "paidAtVoidAt", "paidAfterVoid", "paidAmount",
                      "paidAt", "paymentStatus", "paymentLog", "overpaid", "giftCardDiscount", "giftCardRestored",
                      "giftCardRestoredAt", "giftCardRestores"]
        for c in try Self.cases("merges", 33) {
            let held = c["held"] ?? .null, incoming = c["incoming"] ?? .null
            var log = [V.str(c["stands"]) == "held" ? held : incoming]
            InvoiceNumberOwed.keepNumbers(&log, held: [held], incoming: [incoming])
            let got = V.obj(log.first), want = V.obj(c["want"])
            for f in fields { #expect(got[f] == want[f], "\(V.str(c["name"])): \(f)") }
        }
    }

    @Test("its number is never given again")
    func numbers() throws {
        for c in try Self.cases("numbers", 2) {
            var counter: [String: JSONValue] = [:]
            #expect(CreditNotes.allocate(&counter, year: 2026, book: V.rows(c["book"])) == V.str(c["want"]), "\(V.str(c["name"]))")
        }
    }
}

/// A list this version doesn't know: test/fixtures/unknown-lists-vectors.json.
@Suite struct UnknownListVectorTests {
    typealias V = DuplicateJobVectorTests

    @Test("carried along, never deleted by this version")
    func unknownLists() throws {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("unknown-lists-vectors.json"))
        let file = V.obj(try JSONDecoder().decode(JSONValue.self, from: data))
        let names = V.rows(file["names"]).map { V.obj($0) }, saves = V.rows(file["saves"]).map { V.obj($0) }
        #expect(names.count >= 15 && saves.count >= 3)
        for c in names { #expect(JSONValue.bool(StoreWriter.isUnknownList(V.str(c["name"]))) == c["unknown"], "\(V.str(c["name"]))") }
        for c in saves {
            var saved = V.obj(c["saved"])
            StoreWriter.recordDeletions(before: V.obj(c["was"]), after: &saved)
            let gone = V.rows(saved["tombstones"]).map { V.obj($0) }.map { V.str($0["collection"]) + ":" + V.str($0["id"]) }
            #expect(gone == V.rows(c["want"]).map { V.str($0) }, "\(V.str(c["name"]))")
        }
        // The lists it knows are the shared rule's own.
        let js = try String(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "lib/store-validate.js"), encoding: .utf8)
        let block = try #require(js.components(separatedBy: "const ARRAY_COLLECTIONS = [").dropFirst().first?
            .components(separatedBy: "];").first)
        let code = block.components(separatedBy: "\n").filter { !$0.contains("//") }.joined()
        #expect(Set(code.matches(of: /'(\w+)'/).map { String($0.1) }) == StoreWriter.knownLists)
    }
}
