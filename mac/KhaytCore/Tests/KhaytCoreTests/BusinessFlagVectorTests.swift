import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/business-flag-vectors.json` through the engine: when a job's
/// not-business mark may move, what the shop is asked first and about which
/// VAT period, and that a marked job invoiced at zero takes no price
/// (`lib/order-edit.js nonBusinessMove`, `pricesMarkedJob`).
struct BusinessFlagVectorTests {
    struct Want: Decodable { let ok: Bool; let reason: String?; let step: String?; let period: String?; let nonBusiness: Bool? }
    struct Ctx: Decodable { let businessOk: Bool? }
    struct Case: Decodable {
        let why: String; let order: JSONValue; let next: [String: JSONValue]
        let settings: [String: JSONValue]?; let ctx: Ctx?; let want: Want
    }
    struct Step: Decodable { let next: [String: JSONValue]; let ok: Bool; let reason: String? }
    struct Ends: Decodable { let price: Double; let nonBusiness: Bool }
    struct Sequence: Decodable {
        let why: String; let order: JSONValue; let settings: [String: JSONValue]?; let steps: [Step]; let want: Ends
    }
    struct Vectors: Decodable { let cases: [Case]; let sequences: [Sequence] }

    static func vectors() throws -> Vectors {
        let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        return try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: repo.appending(path: "test/fixtures/business-flag-vectors.json")))
    }

    static func marked(_ order: JSONValue) -> Bool {
        guard case .object(let o) = order else { return false }
        return o["nonBusiness"] == .bool(true)
    }

    @Test("every shared case, through the engine")
    func cases() async throws {
        let engine = try KhaytEngine()
        let cases = try Self.vectors().cases
        #expect(cases.count >= 33)
        for c in cases {
            let r = try await engine.applyJobEdit(order: c.order, fields: c.next, settings: c.settings ?? [:],
                                                  businessOk: c.ctx?.businessOk == true, now: Date(timeIntervalSince1970: 0.001),
                                                  editId: "e", priceId: "e2")
            #expect(r.ok == c.want.ok, "\(c.why): \(r.reason ?? "")")
            #expect(r.period == c.want.period, "\(c.why)")
            if c.want.ok {
                if let nb = c.want.nonBusiness { #expect(Self.marked(r.order) == nb, "\(c.why)") }
            } else {
                #expect(r.reason == c.want.reason && r.step == c.want.step, "\(c.why): \(r.reason ?? "") \(r.step ?? "")")
                #expect(r.order == c.order, "\(c.why): refused, so untouched")
            }
        }
    }

    @Test("every shared sequence, edit after edit on the one job")
    func sequences() async throws {
        let engine = try KhaytEngine()
        for s in try Self.vectors().sequences {
            var order = s.order
            for step in s.steps {
                let r = try await engine.applyJobEdit(order: order, fields: step.next, settings: s.settings ?? [:],
                                                      now: Date(timeIntervalSince1970: 0.001), editId: "e", priceId: "e2")
                #expect(r.ok == step.ok, "\(s.why): \(r.reason ?? "")")
                if !step.ok { #expect(r.reason == step.reason, "\(s.why)") }
                order = r.order
            }
            #expect(JobEditBridgeTests.price(order) == s.want.price, "\(s.why)")
            #expect(Self.marked(order) == s.want.nonBusiness, "\(s.why)")
        }
    }
}
