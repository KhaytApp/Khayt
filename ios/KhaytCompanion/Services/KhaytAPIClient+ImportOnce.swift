import Foundation
import KhaytCore

/// Item 12, "import once": the phone's half of the handoff (design rev 4 §2).
/// What is held, and the rule that keeps it, is `ImportHold`.
extension KhaytAPIClient {

    nonisolated static let importRequestPath = "/api/store/import-request"

    #if DEBUG
    /// `-KhaytImportShot`: the strips as set at launch, not read from disk.
    nonisolated(unsafe) static var debugImportShot = false
    #endif

    /// The Mac refused this phone's outbox (403 `book:write`): hand it to the
    /// owner instead of sending it again forever.
    ///
    /// The requests are written here FIRST, before anything is sent: from that
    /// moment the edits are held (no send carries them, no pull replaces
    /// them), whether or not the POST that follows gets through. A request
    /// the Mac has not taken yet is sent again at the next round, with the same
    /// id, which the Mac answers as it did the first time.
    func handOverToOwner(outbox: KhaytEngine.Outbox, baseRevs: [String: Double],
                         local: [String: JSONValue], now: Date = Date()) async throws {
        guard let book, !outbox.isEmpty else { return }
        let bodies = ImportHold.requests(outbox: outbox, baseRevs: baseRevs, local: local, measuredAt: now,
                                         newId: { UUID().uuidString.lowercased() })
        guard !bodies.isEmpty else { return }
        let mac = settings.macIdentityKey.isEmpty ? nil : settings.macIdentityKey
        var held = try ImportHold.read(book)
        for body in bodies {
            guard case .string(let id)? = body["requestId"] else { continue }
            held.append(ImportHold.Request(requestId: id, body: .object(body), macIdentityKey: mac, sentAt: now,
                                           accepted: false, decision: nil, clearedHere: false))
        }
        try ImportHold.write(held, to: book)
        await refreshHeld()
        await settleWithOwner()
    }

    /// One round with the owner's Mac: send what it has not taken, ask about
    /// what it has, and clear what it decided. Never drops a held edit before
    /// the Mac has said what became of that key.
    func settleWithOwner() async {
        // One round at a time: two would act on the same request from two
        // snapshots, and one could send again a request the other had just
        // cleared and deleted (review, finding 3).
        guard !settlingWithOwner else { return }
        settlingWithOwner = true
        defer { settlingWithOwner = false }
        // Which Mac answers is not known (a new PIN, a Mac that said closed):
        // nothing is sent or asked until it is, so held edits never go to a
        // Mac the person did not choose (review, finding 4).
        let mac = settings.macIdentityKey
        guard let book, settings.isConfigured, !settings.isSampleShop, !mac.isEmpty,
              let requests = try? ImportHold.read(book), !requests.isEmpty else {
            await refreshHeld()
            return
        }
        var pulled = false
        for id in requests.map(\.requestId) {
            // Read fresh: a step before this one (or a send) may have changed it.
            guard let request = (try? ImportHold.read(book))?.first(where: { $0.requestId == id }) else { continue }
            // Another Mac never saw it: held, and offered to the new one.
            if let theirs = request.macIdentityKey, theirs != mac { continue }
            do {
                if request.clearedHere {
                    try await confirmCleared(request, in: book)
                } else if !request.accepted {
                    try await post(request, in: book)
                } else if let decision = try await askOwner(request, in: book) {
                    // The Mac's copy first: what is cleared takes it. A floor
                    // phone cannot read the book (no `book:read`): its edits
                    // go back to the copy they were made from, and the book
                    // itself goes once nothing is held (`forgetBookForFloorMode`).
                    // Signed in to the cloud, the round just made took the
                    // cloud's copy, which is never behind the Mac's.
                    if settings.mayHoldBook, cloud == nil, !pulled { _ = try await pullBook(into: book); pulled = true }
                    try clear(request, decision: decision, in: book)
                    try await confirmCleared(request, in: book)
                }
            } catch {
                // Out of reach, refused, busy: everything stays held, and the
                // next round asks again.
                continue
            }
        }
        await refreshHeld()
    }

    /// POST the request. 202: the Mac holds it. A Mac without the route
    /// (404): nobody can decide it, so the request is withdrawn and its edits
    /// are pending as before, unsent and counted, never dropped.
    private func post(_ request: ImportHold.Request, in book: CompanionBook) async throws {
        let body = try JSONEncoder().encode(request.body)
        let (_, response) = try await self.request(path: Self.importRequestPath, method: "POST", body: body,
                                                   requiresPin: true,
                                                   headers: [Self.idempotencyHeader: request.requestId])
        guard let http = response as? HTTPURLResponse else { throw KhaytAPIError.transport(URLError(.badServerResponse)) }
        switch http.statusCode {
        case 200...299:
            let mac = settings.macIdentityKey
            try update(request.requestId, in: book) {
                $0.accepted = true
                // Stamped with the Mac that took it, if it was not known when made.
                if $0.macIdentityKey == nil, !mac.isEmpty {
                    $0 = ImportHold.Request(requestId: $0.requestId, body: $0.body, macIdentityKey: mac, sentAt: $0.sentAt,
                                            accepted: true, decision: $0.decision, clearedHere: $0.clearedHere)
                }
            }
        // Nobody there can decide it: a Mac without the route (404), a role
        // without `import:write` (403), a Mac whose store for requests is
        // full (413). Withdrawn: the edits are pending again, unsent and
        // said, never dropped; the next refused send offers them again.
        // 409 `request_changed`: the Mac holds other edits under this id
        // (it never should: the body is resent verbatim). Withdrawn the same
        // way, so the next refused send hands them over under a new id.
        case 403, 404, 405, 409, 413:
            // Each edit's own base rev goes back with it, for the next send.
            var revs = book.baseRevs()
            for (key, rev) in ImportHold.baseRevs(of: request) where revs[key] == nil { revs[key] = rev }
            book.writeBaseRevs(revs)
            try update(request.requestId, in: book, remove: true) { _ in }
        default:
            throw KhaytAPIError.server(HTTPURLResponse.localizedString(forStatusCode: http.statusCode))
        }
    }

    /// GET the decision. nil while the owner has not decided. A Mac that never
    /// saw the request (404) gets it again.
    private func askOwner(_ request: ImportHold.Request, in book: CompanionBook) async throws -> ImportHold.Decision? {
        if let decided = request.decision { return decided }
        let (data, response) = try await self.request(path: Self.importRequestPath + "/" + request.requestId,
                                                      method: "GET", body: nil, requiresPin: true)
        guard let http = response as? HTTPURLResponse else { throw KhaytAPIError.transport(URLError(.badServerResponse)) }
        switch http.statusCode {
        case 200, 410:
            guard let body = try? JSONDecoder().decode(JSONValue.self, from: data),
                  let decision = ImportHold.decision(body, for: request) else { return nil }
            try update(request.requestId, in: book) { $0.decision = decision }
            return decision
        case 404:
            try update(request.requestId, in: book) { $0.accepted = false }
            try await post(request, in: book)
            return nil
        default:
            return nil
        }
    }

    /// The owner decided: every settled key this phone still has as it
    /// handed it over takes the Mac's copy (just pulled into the baseline),
    /// its tombstone and base rev with it. A key edited again since keeps the
    /// new edit, which is sent like any other (and, refused, goes to the
    /// owner in a new request).
    func clear(_ request: ImportHold.Request, decision: ImportHold.Decision, in book: CompanionBook) throws {
        let digests = request.digests
        for _ in 1...3 {
            let local = try book.read()
            let baseline = book.baseline() ?? [:]
            let keys = decision.settled.filter { ImportHold.digest(local, $0) == digests[$0] }
            let next = ImportHold.overlay(local, from: baseline, keys: keys)
            if try next == local || book.swap(from: local, to: next) {
                var revs = book.baseRevs()
                for key in keys { revs[key] = nil }
                book.writeBaseRevs(revs)
                try update(request.requestId, in: book) { $0.clearedHere = true }
                ownerDecided = Self.decidedLine(decision, names: request)
                return
            }
        }
        throw CompanionBook.Failure.busy
    }

    /// Tell the Mac this phone cleared the request (`DELETE`), and forget it
    /// only once the Mac confirms (2xx, or 404/410: it no longer holds it).
    private func confirmCleared(_ request: ImportHold.Request, in book: CompanionBook) async throws {
        let (_, response) = try await self.request(path: Self.importRequestPath + "/" + request.requestId,
                                                   method: "DELETE", body: nil, requiresPin: true)
        guard let http = response as? HTTPURLResponse,
              (200...299).contains(http.statusCode) || http.statusCode == 404 || http.statusCode == 410 else { return }
        try update(request.requestId, in: book, remove: true) { _ in }
    }

    /// Change one request on disk, read fresh so a write between rounds is not lost.
    private func update(_ requestId: String, in book: CompanionBook, remove: Bool = false,
                        _ change: (inout ImportHold.Request) -> Void) throws {
        var all = try ImportHold.read(book)
        guard let at = all.firstIndex(where: { $0.requestId == requestId }) else { return }
        if remove { all.remove(at: at) } else { change(&all[at]) }
        try ImportHold.write(all, to: book)
    }

    /// The person chose to send edits held for another Mac to the one this
    /// phone is paired with now: the same requests, to this Mac.
    func sendHeldToThisMac() async {
        guard let book, !settings.macIdentityKey.isEmpty, var all = try? ImportHold.read(book) else { return }
        for i in all.indices where all[i].macIdentityKey != nil && all[i].macIdentityKey != settings.macIdentityKey {
            all[i] = ImportHold.Request(requestId: all[i].requestId, body: all[i].body,
                                        macIdentityKey: settings.macIdentityKey, sentAt: all[i].sentAt,
                                        accepted: false, decision: nil, clearedHere: false)
        }
        try? ImportHold.write(all, to: book)
        await settleWithOwner()
    }

    /// The counts the notices show.
    func refreshHeld() async {
        #if DEBUG
        if Self.debugImportShot { return }
        #endif
        guard let book, let requests = try? ImportHold.read(book) else { return }
        let mac = settings.macIdentityKey
        let elsewhere = requests.filter { r in
            !r.clearedHere && r.macIdentityKey != nil && !mac.isEmpty && r.macIdentityKey != mac
        }
        heldForOwnerCount = ImportHold.heldKeys(requests).count
        heldForAnotherMac = ImportHold.heldKeys(elsewhere).count
    }

    /// What the owner decided, in a line: how many were kept, and the names
    /// of those that were not.
    nonisolated static func decidedLine(_ d: ImportHold.Decision, names request: ImportHold.Request) -> String {
        var names: [String: String] = [:]
        if case .object(let o) = request.body, case .object(let n)? = o["names"] {
            for (k, v) in n { if case .string(let s) = v { names[ImportHold.phoneKey(k)] = s } }
        }
        let notKept = d.declined + d.stale
        var line: String
        if notKept.isEmpty {
            line = L10n.count("import.decided.all", d.taken.count)
        } else {
            let shown = notKept.prefix(3).map { names[$0] ?? $0 }.joined(separator: ", ")
            line = L10n.format("import.decided.some", d.taken.count, notKept.count, shown)
        }
        if !d.couldNotApply.isEmpty { line += " " + L10n.count("import.could_not_apply", d.couldNotApply.count) }
        return line
    }
}
