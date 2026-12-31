import Foundation
import KhaytCore

/// The customer pages of deleted jobs that are still up: the cloud was off or not signed in when the job was
/// deleted, or refused to take the page down.
///
/// A SIDECAR beside the book, `pages-to-take-down.json`, private (0600), as the desktop keeps its own list on
/// the computer the job was deleted on. Each page is LOOKED AT before it comes down (Dev Hub, Dec 25): taking
/// it down deletes what the customer did on it, and an approval or a payment there is said with the job's name.
enum PagesToTakeDown {

    static let fileName = "pages-to-take-down.json"

    struct Entry: Codable, Equatable, Sendable {
        /// The cloud and the shop the page is in: another shop's token opens nothing there.
        var shop: String
        var token: String
        var jobId: String
        var name: String
        /// An approval is news only for a quote, and a payment only when none was on the job.
        var wasQuote: Bool
        var hadPayment: Bool
        /// The job's customer: once they are gone from the book, nothing is written with the job's name.
        var customerId: String? = nil
    }

    /// The list is there but can't be used. `movedTo`: where the damaged file is kept; nil, it is still in place.
    struct Unreadable: Error { let movedTo: URL? }

    static func url(beside storeURL: URL) -> URL {
        storeURL.deletingLastPathComponent().appending(path: fileName)
    }

    /// Empty when there is no file. A damaged one is moved aside, never written over: read as empty, the next
    /// save would forget pages that are still up.
    static func load(beside storeURL: URL) throws -> [Entry] {
        let at = url(beside: storeURL)
        guard FileManager.default.fileExists(atPath: at.path) else { return [] }
        guard let data = try? Data(contentsOf: at) else { throw Unreadable(movedTo: nil) }
        if let entries = try? JSONDecoder().decode([Entry].self, from: data) { return entries }
        let stamp = ISO8601DateFormatter().string(from: Date()).replacingOccurrences(of: ":", with: "-")
        let aside = at.deletingLastPathComponent().appending(path: "pages-to-take-down.unreadable-\(stamp).json")
        let moved = (try? FileManager.default.moveItem(at: at, to: aside)) != nil
        throw Unreadable(movedTo: moved ? aside : nil)
    }

    static func save(_ entries: [Entry], beside storeURL: URL) throws {
        let enc = JSONEncoder()
        enc.outputFormatting = [.sortedKeys]
        try PrivateFile.write(try enc.encode(entries), to: url(beside: storeURL))
    }

    /// A deleted job's page this Mac took down. The delete may be undone elsewhere later: a computer that didn't
    /// hear of the take-down restores the job as published, with a page that is gone.
    struct Down: Codable, Equatable, Sendable {
        var shop: String
        var token: String
        var at: String
    }

    static let downFileName = "pages-taken-down.json"
    static let mostDown = 2000

    static func downURL(beside storeURL: URL) -> URL {
        storeURL.deletingLastPathComponent().appending(path: downFileName)
    }

    /// Damaged, it is empty: it costs a page that is not sent again, and nothing of the shop's.
    static func down(beside storeURL: URL) -> [Down] {
        guard let data = try? Data(contentsOf: downURL(beside: storeURL)) else { return [] }
        return (try? JSONDecoder().decode([Down].self, from: data)) ?? []
    }

    static func save(down: [Down], beside storeURL: URL) throws {
        let enc = JSONEncoder()
        enc.outputFormatting = [.sortedKeys]
        try PrivateFile.write(try enc.encode(Array(down.suffix(mostDown))), to: downURL(beside: storeURL))
    }

    /// What the customer did that nobody here has seen: "paid", "approved" or nil.
    static func news(_ entry: Entry, page: JSONValue) -> String? {
        guard case .object(let o) = page else { return nil }
        func text(_ key: String, _ field: String) -> String? {
            guard case .object(let part)? = o[key], case .string(let s)? = part[field] else { return nil }
            return s
        }
        if !entry.hadPayment, text("payment", "status") == "paid" { return "paid" }
        if entry.wasQuote, text("action", "type") == "approve" { return "approved" }
        return nil
    }
}

extension Shop {

    /// The list on disk. Damaged, it is said and a new one begun; nil when it can't be read or moved, and then
    /// nothing may be written over it.
    private func pagesOnList(_ build: StoreReader.Build) -> [PagesToTakeDown.Entry]? {
        do { return try PagesToTakeDown.load(beside: build.storeURL) } catch {
            guard let aside = (error as? PagesToTakeDown.Unreadable)?.movedTo else { return nil }
            moveNotices.append(words.callIt("mac.pages_list_damaged",
                                            ["file": .string(Figure.isolated(aside.lastPathComponent))]))
            return []
        }
    }

    /// Is this the page of a job in the book, published now? Any job's: such a page stays up.
    func pageIsWanted(_ token: String) -> Bool {
        orderRows.contains {
            guard case .object(let o) = $0 else { return false }
            return o["cloudPublished"] == .bool(true) && o["trackingToken"] == .string(token)
        }
    }

    /// The job's name, or its id once the customer has left the book (an erase here or on another computer).
    private func pageName(_ entry: PagesToTakeDown.Entry) -> String {
        if entry.name.isEmpty { return entry.jobId }
        if let customer = entry.customerId, !clientRows.contains(where: { Self.recordId($0) == customer }) { return entry.jobId }
        return entry.name
    }

    /// An answer on a deleted job's page that nobody here has seen: in the activity log first, where it stays
    /// (the notice may pass with nobody at the Mac), then said. False when it couldn't be written. `gone`: the
    /// page is down already, so it is said even then.
    private func sayDeletedAnswer(_ entry: PagesToTakeDown.Entry, page: JSONValue, build: StoreReader.Build, gone: Bool) async -> Bool {
        guard let news = PagesToTakeDown.news(entry, page: page) else { return true }
        let key = entry.token + "|" + news
        guard !deleteAnswersSaid.contains(key),
              // The approval the look before the delete already told about.
              news == "paid" || !deleteAnswersSaid.contains(entry.token + "|" + Self.answeredAt(page)) else { return true }
        let line = words.callIt(news == "paid" ? "oe.deleted_was_paid" : "oe.deleted_was_approved",
                                ["name": .string(Figure.isolated(pageName(entry)))])
        // lock: system — what the customer did on the page, noted; no person acts here.
        do {
            try await StoreWriter.updateOffMain(build) { root in try Self.notePortalOnce(&root, line, ref: entry.jobId) }
        } catch {
            // In the log already is written.
            guard error is NothingToWrite || gone else { return false }
        }
        deleteAnswersSaid.insert(key)
        await load(source)
        moveNotices.append(line)
        return true
    }

    /// What was on a page as it came down (`PortalClient.unpublish`): onto its job when that is in the book
    /// (unpublished by hand, or undone meanwhile), else said. The cloud tells it once, so a payment that
    /// couldn't be written is said too, whatever was paid on that page before.
    func heldAsItWentDown(_ entry: PagesToTakeDown.Entry, held: JSONValue, engine: KhaytEngine, build: StoreReader.Build) async {
        if portalToken(entry.jobId) == entry.token,
           let took = await takeInAnswer(entry.jobId, token: entry.token, items: .array([held]), engine: engine, quiet: true),
           !(took.money?.isLost ?? false) { return }
        // The job is in the book: "was deleted" would be wrong.
        if portalRecord(entry.jobId) != nil {
            await sayPaymentNotAdded(entry.jobId, token: entry.token, held: held, build: build)
            return
        }
        _ = await sayDeletedAnswer(entry, page: held, build: build, gone: true)
    }

    /// What was paid on an erased customer's page, onto the job that stays: the payment alone, without the
    /// customer's words. The page is gone, so one that couldn't be written is said.
    func takeErasedPayment(_ id: Order.ID, token: String, held: JSONValue, build: StoreReader.Build) async {
        let done = await recordPortalDepositDetailed(id, items: .array([PortalQuestions.paymentOnly(held)]), token: token, quiet: true)
        if done.isLost { await sayPaymentNotAdded(id, token: token, held: held, build: build) }
    }

    /// A payment that is in no job, said and logged with the job's id: its name may be the customer's.
    private func sayPaymentNotAdded(_ id: Order.ID, token: String, held: JSONValue, build: StoreReader.Build) async {
        guard case .object(let o) = held, case .object(let payment)? = o["payment"], payment["status"] == .string("paid"),
              deleteAnswersSaid.insert(token + "|unwritten").inserted else { return }
        let line = words.callIt("mac.page_payment_not_added", ["job": .string(Figure.isolated(id))])
        // lock: system — what the customer paid on the page, noted; no person acts here.
        _ = try? await StoreWriter.updateOffMain(build) { root in try Self.notePortalOnce(&root, line, ref: id) }
        await load(source)
        moveNotices.append(line)
    }

    /// One line in the activity log, once: a restart before the page came down would write it again.
    nonisolated static func notePortalOnce(_ root: inout [String: JSONValue], _ line: String, ref: String) throws {
        let had = rows(root, "auditLog").contains {
            guard let o = asObject($0) else { return false }
            return o["detail"] == .string(line) && o["ref"] == .string(ref)
        }
        if had { throw NothingToWrite() }
        appendActivity(&root, text: line, ref: ref, root: root, action: "portal", actor: nil)
    }

    /// A full erase: the customer's name leaves the list, their pages still come down.
    func forgetNameOnPages(of customer: String) {
        guard let build = source.build, var list = pagesOnList(build), list.contains(where: { $0.customerId == customer }) else { return }
        for i in list.indices where list[i].customerId == customer { list[i].name = "" }
        // lock: callers — eraseCustomer
        try? PagesToTakeDown.save(list, beside: build.storeURL)
    }

    var pagesShop: String {
        guard case .object(let c)? = settingsDict["cloud"] else { return "|" }
        return (Self.plainString(c["url"]) ?? "") + "|" + (Self.plainString(c["shopId"]) ?? "")
    }

    /// A published job's page, as it is before the job goes.
    func pageToTakeDown(_ id: Order.ID) -> PagesToTakeDown.Entry? {
        guard isPortalPublished(id), let token = portalToken(id), let row = portalRecord(id) else { return nil }
        return pageEntry(row, id: id, token: token)
    }

    /// The jobs whose delete just came in from another device, with a page THIS computer sent last (or still
    /// had to take down): the desktop's `takeDownSyncedDeletes`. Read from the book before and after the write.
    /// Not a job that is only missing (no delete says so), nor a page a job in the book holds now, as one
    /// back from a backup under a new id does.
    nonisolated static func pagesGone(before: [String: JSONValue], after: [String: JSONValue],
                                      me: String) -> [[String: JSONValue]] {
        let left = rows(after, "printLog").compactMap { asObject($0) }
        let ids = Set(left.compactMap { plainString($0["id"]) })
        let tokens = Set(left.compactMap { plainString($0["trackingToken"]) })
        let dead = SyncLosses.tombstoneRevs(after)
        return rows(before, "printLog").compactMap { asObject($0) }.filter { job in
            guard let id = plainString(job["id"]), !ids.contains(id), dead["printLog:" + id] != nil,
                  let token = plainString(job["trackingToken"]), !token.isEmpty, !tokens.contains(token),
                  job["cloudPublished"] == .bool(true) || job[takedownPendingKey] == .bool(true) else { return false }
            return PagePublisher.mark(job)?.id == me
        }
    }

    /// Their pages go on the list, looked at and taken down with the others. Nobody here pressed Delete, so
    /// nothing is said unless the list can't be kept.
    func keepPagesGone(_ jobs: [[String: JSONValue]]) {
        keepPagesToTakeDown(jobs.compactMap { job in
            guard let id = Self.plainString(job["id"]), let token = Self.plainString(job["trackingToken"]) else { return nil }
            return pageEntry(job, id: id, token: token)
        }, quiet: true)
    }

    private func pageEntry(_ row: [String: JSONValue], id: String, token: String) -> PagesToTakeDown.Entry {
        let paid: Bool = { if case .array(let log)? = row["portalPayments"] { return !log.isEmpty }; return false }()
        let project = Self.plainString(row["project"]) ?? ""
        return .init(shop: pagesShop, token: token, jobId: id, name: project.isEmpty ? id : project,
                     wasQuote: Self.plainString(row["status"]) == "quote", hadPayment: paid,
                     customerId: Self.plainString(row["clientId"]))
    }

    /// Kept for `takeDownDeletedPages`. Said once: the page stays up until the cloud can be asked.
    func keepPagesToTakeDown(_ pages: [PagesToTakeDown.Entry], quiet: Bool = false) {
        guard !pages.isEmpty, let build = source.build else { return }
        guard let had = pagesOnList(build) else { moveProblem = words.callIt("mac.delete_portal_kept"); return }
        let new = pages.filter { p in !had.contains { $0.shop == p.shop && $0.token == p.token } }
        do {
            try PagesToTakeDown.save(had + new, beside: build.storeURL)
            if !quiet { moveProblem = words.callIt("mac.delete_page_later") }
        } catch {
            moveProblem = words.callIt("mac.delete_portal_kept")
        }
    }

    /// The pages of deleted jobs, on the customer-records loop: each looked at, then taken down. A look that
    /// fails takes nothing down. `look` and `unpublish` are a test's.
    func takeDownDeletedPages(look: (@MainActor @Sendable () async throws -> JSONValue)? = nil,
                              unpublish: (@MainActor @Sendable (String) async throws -> JSONValue?)? = nil) async {
        guard let build = source.build, let engine, !takingPagesDown else { return }
        let shop = pagesShop
        await owePagesOfReturnedJobs(shop: shop, build: build)
        guard let all = pagesOnList(build) else { return }
        // A job back in the book with its page (a restored backup), or another job's page now: wanted.
        let wanted = Set(all.filter { $0.shop == shop && pageIsWanted($0.token) }.map(\.token))
        if !wanted.isEmpty { forgetPages(wanted, shop: shop, build: build) }
        let due = all.filter { $0.shop == shop && !wanted.contains($0.token) }
        guard !due.isEmpty, portalReachable, cloudRoleCanWrite else { return }
        takingPagesDown = true
        defer { takingPagesDown = false }
        // lock: system — finishing a delete a person confirmed; the pages must come down.
        guard let creds = try? await portalCredentials() else { return }
        let items: JSONValue?
        if let look { items = try? await look() } else {
            items = try? await PortalClient.listPublished(baseUrl: creds.url, shopId: creds.shopId,
                                                          token: creds.token, engine: engine)
        }
        guard let items, case .array = items else { return }
        for was in due {
            // As the list is now: an erase may have taken the name off it.
            guard let entry = pagesOnList(build)?.first(where: { $0.shop == shop && $0.token == was.token }) else { continue }
            // Undone, or another shop's cloud now, while these were out.
            guard pagesShop == shop, !pageIsWanted(entry.token) else { continue }
            if portalToken(entry.jobId) == entry.token {
                // Undone meanwhile: the answer goes on the job, as any other. A payment that couldn't be
                // written there keeps the page up for the next look.
                guard let took = await takeInAnswer(entry.jobId, token: entry.token, items: items, engine: engine, quiet: true),
                      took.money?.isUnwritten != true else { continue }
            } else if let page = PortalQuestions.item(in: items, token: entry.token) {
                guard await sayDeletedAnswer(entry, page: page, build: build, gone: false) else { continue }
            }
            do {
                // Before it goes: a stop in between must not lose it. Still up after all, it is only sent once more.
                rememberDown([entry.token], shop: shop, build: build)
                let held: JSONValue?
                if let unpublish { held = try await unpublish(entry.token) } else {
                    held = try await PortalClient.unpublish(pubToken: entry.token, baseUrl: creds.url, shopId: creds.shopId,
                                                            token: creds.token, engine: engine)
                }
                if let held { await heldAsItWentDown(entry, held: held, engine: engine, build: build) }
                forgetPages([entry.token], shop: shop, build: build)
            } catch {}
        }
    }

    /// Deleted jobs' pages that come down, kept for `owePagesOfReturnedJobs`.
    func rememberDown(_ tokens: [String], shop: String, build: StoreReader.Build) {
        guard !tokens.isEmpty else { return }
        let had = PagesToTakeDown.down(beside: build.storeURL).filter { !($0.shop == shop && tokens.contains($0.token)) }
        let at = StoreWriter.iso(Date())
        // lock: callers — takeDownLinks, takeDownDeletedPages
        try? PagesToTakeDown.save(down: had + tokens.map { .init(shop: shop, token: $0, at: at) }, beside: build.storeURL)
    }

    /// A JOB THAT CAME BACK AS PUBLISHED AFTER ITS PAGE CAME DOWN (Fable, Dec 25): deleted on one computer, the page
    /// taken down here, and the job restored on the first, which never heard of that. Its page is owed again, and
    /// the ordinary look sends it. An Undo here takes the mark off itself, so it is not one of these.
    private func owePagesOfReturnedJobs(shop: String, build: StoreReader.Build) async {
        let down = PagesToTakeDown.down(beside: build.storeURL)
        let tokens = Set(down.filter { $0.shop == shop }.map(\.token))
        guard !tokens.isEmpty, cloudRoleCanWrite, StoreLock.weOwnIt(build) else { return }
        let back = orderRows.compactMap { Self.asObject($0) }.filter {
            $0["cloudPublished"] == .bool(true) && tokens.contains(Self.plainString($0["trackingToken"]) ?? "")
        }
        guard !back.isEmpty else { return }
        var owed: Set<String> = []
        for job in back {
            guard let id = Self.plainString(job["id"]), let token = Self.plainString(job["trackingToken"]) else { continue }
            // lock: system — the customer's page this Mac took down is sent again; no person acts here.
            let wrote = try? await StoreWriter.updateRecordOffMain(build, collection: "printLog", id: id) { r in
                PortalRepublish.Fields(owed: true).apply(to: &r)
            }
            if wrote != nil { owed.insert(token) }
        }
        guard !owed.isEmpty else { return }
        // lock: system — this Mac's own note beside the book.
        try? PagesToTakeDown.save(down: PagesToTakeDown.down(beside: build.storeURL).filter {
            !($0.shop == shop && owed.contains($0.token))
        }, beside: build.storeURL)
        await load(source)
    }

    private func forgetPages(_ tokens: Set<String>, shop: String, build: StoreReader.Build) {
        guard let list = pagesOnList(build) else { return }
        let left = list.filter { !($0.shop == shop && tokens.contains($0.token)) }
        try? PagesToTakeDown.save(left, beside: build.storeURL)
    }
}
