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
    }

    /// The answer, worked out on a book in memory.
    struct Step {
        var book: [String: JSONValue]
        var entries: [EditJournal.Entry] = []
        var redone: Set<String> = []
        var check: Set<String> = []
        /// Stock that now starts from upstream's copy.
        var fresh: Set<String> = []
    }

    /// Run after anything that may have taken the Mac's copy of a spool, and
    /// before anything is sent. Throws `busy` when the book keeps changing:
    /// then nothing is sent either.
    @MainActor
    static func run(in book: CompanionBook, engine: @Sendable () async throws -> KhaytEngine, now: Date = Date()) async throws -> Done {
        var done = Done(), lostRaces = 0
        // Each pass settles at least one edit, and a settled one asks no more.
        for _ in 0..<EditJournal.maxEntries {
            let journal = EditJournal.read(book)
            guard journal.contains(where: draws), let baseline = book.baseline() else { return done }
            let local = try book.read(), revs = try book.baseRevs()
            let held = ImportHold.heldKeys(try ImportHold.read(book))
            guard let step = try await step(local: local, baseline: baseline, journal: journal, held: held, noted: revs,
                                            engine: engine, now: now) else { return done }
            guard try step.book == local || book.swap(from: local, to: step.book) else {
                lostRaces += 1
                if lostRaces >= 3 { throw CompanionBook.Failure.busy }
                continue
            }
            for entry in step.entries { EditJournal.replace(entry, in: book) }
            try book.writeBaseRevs(try book.baseRevs().filter { !step.fresh.contains($0.key) })
            done.redone.formUnion(step.redone)
            done.check += step.check.sorted().map { key in
                let (collection, id) = BookReader.split(key) ?? ("", key)
                return BookReader.Dropped(key: key, name: BookReader.recordName(collection, ImportHold.row(step.book, key) ?? ImportHold.row(local, key), id: id),
                                          deleted: false)
            }
        }
        return done
    }

    /// Does this edit draw from stock?
    static func draws(_ entry: EditJournal.Entry) -> Bool { kinds.contains(entry.kind) && entry.keys.contains(where: isStock) }

    /// Every edit made on `key` after `entry` is a draw this rule makes again.
    static func willRedo(_ key: String, after entry: EditJournal.Entry, _ journal: [EditJournal.Entry]) -> Bool {
        let later = journal.filter { $0.seq > entry.seq && $0.keys.contains(key) }
        return key.hasPrefix("inventory/") && !later.isEmpty && later.allSatisfy { draws($0) && $0.bookEdit != .logWaste }
    }

    // MARK: - The rule

    /// How a waiting draw stands.
    private enum Standing {
        /// Not one to touch: landed, moved back, or its record is gone.
        case none
        /// Waiting here. The stock it no longer has, if any.
        case waits(lost: Set<String>)
        /// Upstream's copy of the job stands, not this finish: what it took goes back.
        case overruled(took: Set<String>)
    }

    /// Nil: every waiting draw has its stock.
    ///
    /// One that does not is made again together with every later draw that
    /// shares stock with it: all are taken back, newest first, then made
    /// again in order. So several spools of one job go all or none, and a
    /// second job on the same shelf keeps its own.
    static func step(local: [String: JSONValue], baseline: [String: JSONValue], journal: [EditJournal.Entry], held: Set<String>,
                     noted: [String: Double], engine: () async throws -> KhaytEngine, now: Date) async throws -> Step? {
        let order = journal.sorted { $0.seq < $1.seq }
        let all = order.filter { draws($0) && $0.keys.isDisjoint(with: held) }
            .map { ($0, standing($0, local: local, baseline: baseline, journal: journal)) }
        guard let at = all.firstIndex(where: {
            switch $0.1 {
            case .none: false
            case .waits(let lost): !lost.isEmpty
            case .overruled(let took): !took.isEmpty
            }
        }) else { return nil }
        let first = all[at].0
        var again: [EditJournal.Entry] = [], wrong: Set<String> = []
        switch all[at].1 {
        case .waits(let lost): again = [first]; wrong = lost
        case .overruled(let took): wrong = took
        case .none: break
        }
        var reach = stock(first), group = [first]
        for (entry, standing) in all[(at + 1)...] {
            guard case .waits = standing, !stock(entry).isDisjoint(with: reach) else { continue }
            reach.formUnion(stock(entry)); group.append(entry); again.append(entry)
        }

        /// Nothing more is taken for this edit: the job says only what is
        /// really off the shelf (moved back, it returns no more than that),
        /// and the stock is named, for the person to check.
        func leave() -> Step {
            var out = Step(book: local, check: wrong)
            var changed: String?
            // Overruled, the job here is upstream's copy: it stands as it is.
            if again.contains(where: { $0.id == first.id }), let (key, row) = undrawn(first, wrong, in: local) {
                out.book = put(key, row, into: local, baseline: baseline)
                changed = key
            }
            out.entries = [amended(first, drop: wrong, from: nil, stock: [], to: out.book, record: changed)]
            return out
        }

        let ids = Set(group.map(\.id))
        // Weighed by hand since: that figure already had the draws in it. Or
        // changed since by anything else that still waits. Not guessed at.
        for entry in order where entry.seq > first.seq && !ids.contains(entry.id) {
            let shared = entry.keys.intersection(reach)
            if entry.bookEdit == .spoolRemaining, !shared.isEmpty { return leave() }
            if shared.contains(where: { ImportHold.row(local, $0) != ImportHold.row(baseline, $0) }) { return leave() }
        }

        var out = Step(book: local)
        for entry in group.reversed() {
            for key in stock(entry).sorted() {
                guard let row = ImportHold.row(out.book, key), row != ImportHold.row(baseline, key) else { continue }
                let (without, kept) = PurchaseOrderBook.undone(key, now: row, by: entry, baseline: baseline, journal: journal, noted: noted)
                guard kept else { return leave() }
                out.book = put(key, without, into: out.book, baseline: baseline)
            }
        }
        out.fresh = reach.filter { ImportHold.row(out.book, $0) == ImportHold.row(baseline, $0) }
        // Overruled, it has no stock left to give back: asked again, another
        // job's draw on the same box read as its own, and it never settled.
        if !again.contains(where: { $0.id == first.id }) { out.entries = [amended(first, drop: stock(first), from: nil, stock: [], to: out.book, record: nil)] }
        var touched: Set<String> = []
        for entry in again {
            let shelf = out.book
            guard let (copy, key, row) = try await replay(entry, on: shelf, local: local, engine: try await engine(), now: now) else { return leave() }
            var next = shelf, drew: Set<String> = []
            for collection in ["inventory", "consumables"] {
                guard case .array(let rows)? = copy[collection], copy[collection] != shelf[collection] else { continue }
                for case .object(let row) in rows {
                    guard case .string(let id)? = row["id"], row != ImportHold.row(shelf, collection + "/" + id) else { continue }
                    drew.insert(collection + "/" + id)
                }
                next[collection] = copy[collection]
            }
            next = put(key, row, into: next, baseline: baseline)
            out.entries.append(amended(entry, drop: stock(entry), from: shelf, stock: drew, to: next, record: key))
            out.book = next
            touched.formUnion(drew)
        }
        // Another edit waited on one of them too (weighed before the finish):
        // if upstream's copy took it, that loss is still said.
        out.redone = touched.filter { key in !order.contains { !ids.contains($0.id) && $0.keys.contains(key) } }
        return out
    }

    private static func standing(_ entry: EditJournal.Entry, local: [String: JSONValue], baseline: [String: JSONValue],
                                 journal: [EditJournal.Entry]) -> Standing {
        let stock = stock(entry)
        /// Upstream's copy now, and not the one this edit wrote. For stock
        /// with no history of its own.
        func isTheirs(_ key: String) -> Bool {
            let now = ImportHold.row(local, key)
            guard now == ImportHold.row(baseline, key) else { return false }
            return now.map { EditJournal.fingerprint(.object($0)) } != entry.wrote(key)
        }
        func id(_ key: String) -> String { BookReader.split(key)?.1 ?? key }

        guard entry.bookEdit == .moveJob else {
            // The row this edit made. Upstream has it: its stock went with it.
            guard let key = wasteKey(entry), let row = ImportHold.row(local, key), ImportHold.row(baseline, key) == nil else { return .none }
            if entry.bookEdit == .logWaste { return .waits(lost: stock.filter(isTheirs)) }
            let drawn = drawnFrom(row["drawn"], "spoolId")
            return .waits(lost: stock.filter { drawn.contains(id($0)) && !drew(ImportHold.row(local, $0), waste: id(key)) })
        }
        guard let key = jobKey(entry), case .object(let was)? = entry.before[key]?.value, was["materialDeducted"] != .bool(true),
              let mine = ImportHold.row(local, key) else { return .none }
        // Finished, moved back and finished again: the last finish counts.
        guard !journal.contains(where: { later in
            guard later.seq > entry.seq, later.bookEdit == .moveJob, draws(later),
                  case .object(let b)? = later.before[key]?.value else { return false }
            return b["materialDeducted"] != .bool(true)
        }) else { return .none }
        let theirs = ImportHold.row(baseline, key)
        if mine == theirs {
            // As this finish wrote it: landed, and its stock with it.
            guard EditJournal.fingerprint(.object(mine)) != entry.wrote(key) else { return .none }
            return .overruled(took: stock.filter { k in
                guard let now = ImportHold.row(local, k), now != ImportHold.row(baseline, k) else { return false }
                if k.hasPrefix("inventory/") { return drew(now, job: id(key)) && !drew(ImportHold.row(baseline, k), job: id(key)) }
                return mine["materialDeducted"] != .bool(true)
            })
        }
        guard mine["materialDeducted"] == .bool(true), theirs?["materialDeducted"] != .bool(true) else { return .none }
        let drawn = drawnFrom(object(mine["materialDrawn"])["spools"], "spoolId")
        return .waits(lost: stock.filter { k in
            guard k.hasPrefix("inventory/") else { return isTheirs(k) }
            return drawn.contains(id(k)) && !drew(ImportHold.row(local, k), job: id(key))
        })
    }

    /// The shared rule, run again for one edit: the book it leaves, and the
    /// job or waste row as it reads now. Nil: the rule does not allow it.
    private static func replay(_ entry: EditJournal.Entry, on shelf: [String: JSONValue], local: [String: JSONValue],
                               engine: KhaytEngine, now: Date) async throws -> (book: [String: JSONValue], key: String, row: [String: JSONValue])? {
        var copy = shelf
        func text(_ v: JSONValue?) -> String { if case .string(let s)? = v { return s }; return "" }
        guard entry.bookEdit != .moveJob else {
            guard let key = jobKey(entry), let id = BookReader.split(key)?.1, var job = ImportHold.row(local, key),
                  case .object(let was)? = entry.before[key]?.value else { return nil }
            // The job as it was before the finish, with what it says since of
            // what it used (`actualWeight`).
            let flags = ["materialDeducted", "materialDrawn", "packagingDeducted"]
            var before = job
            for field in flags + ["status"] { before[field] = was[field] }
            copy = ImportHold.overlay(copy, from: ["printLog": .array([.object(before)])], keys: [key])
            do {
                _ = try await BookWriter.move(&copy, orderId: id, to: entry.detail ?? "completed", engine: engine, now: now)
            } catch is BookWriter.MoveRefused { return nil }
            guard let after = ImportHold.row(copy, key), after["materialDeducted"] == .bool(true) else { return nil }
            for field in flags { job[field] = after[field] }
            return (copy, key, job)
        }
        guard let key = wasteKey(entry), let id = BookReader.split(key)?.1, var row = ImportHold.row(local, key),
              case .number(let grams)? = row["weight"], grams > 0 else { return nil }
        if entry.bookEdit == .logWaste {
            BookWriter.takeOffShelf(&copy, material: text(row["material"]), grams: grams, stamp: true)
            return (copy, key, row)
        }
        guard let jobId = entry.subject, case .object(let was)? = entry.before["printLog/" + jobId]?.value else { return nil }
        copy = ImportHold.overlay(copy, from: ["printLog": .array([.object(was)])], keys: ["printLog/" + jobId])
        let made: QcFailureBook.Recorded
        do {
            made = try await QcFailureBook.record(
                &copy, jobId: jobId,
                failure: .init(failureType: text(row["failureType"]), severity: "major", reason: text(row["reason"]), weight: grams, inspector: nil),
                then: .toPending({ _ in }), engine: engine, now: now, today: text(row["date"]), wasteId: id,
                defaultReason: "", tokens: (tracking: [], quoteApproval: []), partIdBase: "again")
        } catch is QcFailureBook.Refusal { return nil }
        // Only what came off: its cost, day and words stay as recorded.
        guard case .object(let again) = made.waste else { return nil }
        for field in ["drawn", "spoolId"] { row[field] = again[field] }
        return (copy, key, row)
    }

    /// The job or waste row without the draws on `lost`. Nil: it names none.
    private static func undrawn(_ entry: EditJournal.Entry, _ lost: Set<String>, in book: [String: JSONValue]) -> (String, [String: JSONValue])? {
        let ids = Set(lost.compactMap { BookReader.split($0)?.1 })
        if entry.bookEdit == .moveJob {
            guard let key = jobKey(entry), var job = ImportHold.row(book, key) else { return nil }
            var drawn = object(job["materialDrawn"])
            drawn["spools"] = without(ids, drawn["spools"], "spoolId")
            drawn["consumables"] = without(ids, drawn["consumables"], "consumableId")
            job["materialDrawn"] = .object(drawn)
            return (key, job)
        }
        guard entry.bookEdit == .qcFailure, let key = wasteKey(entry), var row = ImportHold.row(book, key) else { return nil }
        row["drawn"] = without(ids, row["drawn"], "spoolId")
        if case .string(let only)? = row["spoolId"], ids.contains(only) { row["spoolId"] = nil }
        return (key, row)
    }

    // MARK: - Pieces

    private static func stock(_ entry: EditJournal.Entry) -> Set<String> { entry.keys.filter(isStock) }
    /// The job this move moved.
    private static func jobKey(_ entry: EditJournal.Entry) -> String? {
        if let id = entry.subject, entry.keys.contains("printLog/" + id) { return "printLog/" + id }
        return entry.keys.sorted().first { $0.hasPrefix("printLog/") }
    }
    private static func wasteKey(_ entry: EditJournal.Entry) -> String? {
        entry.keys.sorted().first { $0.hasPrefix("wasteLog/") && entry.before[$0]?.value == nil }
    }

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
            if case .number(let n)? = l["weightUsed"] { return n > 0 }
            return false
        }
    }

    private static func put(_ key: String, _ row: [String: JSONValue]?, into book: [String: JSONValue], baseline: [String: JSONValue]) -> [String: JSONValue] {
        let collection = BookReader.split(key)?.0 ?? key
        var source: [String: JSONValue] = [collection: .array(row.map { [.object($0)] } ?? [])]
        source["tombstones"] = baseline["tombstones"]
        return ImportHold.overlay(book, from: source, keys: [key])
    }

    /// The journal's entry as it reads now: without `drop`, then with the
    /// `stock` it draws from, and its `record` (the job, the waste row).
    private static func amended(_ entry: EditJournal.Entry, drop: Set<String>, from shelf: [String: JSONValue]?, stock: Set<String>,
                                to next: [String: JSONValue], record: String?) -> EditJournal.Entry {
        var out = entry
        for key in drop { out.before[key] = nil; out.after[key] = nil; out.content?[key] = nil }
        let places = shelf.map(EditJournal.records) ?? [:]
        for key in stock { out.before[key] = EditJournal.Slot(value: places[key]?.value, index: places[key]?.index) }
        for key in stock.union(record.map { [$0] } ?? []) {
            guard let row = ImportHold.row(next, key) else { continue }
            out.after.updateValue(EditJournal.fingerprint(.object(row)), forKey: key)
            out.content?[key] = EditJournal.content(.object(row))
        }
        return out
    }
}
