import Foundation
import Testing
@testable import KhaytCore

/// The Swift half of `test/fixtures/qc-fail-costing-vectors.json`: KhaytCore
/// `QcFailureBook.failedCosting` (moved from the Mac app, Dec 16, so the iPhone
/// runs it too) on every case's inputs, against the costing the desktop's
/// `renderer/waste.js failedCostingFor` builds — or, in the three NAMED
/// divergences, the Mac's own recorded costing. Each costing is then costed by
/// the engine's own `lib/failed-print-cost.js` (`breakdown`) and held to the
/// recorded figures. The desktop half is test/qc-fail-costing-vectors.test.js.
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

    /// The Mac's costing for one case, as `Shop.failedCosting(order:...)` hands it
    /// in: the finish seam only when the last print on the machine was THIS job's.
    static func macCosting(_ c: [String: JSONValue]) throws -> JSONValue {
        let input = obj(c["input"])
        let order = obj(input["order"])
        var ended: QcFailureBook.PrintEnd?
        if case .object(let e)? = input["ended"], e["orderId"] == order["id"] {
            if case .number(let s)? = e["durationS"] { ended = .init(durationS: s) } else { ended = .init(durationS: nil) }
        }
        var attempt: KhaytEngine.EnergyReading?
        if case .object? = input["attempt"], let a = input["attempt"] {
            attempt = try JSONDecoder().decode(KhaytEngine.EnergyReading.self, from: JSONEncoder().encode(a))
        }
        return QcFailureBook.failedCosting(order: order, machines: arr(input["machines"]),
                                           settings: obj(input["settings"]), ended: ended,
                                           live: input["live"] == .null ? nil : input["live"],
                                           attempt: attempt, inspected: input["inspected"] == .bool(true))
    }

    @Test func theFixtureIsThere() {
        #expect(Self.cases.count == 13)
        #expect(Self.cases.compactMap { if case .string(let d)? = $0["divergence"] { return d }; return nil }
                == ["blank-elecRate", "progress-source", "blank-machine-id"])
    }

    @Test(arguments: 0..<13) func theMovedSwiftCostsEachCase(_ k: Int) async throws {
        try #require(k < Self.cases.count)
        let c = Self.cases[k]
        let name: String = { if case .string(let n)? = c["name"] { return n }; return "?" }()
        let want = Self.obj(c["mac"]).isEmpty ? Self.obj(c["desktop"]) : Self.obj(c["mac"])
        let costing = try Self.macCosting(c)
        #expect(costing == want["costing"], "\(name)")

        // Costed by the engine's own failed-print-cost.js, as the Mac's recordQcFailure does.
        let engine = try KhaytEngine()
        let cost: JSONValue = try await engine.qcFailVectorCost(order: Self.obj(c["input"])["order"] ?? .null, costing: costing)
        #expect(cost == want["cost"], "\(name)")

        // Agreed cases are the desktop's to the field.
        if Self.obj(c["mac"]).isEmpty { #expect(costing == Self.obj(c["desktop"])["costing"], "\(name)") }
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

extension KhaytEngine {
    /// For the vector test only: lib/failed-print-cost.js `breakdown` on a costing,
    /// with a material cost of 10 — scripts/write-qc-fail-costing-vectors.js does the same.
    func qcFailVectorCost(order: JSONValue, costing: JSONValue) throws -> JSONValue {
        try runtime.call2("""
            (function (o, c) { return KhaytFailedPrintCost.breakdown(o, Object.assign({ materialCost: 10 }, c),
              { machine: c.machine || null, preset: null, settings: c.settings || null }); })(ARG0, ARG1)
            """, [order, costing], as: JSONValue.self)
    }
}
