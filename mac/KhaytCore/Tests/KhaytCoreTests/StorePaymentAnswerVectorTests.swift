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
}
