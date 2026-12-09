import Foundation
import Testing
@testable import KhaytCore

/// `Milestones` against `test/fixtures/milestone-vectors.json`: the same file
/// the iPhone's `MilestoneVectorTests` runs. Milestones are money (a part of
/// the price asked for on its own), so both apps are held to one set of cases.
struct MilestoneVectorTests {

    static func fixture() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/milestone-vectors.json")
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return o
    }

    static func cases(_ name: String) throws -> [[String: JSONValue]] {
        guard case .array(let rows)? = try fixture()[name] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    static func string(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func number(_ v: JSONValue?) -> Double { if case .number(let n)? = v { return n }; return .nan }

    static func milestone(_ v: JSONValue?) -> Milestone? {
        guard case .object(let o)? = v, let id = string(o["id"]) else { return nil }
        return Milestone(id: id, label: string(o["label"]) ?? "", percentage: number(o["percentage"]),
                         amount: number(o["amount"]), issuedAt: string(o["issuedAt"]), dueDate: string(o["dueDate"]))
    }

    @Test func amount() throws {
        let rows = try Self.cases("amount")
        #expect(rows.count >= 5)
        for c in rows {
            #expect(Milestones.amount(percent: Self.number(c["percent"]), of: Self.number(c["price"])) == Self.number(c["expect"]),
                    "\(c)")
        }
    }

    @Test func read() throws {
        for c in try Self.cases("read") {
            guard case .array(let want)? = c["expect"] else { Issue.record("expect"); continue }
            let got = Milestones.read(c["order"])
            #expect(got.count == want.count, "\(Self.string(c["name"]) ?? "")")
            for (g, w) in zip(got, want) {
                guard case .object(let o) = w else { continue }
                #expect(g.id == Self.string(o["id"]))
                #expect(g.label == Self.string(o["label"]))
                #expect(g.percentage == Self.number(o["percentage"]))
                #expect(g.amount == Self.number(o["amount"]))
                #expect(g.issuedAt == Self.string(o["issuedAt"]))
                #expect(g.dueDate == Self.string(o["dueDate"]))
            }
        }
    }

    @Test func writes() throws {
        for c in try Self.cases("adding") {
            let m = try #require(Self.milestone(c["milestone"]))
            #expect(Milestones.adding(m, to: c["order"] ?? .null) == c["expect"], "\(Self.string(c["name"]) ?? "")")
        }
        for c in try Self.cases("removing") {
            #expect(Milestones.removing(Self.string(c["id"]) ?? "", from: c["order"] ?? .null) == c["expect"],
                    "\(Self.string(c["name"]) ?? "")")
        }
        for c in try Self.cases("settingDue") {
            #expect(Milestones.settingDue(Self.string(c["id"]) ?? "", to: Self.string(c["day"]), in: c["order"] ?? .null) == c["expect"],
                    "\(Self.string(c["name"]) ?? "")")
        }
        for c in try Self.cases("stamping") {
            #expect(Milestones.stamping(Self.string(c["id"]) ?? "", on: Self.string(c["day"]) ?? "", in: c["order"] ?? .null) == c["expect"],
                    "\(Self.string(c["name"]) ?? "")")
        }
    }

    /// Removing a milestone whose proforma went out warns, naming the day.
    @Test func removal() throws {
        let rows = try Self.cases("removal")
        #expect(rows.count >= 4)
        for c in rows {
            let made = try #require(Self.milestone(c["milestone"]))
            var want = Milestones.Removal.allowed
            if case .object(let w)? = c["expect"], let day = Self.string(w["warn"]) { want = .warn(issuedAt: day) }
            #expect(Milestones.removal(made) == want, "\(Self.string(c["name"]) ?? "")")
        }
    }
}
