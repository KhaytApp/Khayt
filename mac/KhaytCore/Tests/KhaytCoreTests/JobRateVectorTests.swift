import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/job-rate-vectors.json`: a job in a currency nobody has a rate for is never
/// priced from its parts, copied or reprinted for money as if its figures were the shop's.
/// The Mac's three roads, each through the call the app makes.
struct JobRateVectorTests {
    typealias V = DuplicateJobVectorTests

    static func file() throws -> [String: JSONValue] {
        V.obj(try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: CrossAppFixtureTests.fixture("job-rate-vectors.json"))))
    }
    static func job(_ v: [String: JSONValue], _ c: [String: JSONValue]) -> [String: JSONValue] {
        V.obj(v["base"]).merging(V.obj(c["order"])) { $1 }
    }
    static func settings(_ c: [String: JSONValue]) -> [String: JSONValue] {
        ["currency": .string("SAR"), "defaultMargin": .number(30), "exchangeRates": c["rates"] ?? .object([:])]
    }
    static let tokens = (tracking: [UInt8](repeating: 1, count: 16), quoteApproval: [UInt8](repeating: 2, count: 16))
    static let now = Date(timeIntervalSince1970: 1_798_102_830)

    @Test("Recalculate: the price in the job's currency with its rate, or the currency it needs a rate for")
    func reprice() async throws {
        let v = try Self.file(), engine = try KhaytEngine()
        #expect(V.cases(v).count >= 11)
        for c in V.cases(v) {
            let why = Comment(rawValue: V.str(c["why"])), want = V.obj(V.obj(c["want"])["reprice"])
            let order = Self.job(v, c)
            let r = try await engine.applyJobEdit(order: .object(order), fields: ["reprice": .object([:])],
                                                  clients: V.rows(v["clients"]), settings: Self.settings(c), priceSeenOk: true,
                                                  now: Self.now, editId: "e", priceId: "p")
            let out = V.obj(r.order)
            if want["reason"] != nil {
                #expect(!r.ok && r.reason == "no_rate" && r.currency == V.str(want["currency"]), why)
                #expect(out == order, why)
            } else {
                #expect(r.ok, why)
                #expect(out["price"] == want["price"] && out["currency"] == want["currency"] && out["fxRate"] == want["fxRate"], why)
                #expect(out["priceToSet"] == nil, why)
            }
        }
    }

    @Test("Duplicate: refused with the currency, or its shipping back in the shop's")
    func copy() async throws {
        let v = try Self.file(), engine = try KhaytEngine()
        for c in V.cases(v) {
            let why = Comment(rawValue: V.str(c["why"])), want = V.obj(c["want"])
            let code: String? = want["copy"].flatMap { V.obj($0)["currency"] }.map { V.str($0) }
            let book: [String: JSONValue] = ["settings": .object(Self.settings(c)), "clients": v["clients"] ?? .null,
                                             "printLog": .array([.object(Self.job(v, c))])]
            let input = try await DuplicateJob.jobInput(.object(Self.job(v, c)), book: .init(book, overheadPerHour: nil),
                                                        money: engine.duplicateMoney)
            #expect(DuplicateJob.noRate(input) == code, why)
            #expect((V.num(input["shippingCost"]) ?? 0) == V.num(want["carried"]), why)
            // The phone's route: the same answer, and nothing made.
            let at = DuplicateJob.NewOrderBook(orders: [], settings: [:], consumables: [], clients: [], now: Self.now,
                                               tracking: Self.tokens.tracking, quoteApproval: Self.tokens.quoteApproval, idTag: [1, 2, 3, 4])
            let answer = try await DuplicateJob.answer(book: book, id: "J1", body: Data(), viaToken: false, overheadPerHour: nil,
                                                       newOrder: at, clientName: { _ in nil }, money: engine.duplicateMoney)
            guard let code else { #expect(answer.status == 201, why); continue }
            #expect(answer.status == 409 && answer.order == nil, why)
            #expect(V.obj(answer.body)["code"] == .string("no_rate") && V.obj(answer.body)["currency"] == .string(code), why)
        }
    }

    @Test("Reprint: a typed price or the shop paying needs no rate, and no figure without one is carried")
    func reprint() async throws {
        let v = try Self.file(), engine = try KhaytEngine()
        for c in V.cases(v) {
            let why = Comment(rawValue: V.str(c["why"]))
            let code: String? = V.obj(c["want"])["copy"].flatMap { V.obj($0)["currency"] }.map { V.str($0) }
            let job = JSONValue.object(Self.job(v, c)), settings = Self.settings(c)
            let asked = try await engine.reprintBlocked(job, settings: settings, inventory: [], consumables: [])
            #expect(asked.noRate == code && asked.uncosted.isEmpty, why)
            func made(_ cost: String, _ price: Double?) async throws -> KhaytEngine.ReprintAnswer? {
                try await engine.linkedReprint(of: "J1", printLog: [job], settings: settings, now: Self.now, tokens: Self.tokens,
                                               inventory: [], consumables: [], clients: V.rows(v["clients"]), reason: "qc_fail",
                                               cost: cost, price: price, partIdBase: "R")
            }
            let billable = try await made("billable", nil)
            switch billable {
            case .noRate(let said)?: #expect(said == code, why)
            case .made?: #expect(code == nil, why)
            default: Issue.record(why)
            }
            for (cost, price) in [("shop", nil), ("billable", 50.0)] as [(String, Double?)] {
                guard case .made(let done)? = try await made(cost, price) else { Issue.record(why); continue }
                guard code != nil else { continue }
                let order = V.obj(done.order)
                #expect((V.num(order["shippingCost"]) ?? 0) == 0, why)
                #expect(!V.rows(order["extraLines"]).contains { V.obj($0)["pct"] == nil }, why)
                #expect(V.num(order["price"]) == (price ?? 0), why)
            }
        }
    }
}
