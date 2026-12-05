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

    static func load(beside storeURL: URL) -> File {
        guard let data = try? Data(contentsOf: url(beside: storeURL)),
              let file = try? JSONDecoder().decode(File.self, from: data) else { return File() }
        return file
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

    /// The decision written into the entry, after the owner's Apply has committed.
    static func decided(_ file: File, requestId: String, device: String, stub: JSONValue,
                        losses: [JSONValue], note: String?) -> File {
        var next = file
        guard let i = next.entries.firstIndex(where: { $0.device == device && $0.requestId == requestId }) else { return next }
        next.entries[i].stub = stub
        next.entries[i].losses = losses
        next.entries[i].lossesDismissed = false
        next.entries[i].note = note.map { String(ImportOnce.stripBidi($0).prefix(280)) }
        return next
    }

    /// One pruning pass (`ImportOnce.prune`) over the decided entries, against
    /// the book as it is. Run when the book is read and straight after a
    /// restore, so a restored book that lost a decision reopens it (R5).
    static func pruned(_ file: File, root: [String: JSONValue], now: Double) -> (file: File, reopened: [String]) {
        var keep: [Entry] = []
        var reopened: [String] = []
        for e in file.entries {
            guard !e.waiting else { keep.append(e); continue }
            var obj: [String: JSONValue] = ["request": e.request, "stub": e.stub]
            obj["stampOkSince"] = e.stampOkSince.map(JSONValue.number) ?? .null
            let out = ImportOnce.prune(entries: [.object(obj)], root: root, now: now)
            guard case .object(let after)? = out.entries.first else { continue }   // the stub's year is up
            var n = e
            n.request = after["request"] ?? .null
            n.stub = after["stub"] ?? e.stub
            if case .number(let since)? = after["stampOkSince"] { n.stampOkSince = since } else { n.stampOkSince = nil }
            if !out.reopened.isEmpty { reopened.append(e.requestId) }
            keep.append(n)
        }
        return (File(entries: keep), reopened)
    }
}
