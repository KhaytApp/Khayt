import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/spool-price-vectors.json` and `reprice-rates-vectors.json`: a spool without a
/// price writes none on a part and is named, and a Recalculate costs the rates a job never saved.
struct SpoolPriceVectorTests {
    typealias V = DuplicateJobVectorTests

    static func file(_ name: String) throws -> [String: JSONValue] {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture(name))
        return V.obj(try JSONDecoder().decode(JSONValue.self, from: data))
    }

    @Test("what choosing a spool writes, and the spools without a price by name")
    func spools() throws {
        let file = try Self.file("spool-price-vectors.json")
        let spools = V.rows(file["spools"]).map { V.obj($0) }, parts = V.rows(file["parts"]).map { V.obj($0) }
        #expect(spools.count >= 5 && parts.count >= 10)
        for c in spools {
            #expect(PrintRates.spoolPrice(V.obj(c["spool"]), settings: V.obj(c["settings"])) == V.obj(c["want"]),
                    "\(V.str(c["why"]))")
        }
        for c in parts {
            #expect(PrintRates.unpricedSpools(V.rows(c["parts"]), inventory: V.rows(file["inventory"]), settings: [:])
                    == V.rows(c["want"]).map { V.str($0) }, "\(V.str(c["why"]))")
        }
    }

    /// The shared rule, and the native calculator's second colour: the same price per gram.
    @Test("one gram of a spool: its price without the tax the shop gets back, over its size")
    func grams() throws {
        let rows = V.rows(try Self.file("spool-price-vectors.json")["grams"]).map { V.obj($0) }
        #expect(rows.count >= 5)
        for c in rows {
            guard case .number(let want)? = c["want"] else { Issue.record("no want"); continue }
            let spool = V.obj(c["spool"]), settings = V.obj(c["settings"]), why = V.str(c["why"])
            #expect(abs(PrintRates.gramPrice(spool, settings: settings) - want) < 1e-9, "\(why)")
            func n(_ key: String) -> Double? { if case .number(let v)? = spool[key] { v } else { nil } }
            let net = CalculatorPart.netCost(paid: n("cost"), vatAmount: n("vatAmount"),
                                             reclaims: !OrderFiguresRule.profileFromSettings(settings).rates.isEmpty)
            let second = CalculatorPart.Spool(id: "S", material: "PLA", cost: net, spoolWeight: n("spoolWeight"), color: nil)
            let first = CalculatorPart.Spool(id: "F", material: "PLA", cost: 0, spoolWeight: 1000, color: nil)
            let part = V.obj(CalculatorPart.input(lines: [.init(spool: first, grams: 10), .init(spool: second, grams: 20)],
                                                  purge: 0, hours: 1, qty: 1))
            guard case .number(let cost)? = part["spoolCost"] else { Issue.record("no cost"); continue }
            #expect(abs(cost - want * 20) < 1e-9, "\(why)")
        }
        // A size of 0 is not one gram.
        let none = CalculatorPart.Spool(id: "Z", material: "PLA", cost: 50, spoolWeight: 0, color: nil)
        var part: [String: JSONValue] = [:]
        CalculatorPart.put(none, on: &part, was: [:])
        #expect(part["spoolWeight"] == .number(1000))
    }

    @Test("choosing a spool: its price, else the one the part says for that same spool, never a 0 made up")
    func put() {
        let bare = CalculatorPart.Spool(id: "B", material: "PLA", cost: nil, spoolWeight: 1000, color: nil)
        let zero = CalculatorPart.Spool(id: "B", material: "PLA", cost: 0, spoolWeight: 1000, color: nil)
        let priced = CalculatorPart.Spool(id: "P", material: "PLA", cost: 90, spoolWeight: 1000, color: nil)
        let had: [String: JSONValue] = ["filamentId": .string("P"), "spoolCost": .number(70), "spoolWeight": .number(500)]
        for spool in [bare, zero] {
            var part = had
            CalculatorPart.put(spool, on: &part, was: had)
            #expect(part["filamentId"] == .string("B") && part["spoolCost"] == nil && part["spoolWeight"] == nil)
        }
        var part = had
        CalculatorPart.put(priced, on: &part, was: had)
        #expect(part["spoolCost"] == .number(90) && part["spoolWeight"] == .number(1000))
        // The desktop's first-colour price stays with its spool, and goes with another.
        let main = had.merging(["mainSpoolCost": .number(70), "mainSpoolWeight": .number(500)]) { $1 }
        part = main
        CalculatorPart.put(priced, on: &part, was: main)
        #expect(part["mainSpoolCost"] == .number(70))
        CalculatorPart.put(bare, on: &part, was: main)
        #expect(part["mainSpoolCost"] == nil && part["mainSpoolWeight"] == nil)
        let free: [String: JSONValue] = ["filamentId": .string("B"), "spoolCost": .number(0), "spoolWeight": .number(1000)]
        part = free
        CalculatorPart.put(bare, on: &part, was: free)
        #expect(part == free.merging(["material": .string("PLA")]) { $1 })
    }

    static func book(_ c: [String: JSONValue]) -> KhaytEngine.RepriceBook? {
        guard case .object(let shelf)? = c["shelf"] else { return nil }
        return .init(inventory: V.rows(shelf["inventory"]), consumables: V.rows(shelf["consumables"]),
                     products: V.rows(c["products"]))
    }

    static func reprice(_ c: [String: JSONValue], order: JSONValue, engine: KhaytEngine) async throws -> KhaytEngine.JobEditResult {
        try await engine.applyJobEdit(order: order, fields: ["reprice": .object([:])], settings: V.obj(c["settings"]),
                                      priceSeenOk: true, repriceBook: book(c),
                                      now: Date(timeIntervalSince1970: 1_798_000_000), editId: "E", priceId: "R")
    }

    @Test("Recalculate: the missing rates are filled and named, and a second one fills nothing")
    func recalculate() async throws {
        let file = try Self.file("reprice-rates-vectors.json"), engine = try KhaytEngine()
        let cases = V.rows(file["cases"]).map { V.obj($0) }
        #expect(cases.count >= 24)
        for c in cases {
            let why = V.str(c["why"]), want = V.obj(c["want"])
            let r = try await Self.reprice(c, order: c["order"] ?? .null, engine: engine)
            let order = V.obj(r.order)
            #expect(r.ok, "\(why)")
            #expect(abs((V.num(order["price"]) ?? -1) - (V.num(want["price"]) ?? -2)) < 0.005, "\(why)")
            #expect((r.ratesFilled ?? []) == V.rows(want["filled"]).map { V.str($0) }, "\(why)")
            // As the desktop's own test: said only where the vector says it.
            if c["kept"] != nil { #expect((r.costKept ?? []) == V.rows(c["kept"]).map { V.str($0) }, "\(why)") }
            for (part, cost) in zip(V.rows(order["parts"]).map { V.obj($0) }, V.rows(want["costs"])) {
                guard let cost = V.num(cost) else { continue }
                #expect(abs((V.num(part["baseCost"]) ?? -1) - cost) < 0.0001, "\(why)")
            }
            let again = try await Self.reprice(c, order: r.order, engine: engine)
            #expect(again.ratesFilled == nil, "\(why)")
        }
    }

    @Test("an order with a line nothing prices is not recalculated, and nothing is written")
    func refused() async throws {
        let file = try Self.file("reprice-rates-vectors.json"), engine = try KhaytEngine()
        let cases = V.rows(file["refused"]).map { V.obj($0) }
        #expect(cases.count >= 4)
        for c in cases {
            let order = c["order"] ?? .null, r = try await Self.reprice(c, order: order, engine: engine)
            #expect(!r.ok && r.reason == "lines_unpriced" && r.order == order, "\(V.str(c["why"]))")
            #expect((r.parts ?? []) == V.rows(c["want"]).map { V.str($0) }, "\(V.str(c["why"]))")
        }
    }
}
