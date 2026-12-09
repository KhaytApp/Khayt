import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The iPhone runs KhaytCore's `Milestones` (moved from the Mac's KhaytApp,
/// Dec 6) against the same `test/fixtures/milestone-vectors.json` the Mac's
/// KhaytCoreTests runs: a part of a job's price asked for on its own is
/// money, so the phone and the Mac write it by one set of cases.
final class MilestoneVectorTests: XCTestCase {
    private func cases(_ name: String) throws -> [[String: JSONValue]] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/milestone-vectors.json")
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let rows)? = root[name] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    private func s(_ v: JSONValue?) -> String? { if case .string(let x)? = v { return x }; return nil }
    private func n(_ v: JSONValue?) -> Double { if case .number(let x)? = v { return x }; return .nan }

    func testAmount() throws {
        let rows = try cases("amount")
        XCTAssertGreaterThanOrEqual(rows.count, 5)
        for c in rows { XCTAssertEqual(Milestones.amount(percent: n(c["percent"]), of: n(c["price"])), n(c["expect"]), "\(c)") }
    }

    func testRead() throws {
        let rows = try cases("read")
        XCTAssertFalse(rows.isEmpty)
        for c in rows {
            guard case .array(let want)? = c["expect"] else { return XCTFail() }
            let got = Milestones.read(c["order"])
            XCTAssertEqual(got.count, want.count)
            for (g, w) in zip(got, want) {
                guard case .object(let o) = w else { continue }
                XCTAssertEqual(g.id, s(o["id"])); XCTAssertEqual(g.label, s(o["label"]))
                XCTAssertEqual(g.percentage, n(o["percentage"])); XCTAssertEqual(g.amount, n(o["amount"]))
                XCTAssertEqual(g.issuedAt, s(o["issuedAt"])); XCTAssertEqual(g.dueDate, s(o["dueDate"]))
            }
        }
    }

    func testWrites() throws {
        let adding = try cases("adding")
        XCTAssertFalse(adding.isEmpty)
        for c in adding {
            guard case .object(let m)? = c["milestone"], let id = s(m["id"]) else { return XCTFail() }
            let made = Milestone(id: id, label: s(m["label"]) ?? "", percentage: n(m["percentage"]), amount: n(m["amount"]),
                                 issuedAt: s(m["issuedAt"]), dueDate: s(m["dueDate"]))
            XCTAssertEqual(Milestones.adding(made, to: c["order"] ?? .null), c["expect"], s(c["name"]) ?? "")
        }
        for c in try cases("removing") {
            XCTAssertEqual(Milestones.removing(s(c["id"]) ?? "", from: c["order"] ?? .null), c["expect"], s(c["name"]) ?? "")
        }
        for c in try cases("settingDue") {
            XCTAssertEqual(Milestones.settingDue(s(c["id"]) ?? "", to: s(c["day"]), in: c["order"] ?? .null), c["expect"], s(c["name"]) ?? "")
        }
        for c in try cases("stamping") {
            XCTAssertEqual(Milestones.stamping(s(c["id"]) ?? "", on: s(c["day"]) ?? "", in: c["order"] ?? .null), c["expect"], s(c["name"]) ?? "")
        }
    }

    /// Removing a milestone whose proforma went out warns, naming the day.
    func testRemoval() throws {
        let rows = try cases("removal")
        XCTAssertGreaterThanOrEqual(rows.count, 4)
        for c in rows {
            guard case .object(let m)? = c["milestone"], let id = s(m["id"]) else { return XCTFail() }
            let made = Milestone(id: id, label: s(m["label"]) ?? "", percentage: n(m["percentage"]), amount: n(m["amount"]),
                                 issuedAt: s(m["issuedAt"]), dueDate: s(m["dueDate"]))
            let want: Milestones.Removal
            if case .object(let w)? = c["expect"], let day = s(w["warn"]) { want = .warn(issuedAt: day) } else { want = .allowed }
            XCTAssertEqual(Milestones.removal(made), want, s(c["name"]) ?? "")
        }
    }
}
