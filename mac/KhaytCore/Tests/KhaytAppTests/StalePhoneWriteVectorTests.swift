import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// `Shop.staleJobWrites` against `test/fixtures/sync-baserev-vectors.json`,
/// which the desktop lane writes from `lib/sync.js staleDeltas` (#3014). The
/// Mac's check is Swift with no engine call; this file is what holds it to the
/// same answers as the lib, case for case, in the same order and shape the 409
/// reply carries.
struct StalePhoneWriteVectorTests {

    struct Case: Decodable {
        let name: String
        let book: [String: JSONValue]
        let deltas: [JSONValue]
        let tombstones: [JSONValue]?
        let expect: Expect
        struct Expect: Decodable { let stale: [JSONValue]; let refuse: Bool }
    }
    struct Vectors: Decodable { let cases: [Case] }

    @Test("every shared case: the same stale list, in batch order, and the same refuse")
    func agree() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/sync-baserev-vectors.json")
        let cases = try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: url)).cases
        #expect(cases.count >= 24)
        for c in cases {
            let got = Shop.staleJobWrites(["deltas": .array(c.deltas), "tombstones": .array(c.tombstones ?? [])],
                                          root: c.book)
            let asJSON: [JSONValue] = got.map {
                .object(["collection": .string($0.collection), "id": .string($0.id),
                         "baseRev": $0.baseRev, "rev": $0.rev.map(JSONValue.number) ?? .null])
            }
            #expect(asJSON == c.expect.stale, "\(c.name)")
            #expect(!got.isEmpty == c.expect.refuse, "\(c.name): refuse")
        }
    }
}
