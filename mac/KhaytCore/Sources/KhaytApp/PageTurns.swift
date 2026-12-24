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
        if let by, by != me {
            // A start in the future is a clock that was put back.
            if let seen = pageWaits[key], seen <= nowMs {} else { pageWaits[key] = nowMs }
            if phone, let seen = pageWaits[key] { lookAfterPhoneWait(ms: seen + PagePublisher.phoneWaitMs - nowMs) }
        }
        return PagePublisher.mayPublish(by: by, me: me, named: pagesCanBeNamed, seenAt: pageWaits[key], nowMs: nowMs, phone: phone)
    }

    /// The look that sends a phone's change once its shorter wait is over: the ordinary one comes every 15
    /// minutes. A page seen later than the first starts another when this one has looked.
    private func lookAfterPhoneWait(ms: Double) {
        guard phonePageLook == nil, ms > 0, ms <= PagePublisher.phoneWaitMs else { return }
        phonePageLook = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(Int(saturating: ms) + 2000))
            guard !Task.isCancelled else { return }
            // The ordinary look is at work: after it, never beside it.
            while self?.portalWatchBusy == true, !Task.isCancelled { try? await Task.sleep(for: .seconds(2)) }
            guard let self, !Task.isCancelled else { return }
            self.phonePageLook = nil
            self.portalWatchBusy = true
            defer { self.portalWatchBusy = false }
            await self.drainPortalRepublish()
        }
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
    /// and this Mac has no shop name to send it with.
    func portalPageLeftToOther(_ id: Order.ID, now: Date = Date()) -> Bool {
        guard !pageWaits.isEmpty, let job = portalRecord(id), job["cloudPublished"] == .bool(true),
              job["portalRepublishGaveUp"] != .bool(true) else { return false }
        var keys: [String] = []
        if job["portalRepublishOwed"] == .bool(true) { keys.append(Self.owedPageKey(id)) }
        if job["status"] == .string("quote"), let day = Self.plainString(job["quoteExpiresAt"]),
           job["portalExpiryPublished"] != .string(day) { keys.append(Self.expiredPageKey(id, day: day)) }
        let by = PagePublisher.mark(job)?.id, me = Self.linkedComputerId(), named = pagesCanBeNamed
        let phone = PagePublisher.owedByPhone(job)
        return keys.contains {
            PagePublisher.left(by: by, me: me, named: named, seenAt: pageWaits[$0], nowMs: Self.nowMs(now),
                               phone: phone && $0 == Self.owedPageKey(id))
        }
    }

    /// This Mac's page from here on, written before the page goes up. No edit of the job: it is
    /// saved without a new version (`StoreWriter.changeRecord`).
    /// `still`: nothing here changed the job, so this Mac's own mark stays as it is.
    func markPagePublisher(_ id: Order.ID, still: Bool) async {
        guard let build = source.build, StoreLock.weOwnIt(build), let job = portalRecord(id) else { return }
        let me = Self.linkedComputerId()
        if still, PagePublisher.mark(job)?.id == me { return }
        let nowMs = Self.nowMs(Date())
        // lock: system — which computer published the page, beside a publish the caller already asked for.
        let wrote = try? await StoreWriter.updateRecordOffMain(build, collection: "printLog", id: id) { r in
            r[PagePublisher.key] = PagePublisher.published(r, by: me, nowMs: nowMs)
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
