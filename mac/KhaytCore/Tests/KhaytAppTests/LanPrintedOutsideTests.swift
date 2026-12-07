import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// "Printed outside Khayt" from a phone (page 29, frame 6): the phone cannot
/// reach a printer, so the Mac reads its history for it. `GET
/// /api/machines/:id/history` and `POST /api/orders/:id/printed-outside`, as
/// `lib/lan-server.js` serves them, with the rules in `lib/lan-rest.js`.
@MainActor
struct LanPrintedOutsideTests {

    static let machineId = "MACH-po"
    static let jobId = "ORD-po"

    /// A bench whose book has a Klipper printer and an open job, and whose
    /// printer history holds one completed print with a time-lapse and one
    /// cancelled print.
    static func bench() async throws -> LanServerTests.Bench {
        let bench = try await PhoneRolesTests.bench()
        var machines: [JSONValue] = []
        if case .array(let had)? = bench.book.value["machines"] { machines = had }
        machines.append(.object(["id": .string(machineId), "name": .string("Baby U1"), "status": .string("idle"),
                                 "printerApi": .object(["type": .string("moonraker"), "host": .string("192.168.1.40"),
                                                        "port": .number(7125)])]))
        bench.book.value["machines"] = .array(machines)
        bench.book.put(["id": .string(jobId), "project": .string("Sphere bolt"), "status": .string("printing"),
                        "price": .number(40), "parts": .array([])])
        bench.outside.prints = .array([
            .object(["id": .string("00004F"), "filename": .string("SB_SPHERE_BOLT.gcode"), "status": .string("completed"),
                     "endedAt": .number(1_790_000_000), "seconds": .number(1080),
                     "lapse": .object(["video": .string("SB_SPHERE_BOLT_20261128.mp4"), "cover": .null,
                                       "bytes": .number(34_000_000)])]),
            .object(["id": .string("00004E"), "filename": .string("Gold_Whip.gcode"), "status": .string("cancelled"),
                     "endedAt": .number(1_789_990_000), "seconds": .number(180), "lapse": .null]),
        ])
        return bench
    }

    static func job(_ bench: LanServerTests.Bench) -> [String: JSONValue]? {
        guard case .array(let log)? = bench.book.value["printLog"] else { return nil }
        for row in log { if case .object(let o) = row, o["id"] == .string(jobId) { return o } }
        return nil
    }

    static func json(_ o: [String: Any]) -> Data { (try? JSONSerialization.data(withJSONObject: o)) ?? Data() }

    @Test("the paths")
    func paths() {
        #expect(LanServer.historyPath("/api/machines/M1/history") == "M1")
        #expect(LanServer.historyPath("/api/machines//history") == nil)
        #expect(LanServer.historyPath("/api/machines/M1") == nil)
        #expect(LanServer.printedOutsidePath("/api/orders/O1/printed-outside") == "O1")
        #expect(LanServer.printedOutsidePath("/api/orders/O1/approve") == nil)
    }

    @Test("the PIN alone is refused on both, and the printer is never asked")
    func pinIsNotEnough() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let pin = ["x-khayt-pin": PhoneRolesTests.pin]
        let read = try await bench.get("/api/machines/\(Self.machineId)/history", headers: pin)
        #expect(read.status == 403 && read.text.contains("device-key-required"))
        let keep = try await bench.post("/api/orders/\(Self.jobId)/printed-outside",
                                        json: #"{"machineId":"MACH-po","historyId":"00004F"}"#, headers: pin)
        #expect(keep.status == 403 && keep.text.contains("device-key-required"))
        #expect(bench.outside.calls.isEmpty)
    }

    @Test("a phone reads the history: ended prints, each time-lapse by its size only")
    func history() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let phone = try PhoneRolesTests.codePaired(bench.devices, role: "owner")
        let (status, json) = try await PhoneRolesTests.status(bench, phone, "GET", "/api/machines/\(Self.machineId)/history")
        #expect(status == 200, Comment(rawValue: "\(json)"))
        let prints = try #require(json["prints"] as? [[String: Any]])
        #expect(prints.map { $0["id"] as? String } == ["00004F", "00004E"])
        #expect((prints[0]["timelapse"] as? [String: Any])?["sizeBytes"] as? Int == 34_000_000)
        #expect(prints[0]["durationS"] as? Int == 1080)
        #expect(prints[1]["timelapse"] is NSNull)
        let raw = String(decoding: Self.json(json), as: UTF8.self)
        #expect(!raw.contains(".mp4"), "a time-lapse's NAME never reaches the phone")
        #expect(bench.outside.calls == [Self.machineId])
    }

    @Test("a printer that keeps no history, or is unknown, is refused before it is asked")
    func refusedFirst() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let phone = try PhoneRolesTests.codePaired(bench.devices, role: "owner")
        let other = try #require(bench.shop.machines.first { $0.printerApi?.type != "moonraker" })
        let (noHistory, said) = try await PhoneRolesTests.status(bench, phone, "GET", "/api/machines/\(other.id)/history")
        #expect(noHistory == 409 && said["code"] as? String == "no-history")
        let (missing, _) = try await PhoneRolesTests.status(bench, phone, "GET", "/api/machines/NOPE/history")
        #expect(missing == 404)
        let (badFinish, _) = try await PhoneRolesTests.status(
            bench, phone, "POST", "/api/orders/\(Self.jobId)/printed-outside",
            body: Self.json(["machineId": Self.machineId, "historyId": "00004F", "finish": "yes"]))
        #expect(badFinish == 400)
        #expect(bench.outside.calls.isEmpty, "no printer was asked for a refusal")
    }

    @Test("keeping a print writes the printer and its time-lapse; a print not in the history is refused")
    func keep() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let phone = try PhoneRolesTests.codePaired(bench.devices, role: "owner")
        let path = "/api/orders/\(Self.jobId)/printed-outside"
        let (gone, said) = try await PhoneRolesTests.status(
            bench, phone, "POST", path, body: Self.json(["machineId": Self.machineId, "historyId": "NOPE"]))
        #expect(gone == 409 && said["code"] as? String == "not-in-history")
        #expect(Self.job(bench)?["machineId"] == nil, "nothing written")

        let (status, json) = try await PhoneRolesTests.status(
            bench, phone, "POST", path, body: Self.json(["machineId": Self.machineId, "historyId": "00004F", "finish": false]))
        #expect(status == 200, Comment(rawValue: "\(json)"))
        #expect(json["timelapseKept"] as? Bool == true)
        let job = try #require(Self.job(bench))
        #expect(job["machineId"] == .string(Self.machineId))
        guard case .object(let lapse)? = job["printerTimelapse"] else { Issue.record("no time-lapse"); return }
        #expect(lapse["video"] == .string("SB_SPHERE_BOLT_20261128.mp4"), "matched HERE, never sent by the phone")
        #expect(job["status"] == .string("printing"), "finish: false leaves the status")
    }

    @Test("with finish, the job is moved to Completed by this Mac's own move")
    func finish() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let phone = try PhoneRolesTests.codePaired(bench.devices, role: "owner")
        let (status, json) = try await PhoneRolesTests.status(
            bench, phone, "POST", "/api/orders/\(Self.jobId)/printed-outside",
            body: Self.json(["machineId": Self.machineId, "historyId": "00004E", "finish": true]))
        #expect(status == 200, Comment(rawValue: "\(json)"))
        let job = try #require(Self.job(bench))
        #expect(job["status"] == .string("completed"))
        #expect(job["machineId"] == .string(Self.machineId))
        #expect(job["printerTimelapse"] == nil, "a cancelled print has no time-lapse to keep")
        #expect(json["timelapseKept"] as? Bool == false)
    }

    @Test("a printer that does not answer is 502, and nothing is written")
    func unreadable() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        bench.outside.fails = true
        let phone = try PhoneRolesTests.codePaired(bench.devices, role: "owner")
        let (read, said) = try await PhoneRolesTests.status(bench, phone, "GET", "/api/machines/\(Self.machineId)/history")
        #expect(read == 502 && said["code"] as? String == "printer-unreadable")
        // A fixed sentence: the printer's own error text never reaches the phone.
        #expect(said["error"] as? String == "Could not read the printer's history.")
        let (keep, _) = try await PhoneRolesTests.status(
            bench, phone, "POST", "/api/orders/\(Self.jobId)/printed-outside",
            body: Self.json(["machineId": Self.machineId, "historyId": "00004F"]))
        #expect(keep == 502)
        #expect(Self.job(bench)?["machineId"] == nil)
    }

    @Test("a viewer's phone may read the history but not keep a print")
    func roles() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let viewer = try PhoneRolesTests.codePaired(bench.devices, role: "viewer", name: "V")
        let (read, _) = try await PhoneRolesTests.status(bench, viewer, "GET", "/api/machines/\(Self.machineId)/history")
        #expect(read == 200)
        let (keep, said) = try await PhoneRolesTests.status(
            bench, viewer, "POST", "/api/orders/\(Self.jobId)/printed-outside",
            body: Self.json(["machineId": Self.machineId, "historyId": "00004F"]))
        #expect(keep == 403 && said["required"] as? String == "orders:write")
    }
}
