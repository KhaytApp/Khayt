import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The camera chosen in a machine's settings is SAVED (Turki, Dec 8): "Found
/// a camera" → Save on a Snapmaker U1 reported success and the book kept the
/// old camera, because lib/machine-edit.js `applyEdit` had no `webcam` branch
/// and the Mac saves its camera through it. Every story in
/// test/fixtures/machine-edit-webcam-vectors.json through the Mac's engine,
/// then the whole save as the sheet makes it: its form, `Shop.writeMachine`,
/// the book on disk, read back, and the tile asking the camera found.
@MainActor
struct CameraSaveTests {
    static let monitor = "http://192.168.68.56:7125/server/files/camera/monitor.jpg"

    static func vectors() throws -> [[String: JSONValue]] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/machine-edit-webcam-vectors.json")
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let rows)? = root["vectors"] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    @Test("every webcam story: the Mac's editMachine writes what the shared rule writes")
    func vectorsReplay() async throws {
        let engine = try KhaytEngine()
        let all = try Self.vectors()
        #expect(all.count >= 11)
        for v in all {
            let name = Shop.plainString(v["name"]) ?? "?"
            guard case .object(let input)? = v["input"], let machine = v["machine"] else { continue }
            let out = try await engine.editMachine(machine, input: input, settings: [:])
            let webcam = Shop.asObject(out.machine ?? .null)?["webcam"] ?? .null
            #expect(webcam == (v["webcam"] ?? .null), Comment(rawValue: "\(name): \(webcam)"))
        }
    }

    @Test("found, saved, read back: the U1's camera is on and the tile asks monitor.jpg")
    func roundTrip() async throws {
        let shop = Shop()
        await shop.load(.sample)
        let engine = try #require(shop.engine)
        // Big U1 as Turki's book has it: off, on the `:8080` guess.
        let stored: [String: JSONValue] = [
            "id": .string("MACH-U1"), "name": .string("Big U1"), "rev": .number(4),
            "printerApi": .object(["type": .string("moonraker"), "host": .string("192.168.68.56"), "port": .number(7125)]),
            "webcam": .object(["enabled": .bool(false),
                               "snapshotUrl": .string("http://192.168.68.56:8080/?action=snapshot"),
                               "streamUrl": .string("http://192.168.68.56:8080/?action=stream"),
                               "streamType": .string("mjpeg"), "timelapse": .string("snapshot")]),
        ]
        let url = try MachineTests.tempStore(["machines": .array([.object(stored)])])
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }

        // The sheet as it opens on that machine, and as Save leaves it after
        // "Found a camera" (`camSnapshot = offer.url; camEnabled = true`).
        let machine = try JSONDecoder().decode(Machine.self, from: JSONEncoder().encode(JSONValue.object(stored)))
        let opening = MachineSheet.Form.opening(machine, kind: "fdm")
        var taken = opening
        taken.camSnapshot = Self.monitor
        taken.camEnabled = true
        let opened = opening.input()
        let input = taken.input()

        try await StoreWriter.update(storeURL: url, owns: { true }, whoHasIt: { nil }) { root in
            _ = try await Shop.writeMachine(into: &root, input: input, id: "MACH-U1", catalogId: nil,
                                            opened: opened, engine: engine, newId: "MACH-NEW")
        }

        // Read back, as the next launch (or Edit, opened again) reads it.
        let back = MachineTests.rows(try MachineTests.read(url))
        let row = try #require(back.first)
        let cam = MachineTests.object(row["webcam"])
        #expect(cam["enabled"] == .bool(true))
        #expect(cam["snapshotUrl"] == .string(Self.monitor))
        #expect(cam["streamUrl"] == .string(""), "the dead :8080 stream went with the old camera")
        let reloaded = try JSONDecoder().decode(Machine.self, from: JSONEncoder().encode(JSONValue.object(row)))
        #expect(reloaded.hasCamera)
        #expect(MachineSheet.Form.opening(reloaded, kind: "fdm").camEnabled, "Edit, opened again, shows the camera set up")

        // And the tile fetches it: one request, to monitor.jpg on the printer.
        var asked: [String] = []
        _ = await Camera.fetch(reloaded, shop: shop) { request in
            asked.append(request.url?.absoluteString ?? "")
            return (Data(), HTTPURLResponse())
        }
        #expect(asked.count == 1)
        #expect(asked.first?.hasSuffix("/server/files/camera/monitor.jpg") == true, Comment(rawValue: "\(asked)"))
    }
}
