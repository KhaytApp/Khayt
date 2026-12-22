import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/duplicate-job-vectors.json`, which the desktop's rule writes
/// (`scripts/gen-duplicate-job-vectors.js`): another of a job, as `DuplicateJob`
/// builds it in Swift. Every case's copy input, record and answer must be the
/// desktop's, through the one money seam (`KhaytEngine.duplicateMoney`); and
/// the structural steps alone are held again with no engine at all.
struct DuplicateJobVectorTests {

    static func vectors() throws -> [String: JSONValue] {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("duplicate-job-vectors.json"))
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: data) else { return [:] }
        return o
    }

    static func cases(_ v: [String: JSONValue]) -> [[String: JSONValue]] {
        guard case .array(let a)? = v["cases"] else { return [] }
        return a.compactMap { if case .object(let o) = $0 { o } else { nil } }
    }

    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { o } else { [:] } }
    static func str(_ v: JSONValue?) -> String { if case .string(let s)? = v { s } else { "" } }
    static func rows(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { a } else { [] } }
    static func num(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { n } else { nil } }

    static func bytes(_ hex: String) -> [UInt8] {
        var out: [UInt8] = []
        var i = hex.startIndex
        while i < hex.endIndex, let j = hex.index(i, offsetBy: 2, limitedBy: hex.endIndex) {
            if let b = UInt8(hex[i..<j], radix: 16) { out.append(b) }
            i = j
        }
        return out
    }

    /// The book's `newOrder` context, fixed as the generator fixes it.
    static func newOrderBook(_ v: [String: JSONValue]) -> DuplicateJob.NewOrderBook {
        let tokens = obj(v["tokens"])
        return DuplicateJob.NewOrderBook(orders: [], settings: [:], consumables: [], clients: [],
                                         now: Date(timeIntervalSince1970: (num(v["now"]) ?? 0) / 1000),
                                         tracking: bytes(str(tokens["tracking"])),
                                         quoteApproval: bytes(str(tokens["quoteApproval"])),
                                         idTag: bytes(str(tokens["id"])))
    }

    /// The case's body as the phone sends it.
    static func body(_ c: [String: JSONValue]) throws -> Data {
        guard let b = c["body"] else { return Data() }
        return try JSONEncoder().encode(b)
    }

    /// The customer's name the way the vectors' books hold it (`name`).
    static func clientName(_ book: [String: JSONValue]) -> @Sendable (JSONValue) -> String? {
        { id in
            for c in rows(book["clients"]) where obj(c)["id"] == id {
                let n = str(obj(c)["name"])
                return n.isEmpty ? nil : n
            }
            return nil
        }
    }

    static func answer(_ c: [String: JSONValue], _ v: [String: JSONValue],
                       money: DuplicateJob.Money) async throws -> DuplicateJob.Outcome {
        let book = obj(c["book"])
        return try await DuplicateJob.answer(book: book, id: str(c["id"]), body: try body(c),
                                             viaToken: c["viaToken"] == .bool(true),
                                             overheadPerHour: num(c["overheadPerHour"]),
                                             newOrder: newOrderBook(v), clientName: clientName(book), money: money)
    }

    @Test("the file is there and every case is named")
    func shape() throws {
        let v = try Self.vectors()
        let cs = Self.cases(v)
        #expect(cs.count >= 32, "the duplicate vectors lost cases: \(cs.count)")
        for c in cs { #expect(!Self.str(c["name"]).isEmpty) }
    }

    @Test("every case: the same input, record and answer as the desktop's rule")
    func parity() async throws {
        let v = try Self.vectors()
        let engine = try KhaytEngine()
        let money = engine.duplicateMoney
        var checked = 0
        for c in Self.cases(v) {
            let name = Self.str(c["name"])
            let expect = Self.obj(c["expect"])
            let out = try await Self.answer(c, v, money: money)
            #expect(out.status == Int(Self.num(expect["status"]) ?? -1), "\(name): status \(out.status)")
            #expect(out.body == expect["body"], "\(name): body \(out.body)")
            if let order = expect["order"] {
                #expect(out.order == order, "\(name): the record differs")
                if let made = out.order, made != order { Self.differ(name, made, order) }
            }
            // `jobInput` on its own, for every case whose job exists.
            if let wanted = expect["input"] {
                let book = Self.obj(c["book"])
                let original = Self.rows(book["printLog"]).first { Self.obj($0)["id"] == c["id"] } ?? .null
                let input = try await DuplicateJob.jobInput(original, book: .init(book, overheadPerHour: Self.num(c["overheadPerHour"])),
                                                            money: money)
                #expect(JSONValue.object(input) == wanted, "\(name): the copy's input differs")
                if JSONValue.object(input) != wanted { Self.differ(name + " input", .object(input), wanted) }
            }
            checked += 1
        }
        #expect(checked >= 32)
    }

    /// The structural steps with NO engine: the money handed back exactly as
    /// the vector says it came out, for the cases in the shop's own currency.
    @Test("the structural steps alone, with no JavaScript")
    func structure() async throws {
        let v = try Self.vectors()
        var checked = 0
        for c in Self.cases(v) {
            let expect = Self.obj(c["expect"])
            guard case .object(let wanted)? = expect["input"] else { continue }
            let book = Self.obj(c["book"])
            guard let original = Self.rows(book["printLog"]).first(where: { Self.obj($0)["id"] == c["id"] }) else { continue }
            // Only a job in the shop's currency: a converted one is the money's.
            let shopCurrency = Self.str(Self.obj(book["settings"])["currency"])
            let theirs = Self.str(Self.obj(original)["currency"])
            guard theirs.isEmpty || theirs == shopCurrency || shopCurrency.isEmpty else { continue }
            let costs = Self.rows(wanted["parts"]).map { Self.num(Self.obj($0)["baseCost"]) ?? 0 }
            let next = Counter()
            let money = DuplicateJob.Money(
                inShopCurrency: { order, _ in
                    let o = Self.obj(order)
                    return ["fx": .number(1), "shippingCost": o["shippingCost"] ?? .null,
                            "extraLines": o["extraLines"] ?? .array([]), "parts": o["parts"] ?? .array([])]
                },
                partTotalCost: { _, _, _, _ in
                    let i = await next.take()
                    return i < costs.count ? costs[i] : -1
                },
                newOrder: { _, _ in throw CocoaError(.featureUnsupported) })
            let input = try await DuplicateJob.jobInput(original, book: .init(book, overheadPerHour: Self.num(c["overheadPerHour"])),
                                                        money: money)
            #expect(JSONValue.object(input) == .object(wanted), "\(Self.str(c["name"])): the structure differs")
            if JSONValue.object(input) != .object(wanted) { Self.differ(Self.str(c["name"]), .object(input), .object(wanted)) }
            checked += 1
        }
        #expect(checked >= 20, "too few cases ran with no engine: \(checked)")
    }

    actor Counter {
        var n = 0
        func take() -> Int { defer { n += 1 }; return n }
    }

    @Test("a refusal names the FIRST key sent, as the phone wrote it")
    func firstKey() async throws {
        let v = try Self.vectors()
        guard let c = Self.cases(v).first(where: { Self.obj($0["expect"])["status"] == .number(201) }) else { return }
        let book = Self.obj(c["book"])
        let id = Self.str(c["id"])
        let money = DuplicateJob.Money(inShopCurrency: { _, _ in [:] }, partTotalCost: { _, _, _, _ in 0 },
                                       newOrder: { _, _ in throw CocoaError(.featureUnsupported) })
        for (text, field) in [(#"{"project":"x","zeta":1,"alpha":2}"#, "zeta"), (#"{"alpha":{"zeta":1},"zeta":2}"#, "alpha")] {
            let out = try await DuplicateJob.answer(book: book, id: id, body: Data(text.utf8), viaToken: false,
                                                    overheadPerHour: nil, newOrder: Self.newOrderBook(v),
                                                    clientName: { _ in nil }, money: money)
            #expect(out.status == 400 && Self.obj(out.body)["field"] == .string(field), "\(text): \(out.body)")
        }
        #expect(JSONRepeatedKeys.topLevelKeys(in: Data(#"  {"b":[{"x":1}],"a":"}","c":{"d":{}}}"#.utf8)) == ["b", "a", "c"])
        #expect(JSONRepeatedKeys.topLevelKeys(in: Data("[1]".utf8)) == nil)
    }

    @Test("a real day only: no Feb 30, no year the UTC clock reads as 19xx")
    func days() {
        for good in ["2025-12-20", "2024-02-29", "2000-02-29"] { #expect(DuplicateJob.realDay(good), "\(good)") }
        for bad in ["2025-02-30", "2023-02-29", "1900-02-29", "0099-01-01", "2025-13-01", "2025-1-01", "２０２５-01-01", ""] {
            #expect(!DuplicateJob.realDay(bad), "\(bad)")
        }
    }

    /// Where two records part, key by key, so a failure says what.
    static func differ(_ name: String, _ got: JSONValue, _ want: JSONValue) {
        let g = obj(got), w = obj(want)
        for key in Set(g.keys).union(w.keys).sorted() where g[key] != w[key] {
            Issue.record("\(name): \(key) is \(String(describing: g[key])), the desktop's \(String(describing: w[key]))")
        }
    }
}
