import Foundation
import Testing
@testable import KhaytCore

/// `PaymentPlanRules.dueRows` and `overBilled` against
/// `test/fixtures/plan-chase-vectors.json` (`scripts/write-plan-chase-vectors.js`,
/// #3216, money fuzz p2): a plan is chased only as far as the job still owes,
/// and never on a voided or cancelled job. The vectors carry what the job owes
/// (`owes`, lib's owedNow with the whole book), so the rule is proved here on
/// its own; the phone proves its own owedNow against the same file.
struct PlanChaseVectorTests {

    typealias R = PaymentPlanRules
    typealias V = PaymentPlanRulesVectorTests

    static let root: [String: JSONValue] = {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/plan-chase-vectors.json")
        guard let data = try? Data(contentsOf: url),
              case .object(let o)? = try? JSONValue.decode(JSONValue.self, from: data) else { return [:] }
        return o
    }()

    static var cases: [[String: JSONValue]] { V.arr(root["cases"]).map { V.obj($0) } }

    /// The planned job of a case (`N`).
    static func job(_ c: [String: JSONValue]) -> [String: JSONValue] {
        V.arr(c["book"]).map { V.obj($0) }.first { $0["id"] == .string("N") } ?? [:]
    }

    /// lib's `digitsFor(job, ctx)`: the case's shop settings.
    static func places(_ c: [String: JSONValue]) -> Int {
        R.digitsFor(job(c), settings: V.obj(c["settings"]), clients: [])
    }

    @Test func theVectorsAreThere() {
        #expect(Self.cases.count >= 8)
        #expect(Self.cases.contains { V.str($0["name"]) == "p2_carry_leaves_300" })
    }

    @Test func dueRowsChasesOnlyWhatIsStillOwed() {
        var checked = 0
        for c in Self.cases {
            let name = V.str(c["name"]) ?? "?"
            let today = V.str(c["today"]) ?? ""
            for said in V.arr(c["said"]).map({ V.obj($0) }) where said["op"] == .string("due") {
                let owes = V.num(said["owes"]) ?? -1
                let ids = R.dueRows(Self.job(c), today: today, owedNow: owes, places: Self.places(c)).map { V.obj($0)["id"] ?? .null }
                #expect(ids == V.arr(said["due"]), "\(name)")
                checked += 1
            }
        }
        #expect(checked >= 7)
    }

    @Test func withoutTheBookEveryOpenDueRowAsBefore() {
        // lib's dueRows without ctx: no owedNow walk, but still never a frozen job.
        for c in Self.cases {
            let name = V.str(c["name"]) ?? "?"
            let job = Self.job(c)
            let all = R.dueRows(job, today: V.str(c["today"]) ?? "", owedNow: nil, places: Self.places(c))
            if R.planFrozen(job) != nil { #expect(all.isEmpty, "\(name)") } else { #expect(!all.isEmpty, "\(name)") }
        }
    }

    @Test func overBilledMatchesEveryVector() {
        var checked = 0
        for c in Self.cases {
            let name = V.str(c["name"]) ?? "?"
            let said = V.arr(c["said"]).map { V.obj($0) }
            // overBilled follows a `due` op on the same untouched book: its `owes` is the job's.
            guard let over = said.first(where: { $0["op"] == .string("overBilled") }),
                  let owes = said.first(where: { $0["op"] == .string("due") }).flatMap({ V.num($0["owes"]) }) else { continue }
            let want = V.arr(over["over"]).map { V.obj($0) }
            let got = R.overBilled(Self.job(c), owedNow: owes)
            #expect((got == nil) == want.isEmpty, "\(name)")
            if let w = want.first { #expect(got == V.num(w["over"]), "\(name)"); #expect(V.num(w["owed"]) == owes, "\(name)") }
            checked += 1
        }
        #expect(checked >= 5)
    }
}
