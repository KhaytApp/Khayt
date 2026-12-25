import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/part-figures-vectors.json`, which the desktop's rule writes
/// (`scripts/write-part-figures-vectors.js`).
struct PartFiguresVectorTests {

    typealias V = DuplicateJobVectorTests

    static func section(_ name: String) throws -> [[String: JSONValue]] {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("part-figures-vectors.json"))
        return V.rows(V.obj(try JSONDecoder().decode(JSONValue.self, from: data))[name]).map { V.obj($0) }
    }
    static func names(_ v: JSONValue?) -> [String] { V.rows(v).map { V.str($0) } }

    static func same(_ got: PartFigures.Refusal?, _ want: JSONValue?, _ why: String) {
        let w = V.obj(want)
        #expect((got?.reason ?? "") == V.str(w["reason"]), "\(why)")
        #expect((got?.parts ?? []) == names(w["parts"]), "\(why)")
    }

    @Test("parts: what each says about its print")
    func parts() throws {
        let cases = try Self.section("parts")
        #expect(cases.count >= 11)
        for c in cases {
            #expect(PartFigures.figures(c["part"] ?? .null).rawValue == V.str(c["figures"]), "\(V.str(c["why"]))")
        }
    }

    @Test("jobs: may it be priced again, and is its price labour alone")
    func jobs() throws {
        let cases = try Self.section("jobs")
        #expect(cases.count >= 20)
        for c in cases {
            let why = V.str(c["why"]), job = c["job"] ?? .null
            Self.same(PartFigures.repriceRefusal(job), c["refusal"], why)
            #expect(PartFigures.labourOnlyParts(job) == Self.names(c["labourOnly"]), "\(why)")
        }
    }

    @Test("copies: refused, and which parts are marked")
    func copies() throws {
        let cases = try Self.section("copies")
        #expect(cases.count >= 14)
        for c in cases {
            let why = V.str(c["why"]), job = c["job"] ?? .null
            // A cost, or the whole costed part.
            let fresh = V.rows(c["fresh"]).map { row -> JSONValue in
                if case .object = row { return row }
                return .object(["baseCost": row])
            }
            Self.same(PartFigures.copyRefusal(job, costed: fresh), c["refusal"], why)
            #expect(PartFigures.copyMarked(job, costed: fresh).map { JSONValue.bool($0) } == V.rows(c["marked"]), "\(why)")
        }
    }

    @Test("jobs whose price nobody has set: no invoice, link or quote goes out")
    func needed() throws {
        let cases = try Self.section("needed")
        #expect(cases.count >= 7)
        for c in cases {
            let got = PartFigures.priceNeeded(c["job"] ?? .null)
            let want = V.obj(c["needed"])["parts"].map { Self.names($0) }
            #expect(got == want, "\(V.str(c["why"]))")
        }
    }

    @Test("products: labour alone, and what is missing")
    func products() throws {
        let cases = try Self.section("products")
        #expect(cases.count >= 8)
        for c in cases {
            let why = V.str(c["why"]), product = c["product"] ?? .null
            #expect(PartFigures.labourOnly(product) == (c["labourOnly"] == .bool(true)), "\(why)")
            let missing = PartFigures.missing(V.rows(V.obj(product)["parts"]))
            let want = V.obj(c["missing"])
            #expect(missing.none == Self.names(want["none"]), "\(why)")
            #expect(missing.one == Self.names(want["one"]), "\(why)")
        }
    }
}
