import Foundation
import Testing
import KhaytCore
import CryptoKit
@testable import KhaytApp

/// A paired slicer is not signed out by the shop's PIN (Dev Hub, Dec 2, from
/// the desktop's e2e): a slicer never uses the PIN — it pairs by the 6-digit
/// check and is signed out on its own ("Sign out…") — so changing the PIN, or
/// turning "Accept files from slicers" off and on, must not make the shop pair
/// OrcaSlicer again. A phone that paired WITH the PIN still is signed out by a
/// new one: that is how a lost phone is cut off.
struct ConnectorSurvivesPinTests {

    static let oldPin = "24682468", newPin = "13571357"

    @Test("a new LAN PIN keeps a paired slicer, and still signs out a phone that paired with the old one")
    @MainActor func pinChangeKeepsTheSlicer() throws {
        let devices = LanDevices.inMemory()
        var slicer = try LanConnectorScopeTests.enrol(devices, kind: LanDevices.kindConnector, name: "OrcaSlicer")
        var phone = try LanConnectorScopeTests.enrol(devices, kind: nil, name: "Phone")
        let now = LanServerTests.Bench.start
        let time = Int(now.timeIntervalSince1970)
        func ask(_ who: inout LanConnectorScopeTests.Signer, pin: String) -> LanDevices.Verdict {
            devices.verify(headers: who.headers("GET", "/api/connectors/self", Data(), time: time),
                           method: "GET", target: "/api/connectors/self", body: Data(), pin: pin, now: now)
        }
        #expect(ask(&slicer, pin: Self.oldPin) == .pass)
        // The shop changes its PIN.
        #expect(ask(&slicer, pin: Self.newPin) == .pass, "the slicer was signed out by a PIN it never used")
        #expect(devices.list().contains { $0.id == slicer.id }, "and stays listed")
        #expect(ask(&phone, pin: Self.newPin) == .refused("device-unknown", now: nil),
                "a phone paired with the old PIN is still signed out by a new one")
    }

    /// The other way a PIN change drops a device: the next one to pair, under
    /// the new PIN, sweeps out everything enrolled under another.
    @Test("a phone pairing under a new PIN does not sweep out a paired slicer")
    @MainActor func pairingUnderANewPinKeepsTheSlicer() throws {
        let devices = LanDevices.inMemory()
        let slicer = try LanConnectorScopeTests.enrol(devices, kind: LanDevices.kindConnector, name: "OrcaSlicer")
        let oldPhone = try LanConnectorScopeTests.enrol(devices, kind: nil, name: "Old phone")
        // A new phone pairs after the shop changed its PIN.
        _ = try devices.enrol(phonePublic: Curve25519.KeyAgreement.PrivateKey().publicKey.rawRepresentation.base64EncodedString(),
                              name: "New phone", pin: Self.newPin, identity: .init(),
                              now: LanServerTests.Bench.start, serverKey: .init(), kind: nil)
        let ids = Set(devices.list().map(\.id))
        #expect(ids.contains(slicer.id), "the slicer was swept out by a PIN it never used")
        #expect(!ids.contains(oldPhone.id), "the phone paired with the old PIN is gone")
    }

    @Test("Accept files from slicers off then on keeps the shop's PIN, so nothing is signed out by it")
    func switchOffOnKeepsThePin() throws {
        let start = ["lanApi": JSONValue.object(["enabled": .bool(true), "startedBySlicers": .bool(true),
                                                 "pin": .string("sealed-pin")])]
        let off = try #require(Shop.acceptPlan(on: false, settings: start, devices: []))
        #expect(off.lan["pin"] == .string("sealed-pin"))
        let on = try #require(Shop.acceptPlan(on: true, settings: ["lanApi": .object(off.lan)], devices: []))
        #expect(on.lan["pin"] == .string("sealed-pin") && !on.mintPin, "no new PIN is made over the shop's own")
    }
}
