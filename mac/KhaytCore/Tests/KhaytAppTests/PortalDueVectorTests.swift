import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// `test/fixtures/portal-due-vectors.json` (written from `lib/portal-refresh.js
/// dueFor`) run through the MAC'S publish path: the engine bridge the owner's
/// Publish uses, then `PortalClient.publishBody`, which every publish and
/// republish sends. The cloud clears a `due` a publish leaves out (#245), so a
/// bridge that dropped it switched payment matching off for every Mac shop;
/// and a bridge without `orders` and `today` asked a deposit past a quote's
/// last day and ignored credits carried in (#85, #89).
@Suite struct PortalDueVectorTests {

    static let fixtures = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
        .appending(path: "test/fixtures")

    static func vectors() throws -> [[String: JSONValue]] {
        let v = try JSONValue.decode(JSONValue.self,
                                     from: Data(contentsOf: fixtures.appending(path: "portal-due-vectors.json")))
        guard case .object(let o) = v, case .array(let list)? = o["vectors"] else { throw CocoaError(.fileReadCorruptFile) }
        return list.compactMap { if case .object(let x) = $0 { return x }; return nil }
    }

    @Test("every due vector: the body the Mac sends carries the lib's `due`, and the page asks what it says")
    @MainActor func everyVector() async throws {
        let engine = try KhaytEngine()
        let all = try Self.vectors()
        #expect(all.count >= 41)
        for v in all {
            let name: String = { if case .string(let s)? = v["name"] { return s }; return "?" }()
            guard let order = v["order"], case .object(let settings)? = v["settings"] else {
                Issue.record("\(name): no order"); continue
            }
            let clients: [JSONValue] = { if case .array(let c)? = v["clients"] { return c }; return [] }()
            let others: [JSONValue] = { if case .array(let c)? = v["otherOrders"] { return c }; return [] }()
            // No `today` in the vector: one the expiry rule cannot read, as the lib's own run.
            let today: String = { if case .string(let t)? = v["today"] { return t }; return "" }()
            guard let r = try await engine.portalPayload(order: order, settings: settings, clients: clients,
                                                   shopName: "Shop", shopAddress: "", stages: [],
                                                   orders: others, today: today) else {
                Issue.record("\(name): nothing built"); continue
            }
            let body = PortalClient.publishBody(r)
            let expect = v["expect"] ?? .null
            #expect((body["due"] ?? .null) == expect, "\(name): due")
            // Never inside the public payload.
            if case .object(let p) = r.payload { #expect(p["due"] == nil, "\(name): due leaked into the payload") }
            if case .object(let page)? = v["page"], case .object(let p) = r.payload {
                #expect((p["depositAmount"] ?? .null) == (page["depositAmount"] ?? .null), "\(name): depositAmount")
                #expect((p["balanceDue"] ?? .null) == (page["balanceDue"] ?? .null), "\(name): balanceDue")
            }
        }
    }

    @Test("a half-formed due is dropped, never sent (lib/cloud-client.js cleanDue)")
    @MainActor func cleanDue() {
        let ok: JSONValue = .object(["kind": .string("balance"), "minor": .number(30000), "code": .string("SAR")])
        #expect(PortalClient.cleanDue(ok) == ok)
        for bad: JSONValue in [
            .object(["kind": .string("tip"), "minor": .number(1), "code": .string("SAR")]),
            .object(["kind": .string("balance"), "minor": .number(0), "code": .string("SAR")]),
            .object(["kind": .string("balance"), "minor": .number(1.5), "code": .string("SAR")]),
            .object(["kind": .string("balance"), "minor": .number(1e13), "code": .string("SAR")]),
            .object(["kind": .string("balance"), "minor": .number(100), "code": .string("sar")]),
            .object(["kind": .string("balance"), "minor": .string("100"), "code": .string("SAR")]),
            .null,
        ] {
            #expect(PortalClient.cleanDue(bad) == nil, "\(bad)")
        }
        let r = PortalRefresh(kind: "order", pubToken: "t", payload: .object([:]), customerEmail: "",
                              due: .object(["kind": .string("total"), "minor": .number(0), "code": .string("SAR")]))
        #expect(PortalClient.publishBody(r)["due"] == nil)
    }
}
