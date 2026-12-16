import Foundation
import Testing
@testable import KhaytCore

/// Who may cancel a job or mark one delivered over the LAN (J11 B2), as the
/// Mac's server asks it: `KhaytEngine.deviceAllowsRequest` over the shared
/// rule, held to `test/fixtures/order-cancel-scope-vectors.json`, which the
/// desktop reads in `test/order-cancel-scope.test.js`.
@Suite struct OrderCancelScopeTests {

    static let repo = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()

    struct Case: Decodable, Sendable {
        let name: String; let device: JSONValue; let path: String; let method: String
        let body: JSONValue; let job: JSONValue?; let ok: Bool; let required: String
    }
    struct File: Decodable { let cases: [Case] }

    static let cases: [Case] = {
        guard let data = try? Data(contentsOf: repo.appending(path: "test/fixtures/order-cancel-scope-vectors.json")),
              let file = try? JSONDecoder().decode(File.self, from: data) else { return [] }
        return file.cases
    }()

    @Test("the vectors are there, and refuse something")
    func loaded() {
        #expect(Self.cases.count >= 10)
        #expect(Self.cases.contains { !$0.ok })
    }

    @Test("each case is answered as the desktop answers it")
    func cases() async throws {
        let engine = try KhaytEngine()
        for c in Self.cases {
            let text = String(decoding: try JSONEncoder().encode(c.body), as: UTF8.self)
            let job: JSONValue? = (c.job == nil || c.job == .null) ? nil : c.job
            let v = try await engine.deviceAllowsRequest(c.device, path: c.path, method: c.method, bodyText: text, job: job)
            #expect(v.ok == c.ok, "\(c.name)")
            #expect(v.required == c.required, "\(c.name)")
        }
    }

    @Test("the Swift held scopes say orders:cancel exactly where the rule lets the device cancel")
    func heldAgrees() async throws {
        let engine = try KhaytEngine()
        let job: JSONValue = .object(["id": .string("J-1"), "status": .string("pending")])
        for c in Self.cases {
            let held = try await engine.deviceHeldScopes(c.device)
            let role = try await engine.deviceRole(c.device)
            let rule = try await engine.deviceAllowsRequest(c.device, path: "/api/orders/J-1", method: "PATCH",
                                                            bodyText: #"{"status":"cancelled"}"#, job: job)
            #expect(rule.ok == (role == "owner" || held.contains("orders:cancel")), "\(c.name)")
        }
    }

    @Test("the record from the device store carries its grants to the rule")
    func storedRecord() async throws {
        let engine = try KhaytEngine()
        let ticked = KhaytEngine.deviceRecord(stored: ["role": "manager", "rolesVersion": "1", "grants": "orders:cancel"])
        let plain = KhaytEngine.deviceRecord(stored: ["role": "manager", "rolesVersion": "1"])
        let held = try await engine.deviceHeldScopes(ticked)
        #expect(held.contains("orders:cancel"))
        let none = try await engine.deviceHeldScopes(plain)
        #expect(!none.contains("orders:cancel"))
        let demoted = try await engine.deviceHeldScopes(
            KhaytEngine.deviceRecord(stored: ["role": "operator", "rolesVersion": "1", "grants": "orders:cancel"]))
        #expect(!demoted.contains("orders:cancel"))
    }
}
