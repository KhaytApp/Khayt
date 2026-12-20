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

    @Test("the vectors hold the five agreed cases, and the order is the phone's to write")
    func theFileIsTheOneBothHostsAreHeldTo() throws {
        let names = try Self.cases().compactMap { c -> String? in if case .string(let s)? = c["name"] { return s }; return nil }
        #expect(names == ["raise", "top-up", "new-lot", "new-lot-second-part", "consumable"])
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
            for (collection, rows) in after {
                #expect(bench.book.value[collection] == rows, Comment(rawValue: name + " · " + collection))
            }
        }
    }
}
