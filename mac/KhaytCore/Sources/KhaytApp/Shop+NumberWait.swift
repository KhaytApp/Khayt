import Foundation
import KhaytCore

/// JOBS THAT WAIT FOR THEIR INVOICE NUMBER, on this Mac (`NumberWait`; Dev Hub, Dec 24).
///
/// When Khayt asks by itself in a shop that syncs, the job is marked and claimed first, and gets
/// its number only right after a sync that carried the claim up:
///
///   1. the door (`askForInvoiceNumber`) writes the mark and the claim, in the write it is in;
///   2. every merge settles the marks against the cloud's copy, in its own write
///      (`Shop.mergeFromCloud`): another computer's earlier claim, or the number it gave, is
///      taken before anything goes up, and never at the price of what it wrote on the job;
///   3. a round that reached agreement (`numbersSynced`) asks for every job whose turn it now
///      is and whose claim the cloud's copy carries.
///
/// A job the door left for another computer is looked at after every send and on the five-minute
/// pass (`tendWaitingNumbers`), and claimed here once the other has left it for a day.
extension Shop {

    nonisolated static func numberSyncKey(_ settings: [String: JSONValue]) -> String? {
        guard case .object(let cloud)? = settings["cloud"], case .string(let shop)? = cloud["shopId"], !shop.isEmpty
        else { return nil }
        if case .bool(false)? = cloud["enabled"] { return nil }
        guard cloud["verified"] == .bool(true) else { return nil }
        let host: String = { if case .string(let u)? = cloud["url"] { return u }; return "" }()
        return "cloudSyncedAt|" + host + "|" + shop
    }

    /// Whether this shop syncs, and when this Mac's last completed send started. Kept on this Mac only.
    nonisolated static func numberSync(_ settings: [String: JSONValue],
                                       defaults: UserDefaults = .standard) -> NumberWait.Sync {
        guard let key = numberSyncKey(settings) else { return NumberWait.Sync(on: false, syncedAt: nil) }
        return NumberWait.Sync(on: true, syncedAt: defaults.string(forKey: key))
    }

    nonisolated static func waitingJobs(_ rows: [JSONValue]) -> [JSONValue] { NumberWait.held(rows) }

    /// What numbering writes on a job, and a save's own stamp (`InvoiceNumberOwed.numberingWrites`).
    nonisolated static let numberWrites = InvoiceNumberOwed.numberingWrites

    /// A job whose number or claim gave way: as this book had it, and as it went into the merge.
    struct Yielded { let mine, lowered: [String: JSONValue] }

    /// A NUMBER OR A CLAIM IS NOT AN EDIT. Nobody typed it, so the revision it took must not put this
    /// computer's copy over a payment another one recorded meanwhile. A job on which only numbering wrote
    /// since both sides last agreed (`agreed`, kept on disk) goes into the merge at the agreed revision: a
    /// changed copy in the cloud wins, and the number and the claim are put back on it (`keepNumbers`,
    /// `settleWaits`). The rows that gave way, by id. A job never agreed on is left as it is: the revisions
    /// decide, and a copy that loses is kept and named.
    nonisolated static func yieldNumberWrites(_ book: inout [String: JSONValue], server: [String: JSONValue],
                                              agreed: SyncBaseline) -> [String: Yielded] {
        guard let marks = agreed.unnumbered, !marks.isEmpty else { return [:] }
        var log = rows(book, "printLog")
        let there = jobsById(server)
        var own: [String: Yielded] = [:]
        for i in log.indices {
            guard case .object(var o) = log[i], let id = InvoiceNumberOwed.idKey(o), let base = agreed.revs["printLog:" + id],
                  let was = marks["printLog:" + id], let theirs = there[id], BookRecords.rev(o) > base else { continue }
            let their = BookRecords.rev(theirs)
            guard their > base || (their == base && plainString(theirs["updatedAt"]) != was.updatedAt),
                  ReplacedByOurs.contentMark(o, "printLog", leaving: numberWrites) == was.mark else { continue }
            let mine = o
            o["rev"] = .number(base)
            o["updatedAt"] = was.updatedAt.map(JSONValue.string)
            own[id] = Yielded(mine: mine, lowered: o)
            log[i] = .object(o)
        }
        if !own.isEmpty { book["printLog"] = .array(log) }
        return own
    }

    nonisolated static func jobsById(_ book: [String: JSONValue]) -> [String: [String: JSONValue]] {
        var out: [String: [String: JSONValue]] = [:]
        for case .object(let o) in rows(book, "printLog") { if let id = InvoiceNumberOwed.idKey(o) { out[id] = o } }
        return out
    }

    /// AFTER a merge, on the merged book and inside its write: each waiting job (`held`, as this book had
    /// them) takes the number the cloud's copy carries, and of two claims the one the cloud had first
    /// stands. The ids changed.
    ///
    /// A number or a mark the cloud lacks is stamped above the cloud's revision, or it would never leave
    /// this computer: a send carries only a HIGHER revision, and another computer's claim can stand at the
    /// same one (two numbers for one job, a day later).
    @discardableResult
    nonisolated static func settleWaits(_ book: inout [String: JSONValue], held: [JSONValue], cloud: [String: JSONValue],
                                        own: [String: Yielded] = [:]) -> [String] {
        var log = rows(book, "printLog"), changed: [String] = []
        // It gave way and nothing came in its place: back as it was.
        for i in log.indices {
            guard case .object(let o) = log[i], let id = InvoiceNumberOwed.idKey(o), let y = own[id], o == y.lowered else { continue }
            log[i] = .object(y.mine)
            changed.append(id)
        }
        let kept = NumberWait.keep(&log, held: held, incoming: rows(cloud, "printLog"))
        let ids = Set(kept.numbered + kept.marks)
        let there = jobsById(cloud)
        let waited = Set(held.compactMap { row -> String? in
            if case .object(let o) = row { return InvoiceNumberOwed.idKey(o) }; return nil
        })
        for i in log.indices {
            guard case .object(var o) = log[i], let id = InvoiceNumberOwed.idKey(o) else { continue }
            guard let theirs = there[id] else { continue }
            let ours = BookRecords.rev(o), rev = BookRecords.rev(theirs)
            let unsent = ours <= rev && (NumberWait.numberMissing(in: theirs, of: o)
                                         || (waited.contains(id) && NumberWait.markMissing(in: theirs, of: o)))
            guard ids.contains(id) || unsent else { continue }
            o["rev"] = .number(max(ours, rev))
            StoreWriter.stamp(&o)
            log[i] = .object(o)
            changed.append(id)
        }
        guard !changed.isEmpty else { return [] }
        book["printLog"] = .array(log)
        return Set(changed).sorted()
    }

    /// This book and the cloud agree (`cloud`: what it holds now): on every road out of a send that got there.
    func numbersSynced(startedAt: Date, cloud: [String: JSONValue]) async {
        if let key = Self.numberSyncKey(settingsDict) {
            UserDefaults.standard.set(StoreWriter.iso(startedAt), forKey: key)
        }
        await tendWaitingNumbers(synced: cloud)
    }

    /// The jobs that have waited over an hour for their number while this Mac's sync isn't going through,
    /// whatever stops it: no connection, a locked key, a sign-in that ran out.
    var numbersStuck: [JSONValue] {
        guard orderRows.contains(where: { if case .object(let o) = $0 { return o["pendingNumber"] == .bool(true) }; return false })
        else { return [] }
        return NumberWait.stuck(orderRows, settings: settingsDict, nowMs: Self.nowMs(Date()), sync: Self.numberSync(settingsDict))
    }

    /// The desktop's sentence for them (`numbersStuckText`): `key` for one job, `key_many` for more.
    func numbersStuckText(_ key: String, _ jobs: [JSONValue]) -> String? {
        guard let first = jobs.first, case .object(let o) = first else { return nil }
        guard jobs.count == 1 else { return words.callIt(key + "_many", ["n": .number(Double(jobs.count))]) }
        let name = [o["project"], o["id"]].compactMap { v -> String? in
            if case .string(let s)? = v, !s.isEmpty { return s }; return nil
        }.first ?? ""
        return words.callIt(key, ["job": .string(name)])
    }

    /// Every waiting job whose turn it is: numbered, claimed or dated, in one write. `synced`: the
    /// cloud's book, right after a round that agreed with it. Without it this starts a send, and
    /// `numbersSynced` comes back here.
    func tendWaitingNumbers(synced: [String: JSONValue]? = nil) async {
        guard !Self.waitingJobs(orderRows).isEmpty, canMoveJobs, !restoreInProgress,
              let build = source.build, let engine else { return }
        var given: [Order.ID] = [], wrote = false
        do {
            let now = Date()
            // Nothing to write: the book is not rewritten every five minutes for a job another computer has.
            var probe: [String: JSONValue] = ["printLog": .array(orderRows), "settings": .object(settingsDict),
                                              "clients": .array(clientRows)]
            if try await Self.tend(&probe, engine: engine, synced: synced, now: now).wrote {
                // lock: system — an accepted job's invoice number, owed since it was accepted.
                try await StoreWriter.update(
                    storeURL: build.storeURL,
                    owns: { StoreLock.weOwnIt(build) },
                    whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
                ) { root in
                    let out = try await Self.tend(&root, engine: engine, synced: synced, now: now)
                    given = out.given
                    wrote = out.wrote
                }
                await load(source)
            }
        } catch {
            return   // Still marked: the next pass asks again.
        }
        // What the accounts were waiting for goes now.
        for id in given { await sendHeldInvoice(id) }
        // A write of this app's is sent on its own (`bookChanged`).
        if synced == nil, !wrote, Self.numberSync(settingsDict).on { await autoSyncNow() }
    }

    /// `tendWaitingNumbers` on a book in memory: oldest first, as numbers are given on arrival.
    nonisolated static func tend(_ book: inout [String: JSONValue], engine: KhaytEngine, synced cloud: [String: JSONValue]?, now: Date,
                                 computer: String = linkedComputerId(), sync: NumberWait.Sync? = nil)
    async throws -> (given: [String], wrote: Bool) {
        var log = rows(book, "printLog")
        var given: [String] = [], wrote = false
        let there = cloud.map(jobsById) ?? [:]
        for i in log.indices.reversed() {
            guard case .object(let o) = log[i], o["pendingNumber"] == .bool(true) else { continue }
            let settings = Self.settings(book)
            // "A send went through" is not "this claim went up": the cloud's own copy says it.
            let synced = InvoiceNumberOwed.idKey(o).flatMap { there[$0] }.map { !NumberWait.markMissing(in: $0, of: o) } ?? false
            let out = try await askForInvoiceNumber(.waited, order: log[i], settings: settings, orders: log,
                                                    clients: rows(book, "clients"), engine: engine, computer: computer,
                                                    now: now, synced: synced, sync: sync)
            guard out.order != log[i], case .object(var next) = out.order else { continue }
            StoreWriter.stamp(&next)
            log[i] = .object(next)
            wrote = true
            if out.number != nil {
                book["settings"] = out.settings
                if let id = recordId(log[i]) { given.append(id) }
            }
        }
        if wrote { book["printLog"] = .array(log) }
        return (given, wrote)
    }

    /// A person wants this invoice: what the other computers have comes first, for eight seconds at
    /// most, so a number already given is taken instead of a second one. Marked meanwhile, so a quit
    /// in those seconds leaves nothing unnumbered.
    func numberFirstSynced(_ id: Order.ID, wait: TimeInterval = 8) async {
        guard Self.numberSync(settingsDict).on, cloudDek != nil, !cloudNeedsSignIn, cloudRoleCanWrite,
              let build = source.build, case .object(let o)? = orderRow(id), InvoiceNumberOwed.owedTo(o) == nil else { return }
        // A quote about to be approved is owed nothing yet: only looked for.
        if o["pendingNumber"] != .bool(true), InvoiceNumberOwed.owed(.object(o), settings: settingsDict) {
            let at = StoreWriter.iso(Date()), me = Self.linkedComputerId()
            // lock: callers — issueInvoiceNumberIfOwed, quoteStillWaits, storeOrderFirstSynced
            try? await StoreWriter.updateRecordOffMain(build, collection: "printLog", id: id) { r in
                NumberWait.mark(&r, at: at, computer: me)
            }
            await load(source)
        }
        let start = Date()
        let run = Task { await self.autoSyncNow(look: true) }
        while Date().timeIntervalSince(start) < wait {
            if case .object(let now)? = orderRow(id), InvoiceNumberOwed.hasNumber(now) { return }
            if !syncInFlight, !cloudBusy, Date().timeIntervalSince(start) > 0.3 { break }
            try? await Task.sleep(for: .milliseconds(100))
        }
        _ = run   // left to finish: it is an ordinary send
    }

    /// A store order that waits for its payment becomes a job with a number when somebody here records it, so
    /// the other computers are looked at first, as when a quote is approved by hand. Any other job: nothing.
    func storeOrderFirstSynced(_ id: Order.ID) async {
        // lock: callers — recordPaymentDone, recordPlanRow
        guard isQuote(id), case .object(let o)? = orderRow(id),
              StorePaymentAnswer.paidWaits(o) || StorePaymentAnswer.asksFirst(o) == "partly_paid" else { return }
        await numberFirstSynced(id)
    }

    /// A STORE ORDER A PAYMENT MADE A JOB gets its invoice number inside that payment's write, by the one door:
    /// `settings` when the counter moved. When it isn't this computer's turn, or no number can be given, the job
    /// keeps its mark and is asked for again; the payment stands either way.
    nonisolated static func numberFiled(_ road: NumberRoad, _ order: JSONValue, in root: [String: JSONValue],
                                        engine: KhaytEngine, now: Date) async -> (order: JSONValue, settings: JSONValue?) {
        guard let out = try? await askForInvoiceNumber(
            road, order: order, settings: settings(root), orders: rows(root, "printLog"),
            clients: rows(root, "clients"), engine: engine, computer: linkedComputerId(), now: now) else { return (order, nil) }
        return (out.order, out.number == nil ? nil : out.settings)
    }

    /// THE UNDO KEEPS A NUMBER GIVEN IN THE SAME WRITE: everything numbering wrote goes onto the before-copy too,
    /// so undoing puts the job back and leaves its number on it, with no gap in the counter.
    nonisolated static func keepNumber(of numbered: [String: JSONValue], on before: inout [String: JSONValue]) {
        for key in InvoiceNumberOwed.numberingWrites.subtracting(undoBookkeeping) { before[key] = numbered[key] }
    }

    /// Is this job a quote, as the book is loaded?
    func isQuote(_ id: Order.ID) -> Bool {
        guard case .object(let o)? = orderRow(id) else { return false }
        return Self.plainString(o["status"]) == "quote"
    }

    /// A person approves a quote, or moves it on by hand: the same look at the other computers first (Dev
    /// Hub, Dec 25), or two of them give one job two numbers. False when the quote has moved on or gone
    /// meanwhile: the person decided about a quote that is none any more, and a job in printing must not go back.
    func quoteStillWaits(_ id: Order.ID) async -> Bool {
        // lock: callers — moveJob
        guard Self.numberSync(settingsDict).on else { return true }
        quotesLooking.insert(id)
        defer { quotesLooking.remove(id) }
        let slow = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(700))
            guard !Task.isCancelled, let self else { return }
            self.moveNotices = self.movedOnNotice + [self.words.callIt("cloud.syncing")]
        }
        await numberFirstSynced(id)
        slow.cancel()
        moveNotices = movedOnNotice
        guard orderRow(id) != nil else { moveProblem = words.callIt("mac.move_gone"); return false }
        guard isQuote(id) else { sayMovedOn(id); return false }
        return true
    }

    /// Asked again inside the write, on the job as it is on disk: a slow look's merge can land after the look.
    nonisolated static func stillAQuote(_ found: JSONValue?) throws {
        guard let job = found.flatMap(asObject), plainString(job["status"]) != "quote" else { return }
        throw MoveRefused(sentence: "", code: "quote_moved_on")
    }

    /// One notice for all the quotes pressed together that had moved on: each move clears the last one's notices.
    func sayMovedOn(_ id: Order.ID) {
        if !quotesMovedOn.contains(id) { quotesMovedOn.append(id) }
        moveNotices = movedOnNotice
    }

    var movedOnNotice: [String] {
        guard quotesMovedOn.count > 1 else { return quotesMovedOn.isEmpty ? [] : [words.callIt("mac.quote_moved_on")] }
        let names = quotesMovedOn.map { id in
            Figure.isolated(orders.first { $0.id == id }.flatMap { $0.project.isEmpty ? nil : $0.project } ?? id)
        }
        return [words.callIt("mac.quotes_moved_on", ["list": .string(names.joined(separator: " · "))])]
    }
}
