import Foundation
import Testing
@testable import KhaytCore

/// An API token cannot move a job into or out of quote on the Mac either: the
/// shared rule (lib/lan-rest.js orderPatch, `ctx.viaToken`) through the Mac's
/// engine, every story in test/fixtures/token-quote-move-vectors.json.
struct TokenQuoteMoveTests {
    @Test("every vector: refused for a token, allowed otherwise")
    func vectors() async throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/token-quote-move-vectors.json")
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let rows)? = root["vectors"] else { Issue.record("no vectors"); return }
        #expect(rows.count >= 5)
        let engine = try KhaytEngine()
        for case .object(let v) in rows {
            let name = JSSemantics.text(v["name"])
            var job: [String: JSONValue] = ["id": .string("J1"), "project": .string("Lamp"), "status": v["from"] ?? .null,
                                            "price": .number(500), "paidAmount": .number(0), "date": .string("2026-12-01")]
            // A held quote's own fields (hasQuote, quoteAcceptedAt), as the vector gives them.
            if case .object(let extra)? = v["extra"] { job.merge(extra) { _, new in new } }
            let store: JSONValue = .object([
                "settings": .object(["currency": .string("SAR"), "invoicePrefix": .string("INV-")]),
                "printLog": .array([.object(job)]),
                "clients": .array([]),
            ])
            var ctx: [String: JSONValue] = ["nowMs": .number(1_796_731_200_000)]
            if v["viaToken"] == .bool(true) { ctx["viaToken"] = .bool(true) }
            let out = try await engine.lanRest("orderPatch", store: store,
                                               args: [.string("J1"), .object(["status": v["to"] ?? .null]), .object(ctx)])
            #expect(Double(out.status) == (v["status"].flatMap { if case .number(let n) = $0 { return n }; return nil } ?? -1),
                    Comment(rawValue: "\(name): \(out.status)"))
        }
    }
}
