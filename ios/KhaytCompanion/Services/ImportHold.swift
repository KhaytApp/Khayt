import Foundation
import KhaytCore

/**
 * Edits this phone handed to the owner, and the rule that keeps them (item 12,
 * "import once", design rev 4; the shared rules are `lib/import-once.js`).
 *
 * A manager or operator phone made whole-record edits before the H1 fix. The
 * Mac now refuses them (403 `book:write`) on every send, and they must not be
 * dropped: they go to the owner once (`POST /api/store/import-request`), and
 * the owner decides, on the Mac, which to keep.
 *
 * ── NOTHING HELD IS DROPPED OR OVERWRITTEN UNTIL THE MAC SAYS SO ─────────
 *
 * A held edit leaves this phone only when the Mac has decided its key AND the
 * phone has told the Mac it cleared it. Until then:
 * - the request itself, every record and tombstone in it, is kept here, beside
 *   the book (`import-held.json`), so a book overwritten by anything still
 *   leaves the edit on this phone;
 * - the record stays as this phone has it: no send takes it (`sendable`), and
 *   no pull's fold replaces it (`keep`);
 * - an app restart reads the same file; re-pairing to the same Mac keeps it.
 *
 * Only Sign out and Unpair, which the person confirms with the count in front
 * of them (`SettingsView`), wipe it with the rest of the shop.
 *
 * Keys here are the phone's `collection/id`; on the wire they are the shared
 * rules' `collection:id` (`ImportOnce.keyOf`).
 */
enum ImportHold {

    /// One request handed to the Mac: the body sent, verbatim, and what came of it.
    struct Request: Codable, Equatable, Sendable {
        /// The Idempotency-Key, and the id the decision is asked by.
        let requestId: String
        /// The body POSTed, kept whole: the durable copy of every held edit.
        let body: JSONValue
        /// The Mac it went to. A different Mac (`macIdentityKey` changed) has
        /// never seen it: the phone offers to send it there instead.
        let macIdentityKey: String?
        let sentAt: Date
        /// The Mac answered 202: it holds the request.
        var accepted: Bool
        /// The owner's decision, once read.
        var decision: Decision?
        /// The phone cleared the decided keys and the Mac was told (`DELETE`).
        /// Kept as a stub until the Mac confirms.
        var clearedHere: Bool
        /// Withdrawn on a definitive answer (no route, no scope): its edits
        /// are pending again and go like any edit, but a pull still never
        /// folds over them (`keep`), so a stale one is refused and said by
        /// name, never replaced (Fable review #2). Optional: a file written
        /// before it decodes.
        var released: Bool? = nil
        var isReleased: Bool { released == true }

        /// Every key in this request, `collection/id`.
        var keys: Set<String> { Set(digests.keys) }

        /// The fingerprint of each record as it was handed over (`"tombstone"`
        /// for a removal), `collection/id` → digest.
        var digests: [String: String] {
            guard case .object(let o) = body, case .object(let d)? = o["digests"] else { return [:] }
            var out: [String: String] = [:]
            for (wireKey, v) in d { if case .string(let s) = v { out[ImportHold.phoneKey(wireKey)] = s } }
            return out
        }
    }

    /// The owner's decision: every key in exactly one list (`collection/id`).
    struct Decision: Codable, Equatable, Sendable {
        var taken: [String]
        var declined: [String]
        var stale: [String]
        var couldNotApply: [String]

        /// Every key the decision names: this phone takes the Mac's copy of
        /// each (design §2.4). Not taken (declined, stale, couldNotApply), the
        /// Mac keeps this phone's copy as a sync loss the owner has seen, so
        /// nothing is dropped; couldNotApply is not sent again (the same rule
        /// would refuse it again).
        var settled: Set<String> { Set(taken + declined + stale + couldNotApply) }
    }

    static let tombstoneDigest = "tombstone"

    // MARK: - Keys

    static func wireKey(_ phoneKey: String) -> String {
        guard let slash = phoneKey.firstIndex(of: "/") else { return phoneKey }
        return ImportOnce.keyOf(String(phoneKey[..<slash]), String(phoneKey[phoneKey.index(after: slash)...]))
    }

    static func phoneKey(_ wireKey: String) -> String {
        guard let colon = wireKey.firstIndex(of: ":") else { return wireKey }
        return String(wireKey[..<colon]) + "/" + String(wireKey[wireKey.index(after: colon)...])
    }

    private static func split(_ key: String) -> (String, String)? {
        guard let slash = key.firstIndex(of: "/") else { return nil }
        return (String(key[..<slash]), String(key[key.index(after: slash)...]))
    }

    // MARK: - Records in a store

    static func row(_ store: [String: JSONValue], _ key: String) -> [String: JSONValue]? {
        guard let (collection, id) = split(key), case .array(let rows)? = store[collection] else { return nil }
        for case .object(let r) in rows where r["id"] == .string(id) { return r }
        return nil
    }

    static func tombstoned(_ store: [String: JSONValue], _ key: String) -> Bool {
        guard let (collection, id) = split(key), case .array(let stones)? = store["tombstones"] else { return false }
        return stones.contains {
            guard case .object(let t) = $0 else { return false }
            return t["collection"] == .string(collection) && t["id"] == .string(id)
        }
    }

    /// What a key looks like in `store` now, as a digest: the record's
    /// fingerprint, `"tombstone"` for a removal waiting to go, nil for neither.
    static func digest(_ store: [String: JSONValue], _ key: String) -> String? {
        if let r = row(store, key) { return ImportOnce.fingerprint(r) }
        return tombstoned(store, key) ? tombstoneDigest : nil
    }

    /// `target` with each key's record AND tombstones exactly as `source` has
    /// them (a record `source` lacks is removed from `target`).
    static func overlay(_ target: [String: JSONValue], from source: [String: JSONValue],
                        keys: Set<String>) -> [String: JSONValue] {
        guard !keys.isEmpty else { return target }
        var out = target
        for key in keys.sorted() {
            guard let (collection, id) = split(key) else { continue }
            var rows: [JSONValue] = []
            if case .array(let held)? = out[collection] { rows = held }
            let at = rows.firstIndex { if case .object(let r) = $0 { return r["id"] == .string(id) }; return false }
            switch (at, row(source, key)) {
            case (let at?, let theirs?): rows[at] = .object(theirs)
            case (let at?, nil): rows.remove(at: at)
            case (nil, let theirs?): rows.append(.object(theirs))
            case (nil, nil): break
            }
            if at != nil || row(source, key) != nil { out[collection] = .array(rows) }
            func isKey(_ v: JSONValue) -> Bool {
                guard case .object(let t) = v else { return false }
                return t["collection"] == .string(collection) && t["id"] == .string(id)
            }
            var stones: [JSONValue] = []
            if case .array(let s)? = out["tombstones"] { stones = s.filter { !isKey($0) } }
            if case .array(let s)? = source["tombstones"] { stones += s.filter(isKey) }
            if out["tombstones"] != nil || !stones.isEmpty { out["tombstones"] = .array(stones) }
        }
        return out
    }

    // MARK: - The rule

    /// The held keys this phone still has as it handed them over: a key
    /// edited again since (its digest differs) is a NEW edit, sent like any
    /// other (and refused, it goes in a new request), while the one handed
    /// over stays with the owner.
    static func frozen(_ local: [String: JSONValue], held: [Request], released: Bool = false) -> Set<String> {
        var out: Set<String> = []
        for request in held where !request.clearedHere && (released || !request.isReleased) {
            for (key, digest) in request.digests where Self.digest(local, key) == digest { out.insert(key) }
        }
        return out
    }

    /// The book a send measures and, once upstream confirms, records as sent
    /// (`markSynced`): `local` with every frozen key as the baseline has it.
    /// So the outbox never carries a held edit, and the baseline never moves
    /// past one: it stays pending, here, until the owner's decision clears it.
    static func sendable(_ local: [String: JSONValue], baseline: [String: JSONValue],
                         held: [Request]) -> [String: JSONValue] {
        overlay(local, from: baseline, keys: frozen(local, held: held))
    }

    /// A pull's fold, with every frozen key put back as this phone had it:
    /// the Mac's newer copy does not outrank an edit the owner has not seen.
    ///
    /// A kept record whose rev is not above the Mac's newer copy takes the rev
    /// just above it. Otherwise the outbox (`changesToSend`: only a rev above
    /// the baseline's goes) would stop seeing it once the hold ends — a
    /// request withdrawn, a key edited again — and the next pull would replace
    /// it in silence. Its note (`withHeldRevs`) still says the rev it was made
    /// from, so sent later it is refused stale and said by name, never folded.
    /// The rev is outside the fingerprint, so it stays held.
    static func keep(_ merged: [String: JSONValue], local: [String: JSONValue],
                     held: [Request]) -> [String: JSONValue] {
        let keys = frozen(local, held: held, released: true)
        var out = overlay(merged, from: local, keys: keys)
        for key in keys.sorted() {
            guard let theirs = row(merged, key), case .number(let up)? = theirs["rev"],
                  var mine = row(out, key), let (collection, _) = split(key) else { continue }
            var rev = 0.0
            if case .number(let r)? = mine["rev"] { rev = r }
            guard rev <= up else { continue }
            mine["rev"] = .number(up + 1)
            out = overlay(out, from: [collection: .array([.object(mine)])], keys: [key])
        }
        return out
    }

    /// Every key this phone still holds for the owner: in a request not yet
    /// cleared here. What Sign out counts, and the notice says.
    static func heldKeys(_ requests: [Request]) -> Set<String> {
        requests.filter { !$0.clearedHere && !$0.isReleased }.reduce(into: Set<String>()) { $0.formUnion($1.keys) }
    }

    /// `revs` with the noted base rev of every frozen key carried over. A
    /// held key is not in the outbox, so a send's `baseRevs(of:)` would drop
    /// its note, and once the pull moved the baseline up the edit would later
    /// go from the Mac's NEWER rev, passing the stale check over the Mac's
    /// change (review of item 12, finding 1).
    static func withHeldRevs(_ revs: [String: Double], noted: [String: Double],
                             frozen: Set<String>) -> [String: Double] {
        var out = revs
        for key in frozen { if out[key] == nil, let rev = noted[key] { out[key] = rev } }
        return out
    }

    /// A request's own base revs, `collection/id` → rev: what each edit was
    /// made from, put back when the request is withdrawn.
    static func baseRevs(of request: Request) -> [String: Double] {
        guard case .object(let o) = request.body, case .object(let revs)? = o["baseRevs"] else { return [:] }
        var out: [String: Double] = [:]
        for (k, v) in revs { if case .number(let n) = v { out[phoneKey(k)] = n } }
        return out
    }

    // MARK: - Requests

    /// The requests for an outbox the Mac refused: one per `ImportOnce.splitKeys`
    /// chunk (keys in UTF-16 order, 2,000 records / 4 MB), so a resend builds
    /// the same requests.
    static func requests(outbox: KhaytEngine.Outbox, baseRevs: [String: Double], local: [String: JSONValue],
                         measuredAt: Date, newId: () -> String) -> [[String: JSONValue]] {
        var entries: [JSONValue] = []
        for case .object(let d) in outbox.deltas {
            guard case .string(let c)? = d["collection"], case .object(let r)? = d["record"],
                  case .string(let id)? = r["id"] else { continue }
            var delta = d
            if let rev = baseRevs[c + "/" + id] { delta["baseRev"] = .number(rev) }
            entries.append(.object(["key": .string(ImportOnce.keyOf(c, id)), "record": .object(delta), "kind": .string("delta")]))
        }
        for case .object(let t) in outbox.tombstones {
            guard case .string(let c)? = t["collection"], case .string(let id)? = t["id"] else { continue }
            var stone = t
            if let rev = baseRevs[c + "/" + id] { stone["baseRev"] = .number(rev) }
            entries.append(.object(["key": .string(ImportOnce.keyOf(c, id)), "record": .object(stone), "kind": .string("tombstone")]))
        }
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return ImportOnce.splitKeys(entries).map { chunk in
            var deltas: [JSONValue] = [], tombstones: [JSONValue] = []
            var revs: [String: JSONValue] = [:], names: [String: JSONValue] = [:], digests: [String: JSONValue] = [:]
            for case .object(let e) in chunk {
                guard case .string(let key)? = e["key"], case .object(let rec)? = e["record"] else { continue }
                let phone = phoneKey(key)
                if case .number(let rev)? = rec["baseRev"] { revs[key] = .number(rev) }
                if e["kind"] == .string("tombstone") {
                    tombstones.append(.object(rec))
                    digests[key] = .string(tombstoneDigest)
                } else {
                    deltas.append(.object(rec))
                    if case .object(let r)? = rec["record"] { digests[key] = .string(ImportOnce.fingerprint(r)) }
                }
                if let (c, id) = split(phone) {
                    names[key] = .string(ImportOnce.stripBidi(BookReader.recordName(c, row(local, phone), id: id)))
                }
            }
            return ["requestId": .string(newId()), "deltas": .array(deltas), "tombstones": .array(tombstones),
                    "baseRevs": .object(revs), "names": .object(names), "measuredAt": .string(iso.string(from: measuredAt)),
                    "digests": .object(digests)]
        }
    }

    /// A decision body (`GET …/<id>` 200, or 410 `pruned`), or nil when it is
    /// not one: a key list missing, or a key the request never held.
    static func decision(_ body: JSONValue, for request: Request) -> Decision? {
        // 200 `status: decided`, or 410 `pruned: true` (the stub, after clearing or pruning).
        guard case .object(let o) = body, o["status"] == .string("decided") || o["pruned"] == .bool(true) else { return nil }
        func list(_ name: String) -> [String]? {
            guard case .array(let a)? = o[name] else { return name == "stale" ? [] : nil }
            var out: [String] = []
            for case .string(let k) in a { out.append(phoneKey(k)) }
            return out
        }
        guard let taken = list("taken"), let declined = list("declined"), let stale = list("stale"),
              let failed = list("couldNotApply") else { return nil }
        let d = Decision(taken: taken, declined: declined, stale: stale, couldNotApply: failed)
        let named = taken + declined + stale + failed
        // Every key named exactly once, and every key this request carried:
        // a key the Mac did not name is not released (review, finding 2).
        guard Set(named).count == named.count, Set(named) == request.keys else { return nil }
        return d
    }

    // MARK: - On disk

    static func url(_ book: CompanionBook) -> URL { book.directory.appending(path: "import-held.json") }

    struct Unreadable: Error {}

    /// What this phone holds. Unreadable is NOT empty: a held edit must not be
    /// released because its file could not be read, so this throws, and every
    /// send and fold that asks fails rather than going on without it.
    static func read(_ book: CompanionBook) throws -> [Request] {
        guard FileManager.default.fileExists(atPath: url(book).path) else { return [] }
        guard let data = try? Data(contentsOf: url(book)),
              let requests = try? JSONDecoder().decode([Request].self, from: data) else { throw Unreadable() }
        return requests
    }

    /// Written through the sign-out gate, only beside a book that is there.
    static func write(_ requests: [Request], to book: CompanionBook) throws {
        if requests.isEmpty {
            try ShopGate.write(requiring: book.url) {
                if FileManager.default.fileExists(atPath: url(book).path) { try FileManager.default.removeItem(at: url(book)) }
            }
            return
        }
        let data = try JSONEncoder().encode(requests)
        try ShopGate.write(requiring: book.url) {
            try data.write(to: url(book), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }
}
