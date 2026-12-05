import Foundation
import Testing
@testable import KhaytCore

/// The Mac's Swift `ImportPlanner` against `test/fixtures/import-grouping-vectors.json`,
/// the plans `lib/import-grouping.js` makes (written by
/// `scripts/import-grouping-vectors.js`, held by `test/import-grouping.test.js`).
///
/// The whole plan is compared, field by field: a port that grouped right and
/// named wrong, or put a note in the wrong list, fails here, not in a shop.
struct ImportPlannerVectorTests {

    struct Count: Decodable { let choices: [String: String]; let n: Int }
    struct Case: Decodable {
        let name: String
        let files: [ImportPlanner.File]
        let plan: ImportPlanner.Plan
        let counts: [Count]?
    }
    struct Key: Decodable { let root: String; let names: [String]; let key: String }
    struct Vectors: Decodable { let cases: [Case]; let choiceKeys: [Key] }

    static func vectors() throws -> Vectors {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()   // …/Tests/KhaytCoreTests
            .deletingLastPathComponent()   // …/Tests
            .deletingLastPathComponent()   // …/KhaytCore
            .deletingLastPathComponent()   // …/mac
            .deletingLastPathComponent()   // the repository root
            .appending(path: "test/fixtures/import-grouping-vectors.json")
        return try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: url))
    }

    @Test("every shared case plans exactly as the desktop's rule does")
    func plansAgree() throws {
        let cases = try Self.vectors().cases
        #expect(cases.count >= 14)
        for c in cases {
            let got = ImportPlanner.plan(c.files)
            #expect(got.groups.count == c.plan.groups.count, "\(c.name): group count")
            for (g, want) in zip(got.groups, c.plan.groups) {
                #expect(g == want, "\(c.name): group \(want.key)")
            }
            #expect(got.leftInFolder == c.plan.leftInFolder, "\(c.name): left in folder")
            #expect(got.needsReview == c.plan.needsReview, "\(c.name): needs review")
            #expect(got.modelCount == c.plan.modelCount, "\(c.name): model count")
            for k in c.counts ?? [] {
                #expect(ImportPlanner.modelCount(got, choices: k.choices) == k.n, "\(c.name): count with \(k.choices)")
            }
        }
    }

    @Test("a remembered answer's key is the desktop's key, Arabic names included")
    func choiceKeysAgree() throws {
        for k in try Self.vectors().choiceKeys {
            #expect(ImportPlanner.choiceKey(root: k.root, names: k.names) == k.key, "\(k.root) \(k.names)")
        }
    }

    @Test("the plan encodes with groupPath null, as the lib's JSON does")
    func encodesNullGroupPath() throws {
        let plan = ImportPlanner.plan([.init(path: "Downloads/benchy.stl", size: 1)])
        let text = String(decoding: try JSONEncoder().encode(plan), as: UTF8.self)
        #expect(text.contains("\"groupPath\":null"))
    }
}
