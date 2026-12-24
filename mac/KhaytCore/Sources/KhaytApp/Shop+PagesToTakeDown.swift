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
    }

    static func url(beside storeURL: URL) -> URL {
        storeURL.deletingLastPathComponent().appending(path: fileName)
    }

    static func load(beside storeURL: URL) -> [Entry] {
        guard let data = try? Data(contentsOf: url(beside: storeURL)) else { return [] }
        return (try? JSONDecoder().decode([Entry].self, from: data)) ?? []
    }

    static func save(_ entries: [Entry], beside storeURL: URL) throws {
        let enc = JSONEncoder()
        enc.outputFormatting = [.sortedKeys]
        try PrivateFile.write(try enc.encode(entries), to: url(beside: storeURL))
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

    var pagesShop: String {
        guard case .object(let c)? = settingsDict["cloud"] else { return "|" }
        return (Self.plainString(c["url"]) ?? "") + "|" + (Self.plainString(c["shopId"]) ?? "")
    }

    /// A published job's page, as it is before the job goes.
    func pageToTakeDown(_ id: Order.ID) -> PagesToTakeDown.Entry? {
        guard isPortalPublished(id), let token = portalToken(id), let row = portalRecord(id) else { return nil }
        let paid: Bool = { if case .array(let log)? = row["portalPayments"] { return !log.isEmpty }; return false }()
        let project = Self.plainString(row["project"]) ?? ""
        return .init(shop: pagesShop, token: token, jobId: id, name: project.isEmpty ? id : project,
                     wasQuote: Self.plainString(row["status"]) == "quote", hadPayment: paid)
    }

    /// Kept for `takeDownDeletedPages`. Said once: the page stays up until the cloud can be asked.
    func keepPagesToTakeDown(_ pages: [PagesToTakeDown.Entry]) {
        guard !pages.isEmpty, let build = source.build else { return }
        let had = PagesToTakeDown.load(beside: build.storeURL)
        let new = pages.filter { p in !had.contains { $0.shop == p.shop && $0.token == p.token } }
        do {
            try PagesToTakeDown.save(had + new, beside: build.storeURL)
            moveProblem = words.callIt("mac.delete_page_later")
        } catch {
            moveProblem = words.callIt("mac.delete_portal_kept")
        }
    }

    /// The pages of deleted jobs, on the customer-records loop: each looked at, then taken down. A look that
    /// fails takes nothing down. `look` and `unpublish` are a test's.
    func takeDownDeletedPages(look: (@MainActor @Sendable () async throws -> JSONValue)? = nil,
                              unpublish: (@MainActor @Sendable (String) async throws -> Void)? = nil) async {
        guard let build = source.build, let engine, !takingPagesDown else { return }
        let shop = pagesShop
        let all = PagesToTakeDown.load(beside: build.storeURL)
        // A job back in the book with its page (a restored backup): that page is wanted.
        let wanted = Set(all.filter { e in
            e.shop == shop && isPortalPublished(e.jobId) && portalToken(e.jobId) == e.token
        }.map(\.token))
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
        for entry in due {
            // Undone, or another shop's cloud now, while these were out.
            guard pagesShop == shop, !(isPortalPublished(entry.jobId) && portalToken(entry.jobId) == entry.token) else { continue }
            if portalToken(entry.jobId) == entry.token {
                // Undone meanwhile: the answer goes on the job, as any other.
                guard await takeInAnswer(entry.jobId, token: entry.token, items: items, engine: engine, quiet: true) != nil else { continue }
            } else if let page = PortalQuestions.item(in: items, token: entry.token), let news = PagesToTakeDown.news(entry, page: page) {
                let key = entry.token + "|" + news
                if !deleteAnswersSaid.contains(key) {
                    let line = words.callIt(news == "paid" ? "mac.deleted_was_paid" : "mac.deleted_was_approved",
                                            ["name": .string(Figure.isolated(entry.name))])
                    // In the activity log first, where it stays: the notice may pass with nobody at the Mac.
                    // Not written, the page stays up for the next look.
                    let wrote: Void? = try? await StoreWriter.updateOffMain(build) { root in
                        Self.appendActivity(&root, text: line, ref: entry.jobId, root: root, action: "portal", actor: nil)
                    }
                    guard wrote != nil else { continue }
                    deleteAnswersSaid.insert(key)
                    await load(source)
                    moveNotices.append(line)
                }
            }
            do {
                if let unpublish { try await unpublish(entry.token) } else {
                    try await PortalClient.unpublish(pubToken: entry.token, baseUrl: creds.url, shopId: creds.shopId,
                                                     token: creds.token, engine: engine)
                }
                forgetPages([entry.token], shop: shop, build: build)
            } catch {}
        }
    }

    private func forgetPages(_ tokens: Set<String>, shop: String, build: StoreReader.Build) {
        let left = PagesToTakeDown.load(beside: build.storeURL).filter { !($0.shop == shop && tokens.contains($0.token)) }
        try? PagesToTakeDown.save(left, beside: build.storeURL)
    }
}
