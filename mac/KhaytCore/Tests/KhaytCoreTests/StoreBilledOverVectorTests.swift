import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/store-billed-over-vectors.json` against the native rule.
@Suite struct StoreBilledOverVectorTests {
    typealias V = DuplicateJobVectorTests

    @Test("the store orders that may be billed with the tax twice, and the ones that aren't")
    func vectors() throws {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("store-billed-over-vectors.json"))
        let file = try JSONDecoder().decode(JSONValue.self, from: data)
        let cases = V.rows(V.obj(file)["cases"])
        #expect(cases.count >= 24)
        for row in cases {
            let c = V.obj(row), why = Comment(rawValue: V.str(c["why"]))
            let order = V.obj(c["order"])
            let got = StoreBilledOver.found(order, settings: V.obj(c["settings"]), clients: V.rows(c["clients"]), orders: V.rows(c["orders"]))
            guard case .object(let want)? = c["want"] else { #expect(got == nil, why); continue }
            let found = try #require(got, why)
            #expect(want["platform"] == .string(found.platform), why)
            #expect(want["reported"] == .number(found.reported), why)
            #expect(want["billed"] == .number(found.billed), why)
            #expect(want["over"] == .number(found.over), why)
            #expect(want["invoiced"] == .bool(found.invoiced), why)
            // Checked once, it is never listed again, and nothing else on the job changed.
            var seen = StoreBilledOver.checked(order, nowIso: "2026-12-25T00:00:00.000Z")
            #expect(StoreBilledOver.found(seen, settings: V.obj(c["settings"]), clients: V.rows(c["clients"]), orders: V.rows(c["orders"])) == nil, why)
            #expect(StoreBilledOver.checked(seen, nowIso: "2027-01-01T00:00:00.000Z") == seen, why)
            seen[StoreBilledOver.checkedKey] = nil
            #expect(seen == order, why)
        }
    }

    @Test("two decimals as JavaScript's toFixed writes them")
    func twoPlaces() {
        for (x, want) in [(0.125, 0.13), (0.375, 0.38), (-0.125, -0.13), (1.005, 1.0), (132.25, 132.25), (117.175, 117.17), (0.0, 0.0)] {
            #expect(StoreBilledOver.twoPlaces(x) == want, "\(x)")
        }
        for (x, want) in [(0.0625, 0.063), (12.3456, 12.346), (12.345, 12.345), (1.0005, 1.0), (-0.0625, -0.063)] {
            #expect(StoreBilledOver.toFixed(x, 3) == want, "\(x)")
        }
    }
}
