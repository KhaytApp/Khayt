import Foundation
import Testing
@testable import KhaytCore

/// The doors (Mac audit M3), held to lib/stock-ledger.js doorCheck and lib/store-validate.js
/// isSafeRecordId through their shared vectors.
struct LedgerDoorTests {
    static func fixture(_ name: String) throws -> [String: Any] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/\(name)")
        return try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    static func value(_ any: Any) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: JSONSerialization.data(withJSONObject: any, options: [.fragmentsAllowed]))
    }

    static func uuid(_ i: Int) -> String { "00000000-0000-4000-8000-" + String(repeating: "0", count: 12 - String(i).count) + String(i) }

    /// One stored delta, rebuilt as the generator made it: `pad` fills a field, `covers` is the recipe of
    /// the full checkpoint.
    static func rebuild(_ stored: [String: Any]) throws -> (JSONValue, expectBytes: Int?) {
        var record: [String: JSONValue] = [:]
        let rec = try value(stored["record"] ?? NSNull())
        if case .object(let o) = rec { record = o } else {
            return (.object(["collection": .string(stored["collection"] as? String ?? ""), "record": rec]), nil)
        }
        if let pad = stored["pad"] as? [String: Any], let field = pad["field"] as? String,
           let ch = pad["char"] as? String, let count = pad["count"] as? Int {
            record[field] = .string(String(repeating: ch, count: count))
        }
        if let covers = stored["covers"] as? [String: Any], let count = covers["count"] as? Int, let fp = covers["fp"] as? String {
            record["covers"] = .array((0..<count).map { i in .object(["id": .string("waste|" + uuid(i)), "fp": .string(fp)]) })
        }
        return (.object(["collection": .string(stored["collection"] as? String ?? ""), "record": .object(record)]),
                stored["bytes"] as? Int)
    }

    @Test("the caps are lib's: 50,000 rows a LAN write, COVERS_CAP × 512 bytes a row")
    func caps() throws {
        let caps = try #require(try Self.fixture("stock-ledger-door-vectors.json")["caps"] as? [String: Any])
        #expect(caps["maxRows"] as? Int == LedgerDoor.maxRows)
        #expect(caps["rowBytes"] as? Int == LedgerDoor.rowBytes)
        #expect(LedgerDoor.rowBytes == 1_024_000)
    }

    @Test("every door case: kept, named, or the whole LAN write refused; quarantine never refuses")
    func doorVectors() throws {
        let cases = try #require(try Self.fixture("stock-ledger-door-vectors.json")["cases"] as? [[String: Any]])
        #expect(cases.count >= 13)
        for c in cases {
            let name = c["name"] as? String ?? "?"
            var deltas: [JSONValue] = []
            for stored in c["deltas"] as? [[String: Any]] ?? [] {
                let (d, bytes) = try Self.rebuild(stored)
                if let bytes, case .object(let o) = d, let r = o["record"] {
                    // The rebuilt checkpoint is the generator's to the byte: the size cap counts as JS does.
                    #expect(LedgerDoor.jsonBytes(r) == bytes, Comment(rawValue: name))
                }
                deltas.append(d)
            }
            let mode: LedgerDoor.Mode = (c["mode"] as? String) == "quarantine" ? .quarantine : .refuse
            let got = LedgerDoor.check(deltas, mode: mode, maxRows: c["maxRows"] as? Int)
            let said = try #require(c["said"] as? [String: Any])
            if said["ok"] as? Bool == true {
                guard case .ok(let kept, let refused) = got else { Issue.record("\(name): \(got)"); continue }
                let keptIds = kept.map { d -> String in
                    guard case .object(let o) = d, case .string(let coll)? = o["collection"] else { return "?" }
                    return coll + ":" + (LedgerDoor.idOf(o["record"] ?? .null) ?? "")
                }
                #expect(keptIds == (said["keptIds"] as? [String] ?? []), Comment(rawValue: name))
                let want = (said["ledgerRefused"] as? [[String: Any]] ?? []).map {
                    LedgerDoor.Refused(collection: $0["collection"] as? String ?? "", id: $0["id"] as? String, reason: $0["reason"] as? String ?? "")
                }
                #expect(refused == want, Comment(rawValue: name))
            } else {
                let body = try #require(said["body"] as? [String: Any])
                #expect(said["status"] as? Int == 413, Comment(rawValue: name))
                #expect(body["reason"] as? String == "ledger-too-large", Comment(rawValue: name))
                #expect(got == .tooLarge(collection: body["collection"] as? String ?? "?"), Comment(rawValue: name))
            }
        }
    }

    @Test("every safe-id case: lengths in UTF-16 units, each refused character, control characters, real ids")
    func safeIdVectors() throws {
        let file = try Self.fixture("safe-record-id-vectors.json")
        #expect(file["SAFE_ID_MAX"] as? Int == LedgerDoor.safeIdMax)
        let cases = try #require(file["cases"] as? [[String: Any]])
        #expect(cases.count >= 28)
        for c in cases {
            let id: JSONValue? = c.keys.contains("id") ? try Self.value(c["id"] ?? NSNull()) : nil
            #expect(LedgerDoor.isSafeRecordId(id) == (c["safe"] as? Bool ?? false), Comment(rawValue: c["name"] as? String ?? "?"))
        }
    }
}
