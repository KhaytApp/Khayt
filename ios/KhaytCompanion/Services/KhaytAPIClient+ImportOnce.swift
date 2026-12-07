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
        // A released request's edits are in this outbox: the new requests carry them.
        var held = try ImportHold.read(book).filter { !$0.isReleased }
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
        guard let book, settings.isConfigured, !settings.isSampleShop,
              let requests = try? ImportHold.read(book), !requests.isEmpty else {
            await refreshHeld()
            return
        }
        // Said, not frozen quietly (Fable review #5).
        heldWaitsForTheMac = mac.isEmpty
        guard !mac.isEmpty else { await refreshHeld(); return }
        var pulled = false
        for id in requests.map(\.requestId) {
            // Read fresh: a step before this one (or a send) may have changed it.
            guard let request = (try? ImportHold.read(book))?.first(where: { $0.requestId == id }) else { continue }
            // Released: nothing to ask. Gone once none of its edits is as handed over.
            if request.isReleased {
                if let local = try? book.read(), ImportHold.frozen(local, held: [request], released: true).isEmpty {
                    try? update(request.requestId, in: book, remove: true) { _ in }
                }
                continue
            }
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
                    // Signed in to the cloud too, the Mac's copy of the
                    // DECIDED keys only (release review Dec 7, 3b): this runs
                    // before any cloud round, or with none, and the cloud has
                    // the owner's taken edits only after the Mac's next merge,
                    // so clearing over the cloud's baseline showed them undone.
                    // Never the whole book there: adopting it would roll back
                    // what came through the cloud and the Mac has not merged,
                    // and the next warm cloud pull would not bring it again
                    // (#3128 review).
                    if settings.mayHoldBook, cloud != nil {
                        try takeMacRows(try await macStore(), keys: decision.settled,
                                        handedOver: request.digests, into: book)
                    } else if settings.mayHoldBook, !pulled { _ = try await pullBook(into: book); pulled = true }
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

    /// The Mac's book as it answers now, read and not adopted. Held to what
    /// a pull is (`pullBook`): not while a void or credit holds the book, and
    /// counted as book traffic, so Sign out waits for it.
    private func macStore() async throws -> [String: JSONValue] {
        struct Pulled: Decodable { let store: [String: JSONValue] }
        guard mayUseBook(nil) else { throw KhaytAPIError.server(L10n.tr("reversal.busy")) }
        // Another shop's Mac answers here: nothing of it goes into this book.
        guard !otherShopEdits else { throw KhaytAPIError.server(L10n.tr("sync.other_shop_edits")) }
        bookTraffic += 1
        defer { bookTraffic -= 1 }
        let (data, response) = try await request(path: "/api/store", method: "GET", body: nil, requiresPin: true)
        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            throw KhaytAPIError.transport(URLError(.badServerResponse))
        }
        let store = try await OffMain.run { try JSONDecoder().decode(Pulled.self, from: data).store }
        // An empty answer is not a shop (as `pullBook`): nothing is taken from it.
        guard !store.isEmpty else { throw KhaytAPIError.server(L10n.tr("error.empty_book")) }
        return store
    }

    /// The baseline takes the Mac's copy of each decided key that is still
    /// as handed over here (the keys `clear` clears) and that the Mac holds
    /// at a rev at least as new as the baseline's, or has deleted: the
    /// cloud's newer copy, when it has one, stands. A key edited again since
    /// keeps its baseline and its note, so that edit stays pending and the
    /// Mac judges it (#3128 re-review). Nothing else in the baseline or the
    /// book moves; `clear` then lays the baseline over those keys.
    func takeMacRows(_ mac: [String: JSONValue], keys: Set<String>, handedOver digests: [String: String],
                     into book: CompanionBook) throws {
        guard var baseline = book.baseline() else { return }
        let local = try book.read()
        func rev(_ row: [String: JSONValue]?) -> Double {
            if case .number(let r)? = row?["rev"] { return r }
            return -1
        }
        let take = keys.filter { key in
            guard let handed = digests[key], ImportHold.digest(local, key) == handed else { return false }
            if ImportHold.digest(mac, key) == ImportHold.tombstoneDigest { return true }
            guard let theirs = ImportHold.row(mac, key) else { return false }
            return rev(theirs) >= rev(ImportHold.row(baseline, key))
        }
        guard !take.isEmpty else { return }
        baseline = ImportHold.overlay(baseline, from: mac, keys: take)
        try book.replaceBaseline(with: baseline)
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
        // Definitive: nobody there can decide it, ever: a Mac without the
        // route (404/405), a role without `import:write` (403). Released
        // (`release`). Anything else — 409, 413, a 5xx, no answer — keeps
        // it held and asks again next round (Fable review #2).
        case 403, 404, 405:
            try release(request, in: book)
        default:
            throw KhaytAPIError.server(HTTPURLResponse.localizedString(forStatusCode: http.statusCode))
        }
    }

    /// Withdrawn on a definitive answer: the edits are pending again, each
    /// with the base rev it was made from, so if the Mac's copy moved they
    /// are refused stale and said by name. The request is kept, released, so
    /// no pull folds over them meanwhile (`ImportHold.keep`); the send that
    /// carries them ends it (`markSynced`), or a new handover replaces it.
    private func release(_ request: ImportHold.Request, in book: CompanionBook) throws {
        var revs = try book.baseRevs()
        for (key, rev) in ImportHold.baseRevs(of: request) { revs[key] = rev }
        try book.writeBaseRevs(revs)
        try update(request.requestId, in: book) { $0.released = true }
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
            // Past the Mac's stub keeping (`ImportOnce.keepStubDays`), a 404 can
            // be a request decided and pruned long ago: not offered to the
            // owner a second time, released (Fable review #5).
            if Date().timeIntervalSince(request.sentAt) > (ImportOnce.keepStubDays - 1) * 86_400 {
                try release(request, in: book)
                return nil
            }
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
                // Also a key cleared by an earlier run that stopped before
                // its note went (a crash between the swap and here): its
                // record already is the baseline's (Fable review #5).
                let done = decision.settled.filter { key in
                    keys.contains(key) || ImportHold.row(next, key) == ImportHold.row(baseline, key)
                }
                var revs = try book.baseRevs()
                for key in done { revs[key] = nil }
                try book.writeBaseRevs(revs)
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
        // Never the last shop's held edits to another shop's Mac (review of #3076, item 4).
        guard let book, !otherShopEdits, !settings.macIdentityKey.isEmpty, var all = try? ImportHold.read(book) else { return }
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
