import Foundation
import KhaytCore

/// A phone publishes no customer page itself, so the Mac that takes its change does (Dev Hub, Dec 24;
/// the desktop's `republishMovedPages`). Before this, a payment recorded on the phone was saved here and
/// the customer's page went on asking for the balance.
///
/// Only a page that CHANGED goes up: its text from before the phone's write against its text from after
/// it. A note for the shop alone, or a newer version of the same job, publishes nothing.
enum PhonePages {
    typealias Book = [String: JSONValue]

    /// The published jobs whose page a phone's write can have changed, so the page rule is asked for
    /// these and not for the whole book. Beyond the changed jobs themselves: a changed customer's jobs
    /// (terms, currency, address), and the jobs linked to a changed one by money carried between them.
    static func toCompare(before: Book, after: Book) -> [String] {
        guard case .object(let settings)? = after["settings"], case .object(let cloud)? = settings["cloud"],
              JSSemantics.truthy(cloud["enabled"]), JSSemantics.truthy(cloud["shopId"]) else { return [] }
        let old = byId(before, "printLog"), new = byId(after, "printLog")
        let changed = Set(new.keys.filter { new[$0] != old[$0] }).union(old.keys.filter { new[$0] == nil })
        let oldClients = byId(before, "clients"), newClients = byId(after, "clients")
        let clients = Set(newClients.keys.filter { newClients[$0] != oldClients[$0] })
            .union(oldClients.keys.filter { newClients[$0] == nil })
        if changed.isEmpty && clients.isEmpty { return [] }
        let carrying = changed.union(changed.flatMap { [carriedFrom(old[$0]), carriedFrom(new[$0])].compactMap { $0 } })
        return new.filter { id, job in
            guard JSSemantics.truthy(job["cloudPublished"]), JSSemantics.truthy(job["trackingToken"]) else { return false }
            if carrying.contains(id) { return true }
            if let from = carriedFrom(job), carrying.contains(from) { return true }
            if case .string(let client)? = job["clientId"], clients.contains(client) { return true }
            return false
        }.keys.sorted()
    }

    private static func byId(_ book: Book, _ collection: String) -> [String: Book] {
        guard case .array(let rows)? = book[collection] else { return [:] }
        var out: [String: Book] = [:]
        for case .object(var row) in rows {
            // Who published the page last is no change to the page.
            row.removeValue(forKey: PagePublisher.key)
            if case .string(let id)? = row["id"] { out[id] = row }
        }
        return out
    }

    private static func carriedFrom(_ job: Book?) -> String? {
        guard case .object(let carry)? = job?["carriedFrom"], case .string(let id)? = carry["jobId"] else { return nil }
        return id
    }
}

extension Shop {
    /// Publishes again each page a phone's write changed, after that write. The phone is answered without
    /// waiting for the cloud; one write's pages follow the last one's. Each goes up from the book as it is
    /// then, so a later change is never put back. Quiet: nobody at this Mac asked. A failure is kept on
    /// the job and tried again like any other (`PortalRepublish`).
    func republishMovedPages(before: [String: JSONValue], after: [String: JSONValue]) {
        guard cloudRoleCanWrite, let book = source.build?.storeURL else { return }
        let earlier = phonePages
        phonePages = Task { [weak self] in
            await earlier?.value
            for id in await Task.detached(operation: { PhonePages.toCompare(before: before, after: after) }).value {
                guard let self, self.source.build?.storeURL == book else { return }
                if await self.pageMoved(id, before: before, after: after) {
                    guard let job = self.portalRecord(id) else { continue }
                    if let build = self.source.build { self.readPageWaits(build) }
                    if self.pageTurn(job, key: Self.owedPageKey(id), nowMs: Self.nowMs(Date())) {
                        await self.republishPortalIfPublished(id, quiet: true)
                    } else {
                        await self.owePage(id)
                        // Owed from here: the 5 minutes run from the phone's write, not from the next look.
                        if let owed = self.portalRecord(id) {
                            _ = self.pageTurn(owed, key: Self.owedPageKey(id), nowMs: Self.nowMs(Date()))
                        }
                    }
                }
            }
        }
    }

    /// Is this job's page, as published from `after`, another one than from `before`? Both are built for
    /// the same moment. A page that can't be built counts as changed: publishing it keeps the failure.
    private func pageMoved(_ id: Order.ID, before: [String: JSONValue], after: [String: JSONValue]) async -> Bool {
        let now = Date()
        do {
            guard let page = try await portalPage(id, in: after, now: now) else { return false }
            return try await portalPage(id, in: before, now: now) != page
        } catch {
            return true
        }
    }

    private func portalPage(_ id: Order.ID, in book: [String: JSONValue], now: Date) async throws -> PortalRefresh? {
        let orders = Self.rows(book, "printLog")
        guard let raw = orders.first(where: { Self.recordId($0) == id }), case .object(let settings)? = book["settings"]
        else { return nil }
        return try await portalPage(raw, settings: settings, clients: Self.rows(book, "clients"), orders: orders, now: now)
    }

    /// The page a job is published as (`lib/portal-refresh.js requestFor`), or nil when it isn't published.
    func portalPage(_ job: JSONValue, settings: [String: JSONValue], clients: [JSONValue],
                    orders: [JSONValue], now: Date) async throws -> PortalRefresh? {
        guard let engine else { return nil }
        return try await engine.portalRefresh(
            order: job, settings: settings, clients: clients,
            shopName: Self.plainString(settings["bizEn"]) ?? Self.plainString(settings["bizAr"]) ?? "Khayt",
            shopAddress: Self.plainString(settings["addrEn"]) ?? Self.plainString(settings["addrAr"]) ?? "",
            stages: portalStages, orders: orders, today: Self.localDay(now), now: now)
    }
}
