import Foundation
import KhaytCore

/// THE CLOUD'S COPY COMES INTO THE BOOK BEFORE ANYTHING IS SENT (Dec 24 2026).
///
/// `sendToCloud` read the cloud, sent every record it held at a HIGHER rev, and never looked at what
/// those records replaced. Two edits here (rev 7) went over a payment recorded once on another computer
/// (rev 6): the payment left the cloud, then the computer that recorded it, with nothing said anywhere.
/// The base revision could not catch it: it was the cloud's newest, read a moment before.
///
/// Now every round merges first, through the same write door as the whole-book road, and whichever copy
/// loses is written to `sync-conflicts/` BEFORE the winner is saved or sent.
extension Shop {

    /// The cloud's store as this book last merged it. NOT `cloudSeen`, which moves on when the store is
    /// read, whether or not the merge after it was saved.
    struct CloudMerged {
        let shopId: String
        let rev: Int
        let store: [String: JSONValue]
    }

    /// What a merge is asked about copies of other devices' records that this book replaces.
    struct ReplacedAsk: Sendable {
        var baseline: SyncBaseline
        /// The cloud's store as last merged here, if this launch has one.
        var before: [String: JSONValue]?
        /// The keys already kept on disk: said once, however often the cloud sends the copy.
        var kept: Set<String> = []
    }

    /// The losing copies could not be written, so nothing was merged and nothing goes up.
    struct NotKept: Error {
        let losses: [SyncLoss]
        let why: any Error
    }

    /// Why syncing stands still, in the desktop's words when it is another device's change that is at stake.
    func said(_ e: NotKept) -> String {
        let theirs = e.losses.filter { $0.kind == .overTheirs || $0.kind == .keptDeleted }
        guard let first = theirs.first else { return said(e.why) }
        return theirs.count == 1
            ? words.callIt("mac.sync_replaced_held", ["job": .string(first.title)])
            : words.callIt("mac.sync_replaced_held_many", ["n": .number(Double(theirs.count))])
    }

    struct CloudMergeOut: Sendable {
        let merged: KhaytEngine.Merged
        let losses: [SyncLoss]
        let giftSaid: [GiftCardHostRestore.Said]
        /// Jobs deleted elsewhere whose page this Mac sent (`pagesGone`).
        var pagesGone: [[String: JSONValue]] = []
    }

    func replacedAsk(build: StoreReader.Build, shopId: String) async -> ReplacedAsk {
        let url = build.storeURL
        let before = cloudMerged.flatMap { $0.shopId == shopId ? $0.store : nil }
        return await Task.detached {
            ReplacedAsk(baseline: SyncBaseline.load(for: url, shopId: shopId), before: before,
                        kept: SyncLosses.keptKeys(for: url))
        }.value
    }

    /// One merge of the cloud into the book, for every road. Run INSIDE the write: what it takes, and what
    /// the book's own copies replace, is on disk before this returns. Throws, and nothing is written or
    /// sent, when those copies cannot be kept.
    nonisolated static func mergeFromCloud(into root: inout [String: JSONValue], server: [String: JSONValue],
                                           ask: ReplacedAsk, engine: KhaytEngine, overridden: [SyncLoss] = [],
                                           giftSweep: Bool, today: String, keepAt: URL) async throws -> CloudMergeOut {
        // A number or a claim Khayt wrote by itself never goes over what another computer wrote on the job.
        let original = root
        let own = yieldNumberWrites(&root, server: server, agreed: ask.baseline)
        let before = root
        // AGAIN BEFORE EVERY PASS: a merge raises the shared rule's own note of what was agreed to what it just
        // took. Worked out a second time on the same book, an edit made here no longer counted as one, and
        // where that pass had anything else to keep, the edit's copy was neither kept nor told (beta.49).
        let merged = try await engine.mergeFromCloud(local: root, server: server, agreed: ask.baseline.revs)
        // A model's own readings and a message's reports stay (`ModelReadings`): nobody's work, so neither lost nor told.
        var store = merged.store
        ModelReadings.keep(from: before, in: &store)
        let losses = overridden + SyncLosses.both(before: before, after: store, server: server,
                                                  conflicts: merged.conflicts, ask: ask)
        do { try SyncLosses.keep(losses, at: keepAt) } catch { throw NotKept(losses: losses, why: error) }
        // INVOICE NUMBERS (Dev Hub, Dec 18; `numberArrivals`): the merge kept every number the
        // book held (write-once); a phone's job naming THIS Mac is numbered here, on arrival,
        // and each kept or given number is stamped so it goes on up to the cloud.
        // Only the jobs THIS merge applied (`touched`), owed to this Mac, as the desktop's
        // afterMerge: a job this Mac held waiting while away may have been numbered meanwhile
        // by a computer standing in for it (Dev Hub for Turki, Dec 21). Dated by this moment.
        try await numberAfterMerge(&store, merged: merged, engine: engine)
        // The marks and claims of the jobs still waiting for a number (`NumberWait`), on the merged book.
        settleWaits(&store, held: NumberWait.held(rows(original, "printLog")), cloud: server, own: own)
        // A job reversed elsewhere gives its gift-card money back here, in the merge's write (#3243).
        let said = restoreGiftCardsAfterMerge(before: before, merged: &store, sweep: giftSweep,
                                              now: Date(), today: today)
        root = store
        return CloudMergeOut(merged: merged, losses: losses, giftSaid: said,
                             pagesGone: pagesGone(before: original, after: store, me: linkedComputerId()))
    }

    /// Bring the cloud's copy into the book, before this round chooses what to send. Writes, backs up and
    /// reloads only when the merge changes something, so a round with no news costs a read.
    /// `restored`: a restore not yet carried up was just held over the cloud (`holdRestore`).
    func takeInCloud(build: StoreReader.Build, connection: CloudReader.Connection, turn: Int, engine: KhaytEngine,
                     server: [String: JSONValue], rev: Int, restored: Bool) async throws {
        if !restored, let last = cloudMerged, last.shopId == connection.shopId, last.rev == rev { cloudTakenInAt = Date(); return }
        // THE DOOR (Mac audit M3), as on the pull: quarantine, never a refusal.
        let door = await LedgerDoor.quarantined(server)
        await installSyncBaseline(build: build, shopId: connection.shopId, engine: engine)
        let ask = await replacedAsk(build: build, shopId: connection.shopId)
        let keepAt = SyncLosses.fileURL(for: build.storeURL)
        let mine = await Shop.readBookOffMain(build.storeURL)
        let giftSweep = !giftSweepDone(settingsDict)
        let today = Self.localDay()
        // Worked out once on a copy. It keeps the losing copies too, which is all a round needs when the
        // book itself does not change (every record here is newer).
        var tried = mine
        var out = try await Self.mergeFromCloud(into: &tried, server: door.book, ask: ask, engine: engine,
                                                giftSweep: giftSweep, today: today, keepAt: keepAt)
        try await staysWithMerge(build, connection, turn, keptAt: keepAt)
        var book = mine
        let changed = await Task.detached { [tried] in tried != mine }.value
        if changed {
            // A backup first, exactly as a pull takes one: this writes to the book.
            try await mergeBackup(build)
            // lock: system — cloud sync: another device's changes, merged before this Mac's are sent.
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) },
                recordingDeletes: false
            ) { root in
                // Worked out AGAIN on the book as it is now: an edit made since the copy was read is in it.
                out = try await Self.mergeFromCloud(into: &root, server: door.book, ask: ask, engine: engine,
                                                    giftSweep: giftSweep, today: today, keepAt: keepAt)
                try await staysWithMerge(build, connection, turn, keptAt: keepAt)
                book = root
            }
            if giftSweep { markGiftSweepDone(settingsDict) }
            cloudPulled = out.merged
        }
        // Before anything else can edit a record: an edit made on top of what was just merged is not a
        // replacement of it.
        await noteSyncAgreement(build: build, shopId: connection.shopId, engine: engine,
                                book: book, cloud: door.book)
        cloudMerged = CloudMerged(shopId: connection.shopId, rev: rev, store: server)
        cloudTakenInAt = Date()
        announceSyncLosses(out.losses, file: keepAt)
        noteLedgerSkipped(door.refused, idRefused: out.merged.idRefused, shop: connection.shopId)
        if changed {
            keepPagesGone(out.pagesGone)
            await load(source)
            sayGiftHostRestores(out.giftSaid, book: book)
            announceVoidedNumbers(out.merged.settledNumberIds)
            sendOwedPagesAfterMerge()
        }
    }

    /// The backup before a merge that nobody pressed for: one an hour at most. The timed backups keep their
    /// newest thirty, and one per merge pushed out those the shop makes by hand. What each merge takes is
    /// kept in `sync-conflicts/` whichever way.
    func mergeBackup(_ build: StoreReader.Build, now: Date = Date()) async throws {
        if let last = lastMergeBackup, last.book == build.storeURL, now.timeIntervalSince(last.at) < 3600 { return }
        try await safetyBackup(build)
        lastMergeBackup = (build.storeURL, now)
    }

    /// Signed in to one shop, last synced with another: nothing goes either way by itself. A sync somebody
    /// asks for goes through, and from then on this is the book's shop.
    func lastSyncedWithAnotherShop(_ build: StoreReader.Build) async -> Bool {
        guard let shopId = cloudShopId else { return false }
        let url = build.storeURL
        guard let last = await Task.detached(operation: { SyncBaseline.lastShop(for: url) }).value else { return false }
        return !last.isEmpty && last != shopId
    }

    /// What is about to go up, noted BEFORE it goes: if the answer is lost on the way back, the copy found
    /// in the cloud next time is known to be this Mac's own.
    func noteSending(_ outbox: KhaytEngine.Outbox, build: StoreReader.Build, shopId: String) async {
        let url = build.storeURL
        await Task.detached {
            var base = SyncBaseline.load(for: url, shopId: shopId)
            base.noteSent(outbox.deltas)
            base.save(for: url)
        }.value
    }
}

extension SyncLosses {

    /// Collections a merge only ever adds to (`APPEND_ONLY`, lib/cloud-inbox.js).
    static let ledgers: Set<String> = ["loyaltyLedger", "wasteLog", "machMaintLog", "envLogs", "shiftLogs",
                                       "timeEntries", "auditLog", "_auditLog", "stockMoves", "stockSuperseded"]

    /// Everything a merge cost EITHER side: `compute` (what it took from this book), and
    /// - this book's newer copy replacing, or its delete refusing, another device's edit
    ///   (`ReplacedByOurs`, the desktop's rule of lib/sync.js);
    /// - another device's copy replacing one of this book's with a payment or refund on it (`ownMoney`).
    static func both(before: [String: JSONValue], after: [String: JSONValue], server: [String: JSONValue],
                     conflicts: [JSONValue], ask: Shop.ReplacedAsk) -> [SyncLoss] {
        var out = compute(before: before, after: after, conflicts: conflicts)
        var at: [String: Int] = [:]
        let was = BookRecords.index(before), now = BookRecords.index(after)
        let last = ask.before.map(BookRecords.index)
        let tombs = tombstoneRevs(before)

        // A PLAIN DELETE MADE ELSEWHERE COMES IN QUIETLY (Dev Hub, Dec 24): the copy is kept like any other,
        // and told only when the record held a payment or refund, or a change made here that never went up.
        // Quiet needs proof by CONTENT, the copy last merged or the one last sent: a rev alone also fits a
        // phone's change that won a tie here. A record nobody can place counts as changed.
        for (i, l) in out.enumerated() where l.kind == .removed {
            let key = l.collection + ":" + l.recordId
            guard let mine = was[key], l.collection != "printLog" || ReplacedByOurs.rows(mine).isEmpty else { continue }
            if last?[key].map({ ReplacedByOurs.same(mine, $0, collection: l.collection) }) == true
                || ask.baseline.sent?[key] == ReplacedByOurs.mark(mine, l.collection) {
                out[i].quiet = true
            }
        }
        for (i, l) in out.enumerated() { at[l.collection + ":" + l.recordId] = i }

        BookRecords.each(server) { c, id, sent in
            guard !ledgers.contains(c) else { return }
            let key = c + ":" + id
            let base = ask.baseline.revs[key]
            let held = ask.baseline.held(key, sent, last: last?[key])
            if let mine = was[key] {
                // Another job under the same id (`id_collision`) is filed beside this one, not lost.
                if c == "printLog", differentJob(mine, sent) { return }
                let theirs = ReplacedByOurs.unmasked(sent, with: mine)
                guard theirs != mine, now[key] != nil, !ModelReadings.only(mine, theirs, in: c) else { return }
                let took = BookRecords.rev(theirs) > BookRecords.rev(mine)
                    || (BookRecords.rev(theirs) == BookRecords.rev(mine)
                        && !ReplacedByOurs.winsTie(ours: mine, theirs: theirs, collection: c))
                // Theirs won: `compute` and `ownMoney` have it.
                if !took, let lost = ReplacedByOurs.lost(ours: mine, theirs: theirs, collection: c,
                                                         base: ask.baseline.base(key, mine: mine, theirs: theirs), held: held),
                   !ask.kept.contains(lost.key) {
                    out.append(SyncLoss(kind: .overTheirs, collection: c, recordId: id, record: .object(sent),
                                        replacedBy: .object(mine), money: lost.money, key: lost.key))
                }
            } else if let deletedAt = tombs[key] {
                guard let lost = ReplacedByOurs.refused(
                    byDeleteAt: deletedAt, theirs: sent, collection: c, base: base, held: held,
                    had: last?[key].map { ReplacedByOurs.rows($0) }) else { return }
                if ask.kept.contains(lost.key) {
                    if let i = at[key], out[i].kind == .keptDeleted { out.remove(at: i); at = [:]
                        for (j, l) in out.enumerated() { at[l.collection + ":" + l.recordId] = j } }
                } else if let i = at[key] {
                    out[i].money = lost.money
                    out[i].key = lost.key
                } else {
                    out.append(SyncLoss(kind: .keptDeleted, collection: c, recordId: id, record: .object(sent),
                                        replacedBy: nil, money: lost.money, key: lost.key))
                }
            }
        }
        return ownMoney(out, before: before, after: after)
    }

    /// R1 (Dev Hub, Dec 24): a job of this book replaced by another device's copy that lacks a payment or
    /// refund it held is a loss whatever the versions say, with the money named.
    static func ownMoney(_ losses: [SyncLoss], before: [String: JSONValue], after: [String: JSONValue]) -> [SyncLoss] {
        func jobs(_ book: [String: JSONValue]) -> [String: [String: JSONValue]] {
            BookRecords.index(book["printLog"].map { ["printLog": $0] } ?? [:])
        }
        var out = losses
        let now = jobs(after)
        for (key, mine) in jobs(before) {
            guard let theirs = now[key], theirs != mine, !differentJob(mine, theirs),
                  let lost = ReplacedByOurs.taken(ours: mine, theirs: theirs) else { continue }
            if let i = out.firstIndex(where: { $0.collection + ":" + $0.recordId == key }) {
                guard out[i].kind == .replaced else { continue }
                out[i].money = lost.money
                out[i].key = lost.key
            } else {
                out.append(SyncLoss(kind: .replaced, collection: "printLog", recordId: String(key.dropFirst("printLog:".count)),
                                    record: .object(mine), replacedBy: .object(theirs), money: lost.money, key: lost.key))
            }
        }
        return out
    }

    /// `differentOrigin` in lib/sync.js: two creation moments that name different instants.
    static func differentJob(_ a: [String: JSONValue], _ b: [String: JSONValue]) -> Bool {
        guard case .string(let x)? = a["timestamp"], case .string(let y)? = b["timestamp"], x != y,
              let p = JSDate.parse(x), let q = JSDate.parse(y) else { return false }
        return p != q
    }

    static func tombstoneRevs(_ book: [String: JSONValue]) -> [String: Double] {
        guard case .array(let tombs)? = book["tombstones"] else { return [:] }
        var out: [String: Double] = [:]
        for case .object(let t) in tombs {
            guard case .string(let c)? = t["collection"], case .string(let i)? = t["id"] else { continue }
            out[c + ":" + i] = max(out[c + ":" + i] ?? 0, BookRecords.rev(t))
        }
        return out
    }

    /// A phone's payment or refund over the shop's Wi-Fi that this book's newer copy replaced.
    static func overWifi(book: [String: JSONValue], payload: [String: JSONValue], kept: Set<String>) -> [SyncLoss] {
        ReplacedByOurs.overWifi(book: book, payload: payload).filter { !kept.contains($0.lost.key) }.map {
            SyncLoss(kind: .overTheirs, collection: "printLog", recordId: $0.id, record: .object($0.theirs),
                     replacedBy: .object($0.ours), money: $0.lost.money, key: $0.lost.key)
        }
    }

    /// The edits whose copies are already on disk. The files ARE the record of what was said.
    static func keptKeys(for storeURL: URL) -> Set<String> {
        keptFiles(for: storeURL).reduce(into: []) { $0.formUnion(KeptLosses.of($1).keys) }
    }
}

extension SyncBaseline {

    /// Did this book once hold exactly this copy? True when this Mac sent it, or merged it last time;
    /// false when it held ANOTHER copy at that rev; nil when nobody knows.
    func held(_ key: String, _ theirs: [String: JSONValue], last: [String: JSONValue]?) -> Bool? {
        let rev = BookRecords.rev(theirs)
        if let mark = sent?[key] {
            let c = String(key[..<(key.firstIndex(of: ":") ?? key.endIndex)])
            if mark == ReplacedByOurs.mark(theirs, c) { return true }
            if mark.hasPrefix(JSSemantics.string(rev) + ":") { return false }
        }
        if let last, BookRecords.rev(last) == rev { return last == theirs }
        return nil
    }

    mutating func noteSent(_ deltas: [JSONValue]) {
        var marks = sent ?? [:]
        for case .object(let d) in deltas {
            guard case .string(let c)? = d["collection"], case .object(let r)? = d["record"],
                  case .string(let id)? = r["id"] else { continue }
            marks[c + ":" + id] = ReplacedByOurs.mark(r, c)
        }
        sent = marks
    }
}
