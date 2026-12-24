import Foundation

/// A QC failure, as the book records it: what the failed print is costed
/// from, the write of the failure itself, and what the shop chose after it.
///
/// MOVED here from the Mac's `KhaytApp` (`Shop.failedCosting`,
/// `Shop.usesAttempt`, `Shop.writeQcFailure`, `Shop.applyQcNext`, Dec 16
/// 2026) so the iPhone's QC-fail sheet runs the same Swift as the Mac — a
/// job in QC is only ever failed, never cancelled, on every app (Turki,
/// Dec 16). A pure move: the Mac calls this, and what it writes is unchanged.
/// The desktop's `renderer/waste.js failedCostingFor` builds the same costing,
/// field for field (`test/fixtures/qc-fail-costing-vectors.json`). Where the
/// two once differed, Turki chose the desktop's answer (Dec 16): a stopped
/// print is costed at the progress recorded when it ENDED, and a job whose
/// machineId is blank is on no machine; and a blank tariff is not sent.
///
/// What stays on the Mac is what only the Mac has: which print last ended on
/// a machine (with how far it got) and the plug meter's kept attempt
/// (`Shop.failedCosting(order:machines:settings:inspected:)` reads them and
/// hands them in), and its Undo, built from `Change`.
public enum QcFailureBook {

    // MARK: - What a failed print is costed from

    /// How the last print on the job's machine ended, when it was THIS job's
    /// (the Mac's `FinishCamera.Ended`, as much of it as the costing reads).
    public struct PrintEnd: Equatable, Sendable {
        /// Seconds, by the printer's own counter; nil when it never said.
        public var durationS: Double?
        /// How far it got (0–100) when it ended: the printer's word on the
        /// edge, else its last word while printing; nil when it never said.
        public var progress: Double?
        public init(durationS: Double?, progress: Double? = nil) {
            self.durationS = durationS
            self.progress = progress
        }
    }

    /// The last print that ended on a machine, as this device saw it — the
    /// Mac's finish seam. The iPhone has none.
    public struct LastEnd: Equatable, Sendable {
        /// The job the book named for it, or nil when it could not say.
        public var orderId: String?
        public var end: PrintEnd
        public init(orderId: String?, end: PrintEnd) { self.orderId = orderId; self.end = end }
    }

    /// The same costing, from what this device saw end on each machine
    /// (`lastEnds`, by machine id): the end counts only when the book named
    /// THIS job for it — another job's print on the same machine is not this
    /// one's hours.
    public static func failedCosting(order o: [String: JSONValue], machines: [JSONValue],
                                     settings: [String: JSONValue] = [:],
                                     lastEnds: [String: LastEnd],
                                     attempt: KhaytEngine.EnergyReading?, inspected: Bool) -> JSONValue {
        let jobId = plainString(o["id"]) ?? ""
        let machineId = plainString(o["machineId"]) ?? ""
        let ended = lastEnds[machineId].flatMap { $0.orderId == jobId ? $0.end : nil }
        return failedCosting(order: o, machines: machines, settings: settings,
                             ended: ended, attempt: attempt, inspected: inspected)
    }

    /// What a failed attempt is costed from, for `lib/failed-print-cost.js`:
    /// `{ machine, settings: { elecRate }, actualHours, progress, energy }`.
    ///
    /// The hours are the PRINTER's, from the finish seam, when the last print
    /// that ended on the job's machine was this job's (`ended`); else the
    /// job's actual time for an inspected print (it ran to the end); else the
    /// rule scales the estimate by the progress at failure — 100% for an
    /// inspected print, and for one that stopped, the progress recorded when
    /// it ended (`ended.progress`) — never the printer's status now, which
    /// has gone back to 0 by the time a failure is logged.
    ///
    /// `settings` is the shop's: only its tariff (`elecRate`) travels, so a
    /// failed print's electricity is charged what the shop pays rather than
    /// Khayt's 0.18 — there is no preset on this path to say otherwise.
    public static func failedCosting(order o: [String: JSONValue], machines: [JSONValue],
                                     settings: [String: JSONValue] = [:],
                                     ended: PrintEnd?,
                                     attempt: KhaytEngine.EnergyReading?, inspected: Bool) -> JSONValue {
        let machineId = plainString(o["machineId"]) ?? ""
        var out: [String: JSONValue] = [:]
        // A blank machineId is NO machine — never a match for a machine whose
        // own id is blank (the desktop's answer, Turki Dec 16).
        if !machineId.isEmpty, let machine = machines.first(where: { recordId($0) == machineId }) {
            out["machine"] = machine
        }
        // A blank tariff ("") is not said, as on the desktop.
        if let tariff = settings["elecRate"], tariff != .null, tariff != .string("") {
            out["settings"] = .object(["elecRate": tariff])
        }

        if let s = ended?.durationS, s > 0 {
            out["actualHours"] = .number(s / 3600)
        } else if inspected, let h = plainNumber(o["actualPrintTime"]), h > 0 {
            out["actualHours"] = .number(h)
        }
        if inspected {
            out["progress"] = .number(100)
        } else if let p = ended?.progress, p.isFinite, p > 0 {
            out["progress"] = .number(p)
        }

        // The attempt's own plug reading. An inspected print finished, so its
        // reading is already on the job — and that one wins: a meter attempt
        // for the same job is an EARLIER stopped print (cancelled at 40%, then
        // reprinted whole), and costing the full failed print at the stopped
        // one's 300 Wh under-costs it. A stopped print's was kept by the meter.
        if inspected, let wh = plainNumber(o["actualEnergyWh"]), wh > 0 {
            var e: [String: JSONValue] = ["wh": .number(wh)]
            if case .object(let meta)? = o["actualEnergy"], let c = meta["coverage"] { e["coverage"] = c }
            out["energy"] = .object(e)
        } else if let attempt {
            out["energy"] = attempt.json
        }
        return .object(out)
    }

    /// Whether `failedCosting` took its energy from the meter's kept attempt —
    /// in which case the attempt is spent once the waste row is saved.
    public static func usesAttempt(order o: [String: JSONValue],
                                   attempt: KhaytEngine.EnergyReading?, inspected: Bool) -> Bool {
        guard attempt != nil else { return false }
        if inspected, let wh = plainNumber(o["actualEnergyWh"]), wh > 0 { return false }
        return true
    }

    // MARK: - The failure's write

    /// One record this write touched, for the caller's Undo.
    public enum Change: Equatable, Sendable {
        /// An existing record, before and after (stamped).
        case edited(collection: String, id: String, was: [String: JSONValue], now: [String: JSONValue])
        /// A record this write made (the waste row).
        case created(collection: String, id: String)
    }

    /// The QC failure's write, on a book in memory: the order, the waste row
    /// and the shelf, in one swap. Returns what it touched, in order — the
    /// order, the waste row as a record this action CREATED, then the spools.
    public static func writeFailure(_ root: inout [String: JSONValue], order: JSONValue,
                                    waste wasteRow: JSONValue, inventory: [JSONValue],
                                    ordersBefore orders: [JSONValue],
                                    shelfBefore: [JSONValue]) -> [Change] {
        var changes: [Change] = []
        write(&root, "printLog", changed: [order], before: orders, into: &changes)

        // Newest first, the way the waste screen reads it. A new row is
        // not an edit to an existing one, so nothing is stamped.
        var waste = rows(root, "wasteLog")
        waste.insert(wasteRow, at: 0)
        root["wasteLog"] = .array(waste)
        // Made by this action, so undoing it takes the row away again — a
        // failure undone whose scrap stayed on the waste screen would
        // overstate the shop's waste.
        if let wasteId = recordId(wasteRow) {
            changes.append(.created(collection: "wasteLog", id: wasteId))
        }

        // THE SHELF, in the same swap. A failed print takes its filament off
        // the spools it was printing from — a book saying a print failed and
        // wasted 200g while the spool still holds them has told the shop it
        // has filament it has already burned. Only the spools it actually
        // touched are stamped.
        write(&root, "inventory", changed: inventory, before: shelfBefore, into: &changes)
        return changes
    }

    /// Put changed rows back, stamping only the ones that actually changed.
    ///
    /// Stamping a row that did not change would push it to the cloud as an edit
    /// nobody made, and on a shop with two machines that is how the older build
    /// gets to win with a stale copy.
    static func write(_ root: inout [String: JSONValue], _ collection: String,
                      changed: [JSONValue], before: [JSONValue], into changes: inout [Change]) {
        guard !changed.isEmpty else { return }
        var byId: [String: JSONValue] = [:]
        for row in changed { if let id = recordId(row) { byId[id] = row } }

        var out = before
        var touched = false
        for i in out.indices {
            guard let id = recordId(out[i]), let next = byId[id], next != out[i] else { continue }
            guard case .object(let was) = out[i], case .object(var now) = next else { continue }
            StoreWriter.stamp(&now)
            changes.append(.edited(collection: collection, id: id, was: was, now: now))
            out[i] = .object(now)
            touched = true
        }
        guard touched else { return }
        root[collection] = .array(out)
    }

    // MARK: - What the shop chose after it

    /// What the shop chose after a QC failure, with QC switched on.
    public enum Next: Equatable, Sendable {
        /// Keep the failed job as a scrapped record. Nothing more is made.
        case scrap
        /// A new, linked job to print it again. `cost` is `shop` (no charge —
        /// our defect) or `billable`.
        case reprint(cost: String)
    }

    /// The failed job, scrapped, and — for a reprint — the linked new job, in
    /// the SAME write as the failure itself: a book where the job failed and
    /// its reprint does not exist yet is a job nobody is printing.
    ///
    /// `tokens` and `partIdBase` are the caller's to mint (random bytes, an
    /// id base), as they were on the Mac. `offlineIdTag` is the iPhone's, which
    /// writes its own book: the reprint then takes no invoice number and moves
    /// no counter (its settings travel no outbox). Returns the new job's id, if
    /// one was made. A BILLABLE REPRINT WITH A PART NOBODY CAN PRICE WAITS, and
    /// the failure does not (Dev Hub, Dec 24): the job is scrapped all the same,
    /// and `uncosted` names the parts for the caller to say what is missing (`noRate`:
    /// the currency there is no rate for).
    public static func applyNext(_ next: Next, failedId: String, root: inout [String: JSONValue],
                                 engine: KhaytEngine, now: Date,
                                 tokens: (tracking: [UInt8], quoteApproval: [UInt8]),
                                 partIdBase: String, offlineIdTag: [UInt8]? = nil)
        async throws -> (reprintId: String?, uncosted: [String], noRate: String?) {
        let at = StoreWriter.iso(now)
        var orders = rows(root, "printLog")
        guard let i = orders.firstIndex(where: { recordId($0) == failedId }) else { return (nil, [], nil) }
        orders[i] = try await engine.qcMarkScrapped(orders[i], at: at)
        root["printLog"] = .array(orders)
        guard case .reprint(let cost) = next else { return (nil, [], nil) }
        guard let answer = try await engine.linkedReprint(
            of: failedId, printLog: orders, settings: settings(root), now: now,
            tokens: tokens,
            inventory: rows(root, "inventory"), consumables: rows(root, "consumables"),
            clients: rows(root, "clients"), reason: "qc_fail", cost: cost,
            partIdBase: partIdBase, offlineIdTag: offlineIdTag) else { return (nil, [], nil) }
        let made: KhaytEngine.LinkedReprint
        switch answer {
        case .uncosted(let parts): return (nil, parts, nil)
        case .noRate(let code): return (nil, [], code)
        case .made(let done): made = done
        }
        root["printLog"] = .array(made.printLog)
        root["settings"] = .object(made.settings)
        if case .object(let o) = made.order { return (plainString(o["id"]), [], nil) }
        return (nil, [], nil)
    }

    // MARK: - The one way in: gate, record, write, then scrap or reprint

    /// What went wrong, as the sheet asks it.
    public struct Failure: Equatable, Sendable {
        public var failureType: String
        /// `major` | `minor` (lib/qc-failure.js reads anything else as major).
        public var severity: String
        public var reason: String
        /// Grams wasted; 0 when nobody typed any.
        public var weight: Double
        public var inspector: String?
        /// `severity` has no default: a caller that does not say is refused
        /// by the compiler, not silently recorded as major.
        public init(failureType: String, severity: String, reason: String,
                    weight: Double, inspector: String?) {
            self.failureType = failureType; self.severity = severity; self.reason = reason
            self.weight = weight; self.inspector = inspector
        }
    }

    /// Why a QC failure was not recorded. Nothing was written.
    public enum Refusal: Error, Equatable, Sendable {
        /// The job is not in the book (deleted, or never there).
        case gone
        /// The job is not at the QC stage: only a job being inspected can fail
        /// inspection. `status` is where it is.
        case notInQc(status: String)
        /// The job already failed QC and was kept as a scrapped record.
        case scrapped
        /// The job's failure at THIS inspection is already recorded
        /// (`failedThisRound`): a second would be a second waste row and the
        /// filament off the shelf twice. It leaves QC by a plain move.
        case alreadyFailed
    }

    /// WHAT HAPPENS TO THE JOB after its failure is written, in the same
    /// write. There is no default and no "leave it": a failure recorded with
    /// the job left in QC, failed and not scrapped, is the bug #3421 closed
    /// (the gate let it fail again, and every retry booked another waste row
    /// and took the filament off the shelf once more). Fable on #3427.
    public enum Then {
        /// QC reprints off: the caller's own move back to Pending, its status
        /// gate, its stock and its effects, on the SAME book after the failure
        /// is written. A move the gate refuses throws, and the caller writes
        /// nothing at all.
        case toPending((inout [String: JSONValue]) async throws -> Void)
        /// QC reprints on: the shop's choice, scrapped or a linked reprint.
        case next(Next)
    }

    /// What a recorded failure did.
    public struct Recorded: Sendable {
        /// The order, the waste row (created) and the spools, for Undo.
        public var changes: [Change]
        /// The linked reprint made, if `next` was a reprint.
        public var reprintId: String?
        /// The parts a billable reprint has no cost for, by name: the failure is
        /// saved and NO reprint was made, which the caller must say.
        public var reprintUncosted: [String] = []
        /// Or the job's currency, when nobody has a rate for it: no reprint was made either.
        public var reprintNoRate: String? = nil
        /// The failed job for the `qc_failed` webhook: as the failure (and a
        /// scrap or reprint) left it, but BEFORE a move back to Pending, so
        /// its status is `qc` as the desktop sends it, not `pending`.
        public var failed: JSONValue?
        /// True when the costing took the meter's kept attempt, which the
        /// caller then spends.
        public var usedAttempt: Bool
        /// The waste row this failure wrote, and the grams it took off the
        /// shelf: what the LAN route's answer carries (`lib/lan-rest.js orderQcFail`).
        public var waste: JSONValue? = nil
        public var deducted: Double = 0
    }

    /// May this job fail QC now? Only a job AT the QC stage that has not
    /// already been scrapped. A job in QC is only ever failed, never cancelled
    /// (Turki, Dec 16); and a job that is not in QC cannot fail an inspection
    /// it is not having — a failure recorded on a printing or delivered job
    /// would count against the pass rate for an inspection that never happened.
    public static func check(_ order: [String: JSONValue]) -> Refusal? {
        let status = plainString(order["status"]) ?? ""
        guard status == "qc" else { return .notInQc(status: status) }
        if order["scrapped"] == .bool(true) { return .scrapped }
        if failedThisRound(order) { return .alreadyFailed }
        return nil
    }

    /// HAS THIS JOB ALREADY FAILED THE INSPECTION IT IS IN NOW? Its failure
    /// (`qcStatus` fail, `qcFailedAt`) is at or after the last time it entered
    /// QC (`statusHistory`'s last `qc` entry). Nothing clears `qcStatus` when
    /// a job comes back to QC, so a failure from an EARLIER round is older
    /// than that entry and does not count. With no `qc` entry the job cannot
    /// be placed in a round and is NOT counted as failed, so a real failure
    /// stays recordable. `lib/qc-failure.js failedThisRound` is the twin; both
    /// are held to `test/fixtures/qc-fail-allowed-vectors.json`.
    public static func failedThisRound(_ order: [String: JSONValue]) -> Bool {
        guard plainString(order["qcStatus"]) == "fail",
              let failedAt = plainString(order["qcFailedAt"]),
              let failed = Calendar.instant(failedAt) else { return false }
        guard case .array(let history)? = order["statusHistory"] else { return false }
        for entry in history.reversed() {
            guard case .object(let e) = entry, plainString(e["status"]) == "qc" else { continue }
            guard let at = plainString(e["at"]), let entered = Calendar.instant(at) else { return false }
            return failed >= entered
        }
        return false
    }

    /// RECORD A QC FAILURE, on a book in memory — the one way in, for the Mac
    /// and the iPhone alike. In order: the gate (`check`, on the book's own
    /// copy of the job, not a screen's), the costing (an inspected print: it
    /// ran to the end), the shared rule (`engine.recordQcFailure`: the job's
    /// fields, the defect, the waste row, the shelf), the write
    /// (`writeFailure`), then the shop's choice (`applyNext`). Throws
    /// `Refusal` with nothing written when the gate says no.
    ///
    /// What stays with the caller: who may do this (the Mac's
    /// `orders:edit`, the phone's writable book), the swap itself and Undo.
    ///
    /// `then` is required (`Then`): the move back to Pending, or the shop's
    /// scrap or reprint. As a second write, a refused move left the job in
    /// QC, failed and not scrapped; `check` let it fail again, and every retry
    /// logged another waste row and took the filament off the shelf once more
    /// (Fable on #3421).
    ///
    /// On any throw the root may be half changed: the caller discards it (the
    /// Mac's `StoreWriter.update` writes nothing on a throw; the phone works
    /// on a copy and swaps only what came back whole).
    // `nonisolated(nonsending)`: runs on the caller's actor, so `.toPending`
    // (the Mac's main-actor move, the phone's) never crosses an isolation line.
    nonisolated(nonsending)
    public static func record(_ root: inout [String: JSONValue], jobId: String, failure: Failure,
                              then: Then, engine: KhaytEngine, now: Date, today: String,
                              wasteId: String, defaultReason: String,
                              lastEnds: [String: LastEnd] = [:],
                              attempt: KhaytEngine.EnergyReading? = nil,
                              tokens: (tracking: [UInt8], quoteApproval: [UInt8]),
                              partIdBase: String, offlineIdTag: [UInt8]? = nil) async throws -> Recorded {
        let orders = rows(root, "printLog")
        guard let target = orders.first(where: { recordId($0) == jobId }),
              case .object(let o) = target else { throw Refusal.gone }
        if let refused = check(o) { throw refused }

        let shelfBefore = rows(root, "inventory")
        let machines = rows(root, "machines")
        let shop = settings(root)
        let costing = failedCosting(order: o, machines: machines, settings: shop,
                                    lastEnds: lastEnds, attempt: attempt, inspected: true)
        let out = try await engine.recordQcFailure(
            order: target, failureType: failure.failureType, severity: failure.severity,
            reason: failure.reason, weight: failure.weight, inspector: failure.inspector,
            inventory: shelfBefore, now: now, wasteId: wasteId, defaultReason: defaultReason,
            settings: shop, machines: machines, today: today, costing: costing)
        let changes = writeFailure(&root, order: out.order, waste: out.waste, inventory: out.inventory,
                                   ordersBefore: orders, shelfBefore: shelfBefore)
        var reprintId: String?
        var uncosted: [String] = []
        var noRate: String?
        let failed: JSONValue?
        switch then {
        case .next(let next):
            (reprintId, uncosted, noRate) = try await applyNext(next, failedId: jobId, root: &root, engine: engine, now: now,
                                            tokens: tokens, partIdBase: partIdBase, offlineIdTag: offlineIdTag)
            failed = rows(root, "printLog").first { recordId($0) == jobId }
        case .toPending(let move):
            // Read BEFORE the move: the desktop's `qc_failed` says `qc`, and
            // a job read after it would say `pending`.
            failed = rows(root, "printLog").first { recordId($0) == jobId }
            try await move(&root)
        }
        return Recorded(changes: changes, reprintId: reprintId, reprintUncosted: uncosted, reprintNoRate: noRate, failed: failed,
                        usedAttempt: usesAttempt(order: o, attempt: attempt, inspected: true),
                        waste: out.waste, deducted: out.deducted)
    }

    // MARK: - Reading the book (as the Mac's `Shop` helpers read it)

    static func plainString(_ value: JSONValue?) -> String? {
        if case .string(let s)? = value { return s }
        return nil
    }

    static func plainNumber(_ value: JSONValue?) -> Double? {
        switch value {
        case .number(let n)?: return n
        case .string(let s)?: return Double(s.trimmingCharacters(in: .whitespaces))
        default: return nil
        }
    }

    static func recordId(_ value: JSONValue) -> String? {
        guard case .object(let o) = value, case .string(let id)? = o["id"] else { return nil }
        return id
    }

    static func rows(_ root: [String: JSONValue], _ collection: String) -> [JSONValue] {
        if case .array(let a)? = root[collection] { return a }
        return []
    }

    static func settings(_ root: [String: JSONValue]) -> [String: JSONValue] {
        if case .object(let s)? = root["settings"] { return s }
        return [:]
    }
}
