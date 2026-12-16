import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// POST /api/store/deltas on both hosts (parity item 10): the Mac's rules held to the vectors the
/// desktop's lib/lan-store-deltas.js is held to.
///
/// - `test/fixtures/phone-writable-vectors.json`: the collections a phone writes (`LanServer.phoneWritable`)
///   and the ledger among them.
/// - `test/fixtures/stale-replacements-vectors.json`: what an older phone's stale write replaced, kept
///   as a loss (`SyncLosses.staleReplacements`).
struct StoreDeltasVectorTests {

    static func fixture(_ name: String) throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/\(name)")
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return o
    }

    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    static func strings(_ v: JSONValue?) -> [String] {
        guard case .array(let a)? = v else { return [] }
        return a.compactMap { if case .string(let s) = $0 { return s }; return nil }
    }

    @Test("phoneWritable is the shared set, and nothing the vectors name as not writable")
    func phoneWritable() throws {
        let f = try Self.fixture("phone-writable-vectors.json")
        #expect(LanServer.phoneWritable == Set(Self.strings(f["writable"])))
        let ledger = Set(Self.strings(f["ledger"]))
        #expect(ledger == ["stockMoves", "stockSuperseded"])
        #expect(ledger.isSubset(of: LanServer.phoneWritable))
        let not = Self.strings(f["notWritable"])
        #expect(not.count >= 10)
        for c in not { #expect(!LanServer.phoneWritable.contains(c), "\(c)") }
    }

    @Test("staleReplacements: every case of the shared vectors")
    func staleReplacements() throws {
        let f = try Self.fixture("stale-replacements-vectors.json")
        guard case .array(let cases)? = f["cases"] else { Issue.record("no cases"); return }
        #expect(cases.count >= 10)
        for case .object(let c) in cases {
            let name: String = { if case .string(let s)? = c["name"] { return s }; return "" }()
            let got = SyncLosses.staleReplacements(before: Self.obj(c["before"]), after: Self.obj(c["after"]),
                                                   payload: Self.obj(c["payload"]), already: Set(Self.strings(c["already"])))
            guard case .array(let want)? = c["expect"] else { Issue.record("\(name): no expect"); continue }
            #expect(got.count == want.count, "\(name)")
            for (g, w) in zip(got, want) {
                let w = Self.obj(w)
                #expect(w["kind"] == .string(g.kind.rawValue), "\(name)")
                #expect(w["collection"] == .string(g.collection), "\(name)")
                #expect(w["recordId"] == .string(g.recordId), "\(name)")
                #expect(w["record"] == g.record, "\(name)")
            }
        }
    }
}
