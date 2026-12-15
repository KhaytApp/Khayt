import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// "A camera answers on this printer" on the machine card (Figma p43): who is
/// asked, what is offered, and the discovery it shares with the sheet's Find —
/// against a Snapmaker U1 on stock firmware, whose camera is registered nowhere
/// and serves its still as `camera/monitor.jpg`.
@MainActor
struct CameraFoundCardTests {
    static func machine(_ extra: [String: JSONValue] = [:]) throws -> Machine {
        var row: [String: JSONValue] = [
            "id": .string("MACH-U1"), "name": .string("Big U1"),
            "printerApi": .object(["type": .string("moonraker"), "host": .string("192.168.68.56"), "port": .number(7125)]),
        ]
        for (k, v) in extra { row[k] = v }
        return try JSONDecoder().decode(Machine.self, from: JSONEncoder().encode(JSONValue.object(row)))
    }

    @Test("asked only for an in-service printer with a connection, no camera on, once a launch")
    func whoIsAsked() throws {
        #expect(Shop.shouldLookForCamera(try Self.machine(), looked: false))
        #expect(!Shop.shouldLookForCamera(try Self.machine(), looked: true), "once per launch")
        let on = try Self.machine(["webcam": .object(["enabled": .bool(true),
                                                       "snapshotUrl": .string("http://192.168.68.56/webcam/?action=snapshot")])])
        #expect(!Shop.shouldLookForCamera(on, looked: false), "a camera already on is not asked about")
        let off = try Self.machine(["webcam": .object(["enabled": .bool(false),
                                                        "snapshotUrl": .string("http://192.168.68.56:8080/?action=snapshot")])])
        #expect(Shop.shouldLookForCamera(off, looked: false), "Big U1 as Turki's book has it: off on the :8080 guess")
        let noApi = try JSONDecoder().decode(Machine.self, from: JSONEncoder().encode(
            JSONValue.object(["id": .string("M2"), "name": .string("Hand fed")])))
        #expect(!Shop.shouldLookForCamera(noApi, looked: false), "no printer connection, nothing to ask")
        let retired = try Self.machine(["status": .string("retired")])
        #expect(!Shop.shouldLookForCamera(retired, looked: false) || retired.inService)
    }

    @Test("offered: a camera that answered, not the saved one, and not one the shop said Not now to")
    func whatIsOffered() {
        let found = CameraOffer(url: "http://192.168.68.56:7125/server/files/camera/monitor.jpg", kind: "new", answer: .live)
        #expect(Shop.offerable(found, machineId: "MACH-U1", notNow: []) == found)
        #expect(Shop.offerable(nil, machineId: "MACH-U1", notNow: []) == nil)
        #expect(Shop.offerable(CameraOffer(url: found.url, kind: "same", answer: .live), machineId: "MACH-U1", notNow: []) == nil)
        let declined: Set<String> = [Shop.cameraNotNowEntry("MACH-U1", found.url)]
        #expect(Shop.offerable(found, machineId: "MACH-U1", notNow: declined) == nil, "Not now is not asked again")
        #expect(Shop.offerable(found, machineId: "MACH-OTHER", notNow: declined) == found, "per printer")
    }

    @Test("the U1 on stock firmware: nothing registered, the still found as camera/monitor.jpg, reads only")
    func discoversTheU1Still() async throws {
        let engine = try KhaytEngine()
        let row = JSONValue.object(["type": .string("moonraker"), "host": .string("192.168.68.56"), "port": .number(7125)])
        let saved = JSONValue.object(["enabled": .bool(false),
                                      "snapshotUrl": .string("http://192.168.68.56:8080/?action=snapshot")])
        actor Log { var urls: [String] = []; func add(_ u: String) { urls.append(u) } }
        let log = Log()
        let offer = await MachineSheet.discoverCamera(
            printerApi: row, saved: saved, key: "", type: "moonraker", engine: engine,
            list: { url in
                await log.add(url.absoluteString)
                if url.absoluteString.contains("webcams/list") { return ["result": .object(["webcams": .array([])])] }
                return ["result": .array([.object(["path": .string("monitor.jpg"), "size": .number(75417)])])]
            },
            probe: { url in
                await log.add(url)
                return url.hasSuffix("/server/files/camera/monitor.jpg") ? .live : nil
            })
        let found = try #require(offer, "the U1's still was not found")
        #expect(found.url.hasSuffix("/server/files/camera/monitor.jpg"))
        #expect(found.url.contains("192.168.68.56"), "on the printer's own host")
        #expect(found.kind != "same")
        let asked = await log.urls
        #expect(asked.allSatisfy { $0.contains("192.168.68.56") }, "nothing asked off the printer: \(asked)")
    }

    @Test("unattended: a still on another device is never fetched, even when the printer's list names it")
    func ownHostOnly() async throws {
        let engine = try KhaytEngine()
        let row = JSONValue.object(["type": .string("moonraker"), "host": .string("192.168.68.56"), "port": .number(7125)])
        actor Log { var urls: [String] = []; func add(_ u: String) { urls.append(u) } }
        let log = Log()
        // The printer's webcam list points at ANOTHER device on the network.
        let list: @Sendable (URL) async -> [String: JSONValue]? = { url in
            if url.absoluteString.contains("webcams/list") {
                return ["result": .object(["webcams": .array([.object([
                    "name": .string("cam"), "enabled": .bool(true),
                    "snapshot_url": .string("http://192.168.68.99/snapshot.jpg"),
                    "stream_url": .string("http://192.168.68.99/stream")])])])]
            }
            return ["result": .array([])]
        }
        let probe: @Sendable (String) async -> CameraOffer.Answer? = { url in await log.add(url); return .live }
        let unattended = await MachineSheet.discoverCamera(
            printerApi: row, saved: .object(["enabled": .bool(false)]), key: "", type: "moonraker", engine: engine,
            ownHostOnly: true, list: list, probe: probe)
        let probed = await log.urls
        #expect(!probed.contains { $0.contains("192.168.68.99") }, "fetched another device: \(probed)")
        #expect(unattended == nil || unattended!.url.contains("192.168.68.56"))
        // The sheet's Find, which the owner asked for, still sees it.
        let asked = await MachineSheet.discoverCamera(
            printerApi: row, saved: .object(["enabled": .bool(false)]), key: "", type: "moonraker", engine: engine,
            list: list, probe: { _ in .live })
        #expect(asked?.url.contains("192.168.68.99") == true)
    }

    @Test("the look puts up no banner, and Turn on is gated on what its save needs")
    func gates() throws {
        let src = MenuCoverageTests.source("Shop+CameraFound.swift")
        #expect(!src.contains("permittedPrinter("), "a banner-raising check in an unattended look")
        #expect(src.contains("lockAllows(\"inventory\", \"edit\") && printerAllows(\"connection\")"))
        let looked = try #require(src.range(of: "cameraLooked.insert(machine.id)"))
        let firstAwait = try #require(src.range(of: "await printerApiRow(machine)"))
        #expect(looked.lowerBound < firstAwait.lowerBound, "marked before the first await")
        #expect(src.contains("if Task.isCancelled { cameraLooked.remove(machine.id); return }"))
        #expect(src.contains("ownHostOnly: true"))
        #expect(MenuCoverageTests.source("ShopFloor.swift").contains(".disabled(!shop.mayTurnOnCamera)"))
    }

    @Test("the row: grey status, the desktop's words, Turn on through the sheet's own save")
    func wiring() throws {
        let card = MenuCoverageTests.source("ShopFloor.swift")
        #expect(card.contains("mac.cam_card_found") && card.contains("mac.cam_card_turn_on"))
        #expect(card.contains(".font(TypeScale.caption()).foregroundStyle(.secondary)"), "the status line is plain grey")
        #expect(card.contains("shop.wantsCameraLook(machine)"))
        let shop = MenuCoverageTests.source("Shop+CameraFound.swift")
        #expect(shop.contains("await saveMachine(taken.input(), id: machine.id, catalogId: nil, opened: opening.input())"),
                "Turn on is the sheet's Found a camera and Save, nothing else")
        let sheet = MenuCoverageTests.source("MachineSheet.swift")
        #expect(sheet.contains("await Self.discoverCamera(printerApi: row, saved: saved, key: key, type: type, engine: engine)"),
                "the sheet's Find asks the same way")
    }

    @Test("every new word exists in English and Arabic")
    func words() async throws {
        for lang in ["en", "ar"] {
            let w = Words()
            await w.load(lang, engine: try KhaytEngine())
            for key in ["mac.cam_card_none", "mac.cam_card_found", "mac.cam_card_note", "mac.cam_card_turn_on"] {
                #expect(w.callIt(key) != key, "\(key) has no \(lang) word")
            }
        }
    }
}
