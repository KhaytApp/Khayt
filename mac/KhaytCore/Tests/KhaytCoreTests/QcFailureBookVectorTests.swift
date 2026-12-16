import Foundation
import Testing
@testable import KhaytCore

/// The Swift half of `test/fixtures/qc-fail-costing-vectors.json`: KhaytCore
/// `QcFailureBook.failedCosting` (moved from the Mac app, Dec 16, so the iPhone
/// runs it too) on every case's inputs, against the costing the desktop's
/// `renderer/waste.js failedCostingFor` builds. Each costing is then costed by
/// the engine's REAL QC failure (`KhaytEngine.recordQcFailure`, the script the
/// Mac records with, its own settings fallback included), and the waste row it
/// writes is held to what the desktop's `attachFailedCost` wrote. No divergences
/// remain (Turki, Dec 16). The desktop half is test/qc-fail-costing-vectors.test.js.
@Suite struct QcFailureBookVectorTests {
    static let repo = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()

    static let cases: [[String: JSONValue]] = {
        guard let data = try? Data(contentsOf: repo.appending(path: "test/fixtures/qc-fail-costing-vectors.json")),
              case .object(let root)? = try? JSONValue.decode(JSONValue.self, from: data),
              case .array(let list)? = root["cases"] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }()

    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    static func arr(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func num(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }

    /// The Mac's costing for one case, as `Shop.failedCosting(order:...)` hands it
    /// in: the machine's last end as this device saw it, and KhaytCore's own
    /// match of it to THIS job (`failedCosting(…lastEnds:…)`). The printer's
    /// status now (`live`) is never handed in.
    static func macCosting(_ c: [String: JSONValue]) throws -> JSONValue {
        let input = obj(c["input"])
        let order = obj(input["order"])
        var lastEnds: [String: QcFailureBook.LastEnd] = [:]
        if case .object(let e)? = input["ended"], case .string(let machineId)? = order["machineId"] {
            let orderId: String? = { if case .string(let s)? = e["orderId"] { return s }; return nil }()
            lastEnds[machineId] = .init(orderId: orderId, end: .init(durationS: num(e["durationS"]), progress: num(e["progress"])))
        }
        var attempt: KhaytEngine.EnergyReading?
        if case .object? = input["attempt"], let a = input["attempt"] {
            attempt = try JSONDecoder().decode(KhaytEngine.EnergyReading.self, from: JSONEncoder().encode(a))
        }
        return QcFailureBook.failedCosting(order: order, machines: arr(input["machines"]),
                                           settings: obj(input["settings"]), lastEnds: lastEnds,
                                           attempt: attempt, inspected: input["inspected"] == .bool(true))
    }

    static let attachedKeys = ["costMaterial", "costMachine", "costPower", "costFull",
                               "failedHours", "hoursSource", "powerSource", "energyWh"]

    @Test func theFixtureIsThere() {
        #expect(Self.cases.count == 14)
        #expect(Self.cases.allSatisfy { $0["divergence"] == nil && $0["mac"] == nil }, "no divergences remain")
    }

    @Test(arguments: 0..<14) func theMovedSwiftCostsEachCase(_ k: Int) async throws {
        try #require(k < Self.cases.count)
        let c = Self.cases[k]
        let name: String = { if case .string(let n)? = c["name"] { return n }; return "?" }()
        let input = Self.obj(c["input"])
        let costing = try Self.macCosting(c)
        #expect(costing == c["costing"], "\(name)")

        // Costed through the engine's REAL path for each: an inspected print
        // through the QC failure (`recordQcFailure`, as Shop.recordQcFailure);
        // a stopped one through the waste log (`newWasteEntry`, as
        // Shop.logWaste). No grams typed, so the material is 0 and only the
        // machine and the electricity are left to agree on.
        let engine = try KhaytEngine()
        let waste: JSONValue
        if input["inspected"] == .bool(true) {
            waste = try await engine.recordQcFailure(
                order: input["order"] ?? .null, failureType: "other", severity: "major", reason: "",
                weight: 0, inspector: nil, inventory: [], now: Date(timeIntervalSince1970: 1_797_400_000),
                wasteId: "W-1", defaultReason: "", settings: Self.obj(input["settings"]),
                machines: Self.arr(input["machines"]), today: "2026-12-16", costing: costing).waste
        } else {
            let jobId = Self.obj(input["order"])["id"] ?? .null
            let made = try await engine.newWasteEntry(
                ["material": .string("PLA"), "weight": .number(0), "cost": .number(0),
                 "orderId": jobId, "deduct": .bool(false)],
                id: "W-1", today: "2026-12-16", inventory: [], order: input["order"], costing: costing,
                settings: Self.obj(input["settings"]), machines: Self.arr(input["machines"]))
            waste = made.entry ?? .null
        }
        let row = Self.obj(waste)
        var attached: [String: JSONValue] = [:]
        for key in Self.attachedKeys { if let v = row[key] { attached[key] = v } }
        #expect(JSONValue.object(attached) == c["attached"], "\(name)")
    }

    /// The failure's write: the order, the waste row on top, then only the
    /// spools that changed, each stamped, in that order (the Mac's Undo is
    /// built from this list).
    @Test func theWriteTouchesWhatChangedInOrder() {
        let order: JSONValue = .object(["id": .string("J-1"), "status": .string("qc"), "rev": .number(1)])
        let spoolA: JSONValue = .object(["id": .string("S-1"), "weight": .number(800), "rev": .number(2)])
        let spoolB: JSONValue = .object(["id": .string("S-2"), "weight": .number(500), "rev": .number(5)])
        var root: [String: JSONValue] = [
            "printLog": .array([order]), "inventory": .array([spoolA, spoolB]),
            "wasteLog": .array([.object(["id": .string("W-old")])]),
        ]
        let failed: JSONValue = .object(["id": .string("J-1"), "status": .string("qc"), "qcStatus": .string("failed"), "rev": .number(1)])
        let drawn: JSONValue = .object(["id": .string("S-1"), "weight": .number(760), "rev": .number(2)])
        let changes = QcFailureBook.writeFailure(&root, order: failed, waste: .object(["id": .string("W-new")]),
                                                 inventory: [drawn, spoolB], ordersBefore: [order],
                                                 shelfBefore: [spoolA, spoolB])
        let kinds = changes.map { change -> String in
            switch change {
            case .edited(let c, let id, _, _): return "\(c):\(id)"
            case .created(let c, let id): return "new \(c):\(id)"
            }
        }
        #expect(kinds == ["printLog:J-1", "new wasteLog:W-new", "inventory:S-1"], "S-2 did not change: not stamped")
        #expect(Self.arr(root["wasteLog"]).map { Self.obj($0)["id"] } == [.string("W-new"), .string("W-old")])
        if case .edited(_, _, _, let now) = changes[0] { #expect(now["rev"] != .number(1), "stamped") }
        #expect(Self.obj(Self.arr(root["inventory"])[1]) == Self.obj(spoolB), "an unchanged spool is left byte for byte")
    }

    /// The meter attempt is spent only when the costing took it.
    @Test func theAttemptIsSpentOnlyWhenUsed() {
        let reading = KhaytEngine.EnergyReading(wh: 310, coveredS: 3300, spanS: 3400, coverage: 0.97, samples: 55, gaps: 1)
        #expect(QcFailureBook.usesAttempt(order: ["actualEnergyWh": .number(900)], attempt: reading, inspected: true) == false)
        #expect(QcFailureBook.usesAttempt(order: [:], attempt: reading, inspected: true))
        #expect(QcFailureBook.usesAttempt(order: ["actualEnergyWh": .number(900)], attempt: reading, inspected: false))
        #expect(QcFailureBook.usesAttempt(order: [:], attempt: nil, inspected: true) == false)
    }
}
