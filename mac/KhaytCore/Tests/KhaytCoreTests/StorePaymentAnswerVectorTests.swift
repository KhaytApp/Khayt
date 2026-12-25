import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/store-payment-vectors.json` `asks`: what may ask the customer for money.
struct StorePaymentAnswerVectorTests {
    typealias V = DuplicateJobVectorTests

    @Test("every act on every job answers as the desktop's rule does")
    func asks() throws {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("store-payment-vectors.json"))
        let cases = V.rows(V.obj(try JSONDecoder().decode(JSONValue.self, from: data))["asks"]).map { V.obj($0) }
        #expect(cases.count >= 18)
        for c in cases {
            let want = V.obj(c["want"])
            for act in StorePaymentAnswer.Act.allCases {
                let got = StorePaymentAnswer.of(c["order"] ?? .null, act: act)
                let said = [JSONValue.string(got.answer.rawValue), .string(got.key)]
                #expect(said == V.rows(want[act.rawValue]), "\(V.str(c["why"])): \(act.rawValue)")
                #expect(got.state == V.str(want["state"]), "\(V.str(c["why"])): \(act.rawValue)")
            }
            // An act the desktop adds later must be added here too.
            #expect(Set(want.keys) == Set(StorePaymentAnswer.Act.allCases.map(\.rawValue) + ["state"]), "\(V.str(c["why"]))")
        }
    }

    @Test("it wasn't paid: every job comes out as the desktop's does")
    func notPaidVectors() throws {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("store-payment-vectors.json"))
        let cases = V.rows(V.obj(try JSONDecoder().decode(JSONValue.self, from: data))["notPaid"]).map { V.obj($0) }
        #expect(cases.count >= 13)
        for c in cases {
            let order = V.obj(c["order"]), want = V.obj(c["want"])
            #expect(StorePaymentAnswer.notPaid(order) == V.obj(want["after"]), "\(V.str(c["why"]))")
            let words = StorePaymentAnswer.notPaidWords(order)
            #expect(.bool(!words.isEmpty) == want["ok"], "\(V.str(c["why"]))")
            #expect(words.map(JSONValue.string) == V.rows(want["words"]), "\(V.str(c["why"]))")
        }
    }

    @Test("it wasn't paid: only the mark goes, and only while it waits")
    func notPaid() {
        let job: [String: JSONValue] = ["id": .string("J1"), "status": .string("pending"), "price": .number(120),
                                        "paidAmount": .number(0), "notes": .string("n")]
        let marks: [[String: JSONValue]] = [
            ["storePaidUnknown": .bool(true), "storePaidAt": .string("2026-12-24T09:00:00.000Z")],
            ["storePaidUnknown": .bool(true), "storePaidReserved": .bool(true), "storePaidAt": .string("2026-12-24T09:00:00.000Z")],
        ]
        for mark in marks {
            let marked = job.merging(mark) { $1 }
            #expect(StorePaymentAnswer.paidWaits(marked))
            #expect(StorePaymentAnswer.notPaid(marked) == job)
            // Answered, or closed, already: the job as it was, the mark with it.
            let closed: [[String: JSONValue]] = [["paidAmount": .number(50)], ["voidedAt": .string("2026-12-24")],
                                                 ["creditedAt": .string("2026-12-24")], ["status": .string("cancelled")],
                                                 ["status": .string("split")], ["storePaidUnknown": .bool(false)]]
            for change in closed {
                let other = marked.merging(change) { $1 }
                #expect(StorePaymentAnswer.notPaid(other) == other, "\(change)")
            }
        }
        #expect(StorePaymentAnswer.notPaid(job) == job)
        #expect(StorePaymentAnswer.notPaid([:]).isEmpty)
    }
}
