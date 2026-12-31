import Foundation
import Network
import KhaytCore

/// Asking the shop's printers what they are doing.
///
/// The one thing this app could not answer without the Electron app running:
/// "is it printing, and how far along". A shop that has to open a second app to
/// look at its own machine has not stopped using the second app.
///
/// **This file reads.** It polls every protocol a machine can be set to —
/// Moonraker, OctoPrint, PrusaLink, Duet (standalone and SBC), Repetier over
/// HTTP; Bambu over MQTT (`BambuMqtt`); Elegoo SDCP over a WebSocket
/// (`SdcpSocket`) — see `spoken`, which is the list the code obeys. It used to
/// say "Moonraker only, for now" and "it reads only", and both stopped being
/// true long before the comment did.
///
/// **Commands live elsewhere, and only where a protocol can take them.**
/// Pause, resume and cancel are `PrinterControl`; exclude-object is
/// `PrinterControl.drop`; upload-and-start is `PrinterSend`; the smart plug is
/// `SmartPlug`. Which verbs a protocol has is `lib/printer-commands.js`'s
/// `supports` — the card asks `PrinterControl.offers` and does not draw a
/// button that would only fail (Bambu and SDCP have none yet; Repetier cannot
/// pause). Nothing here sends a printer anything but a read.
///
/// **The reading is `lib/`'s.** Each protocol's payload is turned into a
/// status by its shared module (`lib/moonraker.js` and siblings), and the
/// corrections in there — each found on a real printer — are not re-decided in
/// Swift. What is Swift is the socket and the clock, and, for Klipper, asking
/// `/printer/objects/list` once per machine so the shared reader knows which
/// filament sensors to judge a runout by.
@MainActor
@Observable
final class PrinterWatch {

    /// What a machine last said, and when.
    struct Reading: Sendable, Equatable {
        var status: KhaytEngine.PrinterStatus?
        /// Why there is no status. A sentence a shop can act on, not a socket's
        /// vocabulary — `explainPrinterHttp` exists for the same reason.
        var problem: String?
        var at: Date
        /// How many polls in a row have failed.
        ///
        /// `attention.machineState` reads exactly this and calls a machine
        /// `reconnecting` until it reaches three, then `offline` — and only
        /// `offline` reaches the dashboard, by design. Without the count a
        /// printer unreachable all day stayed "reconnecting" for ever and the
        /// one screen a shop leaves open never mentioned it.
        var consecutiveFailures: Int = 0
        /// The last status this printer DID give, carried through failed
        /// polls. Nil for a printer that has never answered — which is the
        /// whole difference between a wifi hiccup and a printer that is off.
        var lastGood: KhaytEngine.PrinterStatus? = nil
        /// When this printer last ANSWERED. `at` moves on a failed poll too,
        /// so it cannot say how stale the picture is. Nil: never, since this
        /// Mac started watching.
        var lastOkAt: Date? = nil
        /// WHY there is no status, in a word no language changes
        /// (`PrinterWatch.failure`), and the HTTP status when there was one.
        /// `problem` is a sentence in the shop's language; a phone cannot
        /// match on that.
        var problemCode: String? = nil
        var httpStatus: Int? = nil
    }

    /// A failed poll as a word a program can match, whatever language the
    /// shop reads. The live rows carry it as `errorCode`.
    ///
    ///   access-refused   the printer answered and said no: HTTP 401 or 403,
    ///                    a handshake or an access code turned down
    ///   http             any other HTTP status (`httpStatus` says which)
    ///   not-set-up       no address, a bad port, a missing serial or mainboard id: nothing was asked
    ///   certificate      a Bambu's certificate is not the one expected
    ///   unreadable       it answered with something that is not its protocol
    ///   unreachable      no answer: off, asleep, another network, hung up
    nonisolated static func failure(_ error: any Error) -> (code: String, http: Int?) {
        if let refusal = error as? Refusal {
            switch refusal {
            case .http(let code, _): return (code == 401 || code == 403 ? "access-refused" : "http", code)
            case .handshakeRefused: return ("access-refused", nil)
            case .noHost, .notALanAddress, .badPort, .needsSerial, .needsMainboardId: return ("not-set-up", nil)
            case .notJSON, .unreadable, .redirected: return ("unreadable", nil)
            default: return ("unreachable", nil)
            }
        }
        if let trouble = error as? SdcpSocket.Trouble {
            if case .refused = trouble { return ("access-refused", nil) }
            return ("unreachable", nil)
        }
        if let trouble = error as? BambuMqtt.Trouble {
            switch trouble {
            case .refused: return ("access-refused", nil)
            case .certificateChanged, .notBambu, .otherPrinter: return ("certificate", nil)
            case .malformed: return ("unreadable", nil)
            default: return ("unreachable", nil)
            }
        }
        return ("unreachable", nil)
    }

    /// How many failed polls in a row a printer that has answered before is
    /// given before it is called not answering. One is a wifi hiccup; three
    /// is the offline alert's own threshold.
    static let graceMisses = 3

    /// What this printer is believed to be doing, or nil when it is not
    /// answering.
    ///
    /// ── ONE ANSWER FOR EVERY SCREEN ────────────────────────────────────────
    ///
    /// The alpha.51 review: the band said the CORE One was "Free · 48:00",
    /// counted it into the capacity total, and "Next up" beside it said "Not
    /// answering". The band gave a silent printer a three-poll grace whether
    /// or not it had EVER answered; Next up gave none at all. Both now ask
    /// this: its status if it answered, its last status while inside the
    /// grace, and nil otherwise — so a printer that has never answered is
    /// not answering from the first miss, and one that has answered keeps
    /// its last word for two more.
    func heard(_ id: Machine.ID) -> KhaytEngine.PrinterStatus? {
        guard let seen = readings[id] else { return nil }
        if let status = seen.status { return status }
        guard seen.consecutiveFailures < Self.graceMisses else { return nil }
        return seen.lastGood
    }

    /// The `statusCache` entry for one status: the shape the shared rules read.
    static func cacheEntry(_ status: KhaytEngine.PrinterStatus, at: Date) -> [String: JSONValue] {
        var entry: [String: JSONValue] = [
            "state": .string(status.state),
            "tempNozzle": status.tempNozzle.map(JSONValue.number) ?? .null,
            "progress": .number(Double(status.progress)),
            "filename": .string(status.filename),
            "lastUpdated": .number(at.timeIntervalSince1970 * 1000),
        ]
        if let left = status.timeRemaining { entry["timeRemaining"] = .number(left) }
        // The runout rule reads exactly this (`printer-alerts.js`: only
        // `filamentOut === true` is news). Absent when the printer cannot say,
        // which the module reads the same as false — not a reason to walk over.
        if let out = status.filamentOut { entry["filamentOut"] = .bool(out) }
        // What the printer says is wrong (`lib/bambu-faults.js` faultText), as
        // main.js passes it. The error rule reads it to tell a print the shop
        // cancelled (0300_400C / 0500_400E) from one that failed — without
        // it every cancelled Bambu print would alert as an error.
        if let fault = status.fault, !fault.isEmpty { entry["fault"] = .string(fault) }
        // The printer's own sentence, which the problem rule reads beside the
        // state word (`lib/printer-problems.js` fromStatus).
        if let said = status.message, !said.isEmpty { entry["message"] = .string(said) }
        return entry
    }

    /// Is this printer laying plastic right now?
    ///
    /// The one place that decides. It lived on a private view in `ShopFloor`,
    /// which is fine while the only thing asking is a card on that screen — and
    /// the band asks too, from `Shop`, because an IDLE printer answers a poll
    /// perfectly well with `progress: 0`. A job still marked printing in the
    /// book against an idle machine would then be drawn as starting now and
    /// running its whole estimate: a confident picture of something that is not
    /// happening.
    static func isPrinting(_ raw: String) -> Bool { raw.lowercased() == "printing" }

    /// Why a machine is not being polled at all, which is different from a poll
    /// that failed.
    enum NotWatched: Equatable {
        case noConnection
        case otherProtocol(String)
        /// The shop marked it under service: it is being repaired or waits for
        /// a part, and asking it every ten seconds would only raise "offline"
        /// alerts about a machine everybody knows is off.
        case underService
        /// Sold, scrapped or given away (`lib/machine-status.js`). Kept for its
        /// history, never asked anything again.
        case retired
    }

    private(set) var readings: [Machine.ID: Reading] = [:]

    /// What has gone wrong, and what to remember about it.
    let notices = PrinterNotice()
    /// The cache as it was at the previous sweep, and the module's own
    /// bookkeeping. Both are handed straight back to it; neither is read here.
    private var previous: [String: JSONValue] = [:]
    private var alertState: JSONValue = .object([:])

    /// What the printers last said, in the shape `dashboard-facts` reads —
    /// the same `{ [machineId]: { state, … } }` main.js keeps. A machine that
    /// has not answered is absent rather than present-and-blank, because the
    /// module treats an absent one as "not counted" and a blank one as live.
    var statusCache: [String: JSONValue] {
        var out: [String: JSONValue] = [:]
        for (id, seen) in readings {
            if let status = seen.status {
                var entry: [String: JSONValue] = [
                    "state": .string(status.state),
                    // The smart plug's rule will not cut power to a hot end.
                    // Electron keeps the whole status object and so has always
                    // carried this; here it was never copied across.
                    "tempNozzle": status.tempNozzle.map(JSONValue.number) ?? .null,
                    "progress": .number(Double(status.progress)),
                    "filename": .string(status.filename),
                    "lastUpdated": .number(seen.at.timeIntervalSince1970 * 1000),
                ]
                // SECONDS LEFT, when the printer gave one — and the delivery
                // promise is what needs it. `lead-time-publish` reads exactly
                // this field to decide between "this lane is busy for 3.5
                // hours" and "this lane is busy and nobody can say for how
                // long", and the second answer drops the lane out of the
                // shop's capacity altogether.
                //
                // Leaving it out was not neutral. Every printing machine fell
                // into the second case, so a shop with one busy printer
                // published a promise computed against no printers at all. It
                // errs late rather than early, which is why it would never have
                // been reported — main.js keeps the whole status object in its
                // cache and has always had the number.
                //
                // Absent, not zero, when the printer did not say: Klipper
                // reports no usable estimate for the first ~1% of a job, and a
                // zero there would read as "finishing now".
                if let left = status.timeRemaining { entry["timeRemaining"] = .number(left) }
                // A SPOOL THAT RAN OUT. `printer-alerts` raises a runout only on
                // `filamentOut === true`, and this cache never carried the
                // field — so the Mac's runout alert, on by default, could not
                // fire for any printer. main.js keeps the whole status object
                // and always had it.
                if let gone = status.filamentOut { entry["filamentOut"] = .bool(gone) }
                out[id] = .object(entry)
            } else if seen.problem != nil {
                // A machine that did not answer is offline, which is a fact the
                // fleet tile has to count — not an absence.
                // `error` is what `isFailedPoll` reads, and the offline alert
                // counts consecutive failed polls. Without this field a printer
                // that had been unreachable for an hour raised nothing at all.
                out[id] = .object([
                    "state": .string("offline"),
                    "error": .string(seen.problem ?? "no answer"),
                    // `machineState` reads this and says "reconnecting" until
                    // it reaches three. One bad poll is a wifi hiccup; three is
                    // a printer somebody has to walk over to.
                    "consecutiveFailures": .number(Double(seen.consecutiveFailures)),
                    "lastUpdated": .number(seen.at.timeIntervalSince1970 * 1000),
                ])
            }
        }
        return out
    }
    private var task: Task<Void, Never>?

    /// How often. Khayt's own poller runs on ten seconds; a printer answers in
    /// milliseconds on a LAN and this is one small request per machine.
    static let every: Duration = .seconds(10)

    /// Long enough for a printer waking its wifi, short enough that a machine
    /// that is off does not hold the loop. Khayt uses the same five seconds.
    static let timeout: TimeInterval = 5

    /// The protocols whose whole conversation this app knows.
    ///
    /// Moonraker was first because it is the one with a machine on the bench.
    /// OctoPrint and PrusaLink joined it once their READING became a module
    /// with its own tests, and once opening an API key was settled — both send
    /// one, and it is `__enc__` on disk.
    ///
    /// Duet is still absent and REPETIER IS NOT, and the note that grouped them
    /// was wrong about one of them. Duet does need a session handshake —
    /// `rr_connect` before any read, and every other request answers 401
    /// without it. Repetier needs nothing of the kind: an `x-api-key` header
    /// and two GETs, which is the same shape as OctoPrint.
    ///
    /// Bambu is not HTTP at all — MQTT over TLS on 8883, and nothing else on
    /// the LAN — so it is a different piece of work rather than a longer
    /// version of this one. `BambuMqtt` is that work. Elegoo's `sdcp` is the
    /// one left.
    static let spoken: Set<String> = ["moonraker", "octoprint", "prusalink",
                                      "repetier", "duet", "bambu", "sdcp"]

    /// The protocols that do not go through `read` at all, because they are not
    /// HTTP and there is no request to make.
    static let notHttp: Set<String> = ["bambu", "sdcp"]

    /// Every protocol a machine can be set to — spoken or not.
    ///
    /// Here so a test can ask "what is NOT spoken" instead of naming one.
    /// Every version of those tests that named a protocol failed the day that
    /// protocol was taught: repetier, then duet, then bambu, three times in a
    /// row, each time for being right.
    static let everyProtocol: Set<String> = ["moonraker", "octoprint", "prusalink",
                                             "repetier", "duet", "bambu", "sdcp"]

    /// Which Duet surface an address answered on last time.
    ///
    /// A Duet is two protocols behind one name and only one of them answers.
    /// Trying the wrong one first costs a failed request on every poll, every
    /// few seconds, forever — so the one that worked is remembered and tried
    /// first. Nothing is persisted: a wrong guess costs one extra request once
    /// per launch, and a machine that is re-flashed between launches is then
    /// found rather than remembered wrongly.
    // Internal, not private: a test says what the poller has already learned.
    static var duetFlavours: [String: String] = [:]

    /// Is this a machine this app can ask? Nil when it can.
    static func notWatched(_ machine: Machine) -> NotWatched? {
        // Before the connection: a retired printer with an address is still
        // not one to ask, and the card says why in those words.
        if machine.isRetired { return .retired }
        if machine.isUnderService { return .underService }
        let type = machine.printerApi?.type ?? ""
        if type.isEmpty || type == "none" { return .noConnection }
        return spoken.contains(type) ? nil : .otherProtocol(type)
    }

    /// The default port for a protocol, when the record does not say.
    static func defaultPort(_ type: String) -> Int {
        switch type {
        case "octoprint": return 80
        case "prusalink": return 80
        case "repetier": return 3344
        case "duet": return 80
        // MQTT over TLS. The FTPS the other app uploads over is 990 and is not
        // this — nothing here uploads.
        case "bambu": return 8883
        // A WebSocket. `lib/sdcp.js` owns the address, and this is only here so
        // the machine form and the port check agree with it.
        case "sdcp": return 3030
        default: return 7125          // Moonraker
        }
    }

    /// The book this is watching for, so a reload of the same book leaves it
    /// running.
    private var watching: URL?

    /// ── ONCE PER BOOK, NOT ONCE PER LOAD ─────────────────────────────────
    ///
    /// `Shop.load` calls this, and every write reloads. It used to start over
    /// each time — clearing the last reading, the alert cooldowns and the stall
    /// clock — so a printer sitting in an error sent a fresh "Printer error"
    /// to the Mac, Telegram and ntfy on every edit, and a stall was never
    /// reported for a shop that edits more often than the stall threshold.
    /// Each sweep reads `shop.machines` afresh, so a machine added or changed
    /// is picked up without a restart. Found by the September 2026 scan.
    func start(shop: Shop) {
        let book = source?.storeURL
        if task != nil, book == watching { return }
        stop()
        watching = book
        // What was printing when this book was last watched, so a print that
        // ended while the app was closed still has its end. A real book only.
        if let book { finishCamera.restore(book: book.path, defaults: .standard) }
        // And the alerts that could not reach the phones before the quit.
        if book != nil { Task { await shop.restoreHeldEvents() } }
        task = Task { [weak self] in
            while !Task.isCancelled {
                await self?.sweep(shop: shop)
                try? await Task.sleep(for: Self.every)
            }
        }
    }

    func stop() {
        task?.cancel()
        task = nil
        watching = nil
        // Every held Bambu connection goes with the book (S2).
        Task { await BambuWatch.shared.stopAll() }
        // The bookkeeping goes with it. A book closed and reopened has not been
        // offline for an hour, and carrying a stall clock across that would
        // raise an alert about a print that finished yesterday.
        previous = [:]
        alertState = .object([:])
        finishCamera.reset()
        // And the readings themselves. Another book's printers, or this book
        // reopened later, would otherwise be drawn as printing from a poll made
        // before it closed, and their first new answer read as that print's end.
        readings = [:]
        pollCache = [:]
        silentUntil = [:]
        ourTalkEnded = [:]
        phoneCommandedAt = [:]
        newPrintAt = [:]
        newPrints = [:]
        bedMovedAt = [:]
    }

    // MARK: - When a printer last changed what it was doing

    /// A silence longer than this may hide a print that began and ended in it.
    nonisolated static let silenceFor: TimeInterval = 90
    /// The first answer after such a silence (this Mac asleep, the printer or the
    /// network away), or one that could not be folded into `pollCache`.
    private var silentUntil: [Machine.ID: Date] = [:]
    /// When this Mac last stopped sending to or commanding a printer. The poll steps
    /// aside meanwhile, and that is not a silence: this Mac was talking to it.
    private var ourTalkEnded: [Machine.ID: Date] = [:]
    /// When a phone's Pause, Resume or Stop last went to a printer from this Mac.
    private(set) var phoneCommandedAt: [Machine.ID: Date] = [:]

    /// When a new print was last SEEN to begin (`PrinterNewPrint`): all that refuses a Stop.
    private(set) var newPrintAt: [Machine.ID: Date] = [:]

    private var newPrints: [Machine.ID: PrinterNewPrint] = [:]

    private func noteNewPrint(_ id: Machine.ID, _ status: KhaytEngine.PrinterStatus, now: Date) {
        let said = PrinterNewPrint.Reading(state: status.state, filename: status.filename, progress: Double(status.progress),
                                           progressSource: status.progressSource, type: status.type)
        if let began = newPrints[id, default: PrinterNewPrint()].hear(said, at: now, talkEnded: ourTalkEnded[id]) {
            newPrintAt[id] = began
        }
    }

    func phoneCommandSent(_ id: Machine.ID, at: Date = Date()) { phoneCommandedAt[id] = at }

    /// The silence before `now`, if there was one: since the last answer, or since
    /// this Mac last finished talking to it.
    private func noteSilence(_ id: Machine.ID, now: Date) {
        guard let heard = readings[id]?.lastOkAt else { return }
        let last = max(heard, ourTalkEnded[id] ?? heard)
        if now.timeIntervalSince(last) > Self.silenceFor { silentUntil[id] = now }
    }

    /// Around an upload or a command (`commanding`).
    func talkBegan(_ id: Machine.ID, at: Date = Date()) { noteSilence(id, now: at) }
    func talkEnded(_ id: Machine.ID, at: Date = Date()) { ourTalkEnded[id] = at }

    private func cached(_ id: Machine.ID, _ key: String) -> Date? {
        guard case .object(let o)? = pollCache[id], case .number(let ms)? = o[key], ms.isFinite else { return nil }
        return Date(timeIntervalSince1970: ms / 1000)
    }

    /// When this printer last changed what it was doing (`printer-poll-cache`
    /// `lastActivityAt`: its first answer since this Mac began watching counts), or
    /// came back from a silence. Nil: not known.
    func lastChangedAt(_ id: Machine.ID) -> Date? {
        guard let activity = cached(id, "lastActivityAt") else { return nil }
        return max(activity, silentUntil[id] ?? activity)
    }

    /// When something may last have reached this printer's bed: its first answer, a
    /// change of what it was doing, or progress that ROSE (a print started outside
    /// Khayt can climb under an idle word). What "Bed is clear" must be later than.
    func bedChangedAt(_ id: Machine.ID) -> Date? {
        guard let moved = bedMovedAt[id] else { return nil }
        return max(moved, silentUntil[id] ?? moved)
    }
    private var bedMovedAt: [Machine.ID: Date] = [:]

    /// Finished, or an error, then idle is not a change here (the rebuild's review, R1):
    /// nothing reaches the bed by it, and a person who cleared it before said so in time.
    /// Progress falls back to 0 on that same step, so only a rise counts.
    private func noteBed(_ id: Machine.ID, before: JSONValue, after: JSONValue, now: Date) {
        func field(_ v: JSONValue, _ key: String) -> JSONValue? {
            if case .object(let o) = v { return o[key] }; return nil
        }
        func number(_ v: JSONValue) -> Double? {
            if case .number(let n)? = field(v, "progress") { return n }; return nil
        }
        let was = field(before, "activityClass"), next = field(after, "activityClass")
        let emptied = (was == .string("finished") || was == .string("person")) && next == .string("idle")
        let rose = (number(after) ?? 0) > (number(before) ?? 0)
        if bedMovedAt[id] == nil || (was != next && !emptied) || rose { bedMovedAt[id] = now }
    }

    /// The edge into a finished print, for the printer's own photo.
    let finishCamera = FinishCamera()


    // ── FREEZING WHAT A FINISHED JOB USED ────────────────────────────────────
    //
    // A printer's filament and duration counters are per-JOB and reset when the
    // next print starts, so the only moment they are true is the edge out of
    // printing. Khayt has captured them there for a while and persisted them
    // under `printerCompletions`; this app read that cache and could not fill
    // it, so a shop running only the Mac never saw a measured figure on the
    // sheet that asks what a job took.

    /// Each machine's cache entry, in the shape `printer-poll-cache` keeps.
    /// Live status included — only the completions are ever written to disk.
    private var pollCache: [String: JSONValue] = [:]
    /// Where each machine's time left was last anchored (`TimeLeftAnchor`): the
    /// whole-percent step it counts down from. Live only, never saved.
    private var timeLeftAnchors: [Machine.ID: TimeLeftAnchor.Anchor] = [:]

    /// Fold one answered poll in, and write the book only if a job just ended.
    private func capture(_ machineId: String, status: KhaytEngine.PrinterStatus,
                         shop: Shop, now: Date = Date()) async {
        // Not folded in: what it changed is not known, so it counts as a change.
        var folded = false
        defer { if !folded { silentUntil[machineId] = now } }
        guard let engine = shop.engine else { return }
        // Through JSON rather than by hand: `PrinterStatus` is `Codable` for
        // exactly this, and a status assembled field by field here would drop
        // whatever somebody adds to it next without anything saying so.
        guard let data = try? JSONEncoder().encode(status),
              let row = try? JSONValue.decode(JSONValue.self, from: data) else { return }
        // THE END OF A PRINT, and the printer's own photo of it. Its own
        // memory and its own rule (`print-finish-photo`), because a completion
        // is frozen for a cancelled print too and a photo must not be — the
        // rule says how it ended. Handed off rather than awaited: a camera
        // five seconds from timing out must not hold the next machine's poll,
        // and nothing it does can fail the poll.
        if let edge = await finishCamera.observe(machineId, status: row, engine: engine),
           let machine = shop.machines.first(where: { $0.id == machineId }) {
            Task { await shop.printEnded(machine, edge: edge) }
        }
        let before = pollCache[machineId] ?? .object([:])
        guard let after = try? await engine.mergePoll(previous: before, status: row, now: now)
        else { return }
        pollCache[machineId] = after
        noteBed(machineId, before: before, after: after, now: now)
        folded = true
        // A WRITE PER POLL WOULD BE A WRITE EVERY TEN SECONDS, per machine, for
        // a cache that changes when a print ENDS. The module answers "did a job
        // just finish" itself, so the book is touched at most once per job.
        guard (try? await engine.completionIsNew(before: before, after: after)) == true else { return }
        await persistCompletions(shop: shop, engine: engine)
    }

    /// Write the finished jobs to the shop's book.
    ///
    /// ── ONLY A BOOK THIS APP HOLDS ────────────────────────────────────────
    ///
    /// `StoreWriter.update` refuses unless this Mac owns the store, which is
    /// the right answer rather than an obstacle: a Khayt that owns the book is
    /// polling these printers itself and writing the same cache, and two
    /// writers would each overwrite the other's completions. The sample is not
    /// a book at all and is never written.
    ///
    /// Read-modify-write INSIDE the chain, for the reason main.js gives at its
    /// own `persistCompletions`: building the write from a long-lived in-memory
    /// copy is how a save made seconds ago is overwritten by a snapshot taken
    /// before it.
    private func persistCompletions(shop: Shop, engine: KhaytEngine) async {
        guard let mine = try? await engine.completionsToPersist(.object(pollCache)) else { return }
        // THIS SESSION'S SHEETS SEE IT AT ONCE. The completion sheet reads
        // `shop.printerCompletions`, which was set only when the book loaded —
        // so a print that ended a minute ago offered the estimate until the
        // next reload, whether or not the write below happened.
        if let seen = try? await engine.mergePersistedCompletions(saved: shop.printerCompletions, mine: mine) {
            shop.completionsFrozen(seen)
        }
        guard let build = shop.source.build else { return }
        do {
            // MERGED WITH WHAT IS ON DISK, inside the chain. `pollCache` starts
            // empty on every launch, so writing it as the whole cache replaced
            // every completion saved before the restart with the one job this
            // session had seen — the measurement persisting exists to keep.
            // lock: system — a printer's own report of a finished print.
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                root["printerCompletions"] = try await engine.mergePersistedCompletions(
                    saved: root["printerCompletions"] ?? .object([:]), mine: mine)
            }
        } catch {
            // NOT SAID OUT LOUD. A shop cannot act on it, the measurement is
            // already in this session's sheets (above), and the ordinary
            // reason is the one that is not a fault: Khayt has the book open
            // and is keeping this cache itself.
            return
        }
    }

    /// Ask every machine once, different hosts at the same time.
    ///
    /// ── ONE SWITCHED-OFF PRINTER USED TO HOLD UP ALL THE OTHERS ───────────
    ///
    /// This asked the machines one after another, so a printer that was off
    /// cost every other printer its whole timeout (5 s for most, 8 s for a
    /// Bambu, 15 s for a Duet) before they were asked at all: the time
    /// between two readings of any printer was ten seconds plus the sum of
    /// every dead one's wait. With five off, a healthy printer's progress
    /// moved every 35 s.
    ///
    /// Now each HOST is its own lane (`lanes`) and the lanes run together, so
    /// a sweep takes as long as its slowest host and no longer. What has not
    /// changed is the reason the old note gave for going one at a time: a
    /// burst of simultaneous requests to a Klipper host is a way to find out
    /// what its request queue does under load, on somebody's live print. One
    /// machine's own requests are still made in order, and so are those of
    /// two machines at one address (several Klipper instances on one board).
    ///
    /// Nothing here leaves the main actor except to wait: every lane is a
    /// main-actor task, and the waiting is `URLSession`'s and the sockets'
    /// own. No blocking work is put on the shared pool.
    ///
    /// Internal, not private: a test sweeps fake printers.
    func sweep(shop: Shop) async {
        let unwatched = forgetUnwatched(shop: shop)
        let forgot = forgetOtherPrinters(shop: shop) || unwatched
        // A Bambu deleted, retired or put under service keeps no connection
        // open: its held session hangs up here, on the sweep after.
        await BambuWatch.shared.retain(Set(shop.machines
            .filter { Self.notWatched($0) == nil && $0.printerApi?.type == "bambu" }.map(\.id)))
        let lanes = Self.lanes(shop.machines.filter { Self.notWatched($0) == nil })
        if Task.isCancelled { return }
        // False from a lane the watch's own cancellation cut short: the book
        // closed, and what the others heard is not told to anybody.
        let finished = await withTaskGroup(of: Bool.self, returning: Bool.self) { group in
            for lane in lanes {
                group.addTask { [weak self] in await self?.ask(lane: lane, shop: shop) ?? true }
            }
            var all = true
            for await whole in group where !whole { all = false }
            return all
        }
        if !finished { return }
        let asked = !lanes.isEmpty
        // The fleet tile is `dashboard-facts`'s answer and it reads this cache,
        // so a dashboard computed before the first poll says every machine is
        // neither live nor offline — it read 0/1 with the machine beside it
        // demonstrably printing.
        if asked {
            await shop.printersAnswered()
            await raiseAlerts(shop: shop)
            // A print just paused, told once (`PrintNoticeLedger`).
            raisePrintNotices(shop: shop)
            // Who each answering printer is, learnt while it answers, and a
            // search for any that went quiet because its address changed
            // (Shop+PrinterMoved.swift). Started, not waited for: a search can
            // take twenty-five seconds and the next poll must not.
            shop.watchForMovedPrinters()
            // Alerts that could not go when they happened (push review).
            shop.flushPendingEvents()
        } else if forgot {
            // Nothing was asked, but a machine's last reading went: the
            // dashboard and the widget still count it until they are told.
            await shop.printersAnswered()
        }
    }

    /// One lane of the sweep: the machines at one address, asked in order.
    /// False when the watch was cancelled before the lane was done.
    private func ask(lane: [Machine], shop: Shop) async -> Bool {
        for machine in lane {
            if Task.isCancelled { return false }
            guard let engine = shop.engine else { continue }
            // Left alone while a person's command is on its way, and dropped
            // when one went out while this was in flight (`poll-yield`).
            guard let answer = await hearUnlessCommanded(machine, engine: engine, shop: shop) else { continue }
            // One at a time, whichever lane it came from (`inTurn`).
            await inTurn { [weak self] in await self?.record(machine, answer, shop: shop) }
        }
        return true
    }

    /// Drop everything remembered about a machine this app no longer asks.
    ///
    /// A printer put under service or retired mid-print kept its last reading
    /// for the rest of the session: the menu bar, the widget and the dashboard
    /// went on calling it printing, its phone's Live Activity never ended, and
    /// when it came back into service its first poll was taken for that old
    /// print's end — a finish event and a power reading spanning the repair.
    /// What it says next starts from nothing, as a machine just added does.
    ///
    /// A machine DELETED from the book is forgotten the same way. A new printer
    /// with no history may be deleted even mid-print, and walking only the
    /// book's machines never reached it again: its reading stayed in every
    /// count and its Live Activity stayed on the phone.
    /// True when anything was dropped.
    @discardableResult
    func forgetUnwatched(shop: Shop) -> Bool {
        let inBook = Set(shop.machines.map(\.id))
        var ids = Set(shop.machines.filter { Self.notWatched($0) != nil }.map(\.id))
        ids.formUnion(Set(readings.keys).union(pollCache.keys).union(finishCamera.machineIds)
            .union(shop.liveActivities.running.keys).subtracting(inBook))
        var forgot = false
        for id in ids where forget(id, shop: shop) { forgot = true }
        return forgot
    }

    /// Everything remembered about one machine. True when it had a reading.
    private func forget(_ id: Machine.ID, shop: Shop) -> Bool {
        let had = readings[id] != nil
        readings[id] = nil
        askedAs[id] = nil
        pollCache[id] = nil
        timeLeftAnchors[id] = nil
        silentUntil[id] = nil
        ourTalkEnded[id] = nil
        phoneCommandedAt[id] = nil
        newPrintAt[id] = nil
        newPrints[id] = nil
        bedMovedAt[id] = nil
        finishCamera.forget(id)
        // The alert module's memory too, or a printer back in service
        // starts with an offline count or a stall clock from before.
        previous[id] = nil
        if case .object(var o) = alertState, o[id] != nil { o[id] = nil; alertState = .object(o) }
        notices.ledger.forget(id)
        shop.printerUnwatched(id)
        return had
    }

    /// Which printer each machine was when it last answered or failed to.
    private var askedAs: [Machine.ID: MachineIdentity] = [:]

    /// A RECORD TURNED INTO ANOTHER PRINTER keeps none of the old one's memory:
    /// idle A, then idle B, read as "nothing has changed", so a "Bed is clear"
    /// said of A let a phone start a print on B. The desktop's is
    /// `lib/main/printer-memory.js`. True when a reading was dropped.
    @discardableResult
    func forgetIfOther(_ id: Machine.ID, _ now: MachineIdentity, shop: Shop) -> Bool {
        guard let was = askedAs[id], !was.isSame(as: now) else { return false }
        return forget(id, shop: shop)
    }

    private func forgetOtherPrinters(shop: Shop) -> Bool {
        var forgot = false
        for m in shop.machines where forgetIfOther(m.id, m.identity, shop: shop) { forgot = true }
        return forgot
    }

    /// Ask the shared module what has just gone wrong, and say it.
    ///
    /// The thresholds, the cooldowns and the stall clock are all
    /// `lib/printer-alerts.js`'s. What this adds is the sentence: the module's
    /// own message is English, and a shop keeping its book in Arabic should not
    /// be told about its printer in another language.
    private func raiseAlerts(shop: Shop) async {
        guard let engine = shop.engine else { return }
        let current = statusCache
        // What to compute: the Mac's own notification, plus anything the
        // shop's Telegram or ntfy asked for — a stall asked of Telegram is
        // computed even though the notification here leaves stalls out.
        let enable = (try? await engine.alertEnable(settings: shop.settingsDict)) ?? KhaytEngine.Alerting.sensible
        guard let found = try? await engine.printerAlerts(
            was: previous, now: current, settings: shop.settingsDict,
            machines: shop.machineRowsInUse, state: alertState,
            enable: enable) else {
            previous = current
            return
        }
        previous = current
        alertState = found.state
        for alert in found.alerts {
            let name = shop.machineName(forId: alert.machineId)
            // A failed print the fault alert has told about is not told again
            // by the finish seam — and one the seam told first ("Print
            // failed") is not a second banner here.
            let toldAsFailed = alert.type == "error" && notices.ledger.faultTold(alert.machineId)
            let title = Self.title(alert.type, machine: name, shop: shop)
            let body = Self.body(alert, machine: name, shop: shop)
            if !toldAsFailed {
                notices.raise(PrinterNotice.Notice(
                    machineId: alert.machineId, machine: name, kind: alert.type,
                    title: title, body: body, at: Date()))
            }
            // AND TO THE SHOP'S PHONE. A notification on this Mac reaches the
            // person at this Mac; Telegram and ntfy reach the one who is not.
            // The switches for both were saved here and never read.
            // A fault the finish seam already told as "Print failed" went to
            // the phones then too (`noticePrintEnded`): not a second message
            // on a channel that took it.
            // The phones get the file's name only where the shop ticked
            // "include job and file names": a G-code file is often named
            // after the customer, and ntfy.sh is public to the topic.
            let bare = Self.body(alert, machine: name, shop: shop, withFile: false)
            await shop.sendAlert(type: alert.type, title: title, body: bare, namedBody: body,
                                 unlessSentAs: toldAsFailed && PrintNoticeKind.failed.wanted
                                     ? PrintNoticeKind.failed.rawValue : nil)
        }
    }

    static func title(_ kind: String, machine: String, shop: Shop) -> String {
        switch kind {
        case "offline": return shop.words.callIt("mac.alert_offline", ["machine": .string(machine)])
        case "stall":   return shop.words.callIt("mac.alert_stalled", ["machine": .string(machine)])
        case "runout":  return shop.words.callIt("mac.alert_runout", ["machine": .string(machine)])
        default:        return shop.words.callIt("mac.alert_error", ["machine": .string(machine)])
        }
    }

    static func body(_ alert: KhaytEngine.PrinterAlerts.Alert, machine: String, shop: Shop,
                     withFile: Bool = true) -> String {
        // The file it was making, and how far it had got. A shop deciding
        // whether to walk over needs both, and "Printer error" alone needs a
        // second look at the app to mean anything.
        var parts: [String] = []
        if withFile, !alert.filename.isEmpty { parts.append(alert.filename) }
        // Clamped, for two reasons: `Int(someDouble)` traps on an infinity or a
        // NaN, and a percentage outside 0-100 is not one — a printer reporting
        // 5000 would have printed "5000%" on the shop floor.
        if alert.progress > 0 {
            parts.append(shop.words.numeral(Int(min(100, max(0, alert.progress.isFinite ? alert.progress : 0)))) + "%")
        }
        if parts.isEmpty { parts.append(alert.state) }
        return parts.joined(separator: " · ")
    }

    /// Ask one machine now, out of turn.
    ///
    /// After a command: a button that appears to do nothing until the next poll
    /// — ten seconds away — is a button somebody presses again, and pressing
    /// `cancel` twice is harmless while pressing `pause` twice is not.
    func refresh(_ machine: Machine, shop: Shop) async {
        // Not one the sweep leaves alone on purpose (`notWatched`).
        guard machine.inService else { return }
        await poll(machine, shop: shop)
    }

    private func poll(_ machine: Machine, shop: Shop) async {
        guard let engine = shop.engine else { return }
        guard let answer = await hearUnlessCommanded(machine, engine: engine, shop: shop) else { return }
        await record(machine, answer, shop: shop)
    }

    // MARK: - Stepping aside for a person's command (C6, lib/poll-yield.js)

    /// Ask one machine, unless a person's command is on its way to it; nil
    /// when the printer was left alone, or when a command went out while the
    /// answer was in flight. That answer was read before the command landed:
    /// recording it drew "Printing" again after Pause was pressed.
    private func hearUnlessCommanded(_ machine: Machine, engine: KhaytEngine, shop: Shop) async -> Heard? {
        let before = try? await engine.pollYieldState(machine.id)
        if before?.yielding == true { return nil }
        let answer = await hear(machine, engine: engine, shop: shop)
        if let before, let after = try? await engine.pollYieldState(machine.id),
           after.yielding || after.seq != before.seq { return nil }
        return answer
    }

    /// How long after a command's reply the printer is asked again.
    static let settlePoll: Duration = .milliseconds(1500)

    /// Run a person's command to `machine`: the poll leaves that printer
    /// alone until the reply (or the failure), and asks it again a moment
    /// after, rather than leaving its card on the old state until the next
    /// sweep. A command that never answers releases its printer by the
    /// rule's own limit, so a lost reply cannot freeze a card.
    func commanding<T>(_ machine: Machine, shop: Shop,
                                 _ command: () async throws -> T) async throws -> T {
        let engine = shop.engine
        talkBegan(machine.id)
        let token = try? await engine?.pollYieldBegin(machine.id)
        let result: Result<T, Error>
        do { result = .success(try await command()) } catch { result = .failure(error) }
        // Only when it answered: a printer that did not was silent all the while.
        if case .success = result { talkEnded(machine.id) }
        try? await engine?.pollYieldEnd(machine.id, token: token ?? nil)
        pollSoon(machine, shop: shop)
        return try result.get()
    }

    /// One more ask, a moment after a command settled, through the same
    /// recording as every poll. Skipped when another command went out since.
    private func pollSoon(_ machine: Machine, shop: Shop) {
        Task { @MainActor [weak self, weak shop] in
            try? await Task.sleep(for: Self.settlePoll)
            guard let self, let shop, machine.inService, let engine = shop.engine,
                  let state = try? await engine.pollYieldState(machine.id),
                  !state.yielding, state.justSettled else { return }
            guard let answer = await self.hearUnlessCommanded(machine, engine: engine, shop: shop) else { return }
            await self.inTurn { [weak self] in await self?.record(machine, answer, shop: shop) }
        }
    }

    /// The machines to ask, grouped by the address they are at.
    ///
    /// Each lane is asked in order and the lanes are asked together. Machines
    /// that name the same host share a lane whatever their ports, because two
    /// Klipper instances on one board are one small computer answering both.
    /// Compared as written (trimmed, case ignored): a host entered once by
    /// name and once by address is two lanes, which is the old burst worry
    /// only for a shop that typed one printer in twice.
    /// Lanes in the order their first machine has in the book.
    static func lanes(_ machines: [Machine]) -> [[Machine]] {
        var order: [String] = []
        var byHost: [String: [Machine]] = [:]
        for machine in machines {
            let host = (machine.printerApi?.host ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if byHost[host] == nil { order.append(host) }
            byHost[host, default: []].append(machine)
        }
        return order.compactMap { byHost[$0] }
    }

    /// How one machine is asked. A seam: a test stands fake printers here, so
    /// a sweep can be watched without a network.
    var asking: (Machine, KhaytEngine, _ key: String, _ accessCode: String) async throws
        -> KhaytEngine.PrinterStatus = { machine, engine, key, accessCode in
        try await PrinterWatch.ask(machine, engine: engine, key: key, accessCode: accessCode, held: true)
    }

    /// The last recording a sweep started, so the next waits for it.
    private var recordingTail: Task<Void, Never>?

    /// Run `work` after every recording asked for before it.
    ///
    /// The sweep hears several printers at once, but what a reading sets off
    /// (the finished-print cache, the write of it to the book, the photo) was
    /// written for one printer at a time and reads what the one before left.
    /// So the asking overlaps and the recording does not.
    private func inTurn(_ work: @escaping @MainActor () async -> Void) async {
        let before = recordingTail
        let mine = Task { @MainActor in
            await before?.value
            await work()
        }
        recordingTail = mine
        await mine.value
    }

    /// What one ask came back with: the status, or the sentence that says
    /// why there is none.
    enum Heard: Sendable {
        case status(KhaytEngine.PrinterStatus)
        case problem(String, code: String, http: Int?)
    }

    /// Ask one machine and hand back what it said, or why it did not.
    /// Records nothing.
    private func hear(_ machine: Machine, engine: KhaytEngine, shop: Shop) async -> Heard {
        // The API key, opened at the moment it is sent and never held.
        // Moonraker in trusted-client mode needs none; the other two always
        // do, and an unset one must be sent as NOTHING rather than as the
        // string "undefined" — which is the mistake main.js records having
        // made.
        var key = ""
        if let sealed = machine.printerApi?.apiKey, !sealed.isEmpty, let build = source {
            key = (try? await Secrets.open(sealed, for: build)) ?? ""
        }
        // A Bambu's access code, the same way — and only for a Bambu.
        var accessCode = ""
        if machine.printerApi?.type == "bambu",
           let sealed = machine.printerApi?.accessCode, !sealed.isEmpty, let build = source {
            accessCode = (try? await Secrets.open(sealed, for: build)) ?? ""
        }
        do {
            return .status(try await asking(machine, engine, key, accessCode))
        } catch {
            let why = Self.failure(error)
            return .problem(Self.say(error, shop.words), code: why.code, http: why.http)
        }
    }

    /// What a printer says now, written down nowhere; nil when it does not answer within
    /// `limit`. Asked also while this Mac uploads to it, when the poll steps aside.
    func saysNow(_ machine: Machine, shop: Shop, limit: Duration = .seconds(5)) async -> KhaytEngine.PrinterStatus? {
        guard let engine = shop.engine else { return nil }
        let heard = PhoneLatch<Heard>()
        Task { @MainActor in heard.open(await self.hear(machine, engine: engine, shop: shop)) }
        guard case .status(let says)? = await heard.wait(atMost: limit) else { return nil }
        return says
    }

    /// Write down what one machine said, and act on it.
    /// `now` is the tests' to say.
    func record(_ machine: Machine, _ answer: Heard, shop: Shop, now: Date = Date()) async {
        let asked = machine.identity
        // Asked before the record became another printer: not that one's answer.
        if let held = shop.machines.first(where: { $0.id == machine.id }),
           !held.identity.isSame(as: asked) { return }
        forgetIfOther(machine.id, asked, shop: shop)
        askedAs[machine.id] = asked.remembering(askedAs[machine.id])
        switch answer {
        case .status(let heard):
            let loadedBefore = readings[machine.id]?.status?.loaded ?? []
            // Before the reading is replaced, so no gate can see the new one without it.
            noteSilence(machine.id, now: now)
            noteNewPrint(machine.id, heard, now: now)
            // Counted down from the last whole-percent step, not climbing between
            // them (TimeLeftAnchor; the desktop's poll cache does the same).
            var status = heard
            let ticked = TimeLeftAnchor.apply(timeLeftAnchors[machine.id], state: status.state,
                                              progressSource: status.progressSource, filename: status.filename,
                                              progress: Double(status.progress),
                                              timeRemaining: status.timeRemaining, now: now)
            timeLeftAnchors[machine.id] = ticked.anchor
            status.timeRemaining = ticked.timeRemaining
            readings[machine.id] = Reading(status: status, problem: nil, at: now,
                                           consecutiveFailures: 0, lastGood: status, lastOkAt: now)
            // A spool swapped on the machine changes what the library can call
            // ready on it. Only then: a recount on every poll would be every
            // few seconds for nothing.
            if (status.loaded ?? []) != loadedBefore { shop.loadedChanged() }
            // The phones' Live Activities, which only a push can move while
            // the phone is closed. Sends nothing for a shop not on Khayt Cloud,
            // and never waits: the post runs on its own.
            shop.liveActivityHeard(machine, status: status)
            // AFTER the reading is recorded, because a shop looking at the
            // screen should not wait on a store write to see its printer's
            // progress move. This is the only thing that notices a job ending.
            await capture(machine.id, status: status, shop: shop, now: now)
        case .problem(let why, let code, let http):
            let before = readings[machine.id]?.consecutiveFailures ?? 0
            let last = readings[machine.id]?.status ?? readings[machine.id]?.lastGood
            readings[machine.id] = Reading(status: nil, problem: why, at: now,
                                           consecutiveFailures: before + 1, lastGood: last,
                                           lastOkAt: readings[machine.id]?.lastOkAt,
                                           problemCode: code, httpStatus: http)
        }
    }

    /// Which book this watch belongs to, so a credential can be opened.
    var source: StoreReader.Build?

    /// Ask one machine what it is doing, by whichever protocol it speaks.
    ///
    /// ── THE POLL AND THE TEST BUTTON ASK THE SAME WAY ────────────────────
    ///
    /// The machine sheet's Test button used to call `read` for every type, so
    /// a Bambu or an Elegoo was asked the Moonraker HTTP question and the
    /// shop was told its correctly-set-up printer did not answer. One function
    /// for both means the button tests what the poller will actually do.
    ///
    /// `key` and `accessCode` arrive OPENED, by the caller, at the point of
    /// use — this never reads the book's sealed fields itself.
    ///
    /// `held` is the poller: a Bambu is read from its held connection
    /// (`BambuWatch`), started on first ask. The Test button passes false — it
    /// reads a held connection when one already points at the same printer
    /// with the same code, and otherwise asks once and hangs up, because a
    /// draft on a sheet is not yet a machine to keep a connection open to.
    static func ask(_ machine: Machine, engine: KhaytEngine, key: String, accessCode: String,
                    held: Bool = false,
                    fetch: @escaping (URLRequest) async throws -> (Data, URLResponse) = {
                        try await PrinterWatch.session.data(for: $0)
                    }) async throws -> KhaytEngine.PrinterStatus {
        let base = try await baseURL(machine, engine: engine)
        switch machine.printerApi?.type {
        case "sdcp":
            return try await askSdcp(machine, engine: engine, base: base)
        case "bambu":
            // Not `read`: there is no request and no response, so the seam
            // that every other protocol shares has nothing to stand in for.
            return try await askBambu(machine, engine: engine, base: base, accessCode: accessCode,
                                      held: held)
        default:
            return try await read(machine, engine: engine, base: base, key: key, fetch: fetch)
        }
    }

    /// Is this address on the shop's own network, by the rule `baseURL`
    /// applies to a printer? Asked before any request that carries a
    /// printer's credential — a camera URL is matched against the printer's
    /// host, and a printer host that is itself public was never checked.
    nonisolated static func onThisNetwork(_ url: URL, engine: KhaytEngine,
                                          lookUp: @escaping @Sendable (String) async -> [String] = { await WebhookClient.addresses(of: $0) })
    async -> Bool {
        await pinned(url, engine: engine, lookUp: lookUp) != nil
    }

    /// The same URL, aimed at the address `baseURL`'s rule checked — or nil
    /// when that rule refuses it.
    ///
    /// ── A CAMERA'S NAME IS RESOLVED TOO ──────────────────────────────────
    ///
    /// This used to apply only the text rule, which passes any name, so a
    /// synced or restored `webcam.snapshotUrl` (or printer host) naming
    /// `cam.attacker.example` was fetched with the printer's API key or Bambu
    /// access code on every frame — the hole #1955 closed for the poller and
    /// left open here. And checking a name, then letting `URLSession` look it
    /// up again, is a race a rebinding name wins. So a request that may carry
    /// a credential is built from THIS URL, never the one in the book.
    nonisolated static func pinned(_ url: URL, engine: KhaytEngine,
                                   lookUp: @escaping @Sendable (String) async -> [String] = { await WebhookClient.addresses(of: $0) })
    async -> URL? {
        // The switch never blocks the shop's own network, but while it is on
        // an address that leads outside is refused here too (`lan`).
        guard OutboundGate.shared.allows(.lan, host: url.host(percentEncoded: false)) else { return nil }
        guard let raw = url.host(percentEncoded: false), !raw.isEmpty,
              let host = try? await engine.printerHost(raw), !host.isEmpty,
              (try? await engine.printerHostAllowed(host)) == true,
              let target = await pinnedAddress(host, engine: engine, lookUp: lookUp) else { return nil }
        guard target != host else { return url }
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        parts.host = target
        return parts.url
    }

    /// The address to connect to for a host that passed the text rule: the
    /// host itself when it is an address, otherwise the checked IPv4 answer
    /// (or the name, when every answer is link-local IPv6 — the resolver drops
    /// the zone it would need). Nil when the name resolves to nothing, or to
    /// any address a printer may not be at.
    nonisolated static func pinnedAddress(_ host: String, engine: KhaytEngine,
                                          lookUp: @Sendable (String) async -> [String]) async -> String? {
        if IPv4Address(host) != nil || IPv6Address(host) != nil { return host }
        let addresses = await lookUp(host)
        guard !addresses.isEmpty else { return nil }
        for address in addresses {
            let bare = String(address.split(separator: "%", maxSplits: 1).first ?? "")
            guard await SmartPlug.addressAllowed(bare, engine: engine) else { return nil }
        }
        return addresses.first(where: { !$0.contains(":") }) ?? host
    }

    // MARK: - The conversations

    /// One machine's whole exchange, whichever protocol it speaks.
    ///
    /// `fetch` is a seam: the orchestration — which endpoints are asked for and
    /// which failures may be survived — is where the 2026-08-27 audit found its
    /// defects, and it is the half that cannot be tested by driving a parser.
    /// The slicer's metadata for the file each machine is printing, by machine.
    ///
    /// Keyed on the metadata PATH, which encodes the filename — see the use
    /// below. Held rather than re-asked because Moonraker's file metadata is
    /// static for a given file and a poll runs every few seconds.
    private static var fileMeta: [String: (path: String, meta: [String: JSONValue]?)] = [:]

    /// An Elegoo resin printer's whole exchange. A WebSocket, so nothing that
    /// follows applies either.
    ///
    /// The mainboard id is the ADDRESS on this protocol — every frame is
    /// topic-addressed by it — and it is not printed on the machine, so a shop
    /// gets one by scanning the network. Without it there is nothing to ask and
    /// nothing would answer, which would read as a printer that is switched off.
    ///
    /// No credential: SDCP has none. The machine is reached by address alone,
    /// which is why the LAN check on `base` is the only guard there is and why
    /// it matters more here than anywhere else.
    static func askSdcp(_ machine: Machine, engine: KhaytEngine,
                        base: URL) async throws -> KhaytEngine.PrinterStatus {
        let board = (machine.printerApi?.serial ?? machine.printerApi?.printerSlug ?? "")
            .trimmingCharacters(in: .whitespaces)
        guard !board.isEmpty else { throw Refusal.needsMainboardId }
        guard let host = base.host() else { throw Refusal.noHost }
        // The address comes from the shared module rather than being written
        // here, so the two apps cannot knock on different doors.
        guard let url = URL(string: try await engine.sdcpWebsocketUrl(host)) else {
            throw Refusal.noHost
        }
        return try await SdcpSocket(url: url, mainboardId: board).status(engine: engine)
    }

    /// A Bambu's whole exchange. MQTT, so nothing above applies.
    ///
    /// The serial is required and is NOT a credential — it is printed on the
    /// machine — but every topic is scoped by it, so without one there is
    /// nothing to subscribe to and the attempt would time out on the message
    /// about Developer Mode, which would be a lie.
    static func askBambu(_ machine: Machine, engine: KhaytEngine,
                         base: URL, accessCode: String,
                         held: Bool = false) async throws -> KhaytEngine.PrinterStatus {
        let config = try bambuConfig(machine, base: base, accessCode: accessCode)

        // THE HELD CONNECTION (S2). One per machine, `pushall` at most every
        // five minutes, deltas merged — see `BambuSession`. The first ask
        // waits for the first full report; after that a sweep reads at once.
        let watch = BambuWatch.shared
        if held || watch.existing(machine.id, config: config) != nil {
            let session = await watch.session(for: machine.id, config: config, accessCode: accessCode)
            let state = try await session.status(wait: .seconds(8))
            watch.noteTrust(machine.id, verifiedByBambu: await session.verifiedByBambu)
            guard let status = try await engine.bambuStatus(held: state) else {
                throw Refusal.unreadable("bambu")
            }
            return status
        }

        let conversation = BambuConversation(host: config.host, port: config.port,
                                             accessCode: accessCode, serial: config.serial)
        let report = try await conversation.status()
        // The shared module decides what the report MEANS, and returns nothing
        // for a delta — which `status()` has already filtered for, so a nil
        // here is a full message this app could not read rather than a partial
        // one it should have ignored.
        guard let status = try await engine.bambuStatus(report: report) else {
            throw Refusal.unreadable("bambu")
        }
        return status
    }

    /// Where a Bambu is, checked: a serial (every topic is scoped by it), a
    /// host that passed `baseURL`'s guard, and a port that is a port.
    static func bambuConfig(_ machine: Machine, base: URL,
                            accessCode: String) throws -> BambuSession.Config {
        let serial = (machine.printerApi?.serial ?? "").trimmingCharacters(in: .whitespaces)
        guard !serial.isEmpty else { throw Refusal.needsSerial }
        guard let host = base.host() else { throw Refusal.noHost }
        // `exactly:`, not a conversion that traps: the port field takes any
        // number, and 88830 saved once crashed the app on every launch.
        guard let port = UInt16(exactly: machine.printerApi?.port ?? Int(BambuMqtt.defaultPort)), port > 0
        else { throw Refusal.noHost }
        return BambuSession.Config(host: host, port: port, serial: serial, accessCode: accessCode)
    }

    static func read(_ machine: Machine, engine: KhaytEngine, base: URL, key: String,
                     fetch: @escaping (URLRequest) async throws -> (Data, URLResponse))
        async throws -> KhaytEngine.PrinterStatus {
        let type = machine.printerApi?.type ?? ""
        let get: (String) async throws -> [String: JSONValue] = { path in
            try await Self.get(base, path: path, key: key, type: type, fetch: fetch)
        }

        switch type {
        case "octoprint":
            // `/api/printer` is guarded by `abort(409, "Printer is not
            // operational")` in server/api/printer.py, 1.11 and 2.0 alike, and
            // that is OctoPrint running with the printer switched off — most of
            // any working day. `/api/job` carries no such guard and its `state`
            // reads "Offline" from the connection's own string. So the job is
            // asked for unconditionally and the printer TOLERANTLY; any other
            // status is still a fault.
            let job = try await get("/api/job")
            var printer: [String: JSONValue]?
            do { printer = try await get("/api/printer") }
            catch Refusal.http(409, _) { printer = nil }
            return try await engine.octoprintStatus(printer: printer, job: job)

        case "duet":
            // ── TWO PROTOCOLS BEHIND ONE NAME ────────────────────────────
            //
            // RepRapFirmware standalone and DuetSoftwareFramework on an SBC.
            // Different endpoints, a different shape of connect, and a
            // different status for "you have no session" — 401 and 403. Only
            // one of them answers for a given machine, so the one that did is
            // remembered and tried first; trying the wrong surface first costs
            // a failed request every few seconds, forever.
            //
            // UNAUTHENTICATED FIRST, and a handshake only when refused. A
            // standalone Duet with no password — which is most of them — then
            // costs exactly two requests, the same as before this existed.
            // Named `base64` until it was read by somebody writing a second
            // caller: it is the ADDRESS, not an encoding of it, and a lookup
            // that encoded it would look correct and match nothing.
            let address = base.absoluteString
            let remembered = Self.duetFlavours[address]
            let order = remembered.map { [$0, $0 == "standalone" ? "sbc" : "standalone"] }
                ?? ["standalone", "sbc"]
            var lastError: Error?

            for flavour in order {
                do {
                    let ep = try await engine.duetEndpoints(flavour: flavour, password: key)
                    var extra: [String: String] = [:]

                    func model() async throws -> ([String: JSONValue], [String: JSONValue]?) {
                        let live = try await Self.get(base, path: ep.live, key: key, type: type,
                                                      headers: extra, fetch: fetch)
                        // Nil on SBC, which returns the whole model in one
                        // call; and allowed to fail standalone, because losing
                        // the file name must not cost the numbers.
                        guard let filePath = ep.file else { return (live, nil) }
                        let file = try? await Self.get(base, path: filePath, key: key, type: type,
                                                       headers: extra, fetch: fetch)
                        return (live, file)
                    }

                    var got: ([String: JSONValue], [String: JSONValue]?)
                    do {
                        got = try await model()
                    } catch Refusal.http(ep.unauthorized, _) {
                        let raw = try await Self.get(base, path: ep.connect, key: key, type: type,
                                                     fetch: fetch)
                        let answer = try await engine.duetConnect(flavour: flavour, raw: raw)
                        guard answer.ok else { throw Refusal.handshakeRefused(answer.error ?? "no reason given") }
                        if let session = answer.sessionKey { extra["X-Session-Key"] = session }
                        got = try await model()
                    }

                    Self.duetFlavours[address] = flavour
                    return try await engine.duetStatus(live: got.0, file: got.1)
                } catch {
                    lastError = error
                }
            }

            // Both object-model surfaces refused. `rr_status` predates the
            // object model entirely and exists only standalone — the last
            // thing to try, not the first.
            do {
                let ep = try await engine.duetEndpoints(flavour: "standalone", password: key)
                guard let legacy = ep.legacy else { throw lastError ?? Refusal.noHost }
                let data = try await Self.get(base, path: legacy, key: key, type: type, fetch: fetch)
                return try await engine.duetLegacyStatus(data)
            } catch {
                throw lastError ?? error
            }

        case "repetier":
            // TWO CALLS, AND THE JOB IS NOT ON THE ONE YOU WOULD ASK.
            //
            // `stateList` is the MACHINE — temperatures, extruder, layer.
            // `listPrinter` is the JOB — `done`, `job`, `paused`, `online`.
            // Reading the job off `stateList`, where Repetier's own reference
            // lists neither field, is what made every Repetier machine read
            // Idle at 0% with no filename in the other app. `lib/repetier.js`
            // holds that correction; this calls it rather than repeating it.
            //
            // The listing may fail on its own: losing the job must not cost the
            // temperatures the first call returned — the rule the PrusaLink
            // branch below follows, for the same reason.
            let slug = machine.printerApi?.printerSlug.flatMap { $0.isEmpty ? nil : $0 } ?? "default"
            let escaped = slug.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? slug
            let state = try await get("/printer/api/\(escaped)?a=stateList")
            let listing = try? await get("/printer/api/\(escaped)?a=listPrinter")
            return try await engine.repetierStatus(state: state, listing: listing, slug: slug)

        case "prusalink":
            // `/api/v1/status` carries no file information at any firmware
            // version, so the name comes from `/api/v1/job` — which answers 204
            // when nothing is printing. That second request is allowed to fail
            // entirely: a missing name must not cost the temperatures and the
            // progress the first one returned.
            let status = try await get("/api/v1/status")
            let job = try? await get("/api/v1/job")
            return try await engine.prusalinkStatus(status: status, job: job)

        default:
            // ── WHAT THIS MACHINE HAS, ASKED ONCE ────────────────────────
            //
            // The filament sensors (and the chamber and per-head fans) are
            // DISCOVERED from `/printer/objects/list`, because a hardcoded
            // sensor name finds nothing on the U1 — see
            // `lib/filament-sensors.js`. The desktop has done this since Sep
            // 2026 (`moonrakerSensors` in main.js); the Mac passed nothing, so
            // `filamentOut` was always null and a runout raised no alert.
            let watching = await Self.watching(machine, base: base, engine: engine, get: get)
            var query = try await engine.moonrakerQuery(watching: watching)
            // What the printer says is wrong (U1 idea 5): two more objects in
            // the same read, only for a printer that listed them.
            for name in Self.discovered[Self.discoveryKey(machine, base: base)]?.problemObjects ?? [] {
                query += "&" + name
            }
            let reply = try await get("/printer/objects/query?" + query)
            // Only the machines that need it pay for the second request, and a
            // failure there keeps toolhead zero's reading rather than nothing.
            var hot: [String: JSONValue]?
            let hotName = try await engine.moonrakerActiveExtruder(reply)
            // Klipper names a toolchanger's heads `extruder1`, `extruder2`…
            // but a hand-written config may use `_`, and escaping it would ask
            // for an object the printer does not have.
            if let hotName {
                hot = try? await get("/printer/objects/query?" + hotName.uriComponent)
            }
            // ── THE SLICER'S OWN ESTIMATE FOR THIS FILE ──────────────────
            //
            // Without it the adapter works the time left out from how much of
            // the print has happened so far, and two percent in that is
            // worthless: this shop's U1 reported twenty-two and a half hours
            // left on a file the slicer had named `4h24m`.
            //
            // Moonraker's per-file metadata cannot change while that file is
            // printing, so it is asked ONCE per file and held. The path encodes
            // the filename, which makes it the cache key: a new file asks
            // again, the same file never does, and an idle printer (no path)
            // asks nothing.
            //
            // A failed lookup is remembered as a nil `meta` FOR THAT PATH, so a
            // file whose slicer wrote no estimate is not re-requested every few
            // seconds for the length of the print. It falls back to
            // extrapolating, which is what this did before.
            var meta: [String: JSONValue]?
            if let path = try? await engine.moonrakerMetadataPath(forReply: reply) {
                if let held = fileMeta[machine.id], held.path == path {
                    meta = held.meta
                } else {
                    meta = try? await get(path)
                    fileMeta[machine.id] = (path: path, meta: meta)
                }
            } else {
                fileMeta[machine.id] = nil
            }
            return try await engine.moonrakerStatus(reply, hot: hot, hotName: hotName, fileMeta: meta,
                                                    watching: watching)
        }
    }

    /// What each Klipper machine was found to have, keyed by machine AND
    /// address, so a printer moved to another IP is asked again.
    ///
    /// Klipper's object list changes only across a firmware restart, so a
    /// good answer is held for the session, as main.js holds it. A FAILED one
    /// is not held for ever, which is where this parts from the desktop: a
    /// printer switched off when the app opened would otherwise never have its
    /// sensors found until the next launch, and the Mac app runs for days. It
    /// is asked again after `rediscoverAfter`, not on every poll — a request
    /// every ten seconds to a machine that is not answering helps nobody.
    struct Discovery: Sendable {
        var watch: KhaytEngine.MoonrakerWatch
        var ok: Bool
        var at: Date
        /// The printer's problem objects (a Snapmaker U1's exception list and
        /// power-loss flag), when its own objects list names them. Asked for
        /// only then: a Klipper printer without them is never asked.
        var problemObjects: [String] = []
    }
    // Internal, not private: a test says what the poller has already learned.
    static var discovered: [String: Discovery] = [:]
    static let rediscoverAfter: TimeInterval = 300

    static func discoveryKey(_ machine: Machine, base: URL) -> String {
        machine.id + "|" + base.absoluteString
    }

    /// The machine's discovered objects, asking `/printer/objects/list` when
    /// this session has not, or when the last ask failed long enough ago.
    /// Never throws: a failed discovery is "no sensors", not a failed poll.
    static func watching(_ machine: Machine, base: URL, engine: KhaytEngine,
                         get: (String) async throws -> [String: JSONValue],
                         now: Date = Date()) async -> KhaytEngine.MoonrakerWatch {
        let key = discoveryKey(machine, base: base)
        if let held = discovered[key],
           held.ok || now.timeIntervalSince(held.at) < rediscoverAfter {
            return held.watch
        }
        do {
            let list = try await get("/printer/objects/list")
            var watch = try await engine.moonrakerDiscover(list)
            // Which head each sensor watches, once with the list. A printer
            // that does not say leaves it to the sensors' names.
            if SensorHeads.worthAsking(sensors: watch.sensors.count, heads: watch.heads),
               let config = try? await get(SensorHeads.path) {
                watch.sensorHeads = SensorHeads.read(config, sensors: watch.sensors)
            }
            discovered[key] = Discovery(watch: watch, ok: true, at: now,
                                        problemObjects: KhaytEngine.moonrakerProblemObjects(in: list))
            return watch
        } catch {
            discovered[key] = Discovery(watch: .nothing, ok: false, at: now)
            return .nothing
        }
    }

    // MARK: - The socket

    enum Refusal: Error, CustomStringConvertible, Equatable {
        case noHost
        case notALanAddress(String)
        case badPort(Int)
        case redirected
        case http(Int, String)
        case notJSON
        case noHistoryKept(String)
        /// A handshake the machine itself turned down — a wrong Duet password,
        /// most often. Its own case because "the printer said no" and "the
        /// request failed" are different things to a shop staring at a card.
        case handshakeRefused(String)
        /// A Bambu with no serial. Every MQTT topic is scoped by it, so there
        /// is nothing to subscribe to — and the attempt would otherwise run out
        /// its clock and blame Developer Mode, which would be untrue.
        case needsSerial
        /// A full message that could not be read into a status.
        case unreadable(String)
        /// An Elegoo with no mainboard id. It is the address on that protocol,
        /// not a credential, and it is not printed on the machine — a scan is
        /// how a shop gets one.
        case needsMainboardId

        /// English, for `String(describing:)` and logs. What a shop READS
        /// goes through `PrinterWatch.say(_:_:)`, in the shop's language —
        /// both spell the same sentence out of `Words`' own table, so there is
        /// one copy of it to reword.
        var description: String {
            guard let said = PrinterWatch.sentence(self) else { return "\(self)" }
            return Words.english(said.key, said.params)
        }
    }

    /// Where to reach a machine, refused unless it is on this network.
    ///
    /// The guard is `lib/printer-host.js`'s, not a Swift opinion. A public
    /// address here is server-side request forgery with a printer card as the
    /// pretext, and the spellings that matter are the numeric ones —
    /// `2130706433` and `127.1` are loopback and neither looks like an address.
    ///
    /// ── A NAME IS CHECKED BY WHAT IT RESOLVES TO ──────────────────────────
    ///
    /// The shared rule judges a host by its text, and any name passes it —
    /// `attacker.com`, or `127.0.0.1.nip.io`, which points back at this Mac.
    /// The poll sends the printer's API key, and Bambu's MQTT its access code,
    /// so a book whose printer host was changed (a sync, a restore, an import)
    /// handed the real key to whoever answered. Now every address a name
    /// resolves to must be one a printer may be at, and the request goes to
    /// the checked IPv4 address, so the name cannot change its answer between
    /// the check and the connection (`SmartPlug.target`, the same rule). A
    /// `.local` name that resolves only to link-local IPv6 is checked and
    /// sent by name, because the resolver drops the zone it would need.
    static func baseURL(_ machine: Machine, engine: KhaytEngine,
                        lookUp: @escaping @Sendable (String) async -> [String] = { await WebhookClient.addresses(of: $0) })
    async throws -> URL {
        let raw = machine.printerApi?.host ?? ""
        let host = try await engine.printerHost(raw)
        guard !host.isEmpty else { throw Refusal.noHost }
        try OutboundGate.shared.require(.lan, host: host)
        guard try await engine.printerHostAllowed(host) else { throw Refusal.notALanAddress(host) }
        let port = machine.printerApi?.port ?? defaultPort(machine.printerApi?.type ?? "")
        guard port > 0, port <= 65535 else { throw Refusal.badPort(port) }
        guard let target = await pinnedAddress(host, engine: engine, lookUp: lookUp) else {
            throw Refusal.notALanAddress(host)
        }
        let shown = target.contains(":") ? "[\(target)]" : target
        guard let url = URL(string: "http://\(shown):\(port)") else { throw Refusal.noHost }
        return url
    }

    /// One GET, with the redirect refused.
    ///
    /// A misconfigured or compromised printer host must not be able to 302 this
    /// off the address that was checked and onto loopback or a metadata
    /// endpoint — the check above would then have guarded nothing.
    static func get(_ base: URL, path: String, key: String = "", type: String = "",
                    headers: [String: String] = [:],
                    timeout seconds: TimeInterval = timeout,
                    fetch: ((URLRequest) async throws -> (Data, URLResponse))? = nil)
        async throws -> [String: JSONValue] {
        guard let url = URL(string: base.absoluteString + path) else { throw Refusal.noHost }
        try OutboundGate.shared.require(.lan, url: url)
        var request = URLRequest(url: url)
        request.timeoutInterval = seconds
        request.httpMethod = "GET"
        // Guarded on a non-empty key: an unset one previously sent the literal
        // string "undefined" as the header value in the Electron app, and
        // Moonraker in trusted-client mode needs no key at all — so sending a
        // junk one is worse than sending none.
        if !key.isEmpty, ["octoprint", "prusalink", "moonraker", "repetier"].contains(type) {
            request.setValue(key, forHTTPHeaderField: "X-Api-Key")
        }
        // Duet's session key, and anything else a protocol earns mid-poll. Set
        // AFTER the api-key rule above so a protocol that uses both is not
        // fighting itself over one header.
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        let (data, response) = try await (fetch ?? { try await Self.session.data(for: $0) })(request)
        if let http = response as? HTTPURLResponse {
            if (300..<400).contains(http.statusCode) { throw Refusal.redirected }
            guard (200..<300).contains(http.statusCode) else {
                throw Refusal.http(http.statusCode, String(decoding: data.prefix(200), as: UTF8.self))
            }
            // 204 No Content is a legitimate answer, not an empty body to parse
            // — PrusaLink sends it when nothing is printing.
            if http.statusCode == 204 { return [:] }
        }
        guard let decoded = try? JSONValue.decode([String: JSONValue].self, from: data) else {
            throw Refusal.notJSON
        }
        return decoded
    }

    /// One request that is NOT a GET, with the same refusals.
    ///
    /// Separate from `get` rather than a flag on it, because the two are read
    /// in different frames of mind: `get` is the poller, running every few
    /// seconds and allowed to fail quietly, and this changes what a machine is
    /// doing right now. The guards are identical on purpose — a 302 must not be
    /// able to move a `cancel` onto a different address any more than it can
    /// move a poll.
    @discardableResult
    static func send(_ base: URL, path: String, method: String,
                     body: JSONValue? = nil, contentType: String? = nil,
                     key: String = "", type: String = "",
                     headers: [String: String] = [:],
                     timeout seconds: TimeInterval = timeout,
                     fetch: ((URLRequest) async throws -> (Data, URLResponse))? = nil)
        async throws -> [String: JSONValue] {
        guard let url = URL(string: base.absoluteString + path) else { throw Refusal.noHost }
        try OutboundGate.shared.require(.lan, url: url)
        var request = URLRequest(url: url)
        request.timeoutInterval = seconds
        request.httpMethod = method
        if !key.isEmpty, ["octoprint", "prusalink", "moonraker", "repetier"].contains(type) {
            request.setValue(key, forHTTPHeaderField: "X-Api-Key")
        }
        // A session key and anything else a protocol earned, after the key
        // rule so the two never fight over one header.
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        if let body, case .object = body {
            request.httpBody = try? JSONEncoder().encode(body)
            request.setValue(contentType ?? "application/json", forHTTPHeaderField: "Content-Type")
        } else if let body, case .string(let text) = body {
            // TEXT, sent as text. A Duet on an SBC takes its G-code as the body
            // of `POST /machine/code`, `text/plain` — and this used to send only
            // object bodies, so every pause and resume went out EMPTY.
            request.httpBody = Data(text.utf8)
            request.setValue(contentType ?? "text/plain", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await (fetch ?? { try await Self.session.data(for: $0) })(request)
        if let http = response as? HTTPURLResponse {
            if (300..<400).contains(http.statusCode) { throw Refusal.redirected }
            guard (200..<300).contains(http.statusCode) else {
                throw Refusal.http(http.statusCode, String(decoding: data.prefix(200), as: UTF8.self))
            }
        }
        // A command's answer is usually empty and always uninteresting — what
        // matters is that it was accepted. An unparseable body is not a failure
        // here, unlike in `get` where the body IS the answer.
        return (try? JSONValue.decode([String: JSONValue].self, from: data)) ?? [:]
    }

    /// One upload of a whole sliced file, with the same refusals as `send`.
    ///
    /// Its own session, because a G-code file is not a command: tens or
    /// hundreds of megabytes over a shop's Wi‑Fi to a printer's small board
    /// can take minutes, and `session` gives up long before that. The redirect
    /// is refused all the same — an upload moved onto another address by a
    /// 302 is the same forgery a moved `cancel` would be.
    static func upload(_ base: URL, path: String, method: String, headers: [String: String],
                       body: Data, fetch: ((URLRequest) async throws -> (Data, URLResponse))? = nil)
        async throws {
        guard let url = URL(string: base.absoluteString + path) else { throw Refusal.noHost }
        try OutboundGate.shared.require(.lan, url: url)
        var request = URLRequest(url: url)
        request.timeoutInterval = uploadTimeout
        request.httpMethod = method
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        request.httpBody = body
        let (data, response) = try await (fetch ?? { try await Self.uploadSession.data(for: $0) })(request)
        if let http = response as? HTTPURLResponse {
            if (300..<400).contains(http.statusCode) { throw Refusal.redirected }
            guard (200..<300).contains(http.statusCode) else {
                throw Refusal.http(http.statusCode, String(decoding: data.prefix(200), as: UTF8.self))
            }
        }
    }

    /// Ten minutes for a whole file — long enough for a large plate over slow
    /// Wi‑Fi, short enough that a printer that went away is eventually said.
    static let uploadTimeout: TimeInterval = 600

    private static let uploadSession: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        config.urlCache = nil
        config.timeoutIntervalForRequest = uploadTimeout
        config.timeoutIntervalForResource = uploadTimeout
        return URLSession(configuration: config, delegate: NoRedirects.shared, delegateQueue: nil)
    }()

    /// Which Duet firmware answered last at this address, if the poller has
    /// learned it. Empty when it has not, which the shared module reads as
    /// "try the usual one first".
    /// KEYED ON THE ADDRESS ITSELF. The poller's local for this is called
    /// `base64` and holds `base.absoluteString` — it is not encoded at all, and
    /// encoding it here would look right and never match.
    static func knownDuetFlavour(for base: URL) -> String {
        duetFlavours[base.absoluteString] ?? ""
    }

    /// A session that does not follow redirects and keeps nothing.
    ///
    /// No cache: a printer's status is the one thing that must never come from
    /// one, and a poll every ten seconds would otherwise fill a cache with
    /// answers that were already stale when they were written.
    ///
    /// Also what the machine sheet's Test button and camera probe use: they
    /// carry the same API key to the same printer, and `URLSession.shared`
    /// follows a redirect — key and all — wherever the printer points it.
    static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        config.urlCache = nil
        config.timeoutIntervalForRequest = timeout
        config.timeoutIntervalForResource = timeout * 2
        return URLSession(configuration: config, delegate: NoRedirects.shared, delegateQueue: nil)
    }()

    /// `redirect: 'manual'`, in AppKit's vocabulary.
    private final class NoRedirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
        static let shared = NoRedirects()
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest,
                        completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)   // hand back the 3xx; `get` refuses it
        }
    }

    /// Put a reading in place, for a test that has no printer to ask.
    func setReadingForTesting(_ id: Machine.ID, _ reading: Reading) { readings[id] = reading }
    func forgetReadingForTesting(_ id: Machine.ID) { readings[id] = nil; pollCache[id] = nil; silentUntil[id] = nil }

    /// And take them away again. The snapshot runner puts readings in place to
    /// photograph a screen that needs them, then photographs a dozen more —
    /// and a planted "printing" left behind claims a machine is running for
    /// the rest of the run.
    func clearReadingsForTesting() { readings.removeAll() }

    // MARK: - What the machine itself remembers

    /// How many of its own jobs to ask a printer for.
    ///
    /// The same 500 Khayt asks for. It is a history, not a feed: 133 jobs is
    /// what the machine on this bench has, and a shop that has run more than
    /// five hundred wants the recent ones.
    static let historyLimit = 500

    /// The machine's own job history, mapped by the shared module.
    ///
    /// A LONGER TIMEOUT than a status poll. Five hundred jobs with their
    /// metadata is a real reply, and a printer that is also printing builds it
    /// slowly — Khayt allows thirty seconds for the same request.
    /// Which printers keep a job history this app can read.
    ///
    /// ── THE COMMENT WAS RIGHT AND THE CONDITION WAS NOT ───────────────────
    ///
    /// The machine card said, in as many words, "Klipper keeps one; the other
    /// six protocols do not expose one Khayt can read" — and then offered the
    /// menu item whenever `notWatched(machine) == nil`, which is true for all
    /// three protocols this app speaks. So a shop that linked a Prusa was
    /// offered "Read history", and `/server/history/list` — Moonraker's path,
    /// asked of a PrusaLink box — came back 404 with no explanation of why an
    /// action the app had just offered could not work.
    ///
    /// Reported by a shop the day it linked its CORE One.
    static func keepsHistory(_ machine: Machine) -> Bool {
        (machine.printerApi?.type ?? "") == "moonraker"
    }

    static func history(_ machine: Machine, engine: KhaytEngine) async throws -> [JSONValue] {
        guard notWatched(machine) == nil else {
            throw Refusal.notALanAddress(machine.printerApi?.host ?? "")
        }
        guard keepsHistory(machine) else {
            throw Refusal.noHistoryKept(machine.printerApi?.type ?? "")
        }
        let base = try await baseURL(machine, engine: engine)
        let raw = try await get(base, path: "/server/history/list?limit=\(historyLimit)",
                                timeout: 30)
        guard case .object(let result)? = raw["result"] else { throw Refusal.notJSON }
        return try await engine.printerHistoryJobs(result)
    }

    // MARK: - Saying it

    /// `2h 14m`, or `14m`. Not a countdown to the second: the estimate is
    /// extrapolated from progress and does not deserve that much precision.
    ///
    /// In the shop's language. It was "33m" on the Arabic dashboard (alpha.51
    /// review): the units were English letters built here, so the one figure
    /// on a machine card that changes every minute was the one not translated.
    /// The shape of it now comes from `Words`; the numerals stay Western.
    @MainActor
    static func spell(_ seconds: Double, _ words: Words) -> String {
        let total = Int(saturating: seconds.rounded())
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        if hours > 0 {
            return words.callIt("mac.dur_hm", ["h": .string(String(hours)), "m": .string(String(minutes))])
        }
        if minutes > 0 { return words.callIt("mac.dur_m", ["m": .string(String(minutes))]) }
        return words.callIt("mac.dur_under_1m")
    }

    /// Which signal a percentage came from, as a word key — or nothing.
    ///
    /// ── ONLY FROM THE ADAPTER THAT ACTUALLY CHOOSES ───────────────────────
    ///
    /// Moonraker is the one that picks between signals, so it is the one whose
    /// choice is worth naming. OctoPrint's `completion` and PrusaLink's
    /// `progress` are percentages their own servers computed, and calling
    /// either "by file position" would be inventing a fact about someone
    /// else's firmware.
    ///
    /// The screen said it did this and did not. `lib/sdcp.js` sets
    /// `progressSource` as well — to `time` or `none` — and the view captioned
    /// anything it did not recognise as "by file position", so a resin printer
    /// reporting its own elapsed ticks was described in terms of a file it
    /// does not have. Nothing threw and no test failed, because the producer's
    /// tests assert `time` and the view had none. So: the TYPE decides whether
    /// to caption at all, and an unknown source is not described rather than
    /// described wrongly.
    static func progressCaption(type: String, source: String?) -> String? {
        guard type == "moonraker", let source else { return nil }
        switch source {
        // NOT "as the printer shows it", which is what this said and which is
        // a claim about somebody else's firmware — the exact mistake the note
        // above warns about for the byte case, made here instead.
        //
        // M73 is the SLICER's own percentage, and it counts elapsed TIME. The
        // panel on a Snapmaker U1 counts file position, so the two genuinely
        // differ mid-print: 57% here against 63% there, on a print measured
        // end to end. Both are right about different questions, and the caption
        // has to say which one this is or the difference reads as a fault.
        //
        // Khayt's is the better clock, and that was measured rather than
        // assumed: over thirty samples of one print, M73 predicted the finish
        // to a mean of two minutes; the printer's own model was five, and wrong
        // by thirteen at its worst.
        case "m73": return "mac.by_time"
        case "layers": return "mac.by_layers"
        case "bytes": return "mac.by_bytes"
        default: return nil
        }
    }

    static func degrees(_ value: Double) -> String { "\(Int(saturating: value.rounded()))°" }

    /// A heater as a card shows it: "212/220°" while it holds a target, the
    /// reading alone when it has none or the target is 0 (heater off). A
    /// reading of 34° next to "0" reads as a fault; it is a cold machine.
    static func heat(_ now: Double, target: Double?) -> String {
        guard let target, target.isFinite, target > 0 else { return degrees(now) }
        return "\(Int(saturating: now.rounded()))/\(Int(saturating: target.rounded()))°"
    }

    /// One figure on the card's tuning row.
    struct Tuning: Equatable {
        let key: String       // the Words key for its tooltip
        let symbol: String
        let percent: Int
    }

    /// Fan, speed and flow, as the card draws them — the RULE for which ones,
    /// so a test can ask it rather than read a view.
    ///
    /// Only while a job runs: an idle fan at 0% is not news. Speed and flow
    /// only when they differ from 100, which is "as sliced" — loud only when
    /// abnormal, the house rule for state on a control. Clamped, because a
    /// percentage cast from a junk double traps.
    static func tuning(_ status: KhaytEngine.PrinterStatus, running: Bool) -> [Tuning] {
        guard running else { return [] }
        func whole(_ v: Double?) -> Int? {
            guard let v, v.isFinite else { return nil }
            return Int(min(10_000, max(0, v.rounded())))
        }
        var out: [Tuning] = []
        if let fan = whole(status.fanPart) { out.append(Tuning(key: "mac.part_fan", symbol: "fan", percent: min(100, fan))) }
        if let speed = whole(status.speedFactor), speed != 100 {
            out.append(Tuning(key: "mac.speed_factor", symbol: "speedometer", percent: speed))
        }
        if let flow = whole(status.flowFactor), flow != 100 {
            out.append(Tuning(key: "mac.flow_factor", symbol: "drop", percent: flow))
        }
        return out
    }

    /// A failure in the vocabulary of the person who has to fix it, in the
    /// shop's language. This is what the Test button, the machine card and
    /// the menu bar show.
    static func say(_ error: any Error, _ words: Words) -> String {
        guard let said = sentence(error) else { return (error as NSError).localizedDescription }
        return words.callIt(said.key, said.params)
    }

    /// A failure from a command, an upload or a plug — where most errors are
    /// the printer's and some are this app's own. Ours are said in the shop's
    /// language; anything else keeps its own description, which for this
    /// app's error types is more use than `localizedDescription`'s
    /// "The operation couldn't be completed".
    static func problem(_ error: any Error, _ words: Words) -> String {
        sentence(error) == nil ? String(describing: error) : say(error, words)
    }

    /// The same sentence in English, for a log or a test with no `Words`.
    nonisolated static func say(_ error: any Error) -> String {
        guard let said = sentence(error) else { return (error as NSError).localizedDescription }
        return Words.english(said.key, said.params)
    }

    nonisolated static func say(_ trouble: SdcpSocket.Trouble) -> String { say(trouble as any Error) }
    nonisolated static func say(_ trouble: BambuMqtt.Trouble) -> String { say(trouble as any Error) }

    /// Which sentence a failure is, as a key in `Words`' own table and its
    /// parameters. Nil for an error with no sentence of ours, which is said in
    /// the system's own words (`localizedDescription`).
    ///
    /// ── A REFUSAL, SILENCE AND A HANG-UP ARE THREE SENTENCES ─────────────
    ///
    /// Collapsing them into "could not reach the printer" is what makes a
    /// diagnostic useless: the shop cannot tell whether to look at the
    /// network, the machine, or the print it just sent. Every printer
    /// diagnostic is chosen here, in one file, and spelled once in `Words` —
    /// so the Developer Mode sentence, the one somebody will want to reword,
    /// has one home in each language.
    nonisolated static func sentence(_ error: any Error) -> (key: String, params: [String: JSONValue])? {
        if let refusal = error as? Refusal {
            switch refusal {
            case .handshakeRefused(let why): return ("mac.pw_handshake", ["why": .string(why)])
            case .needsSerial: return ("mac.pw_needs_serial", [:])
            case .unreadable(let type): return ("mac.pw_unreadable", ["type": .string(type)])
            case .needsMainboardId: return ("mac.pw_needs_mainboard", [:])
            case .noHost: return ("mac.pw_no_host", [:])
            case .notALanAddress(let host): return ("mac.pw_not_lan", ["host": .string(host)])
            case .badPort(let port): return ("mac.pw_bad_port", ["port": .string(String(port))])
            case .redirected: return ("mac.pw_redirected", [:])
            case .http(let code, let body):
                return body.isEmpty
                    ? ("mac.pw_http", ["code": .string(String(code))])
                    : ("mac.pw_http_body", ["code": .string(String(code)), "body": .string(body)])
            case .noHistoryKept(let type):
                return type.isEmpty ? ("mac.pw_no_history_any", [:])
                                    : ("mac.pw_no_history", ["type": .string(type)])
            case .notJSON: return ("mac.pw_not_json", [:])
            }
        }
        if let trouble = error as? SdcpSocket.Trouble {
            switch trouble {
            // The printer ANSWERED. Its own words, not ours.
            case .refused(let why): return ("mac.pw_sdcp_refused", ["why": .string(why)])
            case .silent: return ("mac.pw_sdcp_silent", [:])
            case .unconfirmed: return ("mac.pw_unconfirmed", [:])
            case .closed: return ("mac.pw_closed", [:])
            case .socket(let why): return ("mac.pw_unreachable", ["why": .string(why)])
            }
        }
        if let trouble = error as? BambuMqtt.Trouble {
            switch trouble {
            case .malformed: return ("mac.pw_malformed", [:])
            case .certificateChanged: return ("mac.pw_cert_changed", [:])
            case .notBambu(let why): return ("mac.pw_cert_not_bambu", ["why": .string(why)])
            case .otherPrinter(let name):
                return ("mac.pw_cert_other_printer", ["name": .string(name.isEmpty ? "?" : name)])
            case .refused(let code): return ("mac.pw_code_refused", ["code": .string(String(code))])
            case .silent:
                // NAMING DEVELOPER MODE FIRST IS THE POINT OF THIS MESSAGE.
                //
                // Reaching here means the socket opened and the printer said
                // nothing, which is what Developer Mode being off looks like
                // and only that: a wrong access code is refused with a CONNACK
                // and a wrong address never connects, so neither lands on this
                // line. A message naming address, access code and LAN mode
                // would be listing three things that are all correct.
                return ("mac.pw_bambu_silent", [:])
            case .wentQuiet: return ("mac.pw_bambu_quiet", [:])
            case .commandRefused(let why):
                return why.isEmpty ? ("mac.pw_bambu_refused_bare", [:])
                                   : ("mac.pw_bambu_refused", ["why": .string(why)])
            case .unconfirmed: return ("mac.pw_unconfirmed", [:])
            case .closed("hungUp"): return ("mac.pw_closed", [:])
            case .closed("cancelled"): return ("mac.pw_conn_closed", [:])
            case .closed(let why): return ("mac.pw_unreachable", ["why": .string(why)])
            }
        }
        let ns = error as NSError
        guard ns.domain == NSURLErrorDomain else { return nil }
        switch ns.code {
        case NSURLErrorTimedOut: return ("mac.pw_timed_out", [:])
        case NSURLErrorCannotConnectToHost, NSURLErrorNetworkConnectionLost: return ("mac.pw_cannot_connect", [:])
        case NSURLErrorCannotFindHost: return ("mac.pw_cannot_find", [:])
        default: return nil
        }
    }

    /// What a printer says it is doing, in the shop's language where Khayt
    /// has a word for it — the machine card's words, so the Test button and
    /// the card cannot call one state two things.
    static func stateWord(_ raw: String, _ words: Words) -> String {
        switch raw.lowercased() {
        case "printing": return words.callIt("mach.live_printing")
        case "standby", "ready", "complete": return words.callIt("mach.live_idle")
        case "paused": return words.callIt("rec.paused")
        case "error": return words.callIt("mach.live_error")
        default: return raw
        }
    }
}
