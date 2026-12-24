import Foundation
import KhaytCore

/// Whose turn an owed customer page is, on this Mac (`PagePublisher`; the desktop's
/// renderer/portal-watch.js portalPageTurn, portalPageLeft, endPortalWaits).
///
/// When this Mac first saw another computer's page owed is kept beside the book, not in it, so a
/// restart doesn't start the wait again. The file names the Mac that wrote it, as
/// `readOwedSeen` does.
extension Shop {
    nonisolated static func pageWaitsURL(_ storeURL: URL) -> URL {
        storeURL.deletingLastPathComponent().appending(path: "mac-page-waits.json")
    }
    nonisolated static func owedPageKey(_ id: String) -> String { "owed:" + id }
    nonisolated static func expiredPageKey(_ id: String, day: String) -> String { "expired:" + day + ":" + id }

    /// Is there a shop name to put on a page?
    var pagesCanBeNamed: Bool {
        !ShopFields.value("biz", settingsDict).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// May this Mac send the job's page now? Another computer's page starts its wait here.
    func pageTurn(_ job: [String: JSONValue], key: String, nowMs: Double) -> Bool {
        let by = PagePublisher.mark(job)?.id, me = Self.linkedComputerId()
        let phone = key == Self.owedPageKey(Self.plainString(job["id"]) ?? "") && PagePublisher.owedByPhone(job)
        let named = pagesCanBeNamed, same = PagePublisher.same(job, as: PagePublisher.print(of: settingsDict))
        if by.map({ $0 != me }) ?? !named {
            // A start in the future is a clock that was put back.
            if let seen = pageWaits[key], seen <= nowMs {} else { pageWaits[key] = nowMs }
            if phone, let seen = pageWaits[key] {
                // Without a shop name, or with other shop details, this Mac only says it, once every other one has had its turn.
                let extra = named && (same || by == nil) ? PagePublisher.phoneExtraMs(of: me) : PagePublisher.phoneExtraMs
                lookAfterPhoneWait(ms: seen + PagePublisher.phoneWaitMs + extra - nowMs)
            }
        }
        return PagePublisher.mayPublish(by: by, me: me, named: named, same: same, seenAt: pageWaits[key], nowMs: nowMs, phone: phone)
    }

    /// The look that sends a phone's change once its shorter wait is over: the ordinary one comes every 15
    /// minutes. A page seen later than the first starts another when this one has looked.
    private func lookAfterPhoneWait(ms: Double) {
        guard phonePageLook == nil, ms > 0, ms <= PagePublisher.phoneWaitMs + PagePublisher.phoneExtraMs else { return }
        phonePageLook = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(Int(saturating: ms) + 2000))
            guard !Task.isCancelled else { return }
            // Not while the cloud has asked Khayt to wait (429), and after an ordinary look, never beside it.
            while !Task.isCancelled, let shop = self,
                  shop.portalWatchBusy || shop.portalWatchNotBefore.map({ $0 > Date() }) == true {
                try? await Task.sleep(for: .seconds(shop.portalWatchBusy ? 2 : 30))
            }
            guard let self, !Task.isCancelled else { return }
            self.phonePageLook = nil
            self.portalWatchBusy = true
            defer { self.portalWatchBusy = false }
            await self.drainPortalRepublish()
        }
    }

    /// What the other computers did, before this Mac takes over a page that is another's: that one, or a third,
    /// may have sent it a moment ago. Eight seconds at most. True only when the cloud answered and its book is
    /// in this one; also when it did in the last ten seconds.
    func pullBeforeTakingOver(wait: TimeInterval = 8) async -> Bool {
        guard cloudDek != nil, !cloudNeedsSignIn, Self.cloudConnected(settingsDict) else { return false }
        let start = Date()
        if let last = cloudTakenInAt, last <= start, start.timeIntervalSince(last) < 10 { return true }
        let run = Task { await self.autoSyncNow() }
        while Date().timeIntervalSince(start) < wait {
            if !syncInFlight, !cloudBusy, Date().timeIntervalSince(start) > 0.3 { break }
            try? await Task.sleep(for: .milliseconds(100))
        }
        _ = run   // left to finish: it is an ordinary send
        return cloudTakenInAt.map { $0 >= start } ?? false
    }

    /// Another computer's page may be taken over only on a book that holds what the others did (Dev Hub,
    /// Dec 25): without the cloud's answer it waits for the next look, and goes anyway once it has been
    /// owed for 15 minutes.
    nonisolated static func mayTakeOver(answered: Bool, seenAt: Double?, nowMs: Double) -> Bool {
        answered || seenAt.map { nowMs - $0 >= PagePublisher.othersWaitMs } ?? false
    }

    /// A phone away from the shop's Wi-Fi marks the page its change moved: sent as soon as the cloud has
    /// brought it here, not at the next look (the desktop's `afterMerge`). Another computer's page starts
    /// its wait here. One that failed waits out its own delay (`PortalRepublish.due`).
    func sendOwedPagesAfterMerge() {
        let nowMs = Self.nowMs(Date())
        guard cloudRoleCanWrite, mergedPages == nil, orderRows.contains(where: {
            guard case .object(let o) = $0 else { return false }
            return PortalRepublish.due(o, nowMs: nowMs)
        }) else { return }
        mergedPages = Task { [weak self] in
            while !Task.isCancelled, let shop = self, shop.portalWatchBusy { try? await Task.sleep(for: .seconds(1)) }
            guard let self, !Task.isCancelled else { return }
            self.mergedPages = nil
            // The cloud asked Khayt to wait: the ordinary look takes it.
            if let until = self.portalWatchNotBefore, until > Date() { return }
            self.portalWatchBusy = true
            defer { self.portalWatchBusy = false }
            await self.drainPortalRepublish()
        }
    }

    /// Is this owed page another computer's to send?
    func isOthersPage(_ job: [String: JSONValue]) -> Bool {
        PagePublisher.mark(job).map { $0.id != Self.linkedComputerId() } ?? false
    }

    /// The jobs whose customer's page still shows what it did before a phone's change, and that this Mac
    /// can't send (`portalPageLeftToOther`): Today's rows. Worked out at each look (`keepPageWaits`).
    func pagesLeftBehind(nowMs: Double) -> Set<Order.ID> {
        Set(pageWaits.keys.compactMap { key in
            guard key.hasPrefix("owed:") else { return nil }
            let id = String(key.dropFirst(5))
            guard let job = portalRecord(id), PagePublisher.owedByPhone(job),
                  portalPageLeftToOther(id, now: Date(timeIntervalSince1970: nowMs / 1000)) else { return nil }
            return id
        })
    }

    func readPageWaits(_ build: StoreReader.Build) {
        guard pageWaitsFor != build.storeURL else { return }
        pageWaitsFor = build.storeURL
        pageWaits = Self.readOwedSeen(Self.pageWaitsURL(build.storeURL))
    }

    /// Drops the waits of pages no longer owed, so the next time one is its wait starts anew, and
    /// keeps the rest. A file that can't be written costs a restart its wait, nothing else.
    func keepPageWaits(_ build: StoreReader.Build, had: [String: Double], nowMs: Double) {
        var owed: Set<String> = []
        for case .object(let o) in orderRows {
            guard case .string(let id)? = o["id"] else { continue }
            if o["portalRepublishOwed"] == .bool(true) { owed.insert(Self.owedPageKey(id)) }
            if o["status"] == .string("quote"), let day = Self.plainString(o["quoteExpiresAt"]),
               o["portalExpiryPublished"] != .string(day) { owed.insert(Self.expiredPageKey(id, day: day)) }
        }
        let kept = pageWaits.filter { owed.contains($0.key) }
        if kept != pageWaits { pageWaits = kept }
        let left = pagesLeftBehind(nowMs: nowMs)
        if left != pagesLeft { pagesLeft = left }
        // lock: system — this Mac's own note beside the book.
        if kept != had { try? Self.writeOwedSeen(kept, to: Self.pageWaitsURL(build.storeURL)) }
    }

    /// The job page's line: the customer's page wasn't updated, another computer published it last,
    /// and this Mac has no shop name, or other shop details, to send it with.
    func portalPageLeftToOther(_ id: Order.ID, now: Date = Date()) -> Bool {
        guard !pageWaits.isEmpty, let job = portalRecord(id), job["cloudPublished"] == .bool(true),
              job["portalRepublishGaveUp"] != .bool(true) else { return false }
        var keys: [String] = []
        if job["portalRepublishOwed"] == .bool(true) { keys.append(Self.owedPageKey(id)) }
        if job["status"] == .string("quote"), let day = Self.plainString(job["quoteExpiresAt"]),
           job["portalExpiryPublished"] != .string(day) { keys.append(Self.expiredPageKey(id, day: day)) }
        let by = PagePublisher.mark(job)?.id, me = Self.linkedComputerId(), named = pagesCanBeNamed
        let phone = PagePublisher.owedByPhone(job)
        let same = PagePublisher.same(job, as: PagePublisher.print(of: settingsDict))
        return keys.contains {
            PagePublisher.left(by: by, me: me, named: named, same: same, seenAt: pageWaits[$0], nowMs: Self.nowMs(now),
                               phone: phone && $0 == Self.owedPageKey(id))
        }
    }

    /// Why it can't: nobody's page and no shop name on this Mac, else another computer's.
    func pageLeftKey(_ id: Order.ID) -> String {
        pagesCanBeNamed || PagePublisher.mark(portalRecord(id) ?? [:]) != nil ? "jp.portal_other_computer" : "jp.portal_no_name"
    }

    /// This Mac's page from here on, written before the page goes up. No edit of the job: it is
    /// saved without a new version (`StoreWriter.changeRecord`).
    /// `still`: nothing here changed the job, so this Mac's own mark stays as it is, unless the shop's
    /// details have changed since.
    func markPagePublisher(_ id: Order.ID, still: Bool) async {
        guard let build = source.build, StoreLock.weOwnIt(build), let job = portalRecord(id) else { return }
        let me = Self.linkedComputerId()
        let print = PagePublisher.print(of: settingsDict)
        if still, PagePublisher.mark(job)?.id == me, case .object(let by)? = job[PagePublisher.key],
           by["shop"] == .string(print.shop), by["pay"] == .string(print.pay) { return }
        let nowMs = Self.nowMs(Date())
        // lock: system — which computer published the page, beside a publish the caller already asked for.
        let wrote = try? await StoreWriter.updateRecordOffMain(build, collection: "printLog", id: id) { r in
            r[PagePublisher.key] = PagePublisher.published(r, by: me, nowMs: nowMs, print: print)
        }
        if wrote != nil { await load(source) }
    }

    /// A page a phone's change moved, that another computer published: owed, so that one sends it,
    /// or this Mac does once the wait is over.
    func owePage(_ id: Order.ID) async {
        guard let build = source.build, StoreLock.weOwnIt(build) else { return }
        // lock: system — a phone's change left the customer's page behind; the look sends it.
        let wrote = try? await StoreWriter.updateRecordOffMain(build, collection: "printLog", id: id) { r in
            if r["portalRepublishOwed"] != .bool(true) { r["portalRepublishOwed"] = .bool(true) }
        }
        if wrote != nil { await load(source) }
    }
}
