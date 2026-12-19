import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// `POST /api/machines/{machineId}/camera/awake`: a paired phone showing a printer's camera keeps it
/// awake for 90 s, renewing every 45. Any role that may see the machines (`machines:read`); signed
/// phones only. The contract was agreed with the iPhone lane (Dec 18).
@MainActor
@Suite(.serialized)
struct LanCameraAwakeTests {

    @Test("the path names one machine and nothing else")
    func paths() {
        #expect(LanServer.cameraAwakePath("/api/machines/M1/camera/awake") == "M1")
        #expect(LanServer.cameraAwakePath("/api/machines/MACH-mk3x9a1QZT/camera/awake") == "MACH-mk3x9a1QZT")
        for bad in ["/api/machines//camera/awake", "/api/machines/M1/camera/awake/x", "/api/machines/M1/camera",
                    "/api/machine/M1/camera/awake", "/api/machines/M1/awake", "api/machines/M1/camera/awake"] {
            #expect(LanServer.cameraAwakePath(bad) == nil, "\(bad)")
        }
        #expect(LanServer.historyPath("/api/machines/M1/camera/awake") == nil)
    }

    @Test("the PIN alone is refused, and so is nothing at all; a GET is not this route")
    func pinIsNotEnough() async throws {
        let bench = try await LanServerTests.Bench()
        defer { bench.stop() }
        let withPin = try await bench.post("/api/machines/M1/camera/awake", json: "",
                                           headers: ["x-khayt-pin": LanDeviceKeysTests.pin])
        #expect(withPin.status == 403 && withPin.text.contains("device-key-required"))
        #expect(try await bench.post("/api/machines/M1/camera/awake", json: "").status == 401)
        let get = try await bench.get("/api/machines/M1/camera/awake", headers: ["x-khayt-pin": LanDeviceKeysTests.pin])
        #expect(get.status == 404)
        #expect(bench.awakeCalls.calls.isEmpty)
    }

    @Test("every role that may see the machines may keep a camera awake, a viewer included")
    func roles() async throws {
        for role in ["viewer", "operator", "manager", "owner"] {
            let bench = try await PhoneRolesTests.bench()
            defer { bench.stop() }
            let phone = try PhoneRolesTests.codePaired(bench.devices, role: role, name: role)
            let (status, json) = try await PhoneRolesTests.status(bench, phone, "POST", "/api/machines/M1/camera/awake")
            #expect(status == 200, Comment(rawValue: role))
            #expect(json["until"] as? String != nil, Comment(rawValue: role))
            #expect(bench.awakeCalls.calls == ["M1"], Comment(rawValue: role))
        }
    }

    @Test("a paired slicer cannot")
    func slicer() async throws {
        let bench = try await PhoneRolesTests.bench()
        defer { bench.stop() }
        let slicer = try LanConnectorRoutesTests.enrol(bench)
        let (status, _) = try await PhoneRolesTests.status(bench, slicer, "POST", "/api/machines/M1/camera/awake")
        #expect(status == 401 || status == 403, "\(status)")
        #expect(bench.awakeCalls.calls.isEmpty)
    }

    @Test("the rule itself names the scope, in the bundled copy the server asks")
    func rule() async throws {
        let engine = OperatorLockTests.sharedEngine
        for role in ["viewer", "operator", "manager", "owner"] {
            let answer = try await engine.deviceAllows(.object(["role": .string(role), "rolesVersion": .number(1)]),
                                                       path: "/api/machines/m1/camera/awake", method: "POST")
            #expect(answer.ok && answer.required == "machines:read", Comment(rawValue: role))
        }
    }

    @Test("the answers: unknown machine, not needed, kept awake, unreachable; one lease that never stacks")
    func answers() async throws {
        let starting = Shop()
        if starting.engine == nil {
            let (status, body) = await starting.phoneCameraAwake("anything", keep: { _ in nil })
            #expect(status == 503 && body.contains("busy"))
        }
        let shop = Shop()
        shop.useEngine(OperatorLockTests.sharedEngine)
        await shop.load(.sample)
        let machine = try #require(shop.machinesInUse.first)
        let id = machine.id

        let (missing, said) = await shop.phoneCameraAwake("no-such-machine", keep: { _ in nil })
        #expect(missing == 404 && said.contains("no-machine"))

        let (s1, notNeeded) = await shop.phoneCameraAwake(id, keep: { _ in nil })
        #expect(s1 == 200 && notNeeded.contains(#""needed":false"#))
        #expect(shop.cameras.leases[id] == nil, "no lease for a camera that needs no keeping")

        let t0 = Date()
        let (s2, kept) = await shop.phoneCameraAwake(id, now: t0, keep: { _ in (.seconds(60), .ok) })
        #expect(s2 == 200 && kept.contains(#""ok":true"#))
        #expect(kept.contains(#""until":"\#(Shop.leaseStamp(t0.addingTimeInterval(90)))""#))

        // A second phone's call 10 s later moves the end on, never adds to it.
        let (_, again) = await shop.phoneCameraAwake(id, now: t0.addingTimeInterval(10), keep: { _ in (.seconds(60), .ok) })
        #expect(again.contains(Shop.leaseStamp(t0.addingTimeInterval(100))))
        // An older call cannot pull it back.
        _ = await shop.phoneCameraAwake(id, now: t0, keep: { _ in (.seconds(60), .ok) })
        #expect(shop.cameras.leases[id] == t0.addingTimeInterval(100))

        let (s3, down) = await shop.phoneCameraAwake(id, keep: { _ in (.seconds(60), .timeout) })
        #expect(s3 == 200 && down == #"{"ok":false,"reason":"unreachable"}"#)
        #expect(shop.cameras.leases[id] != nil, "the lease stands for the phone's next call")
        shop.cameras.leaseTimers[id]?.cancel()
    }

    @Test("a lease lapses by itself, and nothing is sent to stop it")
    func lapses() async throws {
        let shop = Shop()
        shop.useEngine(OperatorLockTests.sharedEngine)
        await shop.load(.sample)
        let machine = try #require(shop.machinesInUse.first)
        shop.cameras.lease(machine, until: Date().addingTimeInterval(0.2), shop: shop, renew: false)
        #expect(shop.cameras.leases[machine.id] != nil)
        try await Task.sleep(for: .milliseconds(600))
        #expect(shop.cameras.leases[machine.id] == nil)
        #expect(shop.cameras.leaseTimers[machine.id] == nil)
    }

    @Test("the real server's route is this function")
    func wired() throws {
        let app = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let server = try String(contentsOf: app.appending(path: "LanServer.swift"), encoding: .utf8)
        #expect(server.contains("await self?.phoneCameraAwake(id)"))
    }
}
