import Foundation
import KhaytCore

/// "Import once" (item 12): the requests phones hand this Mac, waiting for the
/// owner, and the decisions made on them. The design is
/// ~/Khayt-proposals/import-once-design.md rev 4 §2 and §6.
///
/// A SIDECAR beside the book, `import-requests.json`, private (0600): never
/// in `/api/store`, never pushed to Khayt Cloud, never in the book's backups.
/// It is this Mac's work queue, not the shop's data. Capped: 20 requests a
/// device and 50 MB in all, beyond which a phone is told 413 and to wait for
/// the owner. A decided request keeps its full copy until its stamp has held
/// 90 days, then a stub for a year (`ImportOnce.prune`).
///
/// Everything here is pure and static except `load` / `save`, so the rules a
/// route answers by can be tested without a server.
enum ImportRequests {

    static let fileName = "import-requests.json"
    static let maxPerDevice = 20
    static let maxFileBytes = 50 * 1024 * 1024
    /// One request as the phone splits them (2,000 records, 4 MB), and a little for the envelope.
    nonisolated static let maxBody = 4 * 1024 * 1024 + 256 * 1024

    /// One request, as the sidecar keeps it.
    struct Entry: Codable, Equatable, Sendable {
        /// The phone that sent it, verified by its signature: only it may read the decision.
        var device: String
        var requestId: String
        var receivedAt: String
        /// The phone's own fingerprint per key: a resend with the same ones is the same request.
        var digests: JSONValue
        /// The full request, until pruned.
        var request: JSONValue
        /// `{ status: 'waiting' }`, or the decided stub (`ImportOnce.stub`).
        var stub: JSONValue
        var stampOkSince: Double?
        /// What was not taken, kept for the owner until dismissed.
        var losses: [JSONValue] = []
        var lossesDismissed = false
        /// The owner's note to the phone, plain text, at most 280 characters.
        var note: String?
        /// The phone said it cleared this decision (`DELETE`).
        var cleared: Bool? = nil
        /// A decision written BEFORE the book (#3052 review 1, 7): the stub
        /// and the losses of one Apply, tagged with that Apply's run. Made
        /// final once the book has committed — or, after a crash, by the next
        /// prune, if the book holds what it took (its stamp); dropped if not.
        var pending: Pending? = nil

        struct Pending: Codable, Equatable, Sendable {
            var run: String
            var stub: JSONValue
            var losses: [JSONValue]
            var note: String?
        }

        /// Not-taken changes the owner has not dismissed: shown from here,
        /// never aged out while they wait (#3052 review 1).
        var keptLosses: [JSONValue] { lossesDismissed ? [] : losses }

        var waiting: Bool {
            if case .object(let s) = stub, case .string(let st)? = s["status"] { return st == "waiting" }
            return true
        }
    }

    struct File: Codable, Equatable, Sendable {
        var entries: [Entry] = []
    }

    /// One request, by the device that sent it and its id.
    struct Ref: Hashable, Sendable, Identifiable {
        let device: String
        let requestId: String
        var id: String { device + "/" + requestId }
    }

    static func url(beside storeURL: URL) -> URL {
        storeURL.deletingLastPathComponent().appending(path: fileName)
    }

    static let asidePrefix = "import-requests.unreadable-"

    /// Sidecars set aside because they could not be read, not yet seen by the
    /// owner: what they held (undelivered decisions, kept losses) survives
    /// only there, so the window says so until the owner has looked.
    static func setAside(beside storeURL: URL) -> [URL] {
        let dir = storeURL.deletingLastPathComponent()
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        return names.filter { $0.hasPrefix(asidePrefix) && $0.hasSuffix(".json") }.sorted().map { dir.appending(path: $0) }
    }

    /// How many requests a set-aside file seems to hold, read leniently; nil if not even that.
    static func asideCount(_ url: URL) -> Int? {
        guard let data = try? Data(contentsOf: url),
              let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let entries = o["entries"] as? [Any] else { return nil }
        return entries.count
    }

    /// The owner has looked: kept, renamed so the banner stops (never deleted).
    static func markAsideSeen(_ url: URL) throws {
        let seen = url.deletingLastPathComponent()
            .appending(path: url.lastPathComponent.replacingOccurrences(of: asidePrefix, with: "import-requests.set-aside-"))
        try FileManager.default.moveItem(at: url, to: seen)
    }

    /// The sidecar could not be read. It has been moved aside (kept, never
    /// overwritten); nothing is written until it is read again.
    struct Unreadable: Error, Equatable { let movedTo: URL? }

    /// The sidecar, or an empty one when there is none. One that is THERE but
    /// does not decode is moved aside and refused (#3052 review 6): read as
    /// empty, the next request would have written over every waiting one.
    static func load(beside storeURL: URL) throws -> File {
        let at = url(beside: storeURL)
        guard let data = try? Data(contentsOf: at) else { return File() }
        if let file = try? JSONDecoder().decode(File.self, from: data) { return file }
        let stamp = ISO8601DateFormatter().string(from: Date()).replacingOccurrences(of: ":", with: "-")
        let aside = at.deletingLastPathComponent().appending(path: "\(asidePrefix)\(stamp).json")
        let moved = (try? FileManager.default.moveItem(at: at, to: aside)) != nil
        throw Unreadable(movedTo: moved ? aside : nil)
    }

    static func save(_ file: File, beside storeURL: URL) throws {
        let enc = JSONEncoder()
        enc.outputFormatting = [.sortedKeys]
        // A phone's whole records, customers among them: this user's only.
        try PrivateFile.write(try enc.encode(file), to: url(beside: storeURL))
    }

    // MARK: - The rules a route answers by

    /// What `POST /api/store/import-request` does with a body, as a pure step:
    /// the new file, and the status and body to answer with.
    static func accept(_ file: File, device: String, body: Data, now: Date) -> (file: File, status: Int, body: String) {
        guard body.count <= maxBody else { return (file, 413, #"{"error":"too-large"}"#) }
        guard case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: body),
              case .string(let id)? = o["requestId"], plausibleId(id),
              case .array? = o["deltas"], case .array? = o["tombstones"] else {
            return (file, 400, #"{"error":"Expected {requestId, deltas, tombstones, names, digests}"}"#)
        }
        let digests = o["digests"] ?? .object([:])
        // The same device, the same request, the same digests: the same answer, nothing new kept.
        if let had = file.entries.first(where: { $0.device == device && $0.requestId == id }) {
            guard had.digests == digests else {
                return (file, 409, #"{"error":"This request id was already sent with other edits.","code":"request_changed"}"#)
            }
            return (file, 202, answerBody(had))
        }
        let waiting = file.entries.filter { $0.device == device && $0.waiting }.count
        guard waiting < maxPerDevice else {
            return (file, 413, #"{"error":"Too many requests wait for the owner. Ask the owner to decide them first.","code":"too_many"}"#)
        }
        var request = o
        request["requestId"] = .string(id)
        var next = file
        next.entries.append(Entry(device: device, requestId: id, receivedAt: StoreWriter.iso(now), digests: digests,
                                  request: .object(request), stub: .object(["requestId": .string(id), "status": .string("waiting")]),
                                  stampOkSince: nil))
        let bytes = (try? JSONEncoder().encode(next))?.count ?? 0
        guard bytes <= maxFileBytes else {
            return (file, 413, #"{"error":"This Mac holds as many phone edits as it keeps. Ask the owner to decide them first.","code":"full"}"#)
        }
        return (next, 202, #"{"requestId":"\#(id)","status":"waiting"}"#)
    }

    /// What `GET /api/store/import-request/<id>` answers the phone that sent it.
    static func decision(_ file: File, device: String, id: String) -> (status: Int, body: String) {
        guard let e = file.entries.first(where: { $0.device == device && $0.requestId == id }) else {
            return (404, #"{"error":"not-found"}"#)
        }
        if !e.waiting, case .null = e.request {
            let a = ImportOnce.prunedAnswer(stub: e.stub)
            return (a.status, json(a.body))
        }
        return (200, answerBody(e))
    }

    static func answerBody(_ e: Entry) -> String {
        guard !e.waiting, case .object(var s) = e.stub else {
            return #"{"requestId":"\#(e.requestId)","status":"waiting"}"#
        }
        s.removeValue(forKey: "stamp")
        s["note"] = e.note.map(JSONValue.string) ?? .null
        return json(.object(s))
    }

    static func json(_ v: JSONValue) -> String {
        let enc = JSONEncoder()
        enc.outputFormatting = [.sortedKeys]
        return (try? enc.encode(v)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
    }

    /// A request id as a phone mints it: short, plain.
    nonisolated static func plausibleId(_ s: String) -> Bool {
        !s.isEmpty && s.count <= 128 && s.unicodeScalars.allSatisfy {
            CharacterSet.alphanumerics.contains($0) || $0 == "-" || $0 == "_"
        } && s.allSatisfy(\.isASCII)
    }

    /// `DELETE /api/store/import-request/<id>`: the phone that sent a DECIDED
    /// request says it has cleared it. Its full copy goes now, the stub stays
    /// (its stamp still guards a restore, and a late GET still answers 410).
    /// A request still waiting is not the phone's to withdraw: 409.
    static func cleared(_ file: File, device: String, id: String) -> (file: File, status: Int, body: String) {
        guard let i = file.entries.firstIndex(where: { $0.device == device && $0.requestId == id }) else {
            return (file, 404, #"{"error":"not-found"}"#)
        }
        guard !file.entries[i].waiting else {
            return (file, 409, #"{"error":"The owner has not decided this request yet.","code":"still_waiting"}"#)
        }
        var next = file
        next.entries[i].request = .null
        next.entries[i].cleared = true
        return (next, 204, "")
    }

    /// The decision written into the entry — ONLY if it still waits, with no
    /// other Apply's decision pending: a compare-and-set, so a second Apply
    /// (or a decline racing one) is "already decided", never an overwrite
    /// (#3052 review 2). Nil when it was not written.
    static func decided(_ file: File, requestId: String, device: String, stub: JSONValue,
                        losses: [JSONValue], note: String?) -> File? {
        guard let i = file.entries.firstIndex(where: { $0.device == device && $0.requestId == requestId }),
              file.entries[i].waiting, file.entries[i].pending == nil else { return nil }
        var next = file
        next.entries[i].stub = stub
        next.entries[i].losses = losses
        next.entries[i].lossesDismissed = false
        next.entries[i].note = note.map { String(ImportOnce.stripBidi($0).prefix(280)) }
        return next
    }

    /// An Apply's decision, written before the book: only on a request that
    /// still waits, and only over a pending decision of the SAME run (the
    /// book's write works the change out again when the book moved).
    static func pendingDecided(_ file: File, ref: Ref, run: String, stub: JSONValue,
                               losses: [JSONValue], note: String?) -> File? {
        guard let i = file.entries.firstIndex(where: { $0.device == ref.device && $0.requestId == ref.requestId }),
              file.entries[i].waiting, file.entries[i].pending.map({ $0.run == run }) ?? true else { return nil }
        var next = file
        next.entries[i].pending = Entry.Pending(run: run, stub: stub, losses: losses,
                                                note: note.map { String(ImportOnce.stripBidi($0).prefix(280)) })
        return next
    }

    /// The pending decision of `run` made final (the book committed), or
    /// dropped (`keep: false`: the book's write did not happen).
    static func settle(_ file: File, ref: Ref, run: String, keep: Bool) -> File? {
        guard let i = file.entries.firstIndex(where: { $0.device == ref.device && $0.requestId == ref.requestId }),
              let p = file.entries[i].pending, p.run == run else { return nil }
        var next = file
        next.entries[i].pending = nil
        if keep {
            next.entries[i].stub = p.stub
            next.entries[i].losses = p.losses
            next.entries[i].lossesDismissed = false
            next.entries[i].note = p.note
        }
        return next
    }

    /// The mark an Apply leaves IN the book's own write: its audit line's
    /// `ref`. A pending decision is made final only on this positive evidence
    /// (#3052 re-review): a missing record, or a fingerprint that differs, says
    /// nothing about whether the write landed. Kept in `auditLog` (2,000
    /// lines); a prune runs at the next load, long before that many writes.
    static func runMark(requestId: String, run: String) -> String { "import:\(requestId):\(run)" }

    /// Does the book carry this Apply's write?
    static func bookCarries(_ root: [String: JSONValue], requestId: String, run: String) -> Bool {
        guard case .array(let log)? = root["auditLog"] else { return false }
        let mark = JSONValue.string(runMark(requestId: requestId, run: run))
        return log.contains { if case .object(let o) = $0 { return o["ref"] == mark }; return false }
    }

    /// The owner has seen what was not taken from one request.
    static func dismissedLosses(_ file: File, ref: Ref) -> File {
        var next = file
        if let i = next.entries.firstIndex(where: { $0.device == ref.device && $0.requestId == ref.requestId }) {
            next.entries[i].lossesDismissed = true
        }
        return next
    }

    /// One pruning pass (`ImportOnce.prune`) over the decided entries, against
    /// the book as it is. Run when the book is read and straight after a
    /// restore, so a restored book that lost a decision reopens it (R5).
    /// `deciding`: the requests an Apply or a decline is working on right now
    /// (`Ref.id`). They are left exactly as they are: between the pending
    /// write and the book's swap the book read here is the OLD one, and
    /// settling against it would drop or finalise a decision still in flight.
    static func pruned(_ file: File, root: [String: JSONValue], now: Double,
                       deciding: Set<String> = []) -> (file: File, reopened: [String]) {
        var keep: [Entry] = []
        var reopened: [String] = []
        for e0 in file.entries {
            var e = e0
            if deciding.contains(Ref(device: e.device, requestId: e.requestId).id) { keep.append(e); continue }
            // A decision written before a book write that may or may not have
            // landed (a crash between them, #3052 review 7): final ONLY when the
            // book carries that Apply's own mark, dropped otherwise.
            if let p = e.pending {
                let landed = bookCarries(root, requestId: e.requestId, run: p.run)
                e = settle(File(entries: [e]), ref: Ref(device: e.device, requestId: e.requestId),
                           run: p.run, keep: landed)?.entries.first ?? e
            }
            guard !e.waiting else { keep.append(e); continue }
            var obj: [String: JSONValue] = ["request": e.request, "stub": e.stub]
            obj["stampOkSince"] = e.stampOkSince.map(JSONValue.number) ?? .null
            let out = ImportOnce.prune(entries: [.object(obj)], root: root, now: now)
            guard case .object(let after)? = out.entries.first else {
                // The stub's year is up — but not-taken changes the owner has
                // not dismissed stay until they are (#3052 review 1).
                if !e.keptLosses.isEmpty { keep.append(e) }
                continue
            }
            var n = e
            n.request = after["request"] ?? .null
            n.stub = after["stub"] ?? e.stub
            if case .number(let since)? = after["stampOkSince"] { n.stampOkSince = since } else { n.stampOkSince = nil }
            if !out.reopened.isEmpty {
                if case .object(let s) = n.stub, s["keysOnly"] == .bool(true) {
                    // The restore lost what was taken, and the phone has
                    // already cleared its copy: nothing is left to decide.
                    // The decision stands (its stamp dropped, so it is not
                    // reopened again) and the lost keys are listed for the
                    // owner as lost in the restore (#3052 review 3).
                    n = lostInRestore(e)
                } else {
                    reopened.append(e.requestId)
                }
            }
            keep.append(n)
        }
        return (File(entries: keep), reopened)
    }

    /// A decided entry whose taken changes a restore lost, the phone's copy
    /// already cleared: decided as it was, every taken key kept as a loss.
    static func lostInRestore(_ e: Entry) -> Entry {
        var n = e
        guard case .object(var s) = e.stub else { return n }
        var lost: [JSONValue] = []
        if case .array(let taken)? = s["taken"] {
            for case .string(let key) in taken {
                let parts = key.split(separator: ":", maxSplits: 1).map(String.init)
                lost.append(.object(["key": .string(key), "collection": .string(parts.first ?? ""),
                                     "id": .string(parts.count > 1 ? parts[1] : key),
                                     "reason": .string("lost_in_restore"), "phone": .null, "deleted": .bool(false),
                                     "title": .string(key)]))
            }
        }
        s["stamp"] = .null
        n.stub = .object(s)
        n.losses = e.losses + lost
        n.lossesDismissed = lost.isEmpty ? e.lossesDismissed : false
        return n
    }
}
