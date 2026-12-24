import Foundation
import KhaytCore

/// Whose turn an owed customer page is, on this Mac (`PagePublisher`; the desktop's
/// renderer/portal-watch.js portalPageTurn, portalPageLeft, endPortalWaits).
///
/// When this Mac first saw another computer's page owed is kept beside the book, not in it, so a
/// restart doesn't start the 15 minutes again. The file names the Mac that wrote it, as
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
        if let by, by != me {
            // A start in the future is a clock that was put back.
            if let seen = pageWaits[key], seen <= nowMs {} else { pageWaits[key] = nowMs }
        }
        return PagePublisher.mayPublish(by: by, me: me, named: pagesCanBeNamed, seenAt: pageWaits[key], nowMs: nowMs)
    }

    func readPageWaits(_ build: StoreReader.Build) {
        guard pageWaitsFor != build.storeURL else { return }
        pageWaitsFor = build.storeURL
        pageWaits = Self.readOwedSeen(Self.pageWaitsURL(build.storeURL))
    }

    /// Drops the waits of pages no longer owed, so the next time one is its wait starts anew, and
    /// keeps the rest. A file that can't be written costs a restart its wait, nothing else.
    func keepPageWaits(_ build: StoreReader.Build, had: [String: Double]) {
        var owed: Set<String> = []
        for case .object(let o) in orderRows {
            guard case .string(let id)? = o["id"] else { continue }
            if o["portalRepublishOwed"] == .bool(true) { owed.insert(Self.owedPageKey(id)) }
            if o["status"] == .string("quote"), let day = Self.plainString(o["quoteExpiresAt"]),
               o["portalExpiryPublished"] != .string(day) { owed.insert(Self.expiredPageKey(id, day: day)) }
        }
        let kept = pageWaits.filter { owed.contains($0.key) }
        if kept != pageWaits { pageWaits = kept }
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
        return keys.contains {
            PagePublisher.left(by: by, me: me, named: named, seenAt: pageWaits[$0], nowMs: Self.nowMs(now))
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
