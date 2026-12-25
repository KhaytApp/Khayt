import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/copy-rates-vectors.json`, which the desktop's rule writes
/// (`scripts/write-copy-rates-vectors.js`): the rates a copied part is costed at, and which
/// parts have no cost to give.
struct CopyRatesVectorTests {
    typealias V = DuplicateJobVectorTests

    static func copies() throws -> [[String: JSONValue]] {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("copy-rates-vectors.json"))
        return V.rows(V.obj(try JSONDecoder().decode(JSONValue.self, from: data))["copies"]).map { V.obj($0) }
    }

    @Test("a copy: missing rates filled, saved ones kept, the parts without a cost named")
    func copyRates() async throws {
        let engine = try KhaytEngine()
        let cases = try Self.copies()
        #expect(cases.count >= 15)
        for c in cases {
            let why = V.str(c["why"]), order = c["order"] ?? .null, want = V.obj(c["want"])
            var book = DuplicateJob.Book(c, overheadPerHour: nil)
            if case .object(let rates)? = c["rates"] { book.rates = rates }
            let input = try await DuplicateJob.jobInput(order, book: book, money: engine.duplicateMoney)
            let made = V.rows(input["parts"]), wanted = V.rows(want["parts"]).map { V.obj($0) }
            #expect(made.count == wanted.count, "\(why)")
            let refusal = PartFigures.copyRefusal(order, costed: made)
            #expect((refusal?.parts ?? []) == V.rows(want["uncosted"]).map { V.str($0) }, "\(why)")
            for (got, w) in zip(made.map { V.obj($0) }, wanted) {
                for key in PrintRates.defaults.keys {
                    if case .object(let rates)? = w["rates"] { #expect(got[key] == rates[key], "\(why): \(key)") }
                    else { #expect(got[key] == nil, "\(why): \(key)") }
                }
                if let cost = V.num(w["baseCost"]) {
                    #expect(abs((V.num(got["baseCost"]) ?? -1) - cost) < 0.0001, "\(why)")
                }
            }
        }
    }

    @Test("a tariff the shop typed is used, a blank or a negative one is not")
    func tariff() {
        let part: [String: JSONValue] = ["printTime": .number(1)]
        let cases: [(JSONValue, Double)] = [(.string("0.32"), 0.32), (.string(" "), 0.18), (.number(-1), 0.18),
                                            (.number(0), 0), (.number(99999), 10000)]
        for (said, want) in cases {
            #expect(PrintRates.forCopy(part, settings: ["elecRate": said])["elecRate"] == .number(want))
        }
    }
}
