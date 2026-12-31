import Testing
import Foundation
@testable import KhaytCore

/// ONE JOB, TWO INVOICE NUMBERS, FOR ANY JOB (Dev Hub, Dec 24): `InvoiceNumberOwed.keepNumbers`
/// against test/fixtures/two-numbers-vectors.json, the file lib/order-new.js is held to
/// (test/two-numbers.test.js), read as that test reads it.
struct TwoNumbersVectorTests {

    static let cases: [[String: JSONValue]] = {
        guard let data = try? Data(contentsOf: InvoiceNumberOwedVectorTests.repo
            .appending(path: "test/fixtures/two-numbers-vectors.json")),
              case .object(let root)? = try? JSONValue.decode(JSONValue.self, from: data),
              case .array(let list)? = root["cases"] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }()

    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }

    @Test func everyCase() {
        #expect(Self.cases.count == 33)
        for c in Self.cases {
            var name = "?"
            if case .string(let s)? = c["name"] { name = s }
            let held = c["held"] ?? .null, incoming = c["incoming"] ?? .null
            var log = [c["stands"] == .string("held") ? held : incoming]
            var settled: [String] = []
            InvoiceNumberOwed.keepNumbers(&log, held: [held], incoming: [incoming], settled: &settled)
            let got = Self.obj(log[0]), want = Self.obj(c["want"]), job = Self.obj(want["job"])
            // What the case names, and these whether it names them or not.
            let always = ["accountingPushedAt", "accountingPushedFor", "zatcaSubmission", "zatcaSubmittedFor",
                          "creditNotes", "renumberedFrom", "voidedNumbers"]
            for k in Set(job.keys).union(always).sorted() {
                #expect(got[k] == job[k], Comment(rawValue: "\(name): \(k)\n got \(String(describing: got[k]))"))
            }
            #expect(!settled.isEmpty == (want["settled"] == .bool(true)), Comment(rawValue: "settled: \(name)"))
        }
    }

    static func copy(_ n: String, _ from: String?, at: String = "2026-12-24T09:00:00.000Z", by: String = "pc-a",
                     _ more: [String: JSONValue] = [:]) -> JSONValue {
        var o: [String: JSONValue] = ["id": .string("J"), "invoiceNumber": .string(n), "invoiceNum": .string(n),
                                      "issuedAt": .string(at), "numberedBy": .string(by)]
        if let from { o["renumberedFrom"] = .string(from) }
        return .object(o.merging(more) { $1 })
    }

    /// `cloud` taken in over `here`, `here` having won on rev or not.
    static func meet(_ here: JSONValue, _ cloud: JSONValue, hereStands: Bool) -> (JSONValue, [String]) {
        var log = [hereStands ? here : cloud], settled: [String] = []
        InvoiceNumberOwed.keepNumbers(&log, held: [here], incoming: [cloud], settled: &settled)
        return (log[0], settled)
    }

    @Test("a changed number stands on both computers, whichever copy won, and nobody is asked")
    func aChangedNumberIsNotChangedBack() {
        let new = Self.copy("INV-2026-0012", "INV-2026-0010"), old = Self.copy("INV-2026-0010", nil, ["notes": .string("edited")])
        for (here, cloud) in [(new, old), (old, new)] {
            for stands in [true, false] {
                let (job, settled) = Self.meet(here, cloud, hereStands: stands)
                #expect(Self.obj(job)["invoiceNumber"] == .string("INV-2026-0012"))
                #expect(settled.isEmpty)
                #expect(InvoiceNumberOwed.voidedToCheck([job]).isEmpty)
                // The edit itself is kept where its copy won.
                if (stands ? here : cloud) == old { #expect(Self.obj(job)["notes"] == .string("edited")) }
            }
        }
    }

    @Test("two copies that each claim to be the other renumbered don't swap for ever")
    func eachClaimsTheOther() {
        let a = Self.copy("INV-2026-0012", "INV-2026-0010"), b = Self.copy("INV-2026-0010", "INV-2026-0012")
        for stands in [true, false] {
            let (job, _) = Self.meet(a, b, hereStands: stands)
            #expect(Self.obj(job)["invoiceNumber"] == .string(stands ? "INV-2026-0012" : "INV-2026-0010"))
        }
    }

    @Test("three computers, the last number sent to the accounts: one answer in every order")
    func theProofReachesTheThird() {
        let a = Self.copy("INV-2026-0100", nil, at: "2026-12-24T09:00:00.000Z", by: "pc-a")
        let b = Self.copy("INV-2026-0200", nil, at: "2026-12-24T09:01:00.000Z", by: "pc-b")
        let c = Self.copy("INV-2026-0300", nil, at: "2026-12-24T09:02:00.000Z", by: "pc-c",
                          ["accountingPushedAt": .string("2026-12-24T10:00:00.000Z")])
        var seen: [JSONValue] = []
        for (x, y, z) in [(a, b, c), (a, c, b), (b, a, c), (b, c, a), (c, a, b), (c, b, a)] {
            for one in [true, false] {
                for two in [true, false] {
                    let (job, _) = Self.meet(Self.meet(x, y, hereStands: one).0, z, hereStands: two)
                    if !seen.contains(job) { seen.append(job) }
                }
            }
        }
        #expect(seen.count == 1, "\(seen)")
        let job = Self.obj(seen.first)
        #expect(job["invoiceNumber"] == .string("INV-2026-0300"))
        #expect(job["accountingPushedAt"] == .string("2026-12-24T10:00:00.000Z"))
        #expect(job["accountingPushedFor"] == nil)
    }

    @Test("an older phone's copy without the mark leaves a quote waiting; from a job owed nothing it goes")
    func aDroppedMark() {
        let mark: [String: JSONValue] = ["id": .string("Q"), "pendingNumber": .bool(true), "pendingNumberBy": .string("pc-a"),
                                         "pendingNumberAt": .string("2026-12-24T09:00:00.000Z")]
        for (more, stays) in [(["quoteAcceptedAt": JSONValue.string("2026-12-24")], true),
                              (["quoteAcceptedAt": .string("2026-12-24"), "status": .string("cancelled")], false), ([:], false)] {
            let without = JSONValue.object(["id": .string("Q")].merging(more) { $1 })
            var log = [without]
            let kept = NumberWait.keep(&log, held: [.object(mark.merging(more) { $1 })], incoming: [without])
            #expect((Self.obj(log[0])["pendingNumber"] == .bool(true)) == stays)
            #expect(kept.marks == (stays ? ["Q"] : []))
        }
    }
}
