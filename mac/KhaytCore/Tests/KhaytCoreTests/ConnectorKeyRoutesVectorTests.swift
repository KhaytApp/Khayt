import Foundation
import Testing
@testable import KhaytCore

/// `ConnectorKeyRoutes` against `test/fixtures/connector-key-routes-vectors.json`
/// — the `<host> secret:<name>` routes `lib/plugin-manifest.js routesOf` finds.
/// If this fails, "What it sends" on the Mac names different keys than the
/// lib grants: the finding, not the test.
struct ConnectorKeyRoutesVectorTests {

    struct Case: Decodable { let name: String; let manifest: JSONValue; let routes: [ConnectorKeyRoutes.Route] }
    struct Vectors: Decodable { let cases: [Case] }

    @Test("every shared case: the same keys to the same hosts, in the same order")
    func routesAgree() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/connector-key-routes-vectors.json")
        let cases = try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: url)).cases
        #expect(cases.count >= 9)
        for c in cases {
            #expect(ConnectorKeyRoutes.of(c.manifest) == c.routes, "\(c.name)")
        }
    }
}
