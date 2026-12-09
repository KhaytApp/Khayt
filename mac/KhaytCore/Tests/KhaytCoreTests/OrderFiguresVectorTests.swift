import Foundation
import Testing
@testable import KhaytCore

/// #3134: each job's money figures are worked out natively (`OrderFiguresRule`), and every one of
/// them is the very double the engine's JavaScript returned, case for case
/// (test/fixtures/order-figures-vectors.json, written from lib by scripts/write-order-figures-vectors.js).
struct OrderFiguresVectorTests {
    static func vectors() throws -> [JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/order-figures-vectors.json")
        guard case .object(let v) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let cases)? = v["cases"] else { return [] }
        return cases
    }
    static func list(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }

    @Test("every case: the same figures, bit for bit, through the native rule and through the engine")
    func everyCase() async throws {
        let cases = try Self.vectors()
        #expect(cases.count >= 13)
        let engine = try KhaytEngine()
        var jobs = 0
        for c in cases {
            let o = Self.obj(c)
            let name = Comment(rawValue: JSSemantics.text(o["name"]))
            let book = Self.list(o["orders"])
            let rows = o["rows"] == .null || o["rows"] == nil ? book : Self.list(o["rows"])
            let settings = Self.obj(o["settings"]), clients = Self.list(o["clients"])
            let native = try OrderFiguresRule.figures(rows, settings: settings, clients: clients, book: book)
            let viaEngine = try await engine.orderFigures(rows, settings: settings, clients: clients, orders: book)
            let want = Self.obj(o["expect"])
            #expect(Set(native.keys) == Set(want.keys), name)
            for (id, w) in want {
                let f = try #require(native[id], name)
                let e = Self.obj(w)
                let label = Comment(rawValue: "\(JSSemantics.text(o["name"])) · \(id)")
                // Exact equality: the figures are compared as the doubles the JavaScript produced.
                #expect(f.billed == JSSemantics.number(e["billed"]), label)
                #expect(f.net == JSSemantics.number(e["net"]), label)
                #expect(f.tax == JSSemantics.number(e["tax"]), label)
                #expect(f.owed == JSSemantics.number(e["owed"]), label)
                #expect(f.due == JSSemantics.number(e["due"]), label)
                #expect(f.earned == JSSemantics.number(e["earned"]), label)
                #expect(f.cost == JSSemantics.number(e["cost"]), label)
                #expect(f.costWithoutOverhead == JSSemantics.number(e["costWithoutOverhead"]), label)
                #expect(f.fx == JSSemantics.number(e["fx"]), label)
                #expect(viaEngine[id] == f, label)
                jobs += 1
            }
        }
        #expect(jobs >= 60)
    }

    @Test("credit notes that are not a list fail the whole call, as the JavaScript's TypeError did")
    func notAList() throws {
        let rows: [JSONValue] = [.object(["id": .string("A"), "price": .number(100), "creditNotes": .string("x")])]
        #expect(throws: OrderFiguresRule.NotAList.self) {
            try OrderFiguresRule.figures(rows, settings: [:], clients: [], book: rows)
        }
    }

    @Test("Math.round's half goes up, and 0.49999999999999994 is 0, as in JavaScript")
    func jsRound() {
        #expect(OrderFiguresRule.jsRound(0.5) == 1)
        #expect(OrderFiguresRule.jsRound(-0.5) == 0)
        #expect(OrderFiguresRule.jsRound(2.5) == 3)
        #expect(OrderFiguresRule.jsRound(-2.5) == -2)
        #expect(OrderFiguresRule.jsRound(0.49999999999999994) == 0)
        #expect(OrderFiguresRule.round2(1.005) == 1.01)
    }
}
