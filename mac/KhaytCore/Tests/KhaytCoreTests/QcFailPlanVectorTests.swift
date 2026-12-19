import Foundation
import Testing
@testable import KhaytCore

/// `QcFailureBook.plan`, the rule of the Mac's `POST /api/orders/:id/qc-fail`,
/// answers every case of `test/fixtures/qc-fail-route-vectors.json` as
/// `lib/qc-failure.js plan` does (the desktop reads the same file). The file
/// is read where it stands, never copied.
@Suite struct QcFailPlanVectorTests {

    static let repo = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()

    struct Input: Decodable, Sendable {
        let order: JSONValue?
        let body: JSONValue?
        let settings: JSONValue?
        let gate: JSONValue?
        /// The book's active operator ids, when the case names them (#3460, L3).
        let roster: [String]?
    }
    struct Case: Decodable, Sendable { let name: String; let input: Input; let expected: JSONValue }
    struct File: Decodable { let cases: [Case] }

    static func object(_ v: JSONValue?) -> [String: JSONValue] {
        if case .object(let o)? = v { return o }
        return [:]
    }

    static let cases: [Case] = {
        guard let data = try? Data(contentsOf: repo.appending(path: "test/fixtures/qc-fail-route-vectors.json")),
              let file = try? JSONDecoder().decode(File.self, from: data) else { return [] }
        return file.cases
    }()

    /// The vector's gate, as the route's status rule would answer.
    static func gate(_ g: JSONValue?) -> QcFailureBook.GateAnswer {
        guard case .object(let o)? = g else { return .init(ok: true) }
        var code: String?
        var params: [String: JSONValue]?
        if case .object(let block)? = o["block"] {
            if case .string(let c)? = block["code"] { code = c }
            if case .object(let p)? = block["params"] { params = p }
        }
        return .init(ok: o["ok"] == .bool(true), code: code, params: params)
    }

    /// The answer in the vectors' own shape.
    static func shaped(_ r: Result<QcFailureBook.Planned, QcFailureBook.PlanRefusal>) -> JSONValue {
        switch r {
        case .success(let p):
            let f = p.failure
            return .object([
                "ok": .bool(true), "ending": .string(p.ending.rawValue),
                "failure": .object([
                    "failureType": .string(f.failureType), "severity": .string(f.severity),
                    "reason": .string(f.reason), "weight": .number(f.weight),
                    "inspector": f.inspector.map(JSONValue.string) ?? .null,
                ]),
            ])
        case .failure(let n):
            var o: [String: JSONValue] = ["ok": .bool(false), "status": .number(Double(n.status)), "code": .string(n.code)]
            if let params = n.params { o["params"] = .object(params) }
            return .object(o)
        }
    }

    @Test("the vectors are there, with refusals and both endings")
    func loaded() {
        #expect(Self.cases.count >= 57)
        #expect(Self.cases.contains { Self.object($0.expected)["ok"] == .bool(false) })
        #expect(Self.cases.contains { Self.object($0.expected)["ending"] == .string("requeue") })
    }

    @Test("every case answers as lib/qc-failure.js plan")
    func everyCase() {
        for c in Self.cases {
            let settings: [String: JSONValue] = Self.object(c.input.settings)
            let got = QcFailureBook.plan(order: c.input.order, body: c.input.body, settings: settings,
                                         roster: c.input.roster, gate: { _ in Self.gate(c.input.gate) })
            #expect(Self.shaped(got) == c.expected, "\(c.name)")
        }
    }
}
