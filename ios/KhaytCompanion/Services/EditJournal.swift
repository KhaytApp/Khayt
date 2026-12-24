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
/// the book's protection class, removed with the book by `CompanionBook
/// .forget` and `replace(with:)`, and when a pull adopts another shop's book.
///
/// One lock order (Fable, #3376 H): the shop's gate (`ShopGate`) first, then
/// this file's lock. A write takes its `seq` inside the gate; the file is
/// written inside the gate too, so nothing here ever waits for the gate while
/// holding the lock.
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
        var before: [Key: Slot]
        /// The fingerprint of each record as written. Nil: the edit removed it.
        var after: [Key: String?]
        /// The edit created this job (a new job, a request taken): undoing it
        /// is deleting it, so the delete rule decides.
        var created: [Key]
        /// Top-level lists the edit brought into being: an undo takes them out
        /// again, so the book ends byte for byte as it was.
        var absent: [String]? = nil
        /// A job field that is money (price, discount, VAT, payments, deposit,
        /// refund…) changed: no Undo here, as for the money kinds (Dev Hub,
        /// #3376 5). Nil, from a file without it: judged money.
        var money: Bool? = nil
        /// A send carried it, or may have (the Mac may hold it even though
        /// the baseline never moved: a reply lost). Never undone (#3376 3).
        var attempted: Bool? = nil
        /// Each record as this edit left it, without its stamps
        /// (`EditJournal.content`). Nil: written by an earlier build.
        var content: [Key: String]? = nil
        /// The payments and refunds this edit recorded, so one that is lost is
        /// said with its figure (`MoneyMade`). Nil: none, or an earlier build.
        var made: [MoneyMade]? = nil
        /// A send carried it whose outcome is not known to be "nothing taken":
        /// the shop's copy may hold this very payment. Unlike `attempted`,
        /// taken back when the answer proves nothing was applied. Nil: never
        /// sent, or an earlier build.
        var carried: Bool? = nil

        /// No Undo: a money kind, a kind this build does not know, or a money
        /// field changed.
        var isMoney: Bool { money ?? true || (bookEdit?.isMoney ?? true) }
        var bookEdit: BookEdit.Kind? { BookEdit.Kind(rawValue: kind) }
        /// Every record the edit touched, one it removed included. Read off
        /// `before`, which has always named them all: a journal written by an
        /// earlier build left the removed ones out of `after`.
        var keys: Set<Key> { Set(before.keys) }
        /// The fingerprint of `key` as this edit left it. Nil: it removed it.
        func wrote(_ key: Key) -> String? { after[key] ?? nil }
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

    /// A non-empty list of records that cannot be read by id (one id twice,
    /// a row without one): an edit to it is not journalled (#3376 7), so it
    /// is listed with the earlier changes and never undone.
    private static func unkeyed(_ root: [String: JSONValue]) -> Set<String> {
        var out = Set<String>()
        for (top, value) in root {
            guard case .array(let rows) = value, !rows.isEmpty,
                  rows.contains(where: { if case .object = $0 { return true }; return false }),
                  ids(rows, tombstones: top == "tombstones") == nil else { continue }
            out.insert(top)
        }
        return out
    }

    /// The words of a field name (`amountPaid`: amount, paid; `vat_rate`).
    private static func words(_ name: String) -> [String] {
        var out: [String] = [], cur = ""
        for ch in name {
            if ch == "_" || ch == "-" || ch == " " { if !cur.isEmpty { out.append(cur) }; cur = ""; continue }
            if ch.isUppercase, !cur.isEmpty, !(cur.last?.isUppercase ?? false) { out.append(cur); cur = "" }
            cur.append(ch)
        }
        if !cur.isEmpty { out.append(cur) }
        return out.map { $0.lowercased() }
    }

    /// Field-name words that are money on a job.
    static let moneyWords: Set<String> = [
        "price", "prices", "priced", "discount", "discounts", "vat", "tax", "taxes", "payment", "payments", "paid",
        "deposit", "deposits", "refund", "refunds", "refunded", "total", "totals", "subtotal", "cost", "costs",
        "fee", "fees", "amount", "amounts", "invoice", "invoiced", "invoices", "credit", "credits", "overhead",
        "markup", "margin", "currency", "charge", "charges", "balance", "owed", "milestones", "plan", "tip",
    ]

    /// Whether a field on any path that differs between `a` and `b` is money.
    static func moneyChanged(_ a: JSONValue?, _ b: JSONValue?) -> Bool {
        func names(_ v: JSONValue?, into out: inout Set<String>) {
            switch v {
            case .object(let o)?: for (k, x) in o { out.insert(k); names(x, into: &out) }
            case .array(let xs)?: for x in xs { names(x, into: &out) }
            default: break
            }
        }
        func differing(_ a: JSONValue?, _ b: JSONValue?, _ out: inout Set<String>) {
            guard a != b else { return }
            switch (a, b) {
            case (.object(let x)?, .object(let y)?):
                for k in Set(x.keys).union(y.keys) where x[k] != y[k] { out.insert(k); differing(x[k], y[k], &out) }
            case (.array(let x)?, .array(let y)?) where x.count == y.count:
                for (p, q) in zip(x, y) { differing(p, q, &out) }
            default:
                names(a, into: &out); names(b, into: &out)
            }
        }
        var changed = Set<String>()
        differing(a, b, &changed)
        return changed.contains { !moneyWords.isDisjoint(with: words($0)) }
    }

    static func fingerprint(_ value: JSONValue) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let data = (try? encoder.encode(value)) ?? Data()
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    /// The same without `rev` and `updatedAt`: what a person can change. A
    /// pull that keeps this phone's copy stamps it again and edits nothing.
    static func content(_ value: JSONValue) -> String {
        guard case .object(var o) = value else { return fingerprint(value) }
        o["rev"] = nil
        o["updatedAt"] = nil
        return fingerprint(.object(o))
    }

    /// What one write changed, as an entry (nil when it changed nothing).
    static func entry(for edit: BookEdit, before: [String: JSONValue], after: [String: JSONValue],
                      seq: Int, now: Date = Date()) -> Entry? {
        if !unkeyed(before).union(unkeyed(after)).isEmpty { return nil }
        let was = records(before), now0 = records(after)
        var slots: [Key: Slot] = [:]
        var prints: [Key: String?] = [:]
        for key in Set(was.keys).union(now0.keys) {
            let a = was[key], b = now0[key]
            if a?.value == b?.value { continue }
            slots[key] = Slot(value: a?.value, index: a?.index)
            // `updateValue`, so a removed record is kept as a nil: assigned
            // through the subscript, the nil took the key out instead.
            prints.updateValue(b.map { fingerprint($0.value) }, forKey: key)
        }
        guard !slots.isEmpty else { return nil }
        let contents = Dictionary(uniqueKeysWithValues: slots.keys.compactMap { key in
            now0[key].map { (key, content($0.value)) }
        })
        let absent = Set(after.keys).subtracting(before.keys).sorted()
        let created = slots.filter { $0.key.hasPrefix("printLog/") && $0.value.value == nil }.map(\.key).sorted()
        // A job edited (not made, not removed): judged by the fields it changed.
        let money = edit.kind.isMoney || slots.contains { key, slot in
            key.hasPrefix("printLog/") && slot.value != nil && now0[key] != nil
                && moneyChanged(slot.value, now0[key]?.value)
        }
        var entry = Entry(id: UUID().uuidString.lowercased(), seq: seq, at: now, kind: edit.kind.rawValue,
                          subject: edit.subject, name: nil, detail: nil, before: slots, after: prints, created: created,
                          absent: absent.isEmpty ? nil : absent, money: money, attempted: nil, content: contents)
        let made = slots.keys.sorted().filter { $0.hasPrefix("printLog/") }.flatMap { key -> [MoneyMade] in
            guard case .object(let a)? = was[key]?.value, case .object(let b)? = now0[key]?.value else { return [] }
            return MoneyMade.added(key, from: a, to: b, in: after)
        }
        if !made.isEmpty { entry.made = made }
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

    /// Called with the lock held, inside the shop's gate.
    private static func writeUnlocked(_ entries: [Entry], _ book: CompanionBook) throws {
        #if DEBUG
        if failWritesForTesting { throw CocoaError(.fileWriteOutOfSpace) }
        #endif
        let data = try encoder.encode(entries)
        try data.write(to: url(book), options: [.atomic, CompanionBook.baselineProtection])
    }

    #if DEBUG
    nonisolated(unsafe) static var failWritesForTesting = false
    #endif

    /// The file is there but its bytes cannot be read (a phone locked since
    /// it started): what it holds is unknown. A file read but not decodable
    /// holds nothing this build can undo, so it is not this.
    private static func unreadableUnlocked(_ book: CompanionBook) -> Bool {
        let path = url(book).path(percentEncoded: false)
        return FileManager.default.fileExists(atPath: path) && (try? Data(contentsOf: url(book))) == nil
    }

    /// Read, change and write the file: the gate first, then the lock.
    /// `strict`: a file that cannot be read, or a write that fails, throws.
    @discardableResult
    private static func change(_ book: CompanionBook, strict: Bool = false,
                               _ body: (inout [Entry]) -> Bool) throws -> Bool {
        do {
            return try ShopGate.write(requiring: book.url) {
                lock.lock(); defer { lock.unlock() }
                if strict, unreadableUnlocked(book) { throw CompanionBook.Failure.journalUnwritable }
                var all = readUnlocked(book)
                guard body(&all) else { return false }
                try writeUnlocked(all, book)
                return true
            }
        } catch {
            if strict { throw error }
            return false
        }
    }

    /// The next write's place in the order. Taken inside the book's write
    /// (the gate held): the lock only.
    static func nextSeq(_ book: CompanionBook) -> Int {
        lock.lock(); defer { lock.unlock() }
        let last = max(readUnlocked(book).last?.seq ?? 0, lastSeq)
        lastSeq = last + 1
        return lastSeq
    }
    nonisolated(unsafe) private static var lastSeq = 0

    static func append(_ entry: Entry, to book: CompanionBook) {
        _ = try? change(book) { all in
            all.append(entry)
            all.sort { $0.seq < $1.seq }
            if all.count > maxEntries { all.removeFirst(all.count - maxEntries) }
            return true
        }
    }

    /// `entry` as it reads now, in the place of the one with its id.
    static func replace(_ entry: Entry, in book: CompanionBook) {
        _ = try? change(book) { all in
            guard let at = all.firstIndex(where: { $0.id == entry.id }) else { return false }
            all[at] = entry
            return true
        }
    }

    /// Take out `ids` (undone, or no longer waiting).
    static func remove(_ ids: Set<String>, from book: CompanionBook) {
        guard !ids.isEmpty else { return }
        _ = try? change(book) { all in
            let before = all.count
            all.removeAll { ids.contains($0.id) }
            return all.count != before
        }
    }

    /// Before a send goes: every entry with a record in it may now be on the
    /// Mac, whatever the baseline says after (a reply lost). Returns the
    /// entries newly marked, so a send that provably never left can take it back.
    ///
    /// `carrying`: the `collection/id` of everything in the payload
    /// (`BookReader.sentKeys`). An edit this send holds back (a purchase order
    /// on the cloud road, one waiting for the Mac or the owner, the next
    /// batch) has gone nowhere and keeps its Undo. An entry over something the
    /// payload cannot name (a list kept whole, `@…`) is marked: closed.
    ///
    /// Throws when the mark cannot be kept (disk full, the file locked or
    /// unreadable): the caller does NOT send, so no edit goes out unmarked
    /// and Undo cannot open on one the Mac may hold (Dev Hub, #3376). The
    /// edits stay waiting and the next round tries again.
    @discardableResult
    static func markAttempted(_ book: CompanionBook, carrying sent: Set<Key>) throws -> Set<String> {
        var marked = Set<String>()
        do {
            try change(book, strict: true) { all in
                for i in all.indices where all[i].attempted != true
                    && all[i].keys.contains(where: { sent.contains($0) || $0.hasPrefix("@") }) {
                    all[i].attempted = true
                    marked.insert(all[i].id)
                }
                return !marked.isEmpty
            }
        } catch {
            throw CompanionBook.Failure.journalUnwritable
        }
        return marked
    }

    /// Edits this send carries that none carried before: their ids, to take
    /// back (`takeBackCarried`) when the answer says nothing was applied.
    static func markCarried(_ book: CompanionBook, _ sent: Set<Key>) -> Set<String> {
        var marked = Set<String>()
        _ = try? change(book) { all in
            for i in all.indices where all[i].carried != true && !all[i].keys.isDisjoint(with: sent) {
                all[i].carried = true
                marked.insert(all[i].id)
            }
            return !marked.isEmpty
        }
        return marked
    }

    static func takeBackCarried(_ ids: Set<String>, in book: CompanionBook) {
        guard !ids.isEmpty else { return }
        _ = try? change(book) { all in
            for i in all.indices where ids.contains(all[i].id) { all[i].carried = nil }
            return true
        }
    }

    /// The send never reached anyone (no route to the host): not attempted.
    static func unmarkAttempted(_ ids: Set<String>, in book: CompanionBook) {
        guard !ids.isEmpty else { return }
        // Failing, the mark stays: closed.
        _ = try? change(book) { all in
            var any = false
            for i in all.indices where ids.contains(all[i].id) { all[i].attempted = nil; any = true }
            return any
        }
    }

    /// An error that proves the request never reached the host.
    static func neverLeft(_ error: Error) -> Bool {
        let url: URLError? = (error as? URLError) ?? {
            if case KhaytAPIError.transport(let inner)? = error as? KhaytAPIError { return inner as? URLError }
            return nil
        }()
        guard let url else { return false }
        return [.cannotConnectToHost, .cannotFindHost, .dnsLookupFailed, .notConnectedToInternet,
                .internationalRoamingOff, .dataNotAllowed].contains(url.code)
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
        for key in entry.keys where here[key].map({ fingerprint($0.value) }) != entry.wrote(key) { return false }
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

    /// Whether the baseline still holds, record for record, what this edit
    /// started from (#3376 2): its own `before`, or, where earlier journalled
    /// edits touched the record first, the earliest one's `before`, with each
    /// edit in the chain having started from the one before it. A conflict
    /// fold that moved the baseline to the Mac's copy, a missing or unreadable
    /// baseline: false, and no Undo.
    static func startedFrom(_ entry: Entry, among entries: [Entry], baseline: [String: JSONValue]?) -> Bool {
        guard let baseline else { return false }
        let there = records(baseline)
        for key in entry.keys {
            let chain = (entries.filter { $0.seq < entry.seq && $0.before[key] != nil } + [entry])
                .sorted { $0.seq < $1.seq }
            for (a, b) in zip(chain, chain.dropFirst()) {
                guard a.wrote(key) == b.before[key]?.value.map(fingerprint) else { return false }
            }
            guard let first = chain.first?.before[key] else { return false }
            if there[key].map({ fingerprint($0.value) }) != first.value.map(fingerprint) { return false }
        }
        return true
    }

    /// The waiting edits, newest first, each with what may be done about it.
    /// `keeps` asks the delete rule about a job an edit created (nil: it may go).
    static func listing(_ entries: [Entry], local: [String: JSONValue], baseline: [String: JSONValue]?,
                        held: Set<Key> = [], keeps: (JSONValue) -> String?) -> Listing {
        var out = Listing()
        let waiting = pending(local: local, baseline: baseline)
        let here = records(local)
        let there = baseline.map(records)
        var live: [Entry] = []
        for entry in entries {
            // Delivered whole: the baseline holds every record as it wrote it.
            let delivered = there.map { there in
                entry.keys.allSatisfy { key in there[key].map { fingerprint($0.value) } == entry.wrote(key) }
            } ?? false
            if delivered || entry.keys.isDisjoint(with: waiting) { out.gone.insert(entry.id) } else { live.append(entry) }
        }
        for (i, entry) in live.enumerated() {
            let state: State
            let later = live[(i + 1)...].first { !$0.keys.isDisjoint(with: entry.keys) }
            if entry.isMoney {
                state = .money
            } else if !untouched(entry, in: local) {
                state = later.map { .laterFirst($0.at) } ?? .changed
            } else if entry.attempted == true || !entry.keys.isDisjoint(with: held)
                        || !startedFrom(entry, among: live, baseline: baseline) || !entry.keys.isSubset(of: waiting) {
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
