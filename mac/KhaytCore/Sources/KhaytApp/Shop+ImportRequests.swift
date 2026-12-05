import Foundation
import KhaytCore

/// "Import once" (item 12) on this Mac: a phone's refused edits, handed over
/// once (`POST /api/store/import-request`), decided by the owner on the sheet,
/// and read back by that phone (`GET /api/store/import-request/<id>`).
///
/// ~/Khayt-proposals/import-once-design.md rev 4 with Dev Hub's Dec 5
/// amendment. The rules are `ImportOnce` (KhaytCore, held to
/// test/fixtures/import-once-vectors.json); the steps are THIS Mac's own
/// write paths (`Shop+ImportSteps`). This file is the host:
///
///   the sidecar  `import-requests.json`, read and written on the main actor
///                with no suspension between, so two phones' requests never
///                lose each other. Only the Mac that holds the book takes them.
///                One that cannot be read is moved aside, never written over.
///   the plan     `ImportOnce.plan` on the book as it is, with record-delete's
///                verdicts for each removal: what the sheet shows.
///   Apply        ONE `StoreWriter.update`: `ImportOnce.apply` runs every
///                ticked step on the book inside the write, and the decision —
///                with what was NOT taken — is written to the sidecar as
///                pending BEFORE the book is swapped: a sidecar that cannot be
///                written stops the book's write. Made final after the commit
///                (or by the next prune, after a crash, if the book holds it).
///                Then what the steps owe outward — never a customer message;
///                webhooks only when the owner asked; the accounting push and
///                the portal always (they read the book).
///   Decline      every key declined, the losses kept, the book untouched.
///   Kept         what was not taken, shown from the sidecar until the owner
///                dismisses it — never aged out (#3052 review 1).
extension Shop {

    // MARK: - The routes

    /// The sidecar, or the reason it cannot be read (moved aside, said once).
    private func importFile(_ build: StoreReader.Build) -> ImportRequests.File? {
        do { return try ImportRequests.load(beside: build.storeURL) } catch {
            importOnceProblem = words.callIt("import.sidecar_unreadable")
            return nil
        }
    }

    /// `POST /api/store/import-request` from a signed phone holding `import:write`.
    func phoneImportRequest(device: String, body: Data) async -> (Int, String) {
        guard let build = source.build, StoreLock.weOwnIt(build) else {
            return (503, #"{"error":"This Mac is not keeping the shop's book right now.","code":"not_here"}"#)
        }
        guard let file = importFile(build) else {
            return (503, #"{"error":"This Mac could not read the changes it holds. Try again later.","code":"unreadable"}"#)
        }
        let out = ImportRequests.accept(file, device: device, body: body, now: Date())
        if out.file != file {
            do { try ImportRequests.save(out.file, beside: build.storeURL) } catch {
                return (500, #"{"error":"The request could not be kept. Try again."}"#)
            }
            importSidecarSeen = nil
            refreshImportRequests()
        }
        return (out.status, out.body)
    }

    /// `GET /api/store/import-request/<id>`: the decision, for the device that sent it.
    func phoneImportDecision(device: String, id: String) async -> (Int, String) {
        guard let build = source.build, let file = importFile(build) else {
            return (503, #"{"error":"not_here"}"#)
        }
        return ImportRequests.decision(file, device: device, id: id)
    }

    /// `DELETE /api/store/import-request/<id>`: the phone has cleared a decision.
    func phoneImportCleared(device: String, id: String) async -> (Int, String) {
        guard let build = source.build, StoreLock.weOwnIt(build) else {
            return (503, #"{"error":"This Mac is not keeping the shop's book right now.","code":"not_here"}"#)
        }
        guard let file = importFile(build) else { return (503, #"{"error":"unreadable"}"#) }
        let out = ImportRequests.cleared(file, device: device, id: id)
        if out.file != file {
            do { try ImportRequests.save(out.file, beside: build.storeURL) } catch { return (500, #"{"error":"not-saved"}"#) }
            importSidecarSeen = nil
        }
        return (out.status, out.body)
    }

    // MARK: - What waits

    /// Read the sidecar again if it changed, and list what waits and what was
    /// kept. Called after every load of the book. It is PRUNED against the
    /// book — so a restore that lost a decision reopens it (R2-4), and a
    /// decision a crash left pending is settled — when `importPruneDue` is set
    /// (at launch, and by every restore: #3052 review 5), whenever a decision
    /// is pending, and when the caller hands the book in.
    func refreshImportRequests(root: [String: JSONValue]? = nil) {
        guard let build = source.build else { importWaiting = []; importKept = []; importAside = []; return }
        importAside = ImportRequests.setAside(beside: build.storeURL)
        let url = ImportRequests.url(beside: build.storeURL)
        let modified = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
        guard modified != nil else { importWaiting = []; importKept = []; importSidecarSeen = nil; return }
        if root == nil, !importPruneDue, modified == importSidecarSeen { return }
        guard var file = importFile(build) else { importWaiting = []; importKept = []; return }
        let prune = root != nil || importPruneDue || file.entries.contains { $0.pending != nil }
        if prune, StoreLock.weOwnIt(build), let book = root ?? (try? StoreWriter.readBook(build.storeURL))?.1 {
            let pruned = ImportRequests.pruned(file, root: book, now: Date().timeIntervalSince1970 * 1000,
                                               deciding: importDeciding)
            if pruned.file == file || (try? ImportRequests.save(pruned.file, beside: build.storeURL)) != nil {
                file = pruned.file
                importPruneDue = false
            }
        }
        importSidecarSeen = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
        importWaiting = file.entries.filter { $0.waiting && $0.pending == nil }
        importKept = file.entries.filter { !$0.keptLosses.isEmpty }
    }

    /// How many changes wait, in all requests from all phones.
    var importWaitingCount: Int {
        importWaiting.reduce(0) { $0 + Self.importKeyCount($1.request) }
    }

    /// How many not-taken changes are kept for the owner.
    var importKeptCount: Int { importKept.reduce(0) { $0 + $1.keptLosses.count } }

    nonisolated static func importKeyCount(_ request: JSONValue) -> Int {
        guard case .object(let r) = request else { return 0 }
        var n = 0
        if case .array(let d)? = r["deltas"] { n += d.count }
        if case .array(let t)? = r["tombstones"] { n += t.count }
        return n
    }

    /// The paired phone's own name, or a plain "a phone".
    func importDeviceName(_ device: String) -> String {
        lanDeviceStore.name(of: device).map(ImportOnce.stripBidi) ?? words.callIt("import.a_phone")
    }

    /// May whoever is at this Mac decide? The owner only: these are the
    /// shop's money and records, handed over by somebody else's phone.
    var ownerDecidesHere: Bool {
        guard lockInForce else { return true }
        guard let who = signedIn else { return false }
        return lockRole(who.id) == "owner"
    }

    // MARK: - The plan

    /// What the sheet shows for one request: `ImportOnce.plan` on the book as
    /// it is now, each removal asked of record-delete on that same book.
    func importPlan(_ ref: ImportRequests.Ref) async -> JSONValue? {
        guard let build = source.build, let engine, let file = importFile(build),
              let entry = file.entries.first(where: { $0.device == ref.device && $0.requestId == ref.requestId }),
              case .object(let request) = entry.request,
              let root = try? StoreWriter.readBook(build.storeURL).1 else { return nil }
        let verdicts = await Self.importVerdicts(root: root, request: request, engine: engine, words: words)
        return ImportOnce.plan(root: root, request: request, verdicts: verdicts)
    }

    /// Record-delete's refusal for every removal the request holds, on `root`.
    nonisolated static func importVerdicts(root: [String: JSONValue], request: [String: JSONValue],
                                           engine: KhaytEngine, words: Words) async -> ImportOnce.Verdicts {
        let steps = importSteps(engine: engine, words: words)
        var v = ImportOnce.Verdicts()
        guard case .array(let tombs)? = request["tombstones"] else { return v }
        for case .object(let t) in tombs {
            guard case .string(let c)? = t["collection"], case .string(let id)? = t["id"],
                  c == "printLog" || c == "clients" else { continue }
            guard let reason = try? await steps.refusal(root, c, id) else { continue }
            if c == "printLog" { v.orders[id] = reason } else { v.clients[id] = reason }
        }
        return v
    }

    // MARK: - Apply

    /// What Apply did, for the sheet to say.
    struct ImportApplied: Equatable {
        var taken = 0
        var declined = 0
        var stale = 0
        var couldNotApply = 0
    }

    /// Why a decision did not go ahead, thrown out of the write.
    struct ImportNotDecided: Error { let key: String }

    /// A payment's day as the owner confirmed it: a real calendar day, not
    /// after today (#3052 review 4) — the day VAT and the cash reports read.
    nonisolated static func importPaymentDayRefusal(_ ticks: [String: JSONValue], today: String) -> String? {
        for case .object(let t) in ticks.values {
            guard case .object(let p)? = t["payment"] else { continue }
            guard case .string(let day)? = p["day"], ImportSheetModel.realDay(day), day <= today else {
                return "import.payment_day_bad"
            }
        }
        return nil
    }

    /// Apply the owner's ticks to one request, in ONE write. `ticks[key]`:
    /// `{ planRev, fields, status, payment: { amount, day, method }, create, remove }`.
    /// Returns what was done, or nil with `importOnceProblem` set.
    @discardableResult
    func applyImport(_ ref: ImportRequests.Ref, ticks: [String: JSONValue], notifyApps: Bool,
                     note: String?) async -> ImportApplied? {
        importOnceProblem = nil
        // One decision at a time for one request, claimed before the first
        // suspension (#3052 review 2): a second Apply is "already decided".
        guard !importDeciding.contains(ref.id) else { importOnceProblem = words.callIt("import.already_decided"); return nil }
        // The lock first, as every write here; then the owner only (the shop's
        // money and records, handed over by somebody else's phone).
        guard permitted("orders", "edit") else { importOnceProblem = moveProblem; return nil }
        guard ownerDecidesHere else { importOnceProblem = words.callIt("import.owner_only"); return nil }
        guard let build = source.build, StoreLock.weOwnIt(build) else {
            importOnceProblem = words.callIt("mac.read_only"); return nil
        }
        guard let engine else { importOnceProblem = words.callIt("mac.move_no_engine"); return nil }
        let today = Self.localDay()
        if let bad = Self.importPaymentDayRefusal(ticks, today: today) { importOnceProblem = words.callIt(bad); return nil }
        guard let file = importFile(build) else { return nil }
        guard let entry = file.entries.first(where: { $0.device == ref.device && $0.requestId == ref.requestId }),
              entry.waiting, entry.pending == nil, case .object(let request) = entry.request else {
            importOnceProblem = words.callIt("import.already_decided"); return nil
        }
        importDeciding.insert(ref.id)
        defer { importDeciding.remove(ref.id) }
        let steps = Self.importSteps(engine: engine, words: words)
        let now = Date().timeIntervalSince1970 * 1000
        let run = UUID().uuidString
        let words = self.words
        let storeURL = build.storeURL
        var applied: ImportOnce.Applied<ImportOwed>?
        do {
            // lock: person — the owner's Apply on the import sheet (permitted + ownerDecidesHere above).
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                let a = try await ImportOnce.apply(root: root, request: request, ticks: ticks, now: now, today: today,
                                                   device: ref.device, hostDevice: nil, approvedBy: "owner",
                                                   steps: steps)
                var book = a.root
                // The audit: one line, the request and the counts only (§6).
                Self.appendActivity(&book, text: words.callIt("import.audit", [
                    "id": .string(ref.requestId),
                    "taken": .number(Double(a.outcome["taken"]?.count ?? 0)),
                    "declined": .number(Double((a.outcome["declined"]?.count ?? 0) + (a.outcome["stale"]?.count ?? 0)
                                               + (a.outcome["couldNotApply"]?.count ?? 0))),
                ]), ref: ImportRequests.runMark(requestId: ref.requestId, run: run), root: book,
                    action: "import", actor: nil)
                // The decision and what was NOT taken, kept BEFORE the book is
                // swapped: if this cannot be written, nothing is (review 1, 7).
                let stamp = ImportOnce.bookStamp(root: book, taken: a.outcome["taken"] ?? [])
                let stub = ImportOnce.stub(request: request, outcome: a.outcome, stamp: stamp, now: now)
                let current = try ImportRequests.load(beside: storeURL)
                guard let next = ImportRequests.pendingDecided(current, ref: ref, run: run, stub: stub,
                                                               losses: a.losses, note: note) else {
                    throw ImportNotDecided(key: "import.already_decided")
                }
                try ImportRequests.save(next, beside: storeURL)
                root = book
                applied = a
            }
        } catch {
            // The book was not written: the pending decision of this run goes.
            if let f = try? ImportRequests.load(beside: storeURL),
               let back = ImportRequests.settle(f, ref: ref, run: run, keep: false) {
                try? ImportRequests.save(back, beside: storeURL)
            }
            importOnceProblem = (error as? ImportNotDecided).map { words.callIt($0.key) } ?? self.said(error)
            importSidecarSeen = nil
            refreshImportRequests()
            return nil
        }
        guard let applied else { return nil }
        // Committed: the decision made final. If this cannot be saved now, the
        // next prune settles it from the book (it holds what was taken).
        if let f = try? ImportRequests.load(beside: storeURL),
           let done = ImportRequests.settle(f, ref: ref, run: run, keep: true) {
            do { try ImportRequests.save(done, beside: storeURL) } catch { importOnceProblem = self.said(error) }
        }
        importSidecarSeen = nil
        await load(source)
        // What the steps owe, AFTER the commit: the move's own owed list (the
        // portal; its customer messages were struck inside the write), the
        // accounting push and portal balance for a payment, and the connected
        // apps only when the owner ticked "Also notify".
        var portalJobs: [String] = []
        for (_, owed) in applied.effects {
            for o in owed {
                if notifyApps, !o.webhooks.isEmpty { await fire(o.webhooks) }
                if o.paymentId != nil, let id = o.jobId {
                    await pushAccountingIfOwed(id)
                    portalJobs.append(id)
                }
            }
        }
        await drainOwedMessages()
        for id in Set(portalJobs).sorted() { await republishPortalIfPublished(id) }
        return Self.counts(applied.outcome)
    }

    /// Decline a whole request: every key not taken, the losses kept, the book
    /// untouched. One sidecar write holds the decision and the losses together.
    func declineImport(_ ref: ImportRequests.Ref, note: String?) async {
        importOnceProblem = nil
        guard !importDeciding.contains(ref.id) else { importOnceProblem = words.callIt("import.already_decided"); return }
        guard ownerDecidesHere else { importOnceProblem = words.callIt("import.owner_only"); return }
        guard let build = source.build, StoreLock.weOwnIt(build), let engine, let file = importFile(build) else {
            if importOnceProblem == nil { importOnceProblem = words.callIt("mac.read_only") }
            return
        }
        guard let entry = file.entries.first(where: { $0.device == ref.device && $0.requestId == ref.requestId }),
              entry.waiting, entry.pending == nil else {
            importOnceProblem = words.callIt("import.already_decided"); return
        }
        importDeciding.insert(ref.id)
        defer { importDeciding.remove(ref.id) }
        let now = Date().timeIntervalSince1970 * 1000
        var stub: JSONValue
        var losses: [JSONValue] = []
        if case .object(let request) = entry.request, let root = try? StoreWriter.readBook(build.storeURL).1 {
            // Apply with no ticks, on a copy that is thrown away: its outcome is
            // "all declined" and its losses are each key's, said the same way.
            guard let a = try? await ImportOnce.apply(root: root, request: request, ticks: [:], now: now,
                                                      today: Self.localDay(), device: ref.device, hostDevice: nil,
                                                      approvedBy: "owner",
                                                      steps: Self.importSteps(engine: engine, words: words)) else {
                importOnceProblem = words.callIt("import.already_decided"); return
            }
            stub = ImportOnce.stub(request: request, outcome: a.outcome, stamp: nil, now: now)
            losses = a.losses
        } else {
            // No request left (pruned): decline by its keys alone.
            stub = ImportOnce.stub(request: ["requestId": .string(ref.requestId)], outcome: [:], stamp: nil, now: now)
        }
        guard let fresh = importFile(build),
              let next = ImportRequests.decided(fresh, requestId: ref.requestId, device: ref.device, stub: stub,
                                                losses: losses, note: note) else {
            importOnceProblem = words.callIt("import.already_decided"); return
        }
        do { try ImportRequests.save(next, beside: build.storeURL) } catch { importOnceProblem = self.said(error); return }
        importSidecarSeen = nil
        refreshImportRequests()
    }

    /// "Dismiss this device's requests": every request it has waiting, declined.
    func declineImports(fromDevice device: String) async {
        for e in importWaiting where e.device == device {
            await declineImport(ImportRequests.Ref(device: e.device, requestId: e.requestId), note: nil)
            if importOnceProblem != nil { return }
        }
    }

    // MARK: - What was kept

    /// The owner has looked at a set-aside sidecar: it is kept, the banner stops.
    func importAsideSeen(_ url: URL) {
        do { try ImportRequests.markAsideSeen(url) } catch { importOnceProblem = self.said(error) }
        importSidecarSeen = nil
        refreshImportRequests()
    }

    /// The owner has seen one request's not-taken changes.
    func dismissImportLosses(_ ref: ImportRequests.Ref) {
        guard let build = source.build, let file = importFile(build) else { return }
        do { try ImportRequests.save(ImportRequests.dismissedLosses(file, ref: ref), beside: build.storeURL) } catch {
            importOnceProblem = self.said(error); return
        }
        importSidecarSeen = nil
        refreshImportRequests()
    }

    /// The lib's losses as rows the sheet can name: the phone's copy, which this Mac did not take.
    nonisolated static func importLosses(_ losses: [JSONValue]) -> [SyncLoss] {
        losses.compactMap { l in
            guard case .object(let o) = l, case .string(let c)? = o["collection"], case .string(let id)? = o["id"] else { return nil }
            var record = o["phone"] ?? .null
            if case .object(var r) = record {
                if r["id"] == nil { r["id"] = .string(id) }
                if case .string(let t)? = o["title"], !t.isEmpty, r["title"] == nil, r["project"] == nil, r["name"] == nil {
                    r["title"] = .string(t)
                }
                record = .object(r)
            } else {
                record = .object(["id": .string(id), "title": o["title"] ?? .string(id)])
            }
            return SyncLoss(kind: .notImported, collection: c, recordId: id, record: record, replacedBy: nil)
        }
    }

    nonisolated static func counts(_ outcome: [String: [String]]) -> ImportApplied {
        ImportApplied(taken: outcome["taken"]?.count ?? 0, declined: outcome["declined"]?.count ?? 0,
                      stale: outcome["stale"]?.count ?? 0, couldNotApply: outcome["couldNotApply"]?.count ?? 0)
    }
}
