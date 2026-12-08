import Foundation
import Testing
@testable import KhaytCore

/// A camera address carrying credentials is refused on the Mac in every form a
/// URL parser reads as credentials (`http:///user:pw@host`, `http:\\user@host`),
/// as lib/webcam.js decides: test/fixtures/webcam-userinfo-vectors.json through
/// the engine (Fable on #3158).
struct WebcamUserinfoTests {
    @Test("every vector: refused or kept, and normalised, as the shared rule says")
    func vectors() async throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/webcam-userinfo-vectors.json")
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let rows)? = root["vectors"], let api = root["printerApi"] else {
            Issue.record("no vectors"); return
        }
        #expect(rows.count >= 11)
        let engine = try KhaytEngine()
        for case .object(let v) in rows {
            let input = JSSemantics.text(v["input"])
            let out = try await engine.normalizeWebcamUrl(input, printerApi: api)
            #expect(out == JSSemantics.text(v["normalized"]), Comment(rawValue: "\(input) -> \(out)"))
            #expect(out.isEmpty == (v["credentials"] == .bool(true)), Comment(rawValue: input))
        }
    }
}
