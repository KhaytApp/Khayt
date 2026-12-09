import Foundation
import Testing
@testable import KhaytCore

/// `PortalMismatches` is `lib/portal-owner.js unresolvedMismatches` and
/// `dismissMismatch` in Swift (#3055). Each case runs BOTH on the same job and
/// they must agree: what still waits, and the job after a dismiss.
@Suite struct PortalMismatchesTests {

    static func runtime() throws -> JSRuntime {
        try JSRuntime(modules: ["tax", "currencies", "order-money", "order-payment", "portal-owner"])
    }

    static func note(_ key: String, _ outcome: String, _ amount: Double, paidIn: String? = nil,
                     dismissed: Bool = false) -> JSONValue {
        var n: [String: JSONValue] = ["key": .string(key), "outcome": .string(outcome), "amount": .number(amount),
                                      "day": .string("2026-11-03"), "currency": .string("SAR")]
        if let paidIn { n["paidIn"] = .string(paidIn) }
        if dismissed { n["dismissedAt"] = .string("2026-11-04T00:00:00.000Z") }
        return .object(n)
    }
    static func job(_ notes: [JSONValue], _ extra: [String: JSONValue] = [:]) -> JSONValue {
        var o: [String: JSONValue] = ["id": .string("A"), "status": .string("completed"), "price": .number(100),
                                      "currency": .string("SAR"), "portalPayments": .array(notes)]
        for (k, v) in extra { o[k] = v }
        return .object(o)
    }

    static let jobs: [JSONValue] = [
        job([]),
        job([note("ref:moyasar:p1", "currency_mismatch", 50, paidIn: "USD")]),
        // a reference key is settled by any later record under it, whatever currency
        job([note("ref:moyasar:p1", "currency_mismatch", 50, paidIn: "USD"),
             note("ref:moyasar:p1", "recorded", 187.5)]),
        // a record BEFORE the mismatch does not settle it
        job([note("ref:moyasar:p1", "recorded", 187.5),
             note("ref:moyasar:p1", "currency_mismatch", 50, paidIn: "USD")]),
        // tok: keys: only the same amount and currency settle it
        job([note("tok:tok", "currency_mismatch", 50, paidIn: "USD"),
             note("tok:tok", "currency_mismatch", 70, paidIn: "USD"),
             note("tok:tok", "recorded", 50)]),
        job([note("tok:tok", "currency_mismatch", 50, paidIn: "USD"),
             note("tok:tok", "recorded", 50, paidIn: "EUR")]),
        job([note("tok:tok", "currency_mismatch", 50, paidIn: "USD"),
             note("tok:tok", "recorded", 50, paidIn: "USD")]),
        job([note("ref:a", "currency_mismatch", 50, paidIn: "USD", dismissed: true),
             note("ref:b", "currency_mismatch", 20, paidIn: "EUR")]),
        job([note("ref:a", "currency_mismatch", 50, paidIn: "USD")], ["voidedAt": .string("2026-11-05T00:00:00Z")]),
        job([note("ref:a", "currency_mismatch", 50, paidIn: "USD")], ["creditedAt": .string("2026-11-05T00:00:00Z")]),
        job([note("ref:a", "currency_mismatch", 50, paidIn: "USD")], ["status": .string("cancelled")]),
        job([note("ref:a", "currency_mismatch", 50)]),
    ]

    struct Row: Decodable, Equatable { let key: String; let amount: Double; let paidIn: String; let currency: String; let day: String }

    @Test("unresolved: the same payments wait as in the lib")
    func unresolvedMatches() throws {
        let js = try Self.runtime()
        for (i, j) in Self.jobs.enumerated() {
            let theirs = try js.call2("KhaytPortalOwner.unresolvedMismatches(ARG0)", [j], as: [Row].self)
            let mine = PortalMismatches.unresolved(j).map {
                Row(key: $0.key, amount: $0.amount, paidIn: $0.paidIn, currency: $0.currency, day: $0.day)
            }
            #expect(mine == theirs, "job \(i): \(mine) vs \(theirs)")
        }
    }

    @Test("dismiss: the same note is stamped, or none, as in the lib")
    func dismissMatches() throws {
        let js = try Self.runtime()
        let asks: [(String, Double, String)] = [("ref:moyasar:p1", 50, "USD"), ("tok:tok", 70, "USD"),
                                                ("ref:a", 50, "USD"), ("ref:b", 20, "EUR"), ("ref:a", 50, ""),
                                                ("ref:b", 21, "EUR"), ("nope", 1, "")]
        struct Out: Decodable { let ok: Bool; let order: JSONValue }
        for (i, j) in Self.jobs.enumerated() {
            for (key, amount, paidIn) in asks {
                let mine = PortalMismatches.dismiss(j, key: key, amount: amount, paidIn: paidIn,
                                                    now: "2026-11-06T00:00:00.000Z")
                let theirs = try js.call2("""
                    (function (o) { var r = KhaytPortalOwner.dismissMismatch(o, { key: ARG1, amount: ARG2, paidIn: ARG3 },
                      { now: '2026-11-06T00:00:00.000Z' }); return { ok: !!r.ok, order: o }; })(ARG0)
                    """, [j, .string(key), .number(amount), .string(paidIn)], as: Out.self)
                #expect(mine.ok == theirs.ok, "job \(i) \(key) \(amount) \(paidIn)")
                #expect(mine.order == theirs.order, "job \(i) \(key): the job as written")
            }
        }
    }
}
