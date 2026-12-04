import Foundation
import Testing
@testable import KhaytCore

/// The bundled `lib/import-grouping.js` gives the Mac the same answers as the
/// desktop (`test/import-grouping.test.js`, the six shapes from Turki's
/// Downloads). A few of the same vectors, through the real engine.
@Suite("Import grouping through the engine")
struct ImportGroupingTests {
    func f(_ path: String, _ size: Double = 100_000) -> KhaytEngine.ImportFile { .init(path: path, size: size) }

    @Test("a 60-part print in STLs/ with renders and a note is ONE model")
    func charmander() async throws {
        let engine = try KhaytEngine()
        var files = ["tongue", "nail1", "leg_cut", "arm_left", "head"].map { f("Life Size Charmander/STLs/Charmander_\($0).stl") }
        files += [f("Life Size Charmander/Renders/front.jpg"), f("Life Size Charmander/We updated the STLs.txt", 2048),
                  f("Life Size Charmander/Assembly guide.pdf", 840_000)]
        let plan = try await engine.importPlan(files)
        #expect(plan.groups.count == 1)
        let g = try #require(plan.groups.first)
        #expect(g.name == "Life Size Charmander" && g.kind == "parts" && g.confidence == "sure")
        #expect(g.files.count == 5 && g.pictures.count == 1)
        #expect(g.notes == ["Life Size Charmander/We updated the STLs.txt"])
        #expect(g.leftInFolder == ["Life Size Charmander/Assembly guide.pdf"])
        #expect(plan.needsReview && plan.modelCount == 1)
    }

    @Test("a collection, an unsure pack and the live count")
    func collectionAndPack() async throws {
        let engine = try KhaytEngine()
        let plan = try await engine.importPlan([
            f("Gridcube Accessories/Hinged Grid Cube/Hinged_Grid_Cube.stl"),
            f("Gridcube Accessories/Pegboard/Pegboard.stl"),
            f("Keychain Pack/falcon.stl"), f("Keychain Pack/camel.stl"), f("Keychain Pack/palm.stl"),
        ])
        let grid = plan.groups.filter { $0.groupPath == "Gridcube Accessories" }
        #expect(grid.count == 2)
        let pack = try #require(plan.groups.first { $0.unit == "Keychain Pack" })
        #expect(pack.confidence == "unsure")
        // Unsure is Keep separate: 2 + 3.
        #expect(plan.modelCount == 5)
        #expect(try await engine.importModelCount(plan, choices: [pack.key: "combine"]) == 3)
    }

    @Test("loose files in Downloads need no review")
    func loose() async throws {
        let engine = try KhaytEngine()
        let plan = try await engine.importPlan([f("Downloads/benchy.stl"), f("Downloads/vase.3mf")])
        #expect(!plan.needsReview && plan.modelCount == 2)
        let a = try await engine.importChoiceKey(root: "/x/Gojo", names: ["head.stl", "body.stl"])
        #expect(a == (try await engine.importChoiceKey(root: "/x/Gojo", names: ["body.stl", "head.stl"])))
    }
}
