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
/// In `LibraryEditPerfTests`, which is `@Suite(.serialized)`: a store-backed
/// shop sets the support folder, so these may not run beside another such
/// suite (as a suite of their own they did, and each wrote into the other's
/// book: "Another app took the book" and the race tests' lost edits).
extension LibraryEditPerfTests {

    static let stalePayment: JSONValue = .object(["id": .string("PAY-1"), "amount": .number(40),
                                             "date": .string("2026-12-04"), "method": .string("cash")])

    static func staleJob(rev: Double, payments: [JSONValue] = [], status: String = "completed",
                    updatedAt: String = "2026-12-04T09:00:00.000Z") -> JSONValue {
        .object(["id": .string("J-1"), "project": .string("Bracket"), "price": .number(100),
                 "status": .string(status), "payments": .array(payments),
                 "rev": .number(rev), "updatedAt": .string(updatedAt)])
    }

    /// The phone's void, made from the copy it pulled (`baseRev`), sent with
    /// its clock ahead of the Mac's.
    /// `handlesStale`: the phone says it can read a 409 (#3013 onwards).
    static func stalePhoneVoid(baseRev: Double?, rev: Double, handlesStale: Bool = true) -> [String: JSONValue] {
        var delta: [String: JSONValue] = [
            "collection": .string("printLog"),
            "record": staleJob(rev: rev, status: "voided", updatedAt: "2027-01-01T00:00:00.000Z"),
        ]
        if let baseRev { delta["baseRev"] = .number(baseRev) }
        var out: [String: JSONValue] = ["deltas": .array([.object(delta)]), "tombstones": .array([]), "cursor": .null]
        if handlesStale { out["handlesStale"] = .bool(true) }
        return out
    }

    /// A real LAN server whose fold is the app's own `Shop.foldFromPhone` on
    /// this shop's book — not a copy of its check (#3017 review).
    static func staleRealServer(_ shop: Shop) async throws -> (LanServer, UInt16) {
        let engine = try #require(shop.engine)
        var host = LanServer.Host(store: { shop.lanBook }, pin: "24682468", engine: engine,
                                  now: { Date() }, nowText: { "09:16" }, icon: { LanServer.bundledIcon($0) })
        host.fold = { [weak shop] payload in
            guard let shop else { throw CocoaError(.fileWriteUnknown) }
            return try await shop.foldFromPhone(payload)
        }
        let server = LanServer(host: host)
        let port = try await server.start(port: 0, bind: .loopback)
        return (server, port)
    }

    static func staleSend(_ payload: [String: JSONValue], port: UInt16) async throws -> (status: Int, body: Data) {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/api/store/deltas")!)
        request.httpMethod = "POST"
        request.httpBody = try JSONEncoder().encode(JSONValue.object(payload))
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("24682468", forHTTPHeaderField: "x-khayt-pin")
        let (data, response) = try await URLSession.shared.data(for: request)
        return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
    }

    static func staleRows(_ url: URL, _ collection: String) throws -> [JSONValue] {
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        if case .array(let r)? = root[collection] { return r }
        return []
    }

    static func staleJobInBook(_ url: URL) throws -> [String: JSONValue] {
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        guard case .array(let rows)? = root["printLog"],
              case .object(let o)? = rows.first(where: { if case .object(let r) = $0 { return r["id"] == .string("J-1") }; return false })
        else { return [:] }
        return o
    }

    @Test("the rule: a delta whose baseRev is not its record's rev here is stale; no baseRev never is")
    func staleRule() {
        let root: [String: JSONValue] = ["printLog": .array([Self.staleJob(rev: 8, payments: [Self.stalePayment])])]
        #expect(Shop.staleWrites(Self.stalePhoneVoid(baseRev: 7, rev: 8), root: root)
                == [.init(collection: "printLog", id: "J-1", baseRev: .number(7), rev: 8)])
        #expect(Shop.staleWrites(Self.stalePhoneVoid(baseRev: 8, rev: 9), root: root).isEmpty, "made from the Mac's copy")
        #expect(Shop.staleWrites(Self.stalePhoneVoid(baseRev: nil, rev: 9), root: root).isEmpty, "an older phone: folds as before")
        // A record the phone CREATED carries no baseRev: it lands (Dev Hub).
        #expect(Shop.staleWrites(Self.stalePhoneVoid(baseRev: nil, rev: 1), root: ["printLog": .array([])]).isEmpty)
        // One that carries a baseRev and is gone from the book was deleted since the pull: stale, rev null.
        #expect(Shop.staleWrites(Self.stalePhoneVoid(baseRev: 3, rev: 4), root: ["printLog": .array([])])
                == [.init(collection: "printLog", id: "J-1", baseRev: .number(3), rev: nil)])
        // "7" is 7.
        var asText = Self.stalePhoneVoid(baseRev: nil, rev: 8)
        if case .array(var ds)? = asText["deltas"], case .object(var d) = ds[0] {
            d["baseRev"] = .string("8"); ds[0] = .object(d); asText["deltas"] = .array(ds)
        }
        #expect(Shop.staleWrites(asText, root: root).isEmpty)
        // The book's rev is revOf: a string "7" is 0, so baseRev 7 does not match it.
        let textRev: [String: JSONValue] = ["printLog": .array([.object(["id": .string("J-1"), "rev": .string("7")])])]
        #expect(Shop.staleWrites(Self.stalePhoneVoid(baseRev: 7, rev: 8), root: textRev)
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
            "printLog": .array([Self.staleJob(rev: 8)]),
            "clients": .array([.object(["id": .string("C-1"), "rev": .number(4)]),
                               .object(["id": .string("C-2"), "rev": .number(9)])]),
        ]
        #expect(Shop.staleWrites(both, root: withClients) == [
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
    func stalePaymentKept() async throws {
        var root = PerfBook.synthesize(models: 0)
        root["printLog"] = .array([Self.staleJob(rev: 7)])
        try await withPerfBook(root) { shop, url in
            // 1. The phone pulls (rev 7). 2. The Mac records a payment: rev 8.
            try await StoreWriter.update(storeURL: url, owns: { true }, whoHasIt: { nil }) { r in
                r["printLog"] = .array([Self.staleJob(rev: 8, payments: [Self.stalePayment])])
            }
            // 3. The phone's void, made from rev 7.
            do {
                _ = try await shop.foldFromPhone(Self.stalePhoneVoid(baseRev: 7, rev: 8))
                Issue.record("a void made from rev 7 was applied over rev 8")
            } catch let stale as Shop.StalePhoneWrite {
                #expect(stale.records == [.init(collection: "printLog", id: "J-1", baseRev: .number(7), rev: 8)])
            }
            var job = try Self.staleJobInBook(url)
            #expect(job["payments"] == .array([Self.stalePayment]), "the Mac's payment was replaced")
            #expect(job["status"] == .string("completed") && job["rev"] == .number(8), "nothing was applied")

            // 4. The phone pulls again (rev 8) and voids that copy: it lands.
            let folded = try await shop.foldFromPhone(Self.stalePhoneVoid(baseRev: 8, rev: 9))
            #expect(folded.applied == 1)
            job = try Self.staleJobInBook(url)
            #expect(job["status"] == .string("voided") && job["rev"] == .number(9))
        }
    }

    @Test("over the route, through the REAL foldFromPhone: 409 with the exact body, nothing written; then 200")
    func staleRoute() async throws {
        var root = PerfBook.synthesize(models: 0)
        root["printLog"] = .array([Self.staleJob(rev: 8, payments: [Self.stalePayment])])
        try await withPerfBook(root) { shop, url in
            let (server, port) = try await Self.staleRealServer(shop)
            defer { server.stop() }
            // A stale delta, then a stale delta with a non-number baseRev, in that order.
            var batch = Self.stalePhoneVoid(baseRev: 7, rev: 8)
            if case .array(var ds)? = batch["deltas"] {
                ds.append(.object(["collection": .string("printLog"), "baseRev": .string("abc"),
                                   "record": .object(["id": .string("J-2"), "rev": .number(2)])]))
                batch["deltas"] = .array(ds)
            }
            let refused = try await Self.staleSend(batch, port: port)
            #expect(refused.status == 409)
            let body = try JSONDecoder().decode([String: JSONValue].self, from: refused.body)
            #expect(Set(body.keys) == ["error", "stale"])
            #expect(body["error"] == .string("stale"))
            #expect(body["stale"] == .array([
                .object(["collection": .string("printLog"), "id": .string("J-1"), "baseRev": .number(7), "rev": .number(8)]),
                .object(["collection": .string("printLog"), "id": .string("J-2"), "baseRev": .null, "rev": .null]),
            ]), "the list, its order or its keys changed: \(String(decoding: refused.body, as: UTF8.self))")
            var job = try Self.staleJobInBook(url)
            #expect(job["payments"] == .array([Self.stalePayment]) && job["status"] == .string("completed"))

            let landed = try await Self.staleSend(Self.stalePhoneVoid(baseRev: 8, rev: 9), port: port)
            #expect(landed.status == 200 && String(decoding: landed.body, as: UTF8.self).contains(#""applied":1"#))
            job = try Self.staleJobInBook(url)
            #expect(job["status"] == .string("voided"))
        }
    }

    /// Item 80 B on the phone: "Keep as owed back" (then "Refund now") writes
    /// the job at its bill with the difference in `order.overpaid` and a row
    /// in `paymentLog`. The owner's phone sends the whole job; nothing on the
    /// way may drop either field, or the money kept for the customer is lost.
    @Test("a phone's price-cut answer lands whole: order.overpaid (receipts and refunds) and paymentLog")
    func phoneKeepsOwedBackOverTheRoute() async throws {
        var root = PerfBook.synthesize(models: 0)
        root["printLog"] = .array([Self.staleJob(rev: 8, payments: [Self.stalePayment])])
        try await withPerfBook(root) { shop, url in
            let (server, port) = try await Self.staleRealServer(shop)
            defer { server.stop() }
            let overpaid: JSONValue = .object([
                "receipts": .array([.object(["key": .string("pricecut:manual:sheet:1150"), "amount": .number(150),
                                             "at": .string("2026-12-08"), "method": .string("cash")])]),
                "refunds": .array([.object(["amount": .number(150), "at": .string("2026-12-08"), "method": .string("cash")])]),
            ])
            let log: JSONValue = .array([.object(["at": .string("2026-12-08"), "from": .number(1150), "to": .number(1000),
                                                  "method": .string("cash")])])
            guard case .object(var job) = Self.staleJob(rev: 9, payments: [Self.stalePayment]) else { return }
            job["price"] = .number(1000); job["paidAmount"] = .number(1000)
            job["overpaid"] = overpaid; job["paymentLog"] = log
            let delta: JSONValue = .object(["collection": .string("printLog"), "baseRev": .number(8), "record": .object(job)])
            let sent = try await Self.staleSend(["deltas": .array([delta]), "tombstones": .array([]), "cursor": .null,
                                                 "handlesStale": .bool(true)], port: port)
            #expect(sent.status == 200 && String(decoding: sent.body, as: UTF8.self).contains(#""applied":1"#))
            let landed = try Self.staleJobInBook(url)
            #expect(landed["overpaid"] == overpaid, "owed-back money was dropped or changed on the way")
            #expect(landed["paymentLog"] == log, "the payment log was dropped or changed on the way")
            #expect(landed["paidAmount"] == .number(1000))
        }
    }

    @Test("only handlesStale: true refuses; absent, false or \"true\" folds as before, and the loss is still kept")
    func staleGatedOnTheCapability() async throws {
        for flag: JSONValue? in [nil, .bool(false), .string("true")] {
            var root = PerfBook.synthesize(models: 0)
            root["printLog"] = .array([Self.staleJob(rev: 8, payments: [Self.stalePayment])])
            try await withPerfBook(root) { shop, url in
                var batch = Self.stalePhoneVoid(baseRev: 7, rev: 9, handlesStale: false)
                if let flag { batch["handlesStale"] = flag }
                #expect(!Shop.handlesStale(batch))
                // A void at an older base from a phone that cannot read a 409:
                // today's behaviour — folded — not a refusal.
                _ = try await shop.foldFromPhone(batch)
                #expect(try Self.staleJobInBook(url)["status"] == .string("voided"), "flag \(String(describing: flag))")
                // And what the void replaced (the payment) is kept, to be put back.
                let kept = (try? FileManager.default.contentsOfDirectory(
                    at: SyncLosses.directory(for: url), includingPropertiesForKeys: nil)) ?? []
                #expect(!kept.isEmpty, "the replaced payment left no SyncLoss (flag \(String(describing: flag)))")
            }
        }
    }

    @Test("a mixed batch, fresh and stale, through the real fold: NOTHING of it is applied")
    func staleMixedBatch() async throws {
        var root = PerfBook.synthesize(models: 0)
        root["printLog"] = .array([Self.staleJob(rev: 8, payments: [Self.stalePayment]),
                                   .object(["id": .string("J-9"), "status": .string("pending"), "rev": .number(3)])])
        try await withPerfBook(root) { shop, url in
            var batch = Self.stalePhoneVoid(baseRev: 7, rev: 9)          // stale
            if case .array(var ds)? = batch["deltas"] {             // fresh, listed first
                ds.insert(.object(["collection": .string("printLog"), "baseRev": .number(3),
                                   "record": .object(["id": .string("J-9"), "status": .string("printing"), "rev": .number(4)])]), at: 0)
                batch["deltas"] = .array(ds)
            }
            await #expect(throws: Shop.StalePhoneWrite.self) { _ = try await shop.foldFromPhone(batch) }
            let rows = try Self.staleRows(url, "printLog")
            #expect(rows.contains { if case .object(let o) = $0 { return o["id"] == .string("J-9") && o["status"] == .string("pending") }; return false },
                    "the fresh delta of a refused batch was applied")
            #expect(try Self.staleJobInBook(url)["status"] == .string("completed"))
        }
    }

    @Test("a stale tombstone through the real fold: the record is not removed, nor anything else in the batch")
    func staleStaleTombstone() async throws {
        var root = PerfBook.synthesize(models: 0)
        root["printLog"] = .array([Self.staleJob(rev: 8, payments: [Self.stalePayment]),
                                   .object(["id": .string("J-9"), "status": .string("pending"), "rev": .number(3)])])
        try await withPerfBook(root) { shop, url in
            let batch: [String: JSONValue] = [
                "handlesStale": .bool(true), "deltas": .array([]), "cursor": .null,
                "tombstones": .array([
                    .object(["collection": .string("printLog"), "id": .string("J-9"), "rev": .number(4), "baseRev": .number(3)]),   // fresh
                    .object(["collection": .string("printLog"), "id": .string("J-1"), "rev": .number(9), "baseRev": .number(7)]),   // stale
                ]),
            ]
            do {
                _ = try await shop.foldFromPhone(batch)
                Issue.record("a stale delete was applied")
            } catch let stale as Shop.StalePhoneWrite {
                #expect(stale.records == [.init(collection: "printLog", id: "J-1", baseRev: .number(7), rev: 8)])
            }
            let ids = try Self.staleRows(url, "printLog").compactMap { row -> String? in
                if case .object(let o) = row, case .string(let id)? = o["id"] { return id }; return nil
            }
            #expect(Set(ids) == ["J-1", "J-9"], "a record was removed by a refused batch: \(ids)")
        }
    }

    @Test("a race: the book moves while the fold runs; the re-run sees the payment and refuses")
    func staleRaceRefuses() async throws {
        var root = PerfBook.synthesize(models: 0)
        root["printLog"] = .array([Self.staleJob(rev: 8)])
        try await withPerfBook(root) { shop, url in
            // The phone's void is made from rev 8 — current when the fold first reads.
            // Between that read and the swap, the Mac records a payment (rev 9).
            var moved = false
            // Scoped to THIS book: the hook is process-wide, and another suite's
            // write must neither trip it nor be moved by it (#3017 review).
            let ours: (URL) -> Void = { storeURL in
                guard storeURL.standardizedFileURL == url.standardizedFileURL, !moved else { return }
                moved = true
                if var o = try? JSONSerialization.jsonObject(with: Data(contentsOf: storeURL)) as? [String: Any] {
                    o["printLog"] = [["id": "J-1", "project": "Bracket", "price": 100, "status": "completed",
                                      "payments": [["id": "PAY-1", "amount": 40, "date": "2026-12-04", "method": "cash"]],
                                      "rev": 9, "updatedAt": "2026-12-04T10:00:00.000Z"]]
                    try? JSONSerialization.data(withJSONObject: o).write(to: storeURL)
                }
            }
            let previous = StoreWriter.afterMutateForTests
            StoreWriter.afterMutateForTests = { at in ours(at); previous?(at) }
            defer { StoreWriter.afterMutateForTests = previous }
            do {
                _ = try await shop.foldFromPhone(Self.stalePhoneVoid(baseRev: 8, rev: 9))
                Issue.record("the re-run did not see the payment written under it")
            } catch let stale as Shop.StalePhoneWrite {
                #expect(stale.records == [.init(collection: "printLog", id: "J-1", baseRev: .number(8), rev: 9)])
            }
            #expect(moved, "the hook never ran: the race was not exercised")
            let job = try Self.staleJobInBook(url)
            #expect(job["status"] == .string("completed") && job["rev"] == .number(9), "the payment written mid-fold was replaced")
        }
    }

    @Test("jsNumber reads a baseRev as lib/sync.js base() does")
    func staleJsNumberLikeTheLib() {
        let nan: [JSONValue] = [.bool(true), .bool(false), .string(""), .string("  "), .string("8\u{200B}"),
                                .string("1e400"), .string("abc"), .string("Infinity"), .object([:]), .array([])]
        for v in nan { #expect(Shop.jsNumber(v).isNaN, "\(v)") }
        #expect(Shop.jsNumber(.string(" 8 ")) == 8)
        #expect(Shop.jsNumber(.string("\u{FEFF}8")) == 8)
        #expect(Shop.jsNumber(.string("0x8")) == 8 && Shop.jsNumber(.string("0b1000")) == 8 && Shop.jsNumber(.string("0o10")) == 8)
        for bad in ["0x+8", "0b+1", "0o-7", "0x", "0b2", "0o8", "0xg"] { #expect(Shop.jsNumber(.string(bad)).isNaN, Comment(rawValue: bad)) }
        #expect(Shop.jsNumber(.number(7)) == 7)
        // An entry with an empty collection or id is skipped, not reported.
        let empty: [String: JSONValue] = ["deltas": .array([
            .object(["collection": .string(""), "baseRev": .number(1), "record": .object(["id": .string("J-1")])]),
            .object(["collection": .string("printLog"), "baseRev": .number(1), "record": .object(["id": .string("")])]),
        ])]
        #expect(Shop.staleWrites(empty, root: [:]).isEmpty)
        let tombEmptyId: [String: JSONValue] = ["tombstones": .array([
            .object(["collection": .string("printLog"), "id": .string(""), "rev": .number(5), "baseRev": .number(4)]),
        ])]
        let rowEmptyId: [String: JSONValue] = ["printLog": .array([.object(["id": .string(""), "rev": .number(5)])])]
        #expect(Shop.staleWrites(tombEmptyId, root: rowEmptyId)
                == [.init(collection: "printLog", id: "", baseRev: .number(4), rev: 5)])
        // The 409 body always encodes, whatever the phone sent.
        let body = Shop.StalePhoneWrite(records: Shop.staleWrites(
            ["deltas": .array([.object(["collection": .string("printLog"), "baseRev": .string("1e400"),
                                        "record": .object(["id": .string("J-1")])])])], root: [:])).body
        #expect(body.contains(#""stale":[{"#) && body.contains(#""baseRev":null"#), Comment(rawValue: body))
    }
}
