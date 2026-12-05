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
///   the plan     `ImportOnce.plan` on the book as it is, with record-delete's
///                verdicts for each removal: what the sheet shows.
///   Apply        ONE `StoreWriter.update`: `ImportOnce.apply` runs every
///                ticked step on the book inside the write. Then, once it has
///                committed, the decision, the losses (Sync losses, kept until
///                dismissed) and what the steps owe outward — never a customer
///                message; webhooks only when the owner asked; the accounting
///                push and the portal always (they read the book).
///   Decline      every key declined, the losses kept, the book untouched.
extension Shop {

    // MARK: - The routes

    /// `POST /api/store/import-request` from a signed phone holding `import:write`.
    func phoneImportRequest(device: String, body: Data) async -> (Int, String) {
        guard let build = source.build, StoreLock.weOwnIt(build) else {
            return (503, #"{"error":"This Mac is not keeping the shop's book right now.","code":"not_here"}"#)
        }
        let file = ImportRequests.load(beside: build.storeURL)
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
        guard let build = source.build else { return (503, #"{"error":"not_here"}"#) }
        return ImportRequests.decision(ImportRequests.load(beside: build.storeURL), device: device, id: id)
    }

    /// `DELETE /api/store/import-request/<id>`: the phone has cleared a decision.
    func phoneImportCleared(device: String, id: String) async -> (Int, String) {
        guard let build = source.build, StoreLock.weOwnIt(build) else {
            return (503, #"{"error":"This Mac is not keeping the shop's book right now.","code":"not_here"}"#)
        }
        let file = ImportRequests.load(beside: build.storeURL)
        let out = ImportRequests.cleared(file, device: device, id: id)
        if out.file != file {
            do { try ImportRequests.save(out.file, beside: build.storeURL) } catch { return (500, #"{"error":"not-saved"}"#) }
            importSidecarSeen = nil
        }
        return (out.status, out.body)
    }

    // MARK: - What waits

    /// Read the sidecar again if it changed, prune it against the book (a
    /// restore that lost a decision reopens it, R2-4), and list what waits.
    /// Called after every load of the book.
    func refreshImportRequests(root: [String: JSONValue]? = nil) {
        guard let build = source.build else { importWaiting = []; return }
        let url = ImportRequests.url(beside: build.storeURL)
        let modified = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
        guard let modified else { importWaiting = []; importSidecarSeen = nil; return }
        if root == nil, modified == importSidecarSeen { return }
        var file = ImportRequests.load(beside: build.storeURL)
        if StoreLock.weOwnIt(build), let book = root ?? (try? StoreWriter.readBook(build.storeURL))?.1 {
            let pruned = ImportRequests.pruned(file, root: book, now: Date().timeIntervalSince1970 * 1000)
            if pruned.file != file, (try? ImportRequests.save(pruned.file, beside: build.storeURL)) != nil {
                file = pruned.file
            }
        }
        importSidecarSeen = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
        importWaiting = file.entries.filter(\.waiting)
    }

    /// How many changes wait, in all requests from all phones.
    var importWaitingCount: Int {
        importWaiting.reduce(0) { $0 + Self.importKeyCount($1.request) }
    }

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
        guard let build = source.build, let engine,
              let entry = ImportRequests.load(beside: build.storeURL).entries
                .first(where: { $0.device == ref.device && $0.requestId == ref.requestId }),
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

    /// Apply the owner's ticks to one request, in ONE write. `ticks[key]`:
    /// `{ planRev, fields, status, payment: { amount, day, method }, create, remove }`.
    /// Returns what was done, or nil with `importOnceProblem` set.
    @discardableResult
    func applyImport(_ ref: ImportRequests.Ref, ticks: [String: JSONValue], notifyApps: Bool,
                     note: String?) async -> ImportApplied? {
        importOnceProblem = nil
        // The lock first, as every write here; then the owner only (the shop's
        // money and records, handed over by somebody else's phone).
        guard permitted("orders", "edit") else { importOnceProblem = moveProblem; return nil }
        guard ownerDecidesHere else { importOnceProblem = words.callIt("import.owner_only"); return nil }
        guard let build = source.build, StoreLock.weOwnIt(build) else {
            importOnceProblem = words.callIt("mac.read_only"); return nil
        }
        guard let engine else { importOnceProblem = words.callIt("mac.move_no_engine"); return nil }
        guard let entry = ImportRequests.load(beside: build.storeURL).entries
                .first(where: { $0.device == ref.device && $0.requestId == ref.requestId }),
              entry.waiting, case .object(let request) = entry.request else {
            importOnceProblem = words.callIt("import.already_decided"); return nil
        }
        let steps = Self.importSteps(engine: engine, words: words)
        let now = Date().timeIntervalSince1970 * 1000
        let today = Self.localDay()
        let words = self.words
        var applied: ImportOnce.Applied<ImportOwed>?
        var committed: [String: JSONValue] = [:]
        do {
            // lock: person — the owner's Apply on the import sheet (ownerDecidesHere above).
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
                ]), ref: ref.requestId, root: book, action: "import", actor: nil)
                root = book
                applied = a
                committed = book
            }
        } catch {
            importOnceProblem = self.said(error)
            return nil
        }
        guard let applied else { return nil }
        await decide(ref, request: request, applied: applied, root: committed, note: note, storeURL: build.storeURL)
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

    /// Decline a whole request: every key not taken, the losses kept, the book untouched.
    func declineImport(_ ref: ImportRequests.Ref, note: String?) async {
        importOnceProblem = nil
        guard ownerDecidesHere else { importOnceProblem = words.callIt("import.owner_only"); return }
        guard let build = source.build, StoreLock.weOwnIt(build), let engine,
              let entry = ImportRequests.load(beside: build.storeURL).entries
                .first(where: { $0.device == ref.device && $0.requestId == ref.requestId }),
              entry.waiting, case .object(let request) = entry.request,
              let root = try? StoreWriter.readBook(build.storeURL).1 else {
            importOnceProblem = words.callIt("import.already_decided"); return
        }
        // Apply with no ticks, on a copy that is thrown away: its outcome is
        // "all declined" and its losses are each key's, said the same way.
        guard let a = try? await ImportOnce.apply(root: root, request: request, ticks: [:],
                                                  now: Date().timeIntervalSince1970 * 1000, today: Self.localDay(),
                                                  device: ref.device, hostDevice: nil, approvedBy: "owner",
                                                  steps: Self.importSteps(engine: engine, words: words)) else {
            importOnceProblem = words.callIt("import.already_decided"); return
        }
        await decide(ref, request: request, applied: a, root: root, note: note, storeURL: build.storeURL)
    }

    /// "Dismiss this device's requests": every request it has waiting, declined.
    func declineImports(fromDevice device: String) async {
        for e in importWaiting where e.device == device {
            await declineImport(ImportRequests.Ref(device: e.device, requestId: e.requestId), note: nil)
            if importOnceProblem != nil { return }
        }
    }

    /// The decision written into the sidecar, and each key not taken kept as
    /// a Sync loss until the owner dismisses it.
    private func decide<E>(_ ref: ImportRequests.Ref, request: [String: JSONValue], applied: ImportOnce.Applied<E>,
                           root: [String: JSONValue], note: String?, storeURL: URL) async {
        let now = Date().timeIntervalSince1970 * 1000
        let stamp = ImportOnce.bookStamp(root: root, taken: applied.outcome["taken"] ?? [])
        let stub = ImportOnce.stub(request: request, outcome: applied.outcome, stamp: stamp, now: now)
        let file = ImportRequests.decided(ImportRequests.load(beside: storeURL), requestId: ref.requestId,
                                          device: ref.device, stub: stub, losses: applied.losses, note: note)
        do { try ImportRequests.save(file, beside: storeURL) } catch { importOnceProblem = self.said(error) }
        let losses = Self.importLosses(applied.losses)
        if !losses.isEmpty {
            let at = SyncLosses.fileURL(for: storeURL)
            if (try? SyncLosses.keep(losses, at: at)) != nil { announceSyncLosses(losses, file: at) }
        }
        importSidecarSeen = nil
        refreshImportRequests(root: root)
    }

    /// The lib's losses as Sync losses: the phone's copy, which this Mac did not take.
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
