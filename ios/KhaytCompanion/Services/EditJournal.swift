import CryptoKit
import Foundation
import KhaytCore

/// The edits this phone made that have not reached the Mac yet, one entry per
/// edit, kept beside the book (B2 part b; ~/Khayt-proposals/
/// ios-b2-undo-waiting-edit.md, approved Dec 15).
///
/// ── WHY A JOURNAL, AND NOT "THE RECORD AS THE MAC LAST SENT IT" ─────────
///
/// What waits to send is whole records (the outbox compares the book with its
/// baseline). Putting one record back to the baseline is not an undo:
/// - one edit can touch several records (QC takes the filament off a spool
///   and marks the job deducted; an offline job moves the invoice counter);
///   back on one only, the filament comes off twice, or a number is skipped;
/// - two edits can touch one record, and the older one's undo would take the
///   newer one with it;
/// - an undo landing while a send is in flight looks, after the send, like a
///   NEW edit that silently reverses the Mac.
///
/// So each edit keeps what it replaced (`before`, record by record, with its
/// place in its list) and a fingerprint of what it wrote (`after`), taken
/// inside the write from the book exactly as written (`StoreWriter`'s
/// `written`, after the stamping and the tombstones). An edit is undone only
/// while every record it touched still IS what it wrote, and is still
/// waiting; the check is made again inside the undo's own write. Undo puts
/// the `before` copies back exactly and computes nothing.
///
/// The book is written first and the entry after: a kill between leaves an
/// edit with no entry, which is listed with the "earlier changes" and simply
/// cannot be undone. Nothing is ever undone that was not journalled.
///
/// Shop data (the records' copies), so it lives and dies with the book:
/// the book's protection class, removed by `CompanionBook.forget` and by
/// `ShopTraces.forget` and its launch retry.
enum EditJournal {

    /// A record's place in the book: `collection/id` for a record in a list,
    /// `tombstones/collection:id` for a delete's tombstone, `@key` for
    /// anything else held whole (`@settings`: the invoice counter rides there).
    typealias Key = String

    struct Slot: Codable, Equatable, Sendable {
        /// The record as it was. Nil: the edit created it.
        var value: JSONValue?
        /// Where it stood in its list, so an undo puts it back in place.
        var index: Int?
    }

    struct Entry: Codable, Equatable, Sendable, Identifiable {
        let id: String
        /// Order of the writes themselves, taken inside them.
        let seq: Int
        let at: Date
        let kind: String
        let subject: String?
        /// What the person would call the record (a job's project), and what
        /// the edit made of it (a stage), for the row's words.
        var name: String?
        var detail: String?
        let before: [Key: Slot]
        /// The fingerprint of each record as written. Nil: the edit removed it.
        let after: [Key: String?]
        /// The edit created this job (a new job, a request taken): undoing it
        /// is deleting it, so the delete rule decides.
        var created: [Key]
        /// Top-level lists the edit brought into being: an undo takes them out
        /// again, so the book ends byte for byte as it was.
        var absent: [String]? = nil

        var bookEdit: BookEdit.Kind? { BookEdit.Kind(rawValue: kind) }
        var keys: Set<Key> { Set(after.keys) }
    }

    static let maxEntries = 400

    static func url(_ book: CompanionBook) -> URL { url(in: book.directory) }
    static func url(in directory: URL) -> URL { directory.appending(path: "edit-journal.json") }

    // ── Reading the book by record ───────────────────────────────────────

    /// Every record in `root` by its key, with its place in its list.
    static func records(_ root: [String: JSONValue]) -> [Key: (value: JSONValue, index: Int?)] {
        var out: [Key: (value: JSONValue, index: Int?)] = [:]
        for (top, value) in root {
            guard case .array(let rows) = value, !rows.isEmpty,
                  let ids = Self.ids(rows, tombstones: top == "tombstones") else {
                out["@" + top] = (value, nil)
                continue
            }
            for (i, row) in rows.enumerated() { out[top + "/" + ids[i]] = (row, i) }
        }
        return out
    }

    /// The id of each row, or nil when the list is not one of records (a row
    /// without one, or one id twice): it is then kept whole.
    private static func ids(_ rows: [JSONValue], tombstones: Bool) -> [String]? {
        var out: [String] = []
        var seen = Set<String>()
        for row in rows {
            guard case .object(let o) = row, case .string(let id)? = o["id"], !id.isEmpty else { return nil }
            var key = id
            if tombstones {
                guard case .string(let c)? = o["collection"] else { return nil }
                key = c + ":" + id
            }
            guard seen.insert(key).inserted else { return nil }
            out.append(key)
        }
        return out
    }

    static func fingerprint(_ value: JSONValue) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let data = (try? encoder.encode(value)) ?? Data()
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    /// What one write changed, as an entry (nil when it changed nothing).
    static func entry(for edit: BookEdit, before: [String: JSONValue], after: [String: JSONValue],
                      seq: Int, now: Date = Date()) -> Entry? {
        let was = records(before), now0 = records(after)
        var slots: [Key: Slot] = [:]
        var prints: [Key: String?] = [:]
        for key in Set(was.keys).union(now0.keys) {
            let a = was[key], b = now0[key]
            if a?.value == b?.value { continue }
            slots[key] = Slot(value: a?.value, index: a?.index)
            prints[key] = b.map { fingerprint($0.value) }
        }
        guard !slots.isEmpty else { return nil }
        let absent = Set(after.keys).subtracting(before.keys).sorted()
        let created = slots.filter { $0.key.hasPrefix("printLog/") && $0.value.value == nil }.map(\.key).sorted()
        var entry = Entry(id: UUID().uuidString.lowercased(), seq: seq, at: now, kind: edit.kind.rawValue,
                          subject: edit.subject, name: nil, detail: nil, before: slots, after: prints, created: created,
                          absent: absent.isEmpty ? nil : absent)
        let subjectRecord: [String: JSONValue]? = {
            let keys = slots.keys.sorted()
            let pick = keys.first { k in edit.subject.map { k.hasSuffix("/" + $0) } ?? false } ?? keys.first { !$0.hasPrefix("@") && !$0.hasPrefix("tombstones/") }
            guard let k = pick else { return nil }
            if case .object(let o)? = now0[k]?.value { return o }
            if case .object(let o)? = was[k]?.value { return o }
            return nil
        }()
        if let r = subjectRecord {
            for field in ["project", "name", "material", "title", "jobNumber"] {
                if case .string(let s)? = r[field], !s.trimmingCharacters(in: .whitespaces).isEmpty { entry.name = s; break }
            }
            if edit.kind == .moveJob, case .string(let s)? = r["status"] { entry.detail = s }
        }
        return entry
    }

    // ── The file ─────────────────────────────────────────────────────────

    private static let lock = NSLock()

    static func read(_ book: CompanionBook) -> [Entry] {
        lock.lock(); defer { lock.unlock() }
        return readUnlocked(book)
    }

    private static func readUnlocked(_ book: CompanionBook) -> [Entry] {
        guard let data = try? Data(contentsOf: url(book)),
              let entries = try? decoder.decode([Entry].self, from: data) else { return [] }
        return entries.sorted { $0.seq < $1.seq }
    }

    private static func writeUnlocked(_ entries: [Entry], _ book: CompanionBook) throws {
        let data = try encoder.encode(entries)
        try ShopGate.write(requiring: book.url) {
            try data.write(to: url(book), options: [.atomic, CompanionBook.baselineProtection])
        }
    }

    /// The next write's place in the order. Taken inside the book's write.
    static func nextSeq(_ book: CompanionBook) -> Int {
        lock.lock(); defer { lock.unlock() }
        let last = max(readUnlocked(book).last?.seq ?? 0, lastSeq)
        lastSeq = last + 1
        return lastSeq
    }
    nonisolated(unsafe) private static var lastSeq = 0

    static func append(_ entry: Entry, to book: CompanionBook) {
        lock.lock(); defer { lock.unlock() }
        var all = readUnlocked(book)
        all.append(entry)
        all.sort { $0.seq < $1.seq }
        if all.count > maxEntries { all.removeFirst(all.count - maxEntries) }
        try? writeUnlocked(all, book)
    }

    /// Take out `ids` (undone, or no longer waiting).
    static func remove(_ ids: Set<String>, from book: CompanionBook) {
        guard !ids.isEmpty else { return }
        lock.lock(); defer { lock.unlock() }
        let all = readUnlocked(book)
        let kept = all.filter { !ids.contains($0.id) }
        if kept.count != all.count { try? writeUnlocked(kept, book) }
    }

    private static let encoder: JSONEncoder = {
        let e = JSONEncoder(); e.dateEncodingStrategy = .iso8601; return e
    }()
    private static let decoder: JSONDecoder = {
        let d = JSONDecoder(); d.dateDecodingStrategy = .iso8601; return d
    }()

    // ── Waiting, and undoable ────────────────────────────────────────────

    /// The keys whose copy here differs from the baseline's: still waiting.
    static func pending(local: [String: JSONValue], baseline: [String: JSONValue]?) -> Set<Key> {
        let here = records(local)
        guard let baseline else { return Set(here.keys) }
        let there = records(baseline)
        var out = Set<Key>()
        for key in Set(here.keys).union(there.keys) where here[key]?.value != there[key]?.value { out.insert(key) }
        return out
    }

    /// Whether every record `entry` touched still is what it wrote.
    static func untouched(_ entry: Entry, in local: [String: JSONValue]) -> Bool {
        let here = records(local)
        for (key, print) in entry.after {
            let now = here[key].map { fingerprint($0.value) }
            if now != print { return false }
        }
        return true
    }

    /// `local` with `entry`'s records put back as they were. Exactly: a record
    /// it created leaves (with no tombstone: the Mac never had it), one it
    /// removed comes back in its place, and its tombstone goes with the delete.
    static func restoring(_ entry: Entry, in local: [String: JSONValue]) -> [String: JSONValue] {
        var root = local
        // Whole values first, then records: removals before insertions, each
        // insertion at its old place in ascending order, so places hold.
        for (key, slot) in entry.before where key.hasPrefix("@") {
            let top = String(key.dropFirst())
            root[top] = slot.value
        }
        var byList: [String: [(id: String, slot: Slot)]] = [:]
        for (key, slot) in entry.before where !key.hasPrefix("@") {
            guard let cut = key.firstIndex(of: "/") else { continue }
            byList[String(key[..<cut]), default: []].append((String(key[key.index(after: cut)...]), slot))
        }
        for (top, items) in byList {
            var rows: [JSONValue] = []
            if case .array(let had)? = root[top] { rows = had }
            func idOf(_ row: JSONValue) -> String? {
                guard case .object(let o) = row, case .string(let id)? = o["id"] else { return nil }
                if top == "tombstones", case .string(let c)? = o["collection"] { return c + ":" + id }
                return id
            }
            let touched = Set(items.map(\.id))
            rows.removeAll { idOf($0).map(touched.contains) ?? false }
            for item in items.filter({ $0.slot.value != nil }).sorted(by: { ($0.slot.index ?? .max) < ($1.slot.index ?? .max) }) {
                let at = min(item.slot.index ?? rows.count, rows.count)
                rows.insert(item.slot.value!, at: at)
            }
            root[top] = .array(rows)
        }
        for top in entry.absent ?? [] { root.removeValue(forKey: top) }
        return root
    }

    // ── The list the Sync sheet shows ────────────────────────────────────

    /// Which edits are kept: every person's edit but the void's own undo,
    /// which is a button of its own (`InvoiceReversal.undo`, Turki Dec 15) and
    /// only ever puts the book back to where the void found it.
    static func journals(_ edit: BookEdit) -> Bool {
        edit.kind.isPersons && edit.kind != .voidUndone
    }

    /// What can be done about one waiting edit.
    enum State: Equatable, Sendable {
        case undoable
        /// Money (payments, refunds, voids, credit notes, expenses): listed,
        /// never undone here; it is reversed on its own page.
        case money
        /// A later edit changed the same record: that one goes back first.
        case laterFirst(Date)
        /// Changed since by something that is not a listed edit (a pull, the Mac).
        case changed
        /// Already on its way, or there.
        case sent
        /// A job this edit created that the delete rule keeps (invoiced, paid,
        /// carried): voided, never taken out.
        case keeps(String)
    }

    struct Row: Equatable, Sendable, Identifiable {
        let entry: Entry
        var state: State
        var id: String { entry.id }
    }

    struct Listing: Equatable, Sendable {
        var rows: [Row] = []
        /// Records waiting that no journalled edit accounts for: changed
        /// before this version, or by an edit whose entry a kill lost.
        var earlier = 0
        /// Entries no longer waiting (sent, or put back by a pull): dropped.
        var gone: Set<String> = []
    }

    /// Whether none of `entry`'s records has reached the baseline as it wrote it.
    static func unsent(_ entry: Entry, baseline: [String: JSONValue]?) -> Bool {
        guard let baseline else { return true }
        let there = records(baseline)
        return !entry.after.contains { key, print in there[key].map { fingerprint($0.value) } == print }
    }

    /// The waiting edits, newest first, each with what may be done about it.
    /// `keeps` asks the delete rule about a job an edit created (nil: it may go).
    static func listing(_ entries: [Entry], local: [String: JSONValue], baseline: [String: JSONValue]?,
                        keeps: (JSONValue) -> String?) -> Listing {
        var out = Listing()
        let waiting = pending(local: local, baseline: baseline)
        let here = records(local)
        let there = baseline.map(records)
        var live: [Entry] = []
        for entry in entries {
            // Delivered whole: the baseline holds every record as it wrote it.
            let delivered = there.map { there in
                entry.after.allSatisfy { key, print in there[key].map { fingerprint($0.value) } == print }
            } ?? false
            if delivered || entry.keys.isDisjoint(with: waiting) { out.gone.insert(entry.id) } else { live.append(entry) }
        }
        for (i, entry) in live.enumerated() {
            let state: State
            let later = live[(i + 1)...].first { !$0.keys.isDisjoint(with: entry.keys) }
            if entry.bookEdit?.isMoney ?? false {
                state = .money
            } else if !untouched(entry, in: local) {
                state = later.map { .laterFirst($0.at) } ?? .changed
            } else if !unsent(entry, baseline: baseline) || !entry.keys.isSubset(of: waiting) {
                state = .sent
            } else if let why = entry.created.compactMap({ here[$0].flatMap { keeps($0.value) } }).first {
                state = .keeps(why)
            } else {
                state = .undoable
            }
            out.rows.append(Row(entry: entry, state: state))
        }
        out.rows.reverse()
        let covered = live.reduce(into: Set<Key>()) { $0.formUnion($1.keys) }
        out.earlier = waiting.subtracting(covered).filter { !$0.hasPrefix("tombstones/") }.count
        return out
    }
}
