import Foundation
import KhaytCore

/// A paired phone pausing, resuming or stopping a print.
///
/// The phone already shows the printer's camera and whether it is paused
/// (`/api/machines/live`), and could do nothing about what it saw. This is the
/// card's own path, `PrinterControl.send`, reached from `LanServer`'s
/// `POST /api/printer/{machineId}/{pause|resume|stop}`, so the phone sends the
/// printer exactly what the Mac's button would: the same command table
/// (`lib/printer-commands.js`), the same host allowlist, the same MQTT
/// session for a Bambu. The route itself is `phonePrinterCommand` (Shop+PhoneStops.swift).
///
/// The route takes a SIGNED, enrolled phone only (`LanServer`): this moves a
/// machine. The Mac's staff lock is about the person at THIS Mac and is not
/// asked; the phone is the owner's, enrolled with the owner PIN.
extension Shop {
    /// A paired phone saying a machine's plate is empty: its "Bed is clear"
    /// (leftovers from a print that ended badly) and "Taken off" (a finished
    /// print). Both are the same sentence to the book: `bedClearedAt` on the
    /// machine, the stamp the Mac's own "Bed is clear" writes
    /// (`stampBedClear`), which the shared rules read
    /// (`lib/auto-dispatch.js`, `lib/waiting-at-machine.js`). The printer is
    /// told nothing.
    ///
    /// The answer: `{"ok":true,"bedClearedAt":…}` or
    /// `{"ok":false,"reason":…,"message":…}`.
    func phoneBedClear(_ machineId: String, now: Date = Date()) async -> (Int, String) {
        // lock: system — a paired phone's "bed is clear"; the LAN route takes a signed enrolled device whose role allows machines:control
        func refuse(_ status: Int, _ reason: String, _ message: String? = nil) -> (Int, String) {
            var body: [String: JSONValue] = ["ok": .bool(false), "reason": .string(reason)]
            if let message { body["message"] = .string(message) }
            return (status, Self.json(body))
        }
        // Still starting: the machines are not read yet, and "no such
        // printer" would be untrue (a phone reads a 404 as final).
        guard engine != nil else { return refuse(503, "busy") }
        guard let machine = machinesInUse.first(where: { $0.id == machineId }) else {
            return refuse(404, "not-found")
        }
        // The sample book has nowhere to write: said, not a 200 for nothing.
        guard source.build != nil else { return refuse(409, "read-only") }
        do {
            // Nil: the book on disk no longer has this machine (another
            // computer removed it since this Mac last read). Not a 200.
            guard let at = try await stampBedClear(machine.id, at: now) else { return refuse(404, "not-found") }
            return (200, Self.json(["ok": .bool(true), "bedClearedAt": .string(at)]))
        } catch {
            return refuse(500, "not-saved", said(error))
        }
    }

    private static func json(_ object: [String: JSONValue]) -> String {
        (try? String(decoding: JSONEncoder().encode(JSONValue.object(object)), as: UTF8.self))
            ?? #"{"ok":false,"reason":"encode"}"#
    }
}

extension LanServer {
    /// `/api/printer/{machineId}/bed-clear` → the machine. Nil for any other
    /// shape.
    nonisolated static func bedClearPath(_ path: String) -> String? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 5, parts[0].isEmpty, parts[1] == "api", parts[2] == "printer", parts[4] == "bed-clear",
              let id = String(parts[3]).removingPercentEncoding, !id.isEmpty else { return nil }
        return id
    }

    /// `/api/printer/{machineId}/{verb}` → the machine and the verb. `stop` is
    /// the phone's word for `cancel`, which is also accepted. Nil for any other
    /// shape, so the route falls through to 404.
    nonisolated static func printerPath(_ path: String) -> (id: String, verb: PrinterVerb)? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 5, parts[0].isEmpty, parts[1] == "api", parts[2] == "printer",
              let id = String(parts[3]).removingPercentEncoding, !id.isEmpty else { return nil }
        switch parts[4] {
        case "pause": return (id, .pause)
        case "resume": return (id, .resume)
        case "stop", "cancel": return (id, .cancel)
        default: return nil
        }
    }
}
