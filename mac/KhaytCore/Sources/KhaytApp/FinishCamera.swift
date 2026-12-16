import Foundation
import KhaytCore

/// What happens on the edge out of a print: the printer's own photo, and the
/// one event every other consumer of "a print just ended" hangs off.
///
/// ── WHEN, AND WHICH JOB, ARE NOT DECIDED HERE ─────────────────────────────
///
/// `lib/print-finish-photo.js` owns both: the edge out of a job, once per
/// print, and how it ended — finished, failed or cancelled. Only a FINISHED
/// print earns a photo: a cancelled or failed one is a picture of a failure,
/// and it would travel from the job to the portfolio and from there to a
/// storefront. Which job the print belongs to is its rule too, and it answers
/// "none" rather than guess between two jobs on one machine.
///
/// What is here is the memory the rule is handed back each poll, and the order
/// of the steps: which job, then the camera, then the book, then the event.
/// Every step is best-effort: a snapshot that fails leaves the print, the poll
/// and the book exactly as they were.
@MainActor
final class FinishCamera {

    /// `{ [machineId]: { state, progress, filename, durationS } }` — the
    /// rule's own bookkeeping, never read here.
    private var memo: JSONValue = .object([:])

    /// When each machine's print was last predicted to finish: the reading's
    /// time plus the seconds the printer said were left.
    private(set) var predictedEnd: [String: Date] = [:]

    /// How far each machine's last print got when it ENDED: what the printer
    /// said on the edge, else its last word while printing — some firmware
    /// zero the progress on a cancel. The desktop's rule, word for word
    /// (`renderer/integrations.js`, `KhaytPrintEnds.recordEnd`): a failed
    /// print is costed at this, not at whatever the printer says when the
    /// failure is logged, by which time it reads 0 (Turki, Dec 16).
    private(set) var endProgress: [String: Double] = [:]

    /// A book closed and reopened has not just finished a print. Only this
    /// run's memory: what `keep` wrote is read back by `restore`.
    func reset() { memo = .object([:]); predictedEnd = [:]; endProgress = [:] }

    // ── WHAT WAS PRINTING SURVIVES A RELAUNCH ─────────────────────────────
    //
    // The memory used to start empty on every launch, so a print that ended
    // while the app was closed (or being updated) had no edge: no photo, no
    // energy, and no print-finished alert to the phones, ever. Two of the
    // shop's four prints on 13 Nov went that way (push review M1). The memory
    // is kept in this Mac's UserDefaults for the book it belongs to, and read
    // back when that book is watched again within a day.

    static let keptKey = "mac.finishMemo"
    private struct Kept: Codable {
        var book: String; var savedAt: Date; var memo: JSONValue; var predictedEnd: [String: Date]
    }

    /// Where to keep it; nil (tests, the sample book) keeps nothing.
    var keepFor: (book: String, defaults: UserDefaults)?

    private func keep(now: Date) {
        guard let keepFor else { return }
        let kept = Kept(book: keepFor.book, savedAt: now, memo: memo, predictedEnd: predictedEnd)
        if let data = try? JSONEncoder().encode(kept) { keepFor.defaults.set(data, forKey: Self.keptKey) }
    }

    /// Read back what was kept for `book`, when it is under a day old.
    func restore(book: String, defaults: UserDefaults, now: Date = Date()) {
        keepFor = (book, defaults)
        guard let data = defaults.data(forKey: Self.keptKey),
              let kept = try? JSONDecoder().decode(Kept.self, from: data),
              kept.book == book, now.timeIntervalSince(kept.savedAt) < 24 * 3600 else { return }
        memo = kept.memo
        predictedEnd = kept.predictedEnd
        if case .object(let o) = kept.memo { resumed = Set(o.keys) }
    }

    /// Machines whose memory came back from before a relaunch and have not
    /// answered since: their next edge happened while nobody watched, so it
    /// is decided by the printer's history, not guessed (`missed`).
    private(set) var resumed: Set<String> = []

    /// When the print that just ended really ended: the finish predicted at
    /// the last reading when that is in the past (the Mac was asleep or closed
    /// when it happened), and `now` otherwise. Push review M1: the alert used
    /// to carry the moment the Mac noticed.
    func finishedAt(_ machineId: String, now: Date = Date()) -> Date {
        guard let predicted = predictedEnd[machineId], predicted < now else { return now }
        return predicted
    }

    /// One machine taken out of the watch: its next answer is not an edge.
    func forget(_ machineId: String) {
        guard case .object(var o) = memo, o[machineId] != nil else { return }
        o[machineId] = nil
        memo = .object(o)
    }

    /// Every machine the rule holds anything for.
    var machineIds: Set<String> {
        if case .object(let o) = memo { return Set(o.keys) }
        return []
    }

    /// Whether the rule holds anything for this machine. For the tests.
    func remembers(_ machineId: String) -> Bool {
        if case .object(let o) = memo { return o[machineId] != nil }
        return false
    }

    /// Fold one answered poll in. The edge when this poll is one — whatever
    /// the outcome — and nil every other time.
    func observe(_ machineId: String, status: JSONValue, engine: KhaytEngine) async -> KhaytEngine.FinishTrack? {
        let missed = resumed.remove(machineId) != nil
        guard let t = try? await engine.printFinishTrack(memo: memo, machineId: machineId,
                                                         status: status, missed: missed) else { return nil }
        let was = memo
        memo = t.memo
        if t.outcome != nil {
            func progressIn(_ v: JSONValue?) -> Double? {
                // Always a number here: the status is the typed PrinterStatus,
                // encoded, and the memo is the rule's own.
                guard case .object(let o)? = v, case .number(let n)? = o["progress"],
                      n.isFinite, n > 0 else { return nil }
                return n
            }
            // An end nobody saw (`missed`: the Mac was closed when it ended):
            // the memo is the one restored from disk, kept only on a state
            // change, so its progress is from near the START of the print. A
            // cancel reported at 0 would be costed at that 2%. Only the
            // printer's own word, then (Fable on #3418).
            let before: JSONValue? = missed ? nil : { if case .object(let o) = was { return o[machineId] }; return nil }()
            endProgress[machineId] = progressIn(status) ?? progressIn(before)
        }
        // The predicted finish, while it prints. Kept when the machine's state
        // changes or the prediction moves by more than a minute, not on every
        // poll.
        let now = Date()
        var moved = false
        if case .object(let s) = status, case .string(let state)? = s["state"],
           state.lowercased().contains("print"),
           case .number(let left)? = s["timeRemaining"], left.isFinite, left > 0 {
            let ends = now.addingTimeInterval(left)
            if let old = predictedEnd[machineId] { moved = abs(old.timeIntervalSince(ends)) > 60 } else { moved = true }
            predictedEnd[machineId] = ends
        }
        func stateOf(_ m: JSONValue) -> JSONValue? {
            if case .object(let o) = m, case .object(let e)? = o[machineId] { return e["state"] }
            return nil
        }
        if moved || stateOf(was) != stateOf(memo) || t.outcome != nil { keep(now: now) }
        return t.outcome == nil ? nil : t
    }

    /// What happened to the photo, for the tests and for anybody asking why a
    /// print has none. Never said to the shop: none of these is theirs to fix.
    enum Outcome: Equatable, Sendable {
        case attached(String)
        case notFinished
        case noCamera
        case noJob
        case noFrame
        case notWritten
    }

    /// A print ended — the payload of the finish seam (`Shop.printFinished`).
    ///
    /// Exactly what a consumer needs and nothing it would have to re-derive:
    /// the machine, the job ONLY when the book names it unambiguously, how it
    /// ended, how long it ran, and whether the printer's photo made it onto
    /// the job.
    struct Ended: Equatable, Sendable {
        let machineId: String
        let machineName: String
        /// Nil when the book cannot say which job without guessing.
        let orderId: String?
        /// "finished" | "failed" | "cancelled", or "unknown" when the end was
        /// missed and the printer's history could not say.
        var outcome: String
        /// Seconds, by the printer's own counter; nil when it never said.
        let durationS: Double?
        let photoTaken: Bool
        /// The file the printer was running.
        let filename: String
        /// How far it got when it ended (`FinishCamera.endProgress`); nil
        /// when the printer never said.
        var progress: Double? = nil
        /// When it ended, as best known (`FinishCamera.finishedAt`). Nil
        /// means now.
        var finishedAt: Date? = nil
    }

    /// The last photo outcome per machine.
    static var lastOutcome: [String: Outcome] = [:]

    /// Everything the finish edge does, in order, returning the event.
    ///
    /// The job is found FIRST: it is a lookup in memory, it is what the event
    /// carries whatever the outcome, and a frame with nowhere to go would be a
    /// request made to the printer for nothing. The frame is `Camera.fetch`'s
    /// — the same host pin, credential rule and redirect refusal as the tiles
    /// on the shop floor, with the same `get` seam.
    static func finish(_ machine: Machine, edge: KhaytEngine.FinishTrack, printLog: [JSONValue],
                       shop: Shop,
                       get: ((URLRequest) async throws -> (Data, URLResponse))? = nil,
                       attach: (_ jobId: String, _ data: Data) async -> Bool) async -> (Ended, Outcome) {
        let jobId: String? = if let engine = shop.engine {
            (try? await engine.printFinishJob(printLog: printLog, machineId: machine.id,
                                              filename: edge.filename)) ?? nil
        } else { nil }

        let photo: Outcome
        if !edge.capture {
            photo = .notFinished
        } else if !machine.hasCamera {
            photo = .noCamera
        } else if let jobId {
            // `.picture` only: a `.paused` frame is a picture of the plate as
            // it was minutes ago, not of the finished print.
            if case .picture(let data) = await Camera.fetch(machine, shop: shop, get: get) {
                photo = await attach(jobId, data) ? .attached(jobId) : .notWritten
            } else {
                photo = .noFrame
            }
        } else {
            photo = .noJob
        }

        let ended = Ended(machineId: machine.id, machineName: machine.name, orderId: jobId,
                          outcome: edge.outcome ?? "cancelled", durationS: edge.durationS,
                          photoTaken: { if case .attached = photo { true } else { false } }(),
                          filename: edge.filename)
        return (ended, photo)
    }
}
