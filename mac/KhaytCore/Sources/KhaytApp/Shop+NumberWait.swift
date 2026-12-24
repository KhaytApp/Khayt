import Foundation
import KhaytCore

/// JOBS THAT WAIT FOR THEIR INVOICE NUMBER, on this Mac (`NumberWait`; Dev Hub, Dec 24).
///
/// When Khayt asks by itself in a shop that syncs, the job is marked and claimed first, and gets
/// its number only right after a sync that carried the claim up:
///
///   1. the door (`askForInvoiceNumber`) writes the mark and the claim, in the write it is in;
///   2. a send first settles the marks here against the cloud's copy (`settleNumberWaits`),
///      because this Mac's send does not merge the cloud's jobs into the book: another
///      computer's earlier claim, or the number it gave, is taken before anything goes up;
///   3. a send that went through (`numbersSynced`) asks for every job whose turn it now is.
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

    /// The marks of this book against the cloud's copy, in place: ids changed, each stamped so it goes up.
    @discardableResult
    nonisolated static func settleWaits(_ book: inout [String: JSONValue], cloud: [String: JSONValue]) -> [String] {
        var log = rows(book, "printLog")
        let kept = NumberWait.keep(&log, held: NumberWait.held(log), incoming: rows(cloud, "printLog"))
        let ids = Set(kept.numbered + kept.marks)
        guard !ids.isEmpty else { return [] }
        // Above the cloud's own rev, or the two copies would tie and neither would travel.
        var theirRev: [String: Double] = [:]
        for case .object(let o) in rows(cloud, "printLog") {
            if let id = InvoiceNumberOwed.idKey(o), case .number(let r)? = o["rev"] { theirRev[id] = r }
        }
        for i in log.indices {
            guard case .object(var o) = log[i], let id = InvoiceNumberOwed.idKey(o), ids.contains(id) else { continue }
            if let theirs = theirRev[id] {
                let ours: Double = { if case .number(let r)? = o["rev"] { return r }; return 0 }()
                o["rev"] = .number(max(ours, theirs))
            }
            StoreWriter.stamp(&o)
            log[i] = .object(o)
        }
        book["printLog"] = .array(log)
        return ids.sorted()
    }

    /// The book to send, its marks settled against `cloud` first. Looked at again after each write:
    /// a claim written meanwhile must not go up over another computer's earlier one.
    func bookWithWaitsSettled(build: StoreReader.Build, cloud: [String: JSONValue]) async throws -> [String: JSONValue] {
        var mine = await Shop.readBookOffMain(build.storeURL)
        for _ in 0..<3 {
            var probe = mine
            if Self.settleWaits(&probe, cloud: cloud).isEmpty { return mine }
            // lock: system — cloud sync: whose turn it is to number a job, or the number another computer gave it.
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in Self.settleWaits(&root, cloud: cloud) }
            await load(source)
            mine = await Shop.readBookOffMain(build.storeURL)
        }
        return mine
    }

    /// A send went through: what was in the book when it started is in the cloud.
    func numbersSynced(startedAt: Date) async {
        if let key = Self.numberSyncKey(settingsDict) {
            UserDefaults.standard.set(StoreWriter.iso(startedAt), forKey: key)
        }
        await tendWaitingNumbers(synced: true)
    }

    /// Every waiting job whose turn it is: numbered, claimed or dated, in one write. Without `synced`
    /// this starts a send, and `numbersSynced` comes back here.
    func tendWaitingNumbers(synced: Bool = false) async {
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
        if !synced, !wrote, Self.numberSync(settingsDict).on { await autoSyncNow() }
    }

    /// `tendWaitingNumbers` on a book in memory: oldest first, as numbers are given on arrival.
    nonisolated static func tend(_ book: inout [String: JSONValue], engine: KhaytEngine, synced: Bool, now: Date,
                                 computer: String = linkedComputerId(), sync: NumberWait.Sync? = nil)
    async throws -> (given: [String], wrote: Bool) {
        var log = rows(book, "printLog")
        var given: [String] = [], wrote = false
        for i in log.indices.reversed() {
            guard case .object(let o) = log[i], o["pendingNumber"] == .bool(true) else { continue }
            let settings = Self.settings(book)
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
        if o["pendingNumber"] != .bool(true) {
            let at = StoreWriter.iso(Date()), me = Self.linkedComputerId()
            // lock: callers — issueInvoiceNumberIfOwed asked for orders/edit.
            try? await StoreWriter.updateRecordOffMain(build, collection: "printLog", id: id) { r in
                NumberWait.mark(&r, at: at, computer: me)
            }
            await load(source)
        }
        let start = Date()
        let run = Task { await self.autoSyncNow() }
        while Date().timeIntervalSince(start) < wait {
            if case .object(let now)? = orderRow(id), InvoiceNumberOwed.hasNumber(now) { return }
            if !syncInFlight, !cloudBusy, Date().timeIntervalSince(start) > 0.3 { break }
            try? await Task.sleep(for: .milliseconds(100))
        }
        _ = run   // left to finish: it is an ordinary send
    }
}
