import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// PHONE JOBS NUMBERED ON ARRIVAL, on this Mac (PR B): the app's own fold
/// (`Shop.foldFromPhone`) on a real book, and the route that tells a phone which
/// computer it is paired with. Windowless.
extension LibraryEditPerfTests {

    static func year() -> Int { Calendar.book.component(.year, from: Date()) }

    static func numberingBook(held: [JSONValue]) -> [String: JSONValue] {
        var root = PerfBook.synthesize(models: 0)
        var settings: [String: JSONValue] = { if case .object(let s)? = root["settings"] { return s }; return [:] }()
        settings["invNumNext"] = .number(7)
        settings["invNumYear"] = .number(Double(year()))
        root["settings"] = .object(settings)
        root["printLog"] = .array(held)
        return root
    }

    static func numberedJob(_ root: [String: JSONValue], _ id: String) -> [String: JSONValue]? {
        for case .object(let o) in Shop.rows(root, "printLog") where o["id"] == .string(id) { return o }
        return nil
    }

    @Test("a phone's job naming this Mac is numbered as it arrives; another computer's is left; a stale copy keeps its number")
    @MainActor func foldNumbersOnArrival() async throws {
        let y = Self.year()
        let held: JSONValue = .object(["id": .string("J1"), "status": .string("pending"), "rev": .number(2),
                                       "invoiceNumber": .string("INV-\(y)-0005"), "invoiceNum": .string("INV-\(y)-0005")])
        try await withPerfBook(Self.numberingBook(held: [held])) { shop, url in
            let me = Shop.linkedComputerId()
            func delta(_ record: [String: JSONValue]) -> JSONValue {
                .object(["collection": .string("printLog"), "record": .object(record)])
            }
            let payload: [String: JSONValue] = ["deltas": .array([
                delta(["id": .string("P1"), "status": .string("pending"), "rev": .number(1), "numberOwed": .string(me)]),
                delta(["id": .string("P2"), "status": .string("pending"), "rev": .number(1), "numberOwed": .string("pc-0a1b2c3d4e5f6a7b")]),
                // The phone edited J1 before the number reached it: its copy has none.
                delta(["id": .string("J1"), "status": .string("printing"), "rev": .number(3)]),
            ]), "tombstones": .array([])]
            _ = try await shop.foldFromPhone(payload)
            let (_, root) = try StoreWriter.readBook(url)

            let p1 = try #require(Self.numberedJob(root, "P1"))
            #expect(p1["invoiceNumber"] == .string("INV-\(y)-0007") && p1["invoiceNum"] == .string("INV-\(y)-0007"))
            #expect(p1["numberOwed"] == nil, "the marker goes with the number")
            #expect(p1["rev"] == .number(2), "stamped, so the number travels on")

            let p2 = try #require(Self.numberedJob(root, "P2"))
            #expect(p2["invoiceNumber"] == nil && p2["numberOwed"] == .string("pc-0a1b2c3d4e5f6a7b"),
                    "another computer's to number")

            let j1 = try #require(Self.numberedJob(root, "J1"))
            #expect(j1["status"] == .string("printing"), "the phone's edit is taken")
            #expect(j1["invoiceNumber"] == .string("INV-\(y)-0005"), "write-once: the number the book held is kept")
            #expect(j1["rev"] == .number(4), "stamped above the phone's copy")

            guard case .object(let s)? = root["settings"] else { Issue.record("no settings"); return }
            #expect(s["invNumNext"] == .number(8), "one number taken from this Mac's counter")
        }
    }

    @Test("a marker a phone's edit adds to a job the book held unmarked is dropped, never numbered")
    @MainActor func addedMarkerDropped() async throws {
        let held: JSONValue = .object(["id": .string("INV-2026-1766000000001-aaaa"), "status": .string("pending"),
                                       "rev": .number(1)])
        try await withPerfBook(Self.numberingBook(held: [held])) { shop, url in
            let payload: [String: JSONValue] = ["deltas": .array([.object([
                "collection": .string("printLog"),
                "record": .object(["id": .string("INV-2026-1766000000001-aaaa"), "status": .string("pending"),
                                   "rev": .number(2), "numberOwed": .string(Shop.linkedComputerId())]),
            ])]), "tombstones": .array([])]
            _ = try await shop.foldFromPhone(payload)
            let (_, root) = try StoreWriter.readBook(url)
            let j = try #require(Self.numberedJob(root, "INV-2026-1766000000001-aaaa"))
            #expect(j["numberOwed"] == nil && j["invoiceNumber"] == nil, "its id stays its invoice number")
            #expect(j["rev"] == .number(3), "stamped above the phone's marked copy, so the phone takes the cleared one")
            guard case .object(let s)? = root["settings"] else { Issue.record("no settings"); return }
            #expect(s["invNumNext"] == .number(7))
        }
    }

    @Test("the renumber's undo puts the job's old number back and never gives the counter back")
    @MainActor func renumberUndoKeepsTheCounter() async throws {
        let y = Self.year()
        let a: JSONValue = .object(["id": .string("A"), "status": .string("pending"), "rev": .number(1),
                                    "invoiceNumber": .string("INV-\(y)-0005"), "invoiceNum": .string("INV-\(y)-0005")])
        let b: JSONValue = .object(["id": .string("B"), "status": .string("pending"), "rev": .number(1),
                                    "invoiceNumber": .string("INV-\(y)-0005"), "invoiceNum": .string("INV-\(y)-0005")])
        try await withPerfBook(Self.numberingBook(held: [a, b])) { shop, url in
            let undo = UndoManager()
            shop.undoManager = undo
            let given = await shop.renumberJob("B")
            #expect(given == "INV-\(y)-0007")
            let (_, mid) = try StoreWriter.readBook(url)
            guard case .object(let s1)? = mid["settings"] else { Issue.record("no settings"); return }
            #expect(s1["invNumNext"] == .number(8))
            undo.undo()
            // The undo runs in a task: wait for the book to show it.
            for _ in 0..<50 {
                let (_, r) = try StoreWriter.readBook(url)
                if Self.numberedJob(r, "B")?["invoiceNumber"] == .string("INV-\(y)-0005") { break }
                try await Task.sleep(for: .milliseconds(100))
            }
            let (_, root) = try StoreWriter.readBook(url)
            #expect(Self.numberedJob(root, "B")?["invoiceNumber"] == .string("INV-\(y)-0005"), "the job's previous number is back")
            guard case .object(let s)? = root["settings"] else { Issue.record("no settings"); return }
            #expect(s["invNumNext"] == .number(8), "0007 stays used: a gap, never a duplicate")
        }
    }

    // The devices/self answer's `computer` is checked on the real route, signed, in
    // PhoneRolesTests.deviceSelf.

    @Test("a marked quote approved on the Mac it names is numbered, and so is a marked job restored here")
    @MainActor func markedQuoteOnItsOwnerIsNumbered() async throws {
        let y = Self.year()
        let me = Shop.linkedComputerId()
        let quote: JSONValue = .object(["id": .string("Q1"), "status": .string("quote"), "rev": .number(1),
                                        "numberOwed": .string(me)])
        let restored: JSONValue = .object(["id": .string("R1"), "status": .string("pending"), "rev": .number(1),
                                           "numberOwed": .string(me)])
        try await withPerfBook(Self.numberingBook(held: [quote, restored])) { shop, url in
            await shop.moveJob("Q1", to: .pending)
            await shop.issueInvoiceNumberIfOwed("R1")
            let (_, root) = try StoreWriter.readBook(url)
            let q = try #require(Self.numberedJob(root, "Q1"))
            #expect(q["status"] == .string("pending"))
            #expect(q["invoiceNumber"] == .string("INV-\(y)-0007") && q["numberOwed"] == nil,
                    "the quote's owner numbers it as it is approved")
            let r = try #require(Self.numberedJob(root, "R1"))
            #expect(r["invoiceNumber"] == .string("INV-\(y)-0008") && r["numberOwed"] == nil)
            guard case .object(let s)? = root["settings"] else { Issue.record("no settings"); return }
            #expect(s["invNumNext"] == .number(9))
        }
    }

    @Test("the cloud half: the real merge keeps J1's number, P1 is numbered, both stamped, one number taken")
    func cloudMergeThenNumberArrivals() async throws {
        let y = Self.year()
        let me = Shop.linkedComputerId()
        let engine = try KhaytEngine()
        let local: [String: JSONValue] = [
            "settings": .object(["invNumNext": .number(7), "invNumYear": .number(Double(y))]),
            "printLog": .array([.object(["id": .string("J1"), "status": .string("pending"), "rev": .number(2),
                                         "invoiceNumber": .string("INV-\(y)-0005"),
                                         "invoiceNum": .string("INV-\(y)-0005")])]),
        ]
        // Another device edited J1 before the number reached it, and a phone made P1 offline naming this Mac.
        let server: [String: JSONValue] = [
            "printLog": .array([
                .object(["id": .string("J1"), "status": .string("printing"), "rev": .number(3)]),
                .object(["id": .string("P1"), "status": .string("pending"), "rev": .number(1),
                         "numberOwed": .string(me)]),
            ]),
        ]
        let merged = try await engine.mergeFromCloud(local: local, server: server)
        #expect(merged.keptNumberIds == ["J1"])
        var store = merged.store
        let out = try await Shop.numberArrivals(&store, held: [], computer: me, engine: engine, year: y,
                                                alreadyKept: merged.keptNumberIds)
        #expect(out.kept == ["J1"] && out.given == ["P1"])

        let j1 = try #require(Self.numberedJob(store, "J1"))
        #expect(j1["status"] == .string("printing") && j1["invoiceNumber"] == .string("INV-\(y)-0005"))
        #expect(j1["rev"] == .number(4), "raised above the server's copy")
        let p1 = try #require(Self.numberedJob(store, "P1"))
        #expect(p1["invoiceNumber"] == .string("INV-\(y)-0007") && p1["numberOwed"] == nil)
        #expect(p1["rev"] == .number(2), "raised above the server's copy")
        guard case .object(let s)? = store["settings"] else { Issue.record("no settings"); return }
        #expect(s["invNumNext"] == .number(8), "exactly one number taken")
    }
}
