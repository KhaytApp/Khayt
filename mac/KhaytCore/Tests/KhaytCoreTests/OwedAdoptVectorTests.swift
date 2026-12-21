import Testing
import Foundation
@testable import KhaytCore

/// `OwedAdopt` against test/fixtures/order-adopt-vectors.json, the file
/// lib/order-new.js is held to (test/order-adopt.test.js), case by case as that test
/// runs it. The number itself is the one rule (`KhaytEngine.ensureInvoiceNumber`
/// with adopt), as on the desktop.
struct OwedAdoptVectorTests {

    static let file: [String: JSONValue] = {
        guard let data = try? Data(contentsOf: InvoiceNumberOwedVectorTests.repo
            .appending(path: "test/fixtures/order-adopt-vectors.json")),
              case .object(let root)? = try? JSONValue.decode(JSONValue.self, from: data) else { return [:] }
        return root
    }()

    static func section(_ name: String) -> [[String: JSONValue]] {
        guard case .array(let list)? = file[name] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func book(_ v: JSONValue?) -> [String: JSONValue]? { if case .object(let o)? = v { return o }; return nil }
    /// `new Date(v.now)`, as the JS test reads it: a time, or none.
    static func now(_ v: JSONValue?) -> Double? { OwedAdopt.isoMs(v) }
    static func linked(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func numberer(_ engine: KhaytEngine) -> InvoiceNumberOwed.Numberer {
        { order, settings, year, orders, clients in
            try await engine.ensureInvoiceNumber(order: order, settings: settings, year: year, orders: orders,
                                                 clients: clients, adopt: true)
        }
    }

    @Test func theFileIsTheOneLibIsHeldTo() {
        #expect(Self.section("isoMs").count == 28)
        #expect(Self.section("dateMs").count == 9)
        #expect(Self.section("markSeen").count == 6)
        #expect(Self.section("adoptable").count == 12)
        #expect(Self.section("adopt").count == 10)
    }

    @Test func timesAreReadByHand() {
        for v in Self.section("isoMs") {
            let want: Double? = { if case .number(let n)? = v["expect"] { return n }; return nil }()
            #expect(OwedAdopt.isoMs(v["input"]) == want, Comment(rawValue: "\(String(describing: v["input"]))"))
        }
        for v in Self.section("dateMs") {
            let want: Double? = { if case .number(let n)? = v["expect"] { return n }; return nil }()
            #expect(OwedAdopt.dateMs(v["input"]) == want, Comment(rawValue: "\(String(describing: v["input"]))"))
        }
        #expect(OwedAdopt.isoString(1797681600123) == "2026-12-19T12:00:00.123Z")
        #expect(OwedAdopt.isoString(951782400000) == "2000-02-29T00:00:00.000Z")
    }

    @Test func markSeen() {
        for v in Self.section("markSeen") {
            let name = Self.str(v["name"]) ?? "?"
            let got = OwedAdopt.markSeen(OwedAdopt.seenRecord(v["seen"]), book: Self.book(v["book"]),
                                         me: Self.str(v["self"]), now: Self.now(v["now"]))
            guard case .object(let e)? = v["expect"] else { Issue.record("\(name): no expect"); continue }
            #expect(got.seen == OwedAdopt.seenRecord(e["seen"]), Comment(rawValue: name))
            #expect(got.changed == (e["changed"] == .bool(true)), Comment(rawValue: name))
        }
    }

    @Test func adoptable() {
        for v in Self.section("adoptable") {
            let name = Self.str(v["name"]) ?? "?"
            let rows = OwedAdopt.adoptable(Self.book(v["book"]), me: Self.str(v["self"]), now: Self.now(v["now"]),
                                           seen: OwedAdopt.seenRecord(v["seen"]), linked: Self.linked(v["linked"]))
            #expect(JSONValue.array(rows.map(\.json)) == v["expect"], Comment(rawValue: name))
        }
    }

    @Test func adopt() async throws {
        let engine = try KhaytEngine()
        for v in Self.section("adopt") {
            let name = Self.str(v["name"]) ?? "?"
            guard var book = Self.book(v["book"]), case .object(let e)? = v["expect"],
                  case .number(let year)? = v["year"] else { Issue.record("\(name): malformed"); continue }
            let ids: [String] = { if case .array(let a)? = v["ids"] { return a.compactMap(Self.str) }; return [] }()
            let given = try await OwedAdopt.adopt(&book, me: Self.str(v["self"]), computer: Self.str(v["computer"]) ?? "",
                                                  ids: ids, year: Int(year), now: Self.now(v["now"]),
                                                  seen: OwedAdopt.seenRecord(v["seen"]), number: Self.numberer(engine))
            let want = { () -> [OwedAdopt.Given] in
                guard case .array(let a)? = e["given"] else { return [] }
                return a.compactMap { g in
                    guard case .object(let o) = g, let id = Self.str(o["id"]), let n = Self.str(o["number"]) else { return nil }
                    return OwedAdopt.Given(id: id, number: n)
                }
            }()
            #expect(given == want, Comment(rawValue: name))
            // The log as the JS test projects it.
            var log: [JSONValue] = []
            if case .array(let l)? = book["printLog"] {
                for case .object(let o) in l {
                    let num: JSONValue = { () -> JSONValue in
                        if case .string(let s)? = o["invoiceNumber"], !s.isEmpty { return .string(s) }
                        return .null
                    }()
                    let num2: JSONValue = { () -> JSONValue in
                        if case .string(let s)? = o["invoiceNum"], !s.isEmpty { return .string(s) }
                        return .null
                    }()
                    log.append(.object(["id": o["id"] ?? .null, "invoiceNumber": num, "invoiceNum": num2,
                                        "numberOwed": o["numberOwed"] ?? .null,
                                        "numberedOnArrival": .bool(o["numberedOnArrival"] == .bool(true))]))
                }
            }
            #expect(JSONValue.array(log) == e["log"], Comment(rawValue: name))
            if case .object(let s)? = book["settings"] {
                #expect(s["invNumNext"] == e["invNumNext"], Comment(rawValue: name))
            }
        }
    }

    /// What `adoptable` offers is what `adopt` numbers: the ask and the run agree.
    @Test func theAskAndTheRunAgree() async throws {
        let engine = try KhaytEngine()
        for v in Self.section("adoptable") {
            guard let base = Self.book(v["book"]), let me = Self.str(v["self"]), let now = Self.now(v["now"]) else { continue }
            let seen = OwedAdopt.seenRecord(v["seen"])
            for row in OwedAdopt.adoptable(base, me: me, now: now, seen: seen, linked: []) {
                var book = base
                book["clients"] = .array([])
                let given = try await OwedAdopt.adopt(&book, me: me, computer: row.computer, ids: row.readyIds, year: 2026,
                                                      now: now, seen: seen, number: Self.numberer(engine))
                #expect(given.map(\.id) == row.readyIds, Comment(rawValue: (Self.str(v["name"]) ?? "?") + " " + row.computer))
            }
        }
    }
}
