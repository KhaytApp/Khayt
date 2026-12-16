import Foundation
import Testing
import CryptoKit
import KhaytCore
@testable import KhaytApp

/// The owner's grant on a paired phone (J11 B2: "May cancel jobs",
/// `orders:cancel`), in the Mac's device store: only `setGrant` writes it, only
/// on a code-paired manager phone; a change of role clears it; pairing again
/// starts without it. The desktop's `lib/lan-devices.js` holds the same rules
/// (`test/order-cancel-scope.test.js`).
@MainActor
@Suite(.serialized)
struct PhoneGrantTests {

    static func cancels(_ devices: LanDevices, _ id: String, engine: KhaytEngine) async throws -> Bool {
        guard let stored = devices.rulesRecord(id) else { return false }
        let v = try await engine.deviceAllowsRequest(KhaytEngine.deviceRecord(stored: stored), path: "/api/orders/J-1",
                                                     method: "PATCH", bodyText: #"{"status":"cancelled"}"#,
                                                     job: .object(["id": .string("J-1"), "status": .string("pending")]))
        return v.ok
    }

    @Test("only a code-paired manager phone takes the grant, and only orders:cancel")
    func whoTakesIt() async throws {
        let devices = LanDevices.inMemory()
        let op = try PhoneRolesTests.codePaired(devices, role: "operator")
        #expect(!devices.setGrant(op.id, "orders:cancel", on: true))
        let mgr = try PhoneRolesTests.codePaired(devices, role: "manager")
        #expect(!devices.setGrant(mgr.id, "book:write", on: true))
        #expect(devices.setGrant(mgr.id, "orders:cancel", on: true))
        #expect(devices.rulesRecord(mgr.id)?["grants"] == "orders:cancel")
        #expect(devices.list().first { $0.id == mgr.id }?.grants == ["orders:cancel"])
        #expect(devices.setGrant(mgr.id, "orders:cancel", on: true))
        #expect(devices.rulesRecord(mgr.id)?["grants"] == "orders:cancel", "ticked twice is one grant")
        #expect(devices.setGrant(mgr.id, "orders:cancel", on: false))
        #expect(devices.rulesRecord(mgr.id)?["grants"] == nil)
        let legacy = try LanConnectorScopeTests.enrol(devices, kind: nil, name: "Owner's phone")
        #expect(!devices.setGrant(legacy.id, "orders:cancel", on: true), "a PIN phone is the owner, not a manager")
    }

    @Test("a change of role clears it: demoted it cannot cancel; promoted again, not until re-ticked")
    func roleChangeClears() async throws {
        let engine = OperatorLockTests.sharedEngine
        let devices = LanDevices.inMemory()
        let mgr = try PhoneRolesTests.codePaired(devices, role: "manager")
        #expect(try await !Self.cancels(devices, mgr.id, engine: engine))
        devices.setGrant(mgr.id, "orders:cancel", on: true)
        #expect(try await Self.cancels(devices, mgr.id, engine: engine))
        devices.setRole(mgr.id, "viewer")
        #expect(devices.rulesRecord(mgr.id)?["grants"] == nil)
        #expect(try await !Self.cancels(devices, mgr.id, engine: engine))
        devices.setRole(mgr.id, "manager")
        #expect(try await !Self.cancels(devices, mgr.id, engine: engine))
        devices.setGrant(mgr.id, "orders:cancel", on: true)
        devices.setRole(mgr.id, "manager")
        #expect(try await Self.cancels(devices, mgr.id, engine: engine), "the same role again is no change")
    }

    @Test("pairing the same phone again starts with no grant")
    func repairStartsClean() throws {
        let devices = LanDevices.inMemory()
        let k = PhoneRolesTests.phoneKey()
        let id = LanDevices.freshId()
        func pair() throws {
            try devices.admitPhone(phonePublic: k.mine.publicKey.rawRepresentation.base64EncodedString(), serverKey: k.server,
                                   deviceId: id, name: "Phone", role: "manager", pin: PhoneRolesTests.pin,
                                   now: LanServerTests.Bench.start)
        }
        try pair()
        #expect(devices.setGrant(id, "orders:cancel", on: true))
        try pair()
        #expect(devices.rulesRecord(id)?["grants"] == nil)
    }
}
