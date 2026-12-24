import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The Mac's side of store orders as jobs and the QC reprint: what the job
/// inspector reads off a record, and the write the QC-failed sheet makes with
/// QC switched on.
@MainActor
struct StoreOrdersAndReprintsAppTests {

    @Test func aJobReadsItsStoreLinesAndItsReprintLinks() throws {
        let json = """
        {"id":"salla-1","status":"pending","reprintOf":"INV-1","reprintedInto":["INV-9"],
         "storeLines":[{"name":"Hood","qty":2,"productId":"PRD-1","matchedBy":"sku","sku":"FH"},
                       {"name":"Gift wrap","qty":1e30,"productId":null,"matchedBy":null}]}
        """
        let job = try JSONDecoder().decode(Order.self, from: Data(json.utf8))
        #expect(job.reprintOf == "INV-1")
        #expect(job.reprintedInto == ["INV-9"])
        #expect(job.storeLines.map(\.productId) == ["PRD-1", nil])
        #expect(job.storeLines[1].qty == 100_000, "a count off the wire is clamped, never a trap")
        #expect(StoreLinesSection.shows(job))
        #expect(ReprintLinks.shows(job))

        let plain = try JSONDecoder().decode(Order.self, from: Data(#"{"id":"x","storeLines":"junk"}"#.utf8))
        #expect(plain.storeLines.isEmpty, "a stray value does not take the job off the board")
        #expect(!StoreLinesSection.shows(plain))
        #expect(!ReprintLinks.shows(plain))
    }

    @Test("a reprint the shop pays for names the part with no known cost; a billable one was refused instead")
    func shopPaidReprintSaysIt() throws {
        let shop = Shop(source: .sample)
        func ask(_ cost: String, _ part: String) throws -> [String] {
            let json = #"{"id":"INV-9","reprintOf":"INV-1","reprintCost":"\#(cost)","parts":[\#(part)]}"#
            let row = try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))
            shop.orderRows = [row]
            return shop.shopReprintUncosted(try JSONDecoder().decode(Order.self, from: Data(json.utf8)))
        }
        let bare = #"{"name":"Lid","printFileId":"PF1"}"#
        #expect(try ask("shop", bare) == ["Lid"])
        #expect(try ask("billable", bare).isEmpty)
        #expect(try ask("shop", #"{"name":"Lid","printWeight":50,"printTime":3,"baseCost":7}"#).isEmpty)
    }

    @Test func withQcOnAReprintIsMadeInTheSameWriteAndScrapMakesNothing() async throws {
        let engine = try KhaytEngine()
        let failed: JSONValue = .object([
            "id": .string("INV-2026-0003"), "project": .string("Hood"), "status": .string("qc"),
            "price": .number(50), "qcStatus": .string("fail"), "parts": .array([]),
            "internalNotes": .string((Words.mine("mac.online_paid_unknown", "ar") ?? "") + "\n0.6 nozzle"),
        ])
        var root: [String: JSONValue] = [
            "printLog": .array([failed]),
            "settings": .object(["invNumNext": .number(4), "invNumYear": .number(2026)]),
        ]
        let (made, uncosted, noRate) = try await Shop.applyQcNext(.reprint(cost: "billable"), failedId: "INV-2026-0003",
                                              root: &root, engine: engine, now: Date())
        #expect(uncosted.isEmpty && noRate == nil)
        #expect(made?.hasPrefix("INV-2026-0004-") == true, "the new job's id carries #2210's tag")
        let log = Shop.rows(root, "printLog")
        #expect(log.count == 2)
        let original = Shop.asObject(log[1]) ?? [:]
        #expect(original["scrapped"] == .bool(true))
        #expect(original["status"] == .string("qc"), "not sent back to Pending")
        #expect(original["reprintedInto"] == .array([.string(made ?? "")]))
        #expect(Shop.asObject(log[0])?["reprintCost"] == .string("billable"))
        #expect(Shop.asObject(log[0])?["internalNotes"] == .string(""), "a reprint starts without the job's notes")

        var other: [String: JSONValue] = ["printLog": .array([failed]), "settings": .object([:])]
        let none = try await Shop.applyQcNext(.scrap, failedId: "INV-2026-0003", root: &other,
                                              engine: engine, now: Date())
        #expect(none.reprintId == nil)
        #expect(Shop.rows(other, "printLog").count == 1)
        #expect(Shop.asObject(Shop.rows(other, "printLog")[0])?["scrapped"] == .bool(true))
    }
}
