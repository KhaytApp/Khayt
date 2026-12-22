import Foundation
import KhaytCore

/// Filament a job used, taken off the Mac's copy of the spool when the Mac
/// changed that spool first (review of Dec 22: the job landed as finished and
/// its grams never left the shelf).
///
/// A finish on the phone is one edit in several records: the job, and the
/// spools and consumables it drew from. The Mac refuses a stale spool by name
/// and the phone takes the Mac's copy, which has not lost this job's grams;
/// the job then went up alone, already marked `materialDeducted`, so nothing
/// anywhere took them again. A failed inspection and a logged failed print
/// are the same edit with a waste row in the job's place.
///
/// The grams are NOT worked out here: the shop's own rule runs again on the
/// shelf as it is now, for the job as it was before the finish.
///
/// Never twice. The job (or the waste row) and its stock always travel
/// together (`PurchaseOrderBook.waitingWhole`), so once the Mac's copy of the
/// job says it was deducted, or holds the waste row, the stock was too: a lost
/// answer changes nothing here. And a spool whose own history names the draw
/// has it.
enum DeductAgain {
    static let kinds: Set<String> = [BookEdit.Kind.moveJob.rawValue, BookEdit.Kind.qcFailure.rawValue, BookEdit.Kind.logWaste.rawValue]
    nonisolated static func isStock(_ key: String) -> Bool { key.hasPrefix("inventory/") || key.hasPrefix("consumables/") }

    struct Done: Equatable, Sendable {
        /// Records whose edit was made again: not lost, so not said to be.
        var redone: Set<String> = []
        /// Records the person must look at: nothing was taken from them.
        var check: [BookReader.Dropped] = []
        var changed = false
    }

    /// One edit's worth of the answer, worked out on a book in memory.
    struct Step {
        var book: [String: JSONValue]
        var entry: EditJournal.Entry
        var redone: Set<String> = []
        var check: Set<String> = []
        /// Stock that now starts from upstream's copy.
        var fresh: Set<String> = []
    }

    /// Run after anything that may have taken the Mac's copy of a spool, and
    /// before anything is sent. Throws `busy` when the book keeps changing:
    /// then nothing is sent either.
    @MainActor
    static func run(in book: CompanionBook, engine: KhaytEngine, now: Date = Date()) async throws -> Done {
        var done = Done()
        guard EditJournal.read(book).contains(where: { kinds.contains($0.kind) && $0.keys.contains(where: isStock) }) else { return done }
        var tries = 0
        // Each pass settles one edit; a settled one no longer asks.
        for _ in 0..<EditJournal.maxEntries {
            guard let baseline = book.baseline() else { return done }
            let local = try book.read(), journal = EditJournal.read(book), revs = try book.baseRevs()
            let held = ImportHold.heldKeys(try ImportHold.read(book))
            var found: Step?
            for entry in journal where kinds.contains(entry.kind) && entry.keys.isDisjoint(with: held) {
                found = try await step(entry, local: local, baseline: baseline, journal: journal, noted: revs, engine: engine, now: now)
                if found != nil { break }
            }
            guard let step = found else { return done }
            guard try step.book == local || book.swap(from: local, to: step.book) else {
                tries += 1
                if tries >= 3 { throw CompanionBook.Failure.busy }
                continue
            }
            EditJournal.replace(step.entry, in: book)
            try book.writeBaseRevs(try book.baseRevs().filter { !step.fresh.contains($0.key) })
            done.changed = true
            done.redone.formUnion(step.redone)
            done.check += step.check.sorted().map { key in
                let (collection, id) = BookReader.split(key) ?? ("", key)
                return BookReader.Dropped(key: key, name: BookReader.recordName(collection, ImportHold.row(step.book, key) ?? ImportHold.row(local, key), id: id),
                                          deleted: false)
            }
        }
        return done
    }

    // MARK: - One edit

    /// Nil: this edit stands as it is.
    static func step(_ entry: EditJournal.Entry, local: [String: JSONValue], baseline: [String: JSONValue],
                     journal: [EditJournal.Entry], noted: [String: Double], engine: KhaytEngine, now: Date) async throws -> Step? {
        let stock = entry.keys.filter(isStock)
        guard !stock.isEmpty else { return nil }
        switch entry.bookEdit {
        case .moveJob: return try await finish(entry, stock, local, baseline, journal, noted, engine, now)
        case .qcFailure, .logWaste: return try await waste(entry, stock, local, baseline, journal, noted, engine, now)
        default: return nil
        }
    }

    private static func finish(_ entry: EditJournal.Entry, _ stock: Set<String>, _ local: [String: JSONValue],
                               _ baseline: [String: JSONValue], _ journal: [EditJournal.Entry], _ noted: [String: Double],
                               _ engine: KhaytEngine, _ now: Date) async throws -> Step? {
        guard let jobKey = entry.keys.first(where: { $0.hasPrefix("printLog/") }), let jobId = BookReader.split(jobKey)?.1,
              case .object(let was)? = entry.before[jobKey]?.value, was["materialDeducted"] != .bool(true),
              let mine = ImportHold.row(local, jobKey) else { return nil }
        // Finished, moved back and finished again: the last finish counts.
        func finishes(_ e: EditJournal.Entry) -> Bool {
            guard e.bookEdit == .moveJob, e.keys.contains(where: isStock), case .object(let b)? = e.before[jobKey]?.value else { return false }
            return b["materialDeducted"] != .bool(true)
        }
        guard !journal.contains(where: { $0.seq > entry.seq && finishes($0) }) else { return nil }
        let theirs = ImportHold.row(baseline, jobKey)

        if mine == theirs {
            // The Mac's copy of the job stands. As this finish wrote it: landed.
            guard let wrote = entry.wrote(jobKey), EditJournal.fingerprint(.object(mine)) != wrote else { return nil }
            // Else what this finish took and still waits to send goes back:
            // that finish is not there.
            let took = stock.filter { key in
                guard let now = ImportHold.row(local, key), now != ImportHold.row(baseline, key) else { return false }
                if key.hasPrefix("inventory/") { return drew(now, job: jobId) && !drew(ImportHold.row(baseline, key), job: jobId) }
                return mine["materialDeducted"] != .bool(true)
            }
            guard !took.isEmpty else { return nil }
            var out = Step(book: local, entry: entry)
            putBack(took, by: entry, baseline: baseline, journal: journal, noted: noted, into: &out)
            out.entry = amended(entry, stock: [], from: out.book, to: out.book, job: nil)
            return out
        }

        guard mine["materialDeducted"] == .bool(true), theirs?["materialDeducted"] != .bool(true) else { return nil }
        let drawn = object(mine["materialDrawn"])
        let lost = stock.filter { key in
            guard let id = BookReader.split(key)?.1 else { return false }
            if key.hasPrefix("inventory/") {
                return drawnFrom(drawn["spools"], "spoolId").contains(id) && !drew(ImportHold.row(local, key), job: jobId)
            }
            return drawnFrom(drawn["consumables"], "consumableId").contains(id) && isTheirs(key, entry, local, baseline)
        }
        guard !lost.isEmpty else { return nil }

        /// The job without the draws that are not there, so moving it back later returns none of them.
        func undrawn() -> Step {
            var out = Step(book: local, entry: entry, check: lost)
            var job = mine, drawn = drawn
            let ids = Set(lost.compactMap { BookReader.split($0)?.1 })
            drawn["spools"] = without(ids, drawn["spools"], "spoolId")
            drawn["consumables"] = without(ids, drawn["consumables"], "consumableId")
            job["materialDrawn"] = .object(drawn)
            out.book = ImportHold.overlay(local, from: ["printLog": .array([.object(job)])], keys: [jobKey])
            out.entry = amended(entry, stock: stock.subtracting(lost), from: nil, to: out.book, job: jobKey)
            out.fresh = lost
            return out
        }
        if weighed(lost, after: entry, journal) { return undrawn() }

        var out = Step(book: local, entry: entry, redone: lost, fresh: lost)
        putBack(stock.subtracting(lost), by: entry, baseline: baseline, journal: journal, noted: noted, into: &out)
        let fresh = out.book
        // The job as it was before the finish, with what it says since of what it used.
        var before = mine
        let flags = ["materialDeducted", "materialDrawn", "packagingDeducted"]
        for field in flags + ["status"] { before[field] = was[field] }
        var copy = ImportHold.overlay(fresh, from: ["printLog": .array([.object(before)])], keys: [jobKey])
        do {
            _ = try await BookWriter.move(&copy, orderId: jobId, to: entry.detail ?? "completed", engine: engine, now: now)
        } catch is BookWriter.MoveRefused {
            return undrawn()
        }
        var job = mine
        let after = ImportHold.row(copy, jobKey) ?? [:]
        guard after["materialDeducted"] == .bool(true) else { return undrawn() }
        for field in flags { job[field] = after[field] }
        takeShelf(from: copy, over: fresh, stock: stock, into: &out, extra: ["printLog": .array([.object(job)])], keys: [jobKey], job: jobKey)
        return out
    }

    private static func waste(_ entry: EditJournal.Entry, _ stock: Set<String>, _ local: [String: JSONValue],
                              _ baseline: [String: JSONValue], _ journal: [EditJournal.Entry], _ noted: [String: Double],
                              _ engine: KhaytEngine, _ now: Date) async throws -> Step? {
        // The row this edit made. On the Mac: its stock went with it.
        guard let wasteKey = entry.keys.first(where: { $0.hasPrefix("wasteLog/") && entry.before[$0]?.value == nil }),
              let wasteId = BookReader.split(wasteKey)?.1, var row = ImportHold.row(local, wasteKey),
              ImportHold.row(baseline, wasteKey) == nil else { return nil }
        let inspected = entry.bookEdit == .qcFailure
        let lost = stock.filter { key in
            guard inspected else { return isTheirs(key, entry, local, baseline) }
            guard let id = BookReader.split(key)?.1 else { return false }
            return drawnFrom(row["drawn"], "spoolId").contains(id) && !drew(ImportHold.row(local, key), waste: wasteId)
        }
        guard !lost.isEmpty else { return nil }

        func undrawn() -> Step {
            var out = Step(book: local, entry: entry, check: lost)
            if inspected {
                let ids = Set(lost.compactMap { BookReader.split($0)?.1 })
                row["drawn"] = without(ids, row["drawn"], "spoolId")
                if case .string(let only)? = row["spoolId"], ids.contains(only) { row["spoolId"] = nil }
                out.book = ImportHold.overlay(local, from: ["wasteLog": .array([.object(row)])], keys: [wasteKey])
            }
            out.entry = amended(entry, stock: stock.subtracting(lost), from: nil, to: out.book, job: wasteKey)
            out.fresh = lost
            return out
        }
        if weighed(lost, after: entry, journal) { return undrawn() }
        guard let grams = QcFailureBookNumbers.number(row["weight"]), grams > 0 else { return undrawn() }

        var out = Step(book: local, entry: entry, redone: lost, fresh: lost)
        putBack(stock.subtracting(lost), by: entry, baseline: baseline, journal: journal, noted: noted, into: &out)
        let fresh = out.book
        var copy = fresh
        if inspected {
            guard let jobKey = entry.subject.map({ "printLog/" + $0 }), let jobId = entry.subject,
                  case .object(let was)? = entry.before[jobKey]?.value else { return undrawn() }
            copy = ImportHold.overlay(copy, from: ["printLog": .array([.object(was)])], keys: [jobKey])
            guard ImportHold.row(copy, jobKey) != nil else { return undrawn() }
            func text(_ v: JSONValue?) -> String { if case .string(let s)? = v { return s }; return "" }
            let recorded: QcFailureBook.Recorded
            do {
                recorded = try await QcFailureBook.record(
                    &copy, jobId: jobId,
                    failure: .init(failureType: text(row["failureType"]), severity: "major", reason: text(row["reason"]), weight: grams, inspector: nil),
                    then: .toPending({ _ in }), engine: engine, now: now, today: text(row["date"]), wasteId: wasteId,
                    defaultReason: text(row["reason"]), tokens: (tracking: [], quoteApproval: []), partIdBase: "again")
            } catch is QcFailureBook.Refusal {
                return undrawn()
            }
            // Only what came off: the row's cost, day and words stay as recorded.
            if case .object(let again) = recorded.waste { for field in ["drawn", "spoolId"] { row[field] = again[field] } }
        } else {
            guard case .string(let material)? = row["material"] else { return undrawn() }
            _ = BookWriter.takeOffShelf(&copy, material: material, grams: grams)
        }
        takeShelf(from: copy, over: fresh, stock: stock, into: &out, extra: ["wasteLog": .array([.object(row)])], keys: [wasteKey], job: wasteKey)
        return out
    }

    // MARK: - Pieces

    private static func object(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }

    private static func drawnFrom(_ list: JSONValue?, _ field: String) -> Set<String> {
        guard case .array(let rows)? = list else { return [] }
        return Set(rows.compactMap { if case .string(let id)? = object($0)[field] { return id }; return nil })
    }

    private static func without(_ ids: Set<String>, _ list: JSONValue?, _ field: String) -> JSONValue? {
        guard case .array(let rows)? = list else { return list }
        return .array(rows.filter { if case .string(let id)? = object($0)[field] { return !ids.contains(id) }; return true })
    }

    /// Does this spool's own history name the draw? (`lib/order-deduction.js drawFrom`)
    static func drew(_ spool: [String: JSONValue]?, job: String? = nil, waste: String? = nil) -> Bool {
        guard case .array(let lines)? = spool?["usageHistory"] else { return false }
        return lines.contains { line in
            let l = object(line)
            if let waste { return l["wasteId"] == .string(waste) }
            guard let job, l["orderId"] == .string(job), l["wasteId"] == nil else { return false }
            return (QcFailureBookNumbers.number(l["weightUsed"]) ?? 0) > 0
        }
    }

    /// Upstream's copy, and not the one this edit wrote.
    private static func isTheirs(_ key: String, _ entry: EditJournal.Entry, _ local: [String: JSONValue], _ baseline: [String: JSONValue]) -> Bool {
        let now = ImportHold.row(local, key)
        guard now == ImportHold.row(baseline, key) else { return false }
        return now.map { EditJournal.fingerprint(.object($0)) } != entry.wrote(key)
    }

    /// Weighed by hand after this edit: that figure already had the draw in
    /// it, and it was not kept either. Only the person can say what is there.
    private static func weighed(_ keys: Set<String>, after entry: EditJournal.Entry, _ journal: [EditJournal.Entry]) -> Bool {
        journal.contains { $0.seq > entry.seq && $0.bookEdit == .spoolRemaining && !$0.keys.isDisjoint(with: keys) }
    }

    private static func put(_ key: String, _ row: [String: JSONValue]?, into book: [String: JSONValue], baseline: [String: JSONValue]) -> [String: JSONValue] {
        let collection = String(key[..<(key.firstIndex(of: "/") ?? key.endIndex)])
        var source: [String: JSONValue] = [collection: .array(row.map { [.object($0)] } ?? [])]
        source["tombstones"] = baseline["tombstones"]
        return ImportHold.overlay(book, from: source, keys: [key])
    }

    /// `keys` without this edit, every other edit on them kept or named.
    private static func putBack(_ keys: Set<String>, by entry: EditJournal.Entry, baseline: [String: JSONValue],
                                journal: [EditJournal.Entry], noted: [String: Double], into out: inout Step) {
        for key in keys.sorted() {
            let theirs = ImportHold.row(baseline, key)
            guard let now = ImportHold.row(out.book, key), now != theirs else { continue }
            let (row, kept) = PurchaseOrderBook.undone(key, now: now, by: entry, baseline: baseline, journal: journal, noted: noted)
            out.book = put(key, row, into: out.book, baseline: baseline)
            if row == theirs { out.fresh.insert(key) }
            if !kept { out.check.insert(key) }
        }
    }

    /// The shelf the rule left in `copy`, with `extra`, written into the step.
    private static func takeShelf(from copy: [String: JSONValue], over fresh: [String: JSONValue], stock: Set<String>, into out: inout Step,
                                  extra: [String: JSONValue], keys: Set<String>, job: String) {
        var next = fresh, touched: Set<String> = []
        for collection in ["inventory", "consumables"] {
            guard case .array(let rows)? = copy[collection], copy[collection] != fresh[collection] else { continue }
            for case .object(let row) in rows {
                guard case .string(let id)? = row["id"], row != ImportHold.row(fresh, collection + "/" + id) else { continue }
                touched.insert(collection + "/" + id)
            }
            next[collection] = copy[collection]
        }
        next = ImportHold.overlay(next, from: extra, keys: keys)
        out.redone.formUnion(touched)
        out.book = next
        out.entry = amended(out.entry, stock: touched, from: fresh, to: next, job: job)
    }

    /// The journal's entry, naming the stock it draws from now. `from` nil:
    /// the stock it keeps is as it was.
    private static func amended(_ entry: EditJournal.Entry, stock: Set<String>, from fresh: [String: JSONValue]?,
                                to next: [String: JSONValue], job: String?) -> EditJournal.Entry {
        var out = entry
        for key in entry.keys.filter(isStock) where fresh != nil || !stock.contains(key) {
            out.before.removeValue(forKey: key)
            out.after.removeValue(forKey: key)
        }
        func print(_ key: String) -> String? { ImportHold.row(next, key).map { EditJournal.fingerprint(.object($0)) } }
        if let fresh {
            let places = EditJournal.records(fresh)
            for key in stock {
                out.before[key] = EditJournal.Slot(value: places[key]?.value, index: places[key]?.index)
                out.after.updateValue(print(key), forKey: key)
            }
        }
        if let job { out.after.updateValue(print(job), forKey: job) }
        return out
    }
}

/// A figure as the shop's records hold it: a number, or one typed as text.
enum QcFailureBookNumbers {
    static func number(_ v: JSONValue?) -> Double? {
        switch v {
        case .number(let n)?: return n
        case .string(let s)?: return Double(s.trimmingCharacters(in: .whitespaces))
        default: return nil
        }
    }
}
