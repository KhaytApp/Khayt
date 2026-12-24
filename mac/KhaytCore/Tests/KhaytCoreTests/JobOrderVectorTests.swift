import Foundation
import Testing
@testable import KhaytCore

/// The one job order (`JobOrder`) against `test/fixtures/job-order-vectors.json`, which the desktop
/// follows too.
@Suite struct JobOrderVectorTests {

    static func root() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/job-order-vectors.json")
        return try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
    }

    static func object(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    static func array(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func text(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }

    static func machines(_ v: JSONValue?) -> [JobOrder.Machine] {
        array(v).map { JobOrder.Machine(id: text(object($0)["id"]) ?? "", name: text(object($0)["name"])) }
    }

    @Test("every case: the groups, what is next on each printer, who says Urgent")
    func cases() throws {
        let root = try Self.root()
        let cases = Self.array(root["cases"]).map(Self.object)
        #expect(cases.count == 33)
        for c in cases {
            let name = Self.text(c["name"]) ?? "?"
            let zone = try #require(TimeZone(identifier: Self.text(c["zone"]) ?? Self.text(root["zone"]) ?? ""))
            let now = try Date(#require(Self.text(c["now"]) ?? Self.text(root["now"])),
                               strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
            let jobs = Self.array(c["jobs"]).compactMap(JobOrder.Job.init(record:))
            #expect(jobs.count == Self.array(c["jobs"]).count, "\(name): a record was not read")
            let rows = JobOrder.arranged(jobs, now: now, zone: zone)
            let want = Self.object(c["want"])
            for group in JobOrder.Group.allCases {
                #expect(rows.filter { $0.group == group }.map(\.job.id)
                        == Self.array(Self.object(want["groups"])[group.rawValue]).compactMap(Self.text),
                        "\(name): \(group.rawValue)")
            }
            #expect(rows.filter(\.saysUrgent).map(\.job.id) == Self.array(want["saysUrgent"]).compactMap(Self.text), "\(name)")
            let machines = Self.machines(c["machines"] ?? root["machines"])
            #expect(machines.count == Self.object(want["next"]).count, "\(name): a printer without an answer")
            for m in machines {
                #expect(JobOrder.next(on: m, among: machines, in: rows)?.id == Self.text(Self.object(want["next"])[m.id]),
                        "\(name): next on \(m.id)")
            }
        }
    }

    @Test("days: leap years, a time with no zone, an offset, and what is no day")
    func days() throws {
        var riyadh = Calendar(identifier: .gregorian)
        riyadh.timeZone = try #require(TimeZone(identifier: "Asia/Riyadh"))
        let want: [(String, Int?)] = [
            ("2028-02-29", 20280229), ("2026-02-29", nil), ("2100-02-29", nil), ("2026-13-01", nil), ("2026-00-10", nil),
            ("2026-12-28T23:30:00", 20261228), ("2026-12-28T23:30:00Z", 20261229), ("2026-12-28T23:30:00.250Z", 20261229),
            ("2026-12-28T01:30:00+03:00", 20261228), ("2026-12-28T23:30Z", 20261229), ("2026-12-28T23:30+03:00", 20261228), ("2026-12-28T10:00", 20261228),
            ("2026-12-28T00:30:00-11:30", 20261228), ("2026-12-31T22:00:00Z", 20270101),
            ("2026-12-28T", nil), ("2026-12-28Tjunk", nil), ("2026-12-28T99:99", nil), ("2026-12-28T10:00:00 PM", nil),
            ("2026-12-28T23:30:00.000 UTC", nil), ("2026-12-28T23:30:00+03", nil), ("2026-12-28t23:30:00Z", nil),
            ("2026-12-28T10:00:00.", nil), ("2026-12-28T10:00:00ZZ", nil), ("2026-02-31T10:00:00Z", nil),
            ("2026-12-28 10:00", nil), ("28/12/2026", nil), ("2026-12-2", nil), ("", nil),
        ]
        for (text, day) in want { #expect(JobOrder.day(text, riyadh) == day, "\(text)") }
        #expect(JobOrder.day(nil, riyadh) == nil)
    }

    @Test("a board's columns: quotes, finished and voided jobs in the same order; only waiting ones wait")
    func everyJob() throws {
        func job(_ id: String, _ status: String?, _ level: JobOrder.Level = .normal, due: String? = nil, voided: Bool = false) -> JobOrder.Job {
            .init(id: id, status: status, level: level, due: due, made: nil, machineId: nil, machineName: nil, voided: voided)
        }
        let jobs = [job("quote", "quote", due: "2026-12-30"), job("done", "completed", due: "2026-12-20"),
                    job("void", "pending", due: "2026-12-26", voided: true), job("rush", "quote", .urgent, due: "2026-12-31"),
                    job("new", nil), job("held", "on_hold"), job("queued", "queued")]
        let now = try Date("2026-12-24T09:00:00Z", strategy: Date.ISO8601FormatStyle())
        let zone = try #require(TimeZone(identifier: "Asia/Riyadh"))
        #expect(JobOrder.arranged(jobs, now: now, zone: zone, openOnly: false).map(\.job.id)
                == ["done", "rush", "void", "quote", "held", "new", "queued"])
        #expect(JobOrder.arranged(jobs, now: now, zone: zone).map(\.job.id) == ["held", "new", "queued"])
        #expect(jobs.filter(\.waits).map(\.id) == ["new", "queued"])
    }

    @Test("ids written as numbers, and one id twice")
    func ids() throws {
        let job = try #require(JobOrder.Job(record: .object(["id": .number(123), "machineId": .number(7)])))
        #expect(job.id == "123" && job.machineId == "7")
        let twice = ["m2", "m1"].map { JobOrder.Job(id: "a", status: nil, level: .normal, due: nil, made: nil, machineId: $0, machineName: nil) }
        #expect(JobOrder.arranged(twice, now: Date(), zone: .gmt).map(\.job.machineId) == ["m2", "m1"])
    }

    @Test("a record without an id is not a job")
    func noID() {
        #expect(JobOrder.Job(record: .object(["status": .string("pending")])) == nil)
        #expect(JobOrder.Job(record: .string("x")) == nil)
    }
}
