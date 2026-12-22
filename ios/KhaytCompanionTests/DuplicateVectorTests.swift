import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The phone's half of `POST /api/orders/:id/duplicate`, against the desk's
/// own vectors (test/fixtures/duplicate-job-vectors.json, #3373): who is
/// offered the copy, the body the phone sends (or refuses to send), and what
/// it makes of the host's answer. API-token cases are the host's alone.
final class DuplicateVectorTests: XCTestCase {

    private struct Case {
        let name: String
        let role: String
        let body: [String: JSONValue]
        let status: Int
        let scope: String
        let allowed: Bool
        let answer: Data
        let answerObject: [String: JSONValue]
    }

    private func cases() throws -> [Case] {
        let url = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/duplicate-job-vectors.json")
        let root = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url))
        guard case .object(let r) = root, case .array(let rows)? = r["cases"] else { throw XCTSkip("no cases") }
        var out: [Case] = []
        for case .object(let c) in rows where c["viaToken"] != .bool(true) {
            guard case .string(let name)? = c["name"], case .string(let role)? = c["role"],
                  case .object(let body)? = c["body"], case .object(let e)? = c["expect"],
                  case .number(let status)? = e["status"], case .string(let scope)? = e["scope"],
                  case .bool(let allowed)? = e["allowed"], case .object(let answer)? = e["body"] else {
                XCTFail("a case the test cannot read"); continue
            }
            out.append(Case(name: name, role: role, body: body, status: Int(status), scope: scope, allowed: allowed,
                            answer: try JSONEncoder().encode(JSONValue.object(answer)), answerObject: answer))
        }
        XCTAssertGreaterThanOrEqual(out.count, 28, "the vectors went missing")
        return out
    }

    private func text(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }

    /// The menu offers Duplicate exactly where the host would let this role
    /// make the copy: `quote:write` for a quote's copy, else `orders:write`.
    func testTheRoleRuleIsTheHosts() throws {
        for c in try cases() {
            XCTAssertEqual(DeviceRole.allows(c.role, c.scope), c.allowed, "\(c.name): \(c.role) on \(c.scope)")
        }
    }

    /// The three fields the phone may set: it sends what the host takes, and
    /// refuses locally, with the host's own reason, what the host refuses.
    func testTheBodyIsTheHostsRule() throws {
        let local = ["bad_project": DuplicateAsk.Problem.badProject, "bad_due": .badDue,
                     "quote_has_no_due": .quoteHasNoDue]
        for c in try cases() {
            // A price, or `__proto__`: a Change cannot hold them (bad_field is the host's guard).
            let keys = Set(c.body.keys)
            guard keys.isSubset(of: ["project", "dueDate", "machineId"]) else { continue }
            let change = DuplicateAsk.Change(project: text(c.body["project"]), dueDate: text(c.body["dueDate"]),
                                             machineId: text(c.body["machineId"]))
            let isQuote = c.scope == "quote:write"
            let code = text(c.answerObject["code"])
            if let code, let problem = local[code] {
                XCTAssertThrowsError(try DuplicateAsk.body(change, isQuote: isQuote), c.name) {
                    XCTAssertEqual($0 as? DuplicateAsk.Problem, problem, c.name)
                }
                continue
            }
            let sent = try DuplicateAsk.body(change, isQuote: isQuote)
            if c.status == 201, case .object(let order)? = c.answerObject["order"], c.body["project"] != nil {
                // The name the phone sends is the name the copy gets (vector 28).
                XCTAssertEqual(sent["project"], order["project"], c.name)
            }
            XCTAssertEqual(Set(sent.keys), keys, c.name)
        }
    }

    /// A signed 201 is the copy; every refusal is said in its own words, never
    /// the catch-all.
    func testEveryAnswerIsRead() throws {
        let catchAll = L10n.tr("dup.refused")
        for c in try cases() where c.allowed {
            let outcome = DuplicateAsk.outcome(status: c.status, body: c.answer, verified: true, retryAfter: nil)
            if c.status == 201 {
                guard case .made(let made) = outcome, case .object(let order)? = c.answerObject["order"] else {
                    XCTFail("\(c.name): \(outcome)"); continue
                }
                XCTAssertEqual(made.id, text(order["id"]), c.name)
                XCTAssertEqual(made.duplicateOf, text(c.answerObject["duplicateOf"]), c.name)
                if case .number(let p)? = order["price"] { XCTAssertEqual(made.price, p, c.name) }
            } else {
                guard case .refused(let words) = outcome else { XCTFail("\(c.name): \(outcome)"); continue }
                XCTAssertNotEqual(words, catchAll, c.name)
                XCTAssertFalse(words.isEmpty, c.name)
            }
        }
    }
}
