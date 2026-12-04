import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A phone's whole-job write made from an older copy is refused, so a payment
/// the Mac recorded in between is never replaced (#2854 money review).
///
/// The phone pulls job J-1 at rev 7. The Mac records a payment (rev 8). The
/// phone — its clock running ahead — voids the job and sends it at rev 8 with
/// a later updatedAt. "The later one wins" took the phone's copy whole: the
/// payment was gone, `applied: 1`, and the void's paidAtVoid was worked out
/// without it. The phone says which rev it edited (`baseRev`, BookReader
/// .annotated); the Mac now refuses when that is not the job's rev here.
@MainActor
@Suite(.serialized)
struct StalePhoneWriteTests {

    static let payment: JSONValue = .object(["id": .string("PAY-1"), "amount": .number(40),
                                             "date": .string("2026-12-04"), "method": .string("cash")])

    static func job(rev: Double, payments: [JSONValue] = [], status: String = "completed",
                    updatedAt: String = "2026-12-04T09:00:00.000Z") -> JSONValue {
        .object(["id": .string("J-1"), "project": .string("Bracket"), "price": .number(100),
                 "status": .string(status), "payments": .array(payments),
                 "rev": .number(rev), "updatedAt": .string(updatedAt)])
    }

    /// The phone's void, made from the copy it pulled (`baseRev`), sent with
    /// its clock ahead of the Mac's.
    static func phoneVoid(baseRev: Double?, rev: Double) -> [String: JSONValue] {
        var delta: [String: JSONValue] = [
            "collection": .string("printLog"),
            "record": job(rev: rev, status: "voided", updatedAt: "2027-01-01T00:00:00.000Z"),
        ]
        if let baseRev { delta["baseRev"] = .number(baseRev) }
        return ["deltas": .array([.object(delta)]), "tombstones": .array([]), "cursor": .null]
    }

    static func jobInBook(_ url: URL) throws -> [String: JSONValue] {
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        guard case .array(let rows)? = root["printLog"],
              case .object(let o)? = rows.first(where: { if case .object(let r) = $0 { return r["id"] == .string("J-1") }; return false })
        else { return [:] }
        return o
    }

    @Test("the rule: a delta whose baseRev is not its record's rev here is stale; no baseRev never is")
    func rule() {
        let root: [String: JSONValue] = ["printLog": .array([Self.job(rev: 8, payments: [Self.payment])])]
        #expect(Shop.staleJobWrites(Self.phoneVoid(baseRev: 7, rev: 8), root: root)
                == [.init(collection: "printLog", id: "J-1", baseRev: .number(7), rev: 8)])
        #expect(Shop.staleJobWrites(Self.phoneVoid(baseRev: 8, rev: 9), root: root).isEmpty, "made from the Mac's copy")
        #expect(Shop.staleJobWrites(Self.phoneVoid(baseRev: nil, rev: 9), root: root).isEmpty, "an older phone: folds as before")
        // A record the phone CREATED carries no baseRev: it lands (Dev Hub).
        #expect(Shop.staleJobWrites(Self.phoneVoid(baseRev: nil, rev: 1), root: ["printLog": .array([])]).isEmpty)
        // One that carries a baseRev and is gone from the book was deleted since the pull: stale, rev null.
        #expect(Shop.staleJobWrites(Self.phoneVoid(baseRev: 3, rev: 4), root: ["printLog": .array([])])
                == [.init(collection: "printLog", id: "J-1", baseRev: .number(3), rev: nil)])
        // "7" is 7.
        var asText = Self.phoneVoid(baseRev: nil, rev: 8)
        if case .array(var ds)? = asText["deltas"], case .object(var d) = ds[0] {
            d["baseRev"] = .string("8"); ds[0] = .object(d); asText["deltas"] = .array(ds)
        }
        #expect(Shop.staleJobWrites(asText, root: root).isEmpty)
        // The book's rev is revOf: a string "7" is 0, so baseRev 7 does not match it.
        let textRev: [String: JSONValue] = ["printLog": .array([.object(["id": .string("J-1"), "rev": .string("7")])])]
        #expect(Shop.staleJobWrites(Self.phoneVoid(baseRev: 7, rev: 8), root: textRev)
                == [.init(collection: "printLog", id: "J-1", baseRev: .number(7), rev: 0)])
        // Tombstones carry baseRev too. A stale delete is refused; a delete of a
        // record already gone is not (it happened). Deltas first, then tombstones.
        let both: [String: JSONValue] = [
            "deltas": .array([.object(["collection": .string("printLog"), "baseRev": .number(7),
                                       "record": .object(["id": .string("J-1"), "rev": .number(8)])])]),
            "tombstones": .array([
                .object(["collection": .string("clients"), "id": .string("C-1"), "rev": .number(5), "baseRev": .number(3)]),
                .object(["collection": .string("clients"), "id": .string("C-gone"), "rev": .number(2), "baseRev": .number(1)]),
                .object(["collection": .string("clients"), "id": .string("C-2"), "rev": .number(5)]),
            ]),
        ]
        let withClients: [String: JSONValue] = [
            "printLog": .array([Self.job(rev: 8)]),
            "clients": .array([.object(["id": .string("C-1"), "rev": .number(4)]),
                               .object(["id": .string("C-2"), "rev": .number(9)])]),
        ]
        #expect(Shop.staleJobWrites(both, root: withClients) == [
            .init(collection: "printLog", id: "J-1", baseRev: .number(7), rev: 8),
            .init(collection: "clients", id: "C-1", baseRev: .number(3), rev: 4),
        ], "a stale delete is listed after the deltas; a delete of a gone record, or one with no baseRev, is not")
        // The reply both apps send.
        let body = Shop.StalePhoneWrite(records: [.init(collection: "printLog", id: "J-1", baseRev: .number(7), rev: 8),
                                                  .init(collection: "printLog", id: "J-2", baseRev: .number(3), rev: nil)]).body
        #expect(body.contains(#""error":"stale""#) && body.contains(#""id":"J-1""#)
                && body.contains(#""baseRev":7"#) && body.contains(#""rev":8"#) && body.contains(#""rev":null"#),
                Comment(rawValue: body))
    }

    @Test("the Mac records a payment after the phone's pull; the phone's void at the old baseRev is refused; the payment stays")
    func paymentKept() async throws {
        var root = PerfBook.synthesize(models: 0)
        root["printLog"] = .array([Self.job(rev: 7)])
        try await withPerfBook(root) { shop, url in
            // 1. The phone pulls (rev 7). 2. The Mac records a payment: rev 8.
            try await StoreWriter.update(storeURL: url, owns: { true }, whoHasIt: { nil }) { r in
                r["printLog"] = .array([Self.job(rev: 8, payments: [Self.payment])])
            }
            // 3. The phone's void, made from rev 7.
            do {
                _ = try await shop.foldFromPhone(Self.phoneVoid(baseRev: 7, rev: 8))
                Issue.record("a void made from rev 7 was applied over rev 8")
            } catch let stale as Shop.StalePhoneWrite {
                #expect(stale.records == [.init(collection: "printLog", id: "J-1", baseRev: .number(7), rev: 8)])
            }
            var job = try Self.jobInBook(url)
            #expect(job["payments"] == .array([Self.payment]), "the Mac's payment was replaced")
            #expect(job["status"] == .string("completed") && job["rev"] == .number(8), "nothing was applied")

            // 4. The phone pulls again (rev 8) and voids that copy: it lands.
            let folded = try await shop.foldFromPhone(Self.phoneVoid(baseRev: 8, rev: 9))
            #expect(folded.applied == 1)
            job = try Self.jobInBook(url)
            #expect(job["status"] == .string("voided") && job["rev"] == .number(9))
        }
    }

    @Test("over the route: 409 {error:'stale'} and nothing written; at the current rev, 200 applied")
    func route() async throws {
        let bench = try await LanServerTests.Bench(foldsDeltas: true)
        defer { bench.stop() }
        bench.book.value["printLog"] = .array([Self.job(rev: 8, payments: [Self.payment])])
        func send(_ payload: [String: JSONValue]) async throws -> (status: Int, text: String) {
            let json = String(decoding: try JSONEncoder().encode(JSONValue.object(payload)), as: UTF8.self)
            let r = try await bench.post("/api/store/deltas", json: json, headers: ["x-khayt-pin": "24682468"])
            return (r.status, r.text)
        }
        let refused = try await send(Self.phoneVoid(baseRev: 7, rev: 8))
        #expect(refused.status == 409 && refused.text.contains(#""error":"stale""#), Comment(rawValue: refused.text))
        guard case .array(let rows)? = bench.book.value["printLog"], case .object(let j)? = rows.first else {
            Issue.record("no job"); return
        }
        #expect(j["payments"] == .array([Self.payment]) && j["status"] == .string("completed"))

        let landed = try await send(Self.phoneVoid(baseRev: 8, rev: 9))
        #expect(landed.status == 200 && landed.text.contains(#""applied":1"#), Comment(rawValue: landed.text))
    }
}
