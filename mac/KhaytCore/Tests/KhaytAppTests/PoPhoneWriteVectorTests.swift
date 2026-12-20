import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A phone's purchase orders (Dec 2026) through this Mac's real route: each
/// case of `test/fixtures/po-phone-write-vectors.json` posted to
/// `/api/store/deltas` as the iPhone sends it, then the book compared with the
/// case's `after`. Raising an order, a top-up, a new lot that becomes a new
/// spool, that lot's second part and a consumable order: every record lands,
/// nothing is dropped. Before `purchaseOrders` was in `phoneWritable`, the
/// order was dropped with a 200 while the spool and the expense landed, so the
/// phone counted a Receive delivered that the Mac's order never showed.
/// The desktop is held to the same file by `test/po-phone-write.test.js`.
@MainActor
struct PoPhoneWriteVectorTests {

    static func cases() throws -> [[String: JSONValue]] {
        let f = try StoreDeltasVectorTests.fixture("po-phone-write-vectors.json")
        guard case .array(let rows)? = f["cases"] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    static func refusals() throws -> [[String: JSONValue]] {
        let f = try StoreDeltasVectorTests.fixture("po-phone-write-vectors.json")
        guard case .array(let rows)? = f["refusals"] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    @Test("the vectors hold the agreed cases and refusals, and the order is the phone's to write")
    func theFileIsTheOneBothHostsAreHeldTo() throws {
        let names = try Self.cases().compactMap { c -> String? in if case .string(let s)? = c["name"] { return s }; return nil }
        #expect(names == ["raise", "top-up", "new-lot", "new-lot-second-part", "consumable", "delete"])
        let refused = try Self.refusals().compactMap { c -> String? in if case .string(let s)? = c["name"] { return s }; return nil }
        #expect(refused == ["no-handles", "no-base-rev", "stale-spool", "order-deleted", "order-deleted-no-base",
                            "filed-expense", "delete-no-base", "unsafe-id"])
        #expect(LanServer.phoneWritable.contains("purchaseOrders"))
        #expect(ImportOnce.phoneWritable.contains("purchaseOrders"))
        #expect(BookScope.workingSet.contains { $0.collection == "purchaseOrders" },
                "the phone lists orders it was never sent")
    }

    @Test("every case lands whole through POST /api/store/deltas, and the book is the case's `after`")
    func everyCaseLandsWhole() async throws {
        for c in try Self.cases() {
            guard case .string(let name)? = c["name"], case .object(let before)? = c["book"],
                  case .object(let after)? = c["after"], let batch = c["batch"],
                  case .number(let applied)? = c["applied"] else {
                Issue.record("a case is malformed"); continue
            }
            let bench = try await LanServerTests.Bench(foldsDeltas: true)
            defer { bench.stop() }
            for (collection, rows) in before { bench.book.value[collection] = rows }
            let body = try #require(String(data: try JSONEncoder().encode(batch), encoding: .utf8))
            let r = try await bench.post("/api/store/deltas", json: body, headers: ["x-khayt-pin": "24682468"])
            #expect(r.status == 200, Comment(rawValue: name + ": " + r.text))
            let reply = try #require(try JSONSerialization.jsonObject(with: Data(r.text.utf8)) as? [String: Any])
            #expect(reply["dropped"] as? Int == 0, Comment(rawValue: name + ": " + r.text))
            #expect(reply["applied"] as? Int == Int(applied), Comment(rawValue: name + ": " + r.text))
            if case .number(let removed)? = c["removed"] {
                #expect(reply["removed"] as? Int == Int(removed), Comment(rawValue: name + ": " + r.text))
            }
            for (collection, rows) in after {
                #expect(bench.book.value[collection] == rows, Comment(rawValue: name + " · " + collection))
            }
        }
    }

    /// Each refusal: the lib's own 409 body, and the book exactly as it was.
    @Test("every refusal is 409 with the lib's body, and nothing is applied")
    func everyRefusalAppliesNothing() async throws {
        for c in try Self.refusals() {
            guard case .string(let name)? = c["name"], case .object(let before)? = c["book"],
                  let batch = c["batch"], let body = c["body"], case .number(let status)? = c["status"] else {
                Issue.record("a refusal is malformed"); continue
            }
            let bench = try await LanServerTests.Bench(foldsDeltas: true)
            defer { bench.stop() }
            for (collection, rows) in before { bench.book.value[collection] = rows }
            let held = bench.book.value
            let text = try #require(String(data: try JSONEncoder().encode(batch), encoding: .utf8))
            let r = try await bench.post("/api/store/deltas", json: text, headers: ["x-khayt-pin": "24682468"])
            #expect(r.status == Int(status), Comment(rawValue: name + ": " + r.text))
            let said = try JSONDecoder().decode(JSONValue.self, from: Data(r.text.utf8))
            #expect(said == body, Comment(rawValue: name + ": " + r.text))
            #expect(bench.book.value == held, Comment(rawValue: name + ": the book changed on a refusal"))
        }
    }

    /// The rule alone, as the phone may ask it before sending.
    @Test("PurchaseOrderBatch gives the lib's answer for every gate case, and nothing for a batch without an order")
    func theRuleAlone() throws {
        for c in try Self.refusals() {
            guard case .object(let batch)? = c["batch"], case .object(let book)? = c["book"],
                  case .object(let body)? = c["body"], case .string(let error)? = body["error"] else { continue }
            #expect(PurchaseOrderBatch.touches(batch))
            if error == "po_unchecked" {
                #expect(PurchaseOrderBatch.refusal(batch, root: book) == .object(body), Comment(rawValue: error))
            }
        }
        for c in try Self.cases() {
            guard case .object(let batch)? = c["batch"], case .object(let book)? = c["book"] else { continue }
            #expect(PurchaseOrderBatch.refusal(batch, root: book) == nil)
        }
        let plain: [String: JSONValue] = ["deltas": .array([.object(["collection": .string("inventory"),
                                                                     "record": .object(["id": .string("INV-1")])])]),
                                          "tombstones": .array([])]
        #expect(!PurchaseOrderBatch.touches(plain))
        #expect(PurchaseOrderBatch.refusal(plain, root: ["inventory": .array([.object(["id": .string("INV-1")])])]) == nil)
    }
}
