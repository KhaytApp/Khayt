import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The moved U1 that was never offered (Nov 27 run): Baby U1 took a new lease,
/// .74 → .77, while Big U1 kept answering at .56. Both report the Klipper
/// hostname "lava". The bytes are the printers' own replies (trimmed to what
/// identity reads; no public address): `test/fixtures/u1-moved-*.json`.
///
/// This runs the Mac's own path — `identifySweep`, `readSweepIdentity`, the
/// rule, `offerable` — with the cache in the shape `PrinterWatch` writes for a
/// printer that stopped answering. It offers the move: the rule and its Swift
/// glue are not where the run lost it. What the search does next time is in
/// its log (`moved-printers`, counts only).
@MainActor
struct PrinterMovedReproTests {

    static func swept(_ host: String, info: String, sysinfo: String, engine: KhaytEngine) async throws -> JSONValue {
        guard case .object(let body) = try CameraDiscoveryTests.fixture(info),
              var record = try await engine.identifySweep(type: "moonraker", host: host, status: 200, body: .object(body))
        else { throw CocoaError(.fileReadCorruptFile) }
        let id = try await engine.readSweepIdentity(type: "moonraker", body: try CameraDiscoveryTests.fixture(sysinfo))
        guard case .object(var r) = record, !id.isEmpty else { return record }
        r["serial"] = .string(id.serial)
        r["serials"] = .array(id.serials.map(JSONValue.string))
        r["mac"] = .string(id.mac)
        r["macs"] = .array(id.macs.map(JSONValue.string))
        record = .object(r)
        return record
    }

    static let machines: [JSONValue] = [
        .object(["id": .string("MACH-big"), "name": .string("Big U1"), "printerApi": .object([
            "type": .string("moonraker"), "host": .string("192.168.68.56"), "port": .number(7125),
            "serial": .string("8110026000000002TB02"), "mac": .string("02:00:00:00:b0:02")])]),
        .object(["id": .string("MCH-baby"), "name": .string("Baby U1"), "printerApi": .object([
            "type": .string("moonraker"), "host": .string("192.168.68.74"), "port": .number(7125),
            "serial": .string("8110026000000001TB01"), "mac": .string("02:00:00:00:b0:01")])]),
    ]

    /// As `PrinterWatch.statusCache` writes them: a live printer, and one that
    /// stopped answering several polls ago.
    static let cache: [String: JSONValue] = [
        "MACH-big": .object(["state": .string("standby"), "progress": .number(0), "filename": .string(""),
                             "lastUpdated": .number(1_790_000_000_000)]),
        "MCH-baby": .object(["state": .string("offline"), "error": .string("no answer"),
                             "consecutiveFailures": .number(5), "lastUpdated": .number(1_790_000_000_000)]),
    ]

    @Test("two U1s both called lava: the quiet one is offered at its new address, by its network card")
    func offered() async throws {
        let engine = try KhaytEngine()
        let baby = try await Self.swept("192.168.68.77", info: "u1-moved-77-info.json",
                                        sysinfo: "u1-moved-77-sysinfo.json", engine: engine)
        let big = try await Self.swept("192.168.68.56", info: "u1-moved-56-info.json",
                                       sysinfo: "u1-moved-56-sysinfo.json", engine: engine)
        // Both say "lava": the name ties, the identities do not.
        guard case .object(let b) = baby, case .object(let g) = big else { Issue.record("not records"); return }
        #expect(b["name"] == g["name"])
        #expect(b["serial"] != g["serial"])

        for order in [[baby, big], [big, baby]] {
            let moves = try await engine.planRelocations(machines: Self.machines, discovered: order, statusCache: Self.cache)
            let offers = Shop.offerable(moves, dismissed: [])
            #expect(offers.count == 1, "one offer, whichever answered first")
            let move = try #require(offers.first)
            #expect(move.machineId == "MCH-baby")
            #expect(move.to == "192.168.68.77")
            #expect(move.confidence == "mac")
            #expect(move.serial == "8110026000000001TB01")
        }
    }

    @Test("a sweep for a quiet Moonraker printer sends the Moonraker probe only")
    func probesForTheMissing() async throws {
        let engine = try KhaytEngine()
        let all = try await engine.sweepProbes()
        #expect(all.count > 1)
        #expect(PrinterSweep.probes(all, for: ["moonraker"]).map(\.type) == ["moonraker"])
        #expect(PrinterSweep.probes(all, for: ["Moonraker"]).count == 1, "the book's spelling is not the rule's")
        #expect(PrinterSweep.probes(all, for: nil).count == all.count)
        #expect(PrinterSweep.probes(all, for: []).count == all.count, "no type known: ask as before")
    }

    @Test("the search neither connects to a printer to resolve it nor hides a failed plan")
    func noConnectionNoSilence() {
        let finder = MenuCoverageTests.source("PrinterFinder.swift")
        #expect(!finder.contains("NWConnection("), "resolving a U1 opened a socket to its MQTT port, 1884")
        #expect(finder.contains("DNSServiceResolve("))
        let moved = MenuCoverageTests.source("Shop+PrinterMoved.swift")
        #expect(!moved.contains("try? await engine.planRelocations"), "a thrown plan read as 'nothing moved'")
        #expect(moved.contains("skip: answeringMachineHosts()"))
        #expect(moved.contains("types: offlineMachineTypes()"))
        let manual = MenuCoverageTests.source("Shop+Printers.swift")
        #expect(manual.contains("PrinterSweep.identified(value"), "Find moved printers asks announced printers who they are")
    }
}
