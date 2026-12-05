import Foundation
import Testing
@testable import KhaytCore

/// `ConnectorOutbox` against `test/fixtures/connector-outbox-vectors.json`,
/// written from `lib/plugin-host.js` and `lib/plugin-manifest.js`.
struct ConnectorOutboxVectorTests {

    static func cases() throws -> [String: [[String: JSONValue]]] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/connector-outbox-vectors.json")
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        guard case .object(let c)? = root["cases"] else { return [:] }
        return c.mapValues { v in
            guard case .array(let a) = v else { return [] }
            return a.compactMap { if case .object(let o) = $0 { return o }; return nil }
        }
    }
    /// A section as it is in the file (an object section, such as a date pass
    /// that names its time zone, does not fit `cases()`).
    static func section(_ name: String) throws -> JSONValue? {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/connector-outbox-vectors.json")
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        guard case .object(let c)? = root["cases"] else { return nil }
        return c[name]
    }
    static func str(_ v: JSONValue?) -> String { if case .string(let s)? = v { return s }; return "" }
    static func num(_ v: JSONValue?) -> Double { if case .number(let n)? = v { return n }; return 0 }

    @Test("every shared case agrees with the lib")
    func agree() throws {
        let c = try Self.cases()
        #expect(c.values.reduce(0) { $0 + $1.count } >= 18)
        for k in c["withQueued"] ?? [] {
            #expect(ConnectorOutbox.withQueued(k["list"] ?? .null, item: k["item"] ?? .null, nextAttemptAt: Self.str(k["next"])) == k["out"], "withQueued: \(Self.str(k["name"]))")
        }
        for k in c["withoutQueued"] ?? [] {
            #expect(ConnectorOutbox.withoutQueued(k["list"] ?? .null, delivery: Self.str(k["delivery"])) == k["out"], "withoutQueued")
        }
        for k in c["withFailed"] ?? [] {
            #expect(ConnectorOutbox.withFailed(k["list"] ?? .null, item: k["item"] ?? .null, at: Self.str(k["at"]),
                                               message: Self.str(k["message"])) == k["out"], "withFailed")
        }
        for k in c["withRetried"] ?? [] {
            #expect(ConnectorOutbox.withRetried(k["list"] ?? .null, delivery: Self.str(k["delivery"]), nowIso: Self.str(k["now"])) == k["out"],
                    "withRetried: \(Self.str(k["name"]))")
        }
        for k in c["failedQueued"] ?? [] {
            #expect(.array(ConnectorOutbox.failedQueued(k["list"] ?? .null)) == k["out"], "failedQueued")
        }
        for k in c["dueQueued"] ?? [] {
            #expect(.array(ConnectorOutbox.dueQueued(k["list"] ?? .null, nowMs: Self.num(k["nowMs"]))) == k["out"], "dueQueued")
        }
        for k in c["withHeld"] ?? [] {
            let got = ConnectorOutbox.withHeld(k["list"] ?? .null, item: k["item"] ?? .null, nowMs: Self.num(k["nowMs"]))
            #expect(JSONValue.object(["list": got.list, "expired": .bool(got.expired)]) == k["out"], "withHeld: \(Self.str(k["name"]))")
        }
        for k in c["withHeldDue"] ?? [] {
            #expect(ConnectorOutbox.withHeldDue(k["list"] ?? .null, id: Self.str(k["id"]), nowIso: Self.str(k["nowIso"])) == k["out"],
                    "withHeldDue: \(Self.str(k["name"]))")
        }
        // A rule added to the fixture with no Swift beside it fails here.
        let ported: Set<String> = ["withQueued", "withoutQueued", "withFailed", "withRetried", "failedQueued", "dueQueued",
                                   "withHeld", "withHeldDue", "grantCanonical", "grantWithin", "dateParse",
                                   "dateParseRiyadh", "connectorShopKey"]
        #expect(Set(c.keys).subtracting(ported).isEmpty, "not ported: \(Set(c.keys).subtracting(ported))")
        for k in c["grantWithin"] ?? [] {
            #expect(.bool(ConnectorOutbox.grantWithin(k["next"] ?? .null, k["confirmed"] ?? .null)) == k["out"],
                    "grantWithin: \(Self.str(k["name"]))")
        }
        for k in c["connectorShopKey"] ?? [] {
            #expect(.string(ConnectorOutbox.connectorShopKey(k["settings"] ?? .null)) == k["out"],
                    "connectorShopKey: \(Self.str(k["name"]))")
        }
        for k in c["grantCanonical"] ?? [] {
            #expect(.string(ConnectorOutbox.grantCanonical(k["granted"] ?? .null)) == k["out"], "grantCanonical: \(Self.str(k["name"]))")
        }
    }

    @Test("Date.parse: every outbox date form reads as JS reads it (TZ=UTC), unreadable ones as nil")
    func dateParse() throws {
        let all = try #require(Self.cases()["dateParse"])
        #expect(all.count >= 20)
        for c in all {
            let want: Double? = { if case .number(let n)? = c["out"] { return n }; return nil }()
            #expect(ConnectorOutbox.parseMs(c["s"], timeZone: TimeZone(identifier: "UTC")!) == want, Comment(rawValue: Self.str(c["s"])))
        }
        // The same reader in a zone that is not UTC: a form with no offset is
        // local time, as in JS. The zone is the one the file names.
        guard case .object(let local)? = try Self.section("dateParseRiyadh"), case .string(let tzName)? = local["tz"],
              case .array(let rows)? = local["cases"], let tz = TimeZone(identifier: tzName) else {
            Issue.record("no dateParseRiyadh section"); return
        }
        #expect(rows.count >= 30)
        for case .object(let c) in rows {
            let want: Double? = { if case .number(let n)? = c["out"] { return n }; return nil }()
            #expect(ConnectorOutbox.parseMs(c["s"], timeZone: tz) == want, Comment(rawValue: tzName + " " + Self.str(c["s"])))
        }
        // A NUMBER where a date belongs: JS stringifies it to digits, NaN.
        #expect(ConnectorOutbox.parseMs(.number(1_764_669_600_000)) == nil)
    }
}
