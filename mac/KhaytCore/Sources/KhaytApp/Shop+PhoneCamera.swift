import Foundation
import KhaytCore

/// `POST /api/machines/{id}/camera/awake`: a paired phone showing a printer's camera asks this Mac to
/// keep it awake. A Snapmaker U1 on stock firmware rewrites its picture only while one of its clients
/// asks (`U1Camera.swift`), so a phone on the shop's Wi‑Fi that reads the still by itself saw the plate
/// as it was minutes ago (Turki, Dec 18).
///
/// ── A LEASE, NOT A SWITCH ────────────────────────────────────────────────
///
/// Each call holds the camera awake for 90 seconds from now; the phone calls again every 45 while its
/// page is open. There is no stop: when the phone goes, the lease lapses and the Mac stops renewing,
/// exactly as it never sends the printer a stop. One lease per machine, shared by every phone: a call
/// sets it to the later of what it was and now + 90 s, so it never stacks.
///
/// While a lease is live the machine counts as watched (`Camera.watch`), so the Mac's own renewal (once
/// a minute) keeps it awake, alongside any tile on this Mac's screen. The answer is this call's own
/// exchange with the printer, so the phone is told the truth about this one.
///
/// Gated in `LanServer` (signed, enrolled phones; `machines:read` in `lib/device-roles.js`): it sends
/// the printer `camera.start_monitor` and nothing else (`lib/webcam.js wsMethodAllowed`).
extension Shop {
    nonisolated static let cameraLease: TimeInterval = 90

    /// One exchange with the printer, as `U1Camera.keepAwake` makes it. Nil: this camera needs no keeping.
    typealias KeepAwake = @MainActor (_ machine: Machine) async -> (renew: Duration, outcome: U1Camera.Outcome)?

    func phoneCameraAwake(_ machineId: String, now: Date = Date(), keep: KeepAwake? = nil) async -> (Int, String) {
        // lock: system — a paired phone keeping a printer's camera awake; the LAN route takes a signed enrolled device whose role allows machines:read
        guard engine != nil else { return (503, #"{"ok":false,"reason":"busy"}"#) }
        guard let machine = machinesInUse.first(where: { $0.id == machineId }) else {
            return (404, #"{"ok":false,"reason":"no-machine"}"#)
        }
        let ask: KeepAwake = keep ?? { [weak self] m in
            guard let self else { return nil }
            return await U1Camera.keepAwake(m, shop: self)
        }
        // Not a camera that needs keeping (not a U1, no camera, not in service): said once, and the
        // phone stops calling for this page.
        guard let step = await ask(machine) else {
            return (200, #"{"ok":true,"needed":false}"#)
        }
        // A test's own exchange starts no real renewal: the sample's printers are not on this network.
        let until = cameras.lease(machine, until: now.addingTimeInterval(Self.cameraLease), shop: self,
                                  renew: keep == nil)
        guard step.outcome == .ok else {
            // The lease stands: the printer may be back on the phone's next call.
            return (200, #"{"ok":false,"reason":"unreachable"}"#)
        }
        cameras.askSoon(machine.id)
        return (200, "{\"ok\":true,\"until\":\"\(Self.leaseStamp(until))\"}")
    }

    nonisolated static func leaseStamp(_ date: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f.string(from: date)
    }
}

extension Camera {
    /// Hold this machine's camera awake until at least `until`. The first lease counts as a watcher
    /// (`watch`), so the minute's renewal runs; a timer drops it when the lease has passed. Returns the
    /// lease's end.
    @discardableResult
    func lease(_ machine: Machine, until: Date, shop: Shop, renew: Bool = true) -> Date {
        let id = machine.id
        let end = max(leases[id] ?? .distantPast, until)
        let fresh = leases[id] == nil
        leases[id] = end
        guard fresh else { return end }
        if renew { watch(machine, shop: shop) }
        leaseTimers[id] = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, let due = self.leases[id] else { return }
                let wait = due.timeIntervalSinceNow
                if wait <= 0 {
                    self.leases[id] = nil
                    self.leaseTimers[id] = nil
                    if renew { self.unwatch(id) }
                    return
                }
                try? await Task.sleep(for: .milliseconds(Int(wait * 1000) + 50))
            }
        }
        return end
    }
}
