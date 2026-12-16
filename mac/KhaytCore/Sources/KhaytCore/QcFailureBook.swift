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
    /// id base), as they were on the Mac. Returns the new job's id, if one
    /// was made.
    public static func applyNext(_ next: Next, failedId: String, root: inout [String: JSONValue],
                                 engine: KhaytEngine, now: Date,
                                 tokens: (tracking: [UInt8], quoteApproval: [UInt8]),
                                 partIdBase: String) async throws -> String? {
        let at = StoreWriter.iso(now)
        var orders = rows(root, "printLog")
        guard let i = orders.firstIndex(where: { recordId($0) == failedId }) else { return nil }
        orders[i] = try await engine.qcMarkScrapped(orders[i], at: at)
        root["printLog"] = .array(orders)
        guard case .reprint(let cost) = next else { return nil }
        guard let made = try await engine.linkedReprint(
            of: failedId, printLog: orders, settings: settings(root), now: now,
            tokens: tokens,
            inventory: rows(root, "inventory"), consumables: rows(root, "consumables"),
            clients: rows(root, "clients"), reason: "qc_fail", cost: cost,
            partIdBase: partIdBase) else { return nil }
        root["printLog"] = .array(made.printLog)
        root["settings"] = .object(made.settings)
        if case .object(let o) = made.order { return plainString(o["id"]) }
        return nil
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
