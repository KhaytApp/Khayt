import Foundation
import Testing
@testable import KhaytCore

/// `LibraryHealth`'s "Not duplicates" against
/// `test/fixtures/library-not-duplicates-vectors.json`, which
/// `scripts/library-not-duplicates-vectors.js` writes from lib/library-health.js.
struct LibraryNotDuplicatesVectorTests {

    static func cases() throws -> [String: [[String: JSONValue]]] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/library-not-duplicates-vectors.json")
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        guard case .object(let c)? = root["cases"] else { return [:] }
        return c.mapValues { v in
            guard case .array(let a) = v else { return [] }
            return a.compactMap { if case .object(let o) = $0 { return o }; return nil }
        }
    }
    static func str(_ v: JSONValue?) -> String { if case .string(let s)? = v { return s }; return "" }
    static func strings(_ v: JSONValue?) -> [String] {
        guard case .array(let a)? = v else { return [] }
        return a.compactMap { if case .string(let s) = $0 { return s }; return nil }
    }
    static func lists(_ v: JSONValue?) -> [[String]] {
        guard case .array(let a)? = v else { return [] }
        return a.map(strings)
    }
    static func map(_ v: JSONValue?) -> [String: [String]] {
        guard case .object(let o)? = v else { return [:] }
        return o.mapValues(strings)
    }
    static func model(_ v: JSONValue) -> LibraryHealth.Model {
        guard case .object(let o) = v else { return .init(id: "", title: "", presence: .here) }
        return .init(id: str(o["id"]), title: str(o["title"]), presence: .here,
                     contentHash: o["contentHash"].map { str($0) }, geometryKey: o["geometryKey"].map { str($0) },
                     notDuplicateOf: strings(o["notDuplicateOf"]))
    }

    @Test("every shared case agrees with the lib")
    func agree() throws {
        let c = try Self.cases()
        #expect(Set(c.keys) == ["duplicates", "mark", "unmark"], "a rule in the fixture with no Swift beside it")
        for k in c["duplicates"] ?? [] {
            guard case .array(let ms)? = k["models"], case .object(let out)? = k["out"] else { Issue.record("shape"); continue }
            let got = LibraryHealth.duplicates(ms.map(Self.model))
            #expect(got.sameFile == Self.lists(out["sameFile"]) && got.looksSame == Self.lists(out["looksSame"])
                    && got.dismissed == Self.lists(out["dismissed"]), Comment(rawValue: Self.str(k["name"])))
        }
        for k in c["mark"] ?? [] {
            #expect(LibraryHealth.markNotDuplicates(Self.map(k["current"]), Self.strings(k["ids"])) == Self.map(k["out"]),
                    Comment(rawValue: Self.str(k["name"])))
        }
        for k in c["unmark"] ?? [] {
            #expect(LibraryHealth.unmarkNotDuplicates(Self.map(k["current"]), Self.strings(k["ids"])) == Self.map(k["out"]),
                    Comment(rawValue: Self.str(k["name"])))
        }
    }
}
