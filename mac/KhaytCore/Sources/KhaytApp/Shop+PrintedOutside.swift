import Foundation
import KhaytCore

/// ── PRINTED OUTSIDE KHAYT (page 29, frame 6) ─────────────────────────────
///
/// A job printed from the printer's own screen, or sent by a slicer, never
/// went through Khayt: no printer on the job, no finish photo, no time-lapse.
/// The printer remembers it all the same. This reads the printer's OWN history
/// (`/server/history/list`) and its camera folder (`/server/files/list?root=
/// camera`), two GETs, lets the shop say which print was this job, and keeps
/// that print's time-lapse with it — as a link to the printer, exactly as a
/// print Khayt sent keeps one (`writeTimelapse`, `lib/webcam.js`).
///
/// NOTHING IS SENT TO THE PRINTER. Both requests are reads. A finish photo
/// cannot be taken now: the plate has moved on, and the sheet says so.
///
/// Klipper (Moonraker) only: it is the one protocol here that keeps a history
/// Khayt can read (`PrinterWatch.keepsHistory`).
///
/// TODO(#2703): frame 6's time-lapse hint ends "“Keep as proof” on the job
/// copies it to this Mac". The Mac has no Keep as proof on main, so
/// `mac.outside_keep_lapse_hint` leaves that clause out. Put it back when
/// #2703 (U1-held) lands.

/// One print from a printer's own history.
struct OutsidePrint: Identifiable, Equatable, Sendable {
    /// The printer's own job id.
    let id: String
    let filename: String
    /// `completed`, `cancelled`, or `error` — Moonraker's words.
    let status: String
    let endedAt: Date?
    /// How long it printed, in seconds.
    let seconds: Double?
    /// Its time-lapse in the camera folder, matched by name and time.
    let lapse: KhaytEngine.TimelapseMatch?
}

extension Shop {

    /// How many of the printer's jobs to ask for: a day or two of a busy
    /// printer, and a sheet that still fits on a laptop.
    static let outsideHistoryLimit = 10

    /// Printers whose own history can be read, in service.
    var historyPrinters: [Machine] {
        machines.filter { $0.inService && PrinterWatch.keepsHistory($0) }
    }

    /// May "Printed outside Khayt…" be offered for this job?
    func mayKeepOutsidePrint(_ job: Order) -> Bool {
        canMoveJobs && !historyPrinters.isEmpty
            && !["quote", "cancelled", "shipped", "delivered"].contains(job.status)
    }

    /// The prints a history lists, newest first, each with its time-lapse
    /// when the camera folder has one. Only prints that ENDED: one still
    /// running is not "printed outside", it is printing.
    static func outsidePrints(history: [String: JSONValue], files: [String: JSONValue]?,
                              engine: KhaytEngine) async -> [OutsidePrint] {
        // The shared rule (`lib/printed-outside.js prints`), so the sheet,
        // the desktop and a phone list the same prints from the same replies.
        guard let prints = try? await engine.printedOutsidePrints(history: history, files: files) else { return [] }
        return outsidePrints(from: prints, engine: engine)
    }

    /// Read one printer's recent prints. Two GETs; a camera folder that does
    /// not answer only means no time-lapses are offered.
    func outsidePrints(on machine: Machine) async throws -> [OutsidePrint] {
        guard let engine else { return [] }
        return Self.outsidePrints(from: try await outsideReads(machine), engine: engine)
    }

    /// The printer's prints as the SHARED rule reads them (`lib/printed-
    /// outside.js prints`): what the sheet lists and what a phone is sent.
    /// The two GETs are this Mac's; deciding what they say is the rule's.
    func outsideReads(_ machine: Machine) async throws -> JSONValue {
        guard let engine else { return .array([]) }
        // As `PrinterWatch.history` refuses: a printer this Mac does not watch is not asked.
        guard PrinterWatch.notWatched(machine) == nil else {
            throw PrinterWatch.Refusal.notALanAddress(machine.printerApi?.host ?? "")
        }
        guard PrinterWatch.keepsHistory(machine) else {
            throw PrinterWatch.Refusal.noHistoryKept(machine.printerApi?.type ?? "")
        }
        let base = try await PrinterWatch.baseURL(machine, engine: engine)
        var key = ""
        if let sealed = machine.printerApi?.apiKey, !sealed.isEmpty, let build = source.build {
            key = (try? await Secrets.open(sealed, for: build)) ?? ""
        }
        let history = try await PrinterWatch.get(base, path: "/server/history/list?limit=\(Self.outsideHistoryLimit)",
                                                 key: key, type: "moonraker", timeout: 15)
        let files = try? await PrinterWatch.get(base, path: "/server/files/list?root=camera",
                                                key: key, type: "moonraker", timeout: 15)
        return try await engine.printedOutsidePrints(history: history, files: files)
    }

    /// The rule's prints as the sheet draws them.
    static func outsidePrints(from prints: JSONValue, engine: KhaytEngine) -> [OutsidePrint] {
        guard case .array(let rows) = prints else { return [] }
        return rows.compactMap { row -> OutsidePrint? in
            guard case .object(let o) = row, let id = plainString(o["id"]), let file = plainString(o["filename"]),
                  let status = plainString(o["status"]) else { return nil }
            var lapse: KhaytEngine.TimelapseMatch?
            if case .object(let l)? = o["lapse"], let video = plainString(l["video"]) {
                lapse = .init(video: video, cover: plainString(l["cover"]), bytes: plainNumber(l["bytes"]))
            }
            return OutsidePrint(id: id, filename: file, status: status,
                                endedAt: plainNumber(o["endedAt"]).map { Date(timeIntervalSince1970: $0) },
                                seconds: plainNumber(o["seconds"]), lapse: lapse)
        }
    }

    /// For the LAN server's phone routes: one machine's prints, by its id.
    func outsideReads(machineId: String) async throws -> JSONValue {
        guard let machine = machines.first(where: { $0.id == machineId }) else { return .array([]) }
        return try await outsideReads(machine)
    }

    /// The job as "Keep with this job" leaves it: the printer it was printed
    /// on, and the time-lapse when one is kept and the job has none yet. The
    /// status is NOT touched here: finishing is the ordinary move, after.
    nonisolated static func keptOutside(_ job: [String: JSONValue], machineId: String,
                                        lapse: JSONValue?) -> [String: JSONValue] {
        var out = job
        out["machineId"] = .string(machineId)
        if let lapse, lapse != .null, out["printerTimelapse"] == nil { out["printerTimelapse"] = lapse }
        return out
    }

    /// Keep a print from the printer's history with this job: ONE write, then
    /// — when asked — the ordinary finish, which asks what the job took.
    @discardableResult
    func keepOutsidePrint(_ jobId: String, machine: Machine, print: OutsidePrint,
                          keepLapse: Bool, markFinished: Bool, now: Date = Date()) async -> Bool {
        moveProblem = nil
        guard permitted("orders", "edit") else { return false }
        guard let engine, let build = source.build, canWrite else {
            moveProblem = words.callIt("mac.move_sample"); return false
        }
        var record: JSONValue?
        if keepLapse, let lapse = print.lapse {
            record = try? await engine.timelapseRecord(machineId: machine.id, match: lapse,
                                                       at: ISO8601DateFormatter().string(from: now))
        }
        let machineId = machine.id
        let lapse = record
        do {
            try await StoreWriter.updateRecordOffMain(build, collection: "printLog", id: jobId) { job in
                job = Self.keptOutside(job, machineId: machineId, lapse: lapse)
            }
        } catch {
            moveProblem = said(error); return false
        }
        await load(source)
        clearQuestion()
        if markFinished {
            if let ask = questionFor(jobId, moving: .completed) { ask() } else { await moveJob(jobId, to: .completed) }
        }
        return true
    }
}
