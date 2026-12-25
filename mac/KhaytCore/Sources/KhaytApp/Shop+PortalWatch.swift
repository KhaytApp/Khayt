import Foundation
import AppKit
import KhaytCore

/// "Check portal", on its own: what customers did with the links this shop
/// published, read when the app comes to the front and every fifteen minutes.
///
/// ── WHY ────────────────────────────────────────────────────────────────────
///
/// A customer's approval and their deposit reached the book only when somebody
/// opened the job's link sheet and pressed "Check response". A quote approved
/// on Sunday sat as a quote until Tuesday, and its deposit was typed in by hand
/// beside a sheet that already said it was paid.
///
/// ── WHAT IT COSTS THE CLOUD ────────────────────────────────────────────────
///
/// One `GET /v1/shops/{id}/published` per look, whatever the number of jobs —
/// the list carries every link's answer and payment, and each job is matched
/// in it (`responseFor`). That owner route sits in no rate-limit bucket
/// (khayt-cloud docs/api-contract.md, Rate limiting); a 429 all the same holds
/// the timer off for an hour. Coming to the front looks at most once a
/// minute, and nothing is asked when no published job is waiting on anything.
///
/// ── WHAT IT DOES WITH THE ANSWER ──────────────────────────────────────────
///
/// Exactly what "Check response" does, job by job: a payment is recorded once
/// (`recordPortalDeposit`), and an approval moves a quote to Pending through
/// `moveJob` — only when the person at this Mac may move jobs, since a move is
/// theirs to make and a locked Mac leaves the quote for them to see.
extension Shop {

    static let portalWatchEvery: Duration = .seconds(15 * 60)
    /// Coming to the front looks again only after this long.
    static let portalWatchMinGap: TimeInterval = 60
    /// After the cloud says "too many".
    static let portalWatchBackOff: TimeInterval = 60 * 60

    func startWatchingPortal() {
        guard portalWatchTask == nil else { return }
        portalWatchTask = Task { [weak self] in
            // Not in the first seconds of a launch, which has enough to read.
            try? await Task.sleep(for: .seconds(20))
            while !Task.isCancelled {
                await self?.checkPortalNow()
                try? await Task.sleep(for: Self.portalWatchEvery)
            }
        }
        if portalWatchObserver == nil {
            portalWatchObserver = NotificationCenter.default.addObserver(
                forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    Task { await self.checkPortalNow() }
                }
            }
        }
    }

    func stopWatchingPortal() {
        portalWatchTask?.cancel()
        portalWatchTask = nil
        phonePageLook?.cancel()
        phonePageLook = nil
        mergedPages?.cancel()
        mergedPages = nil
        if let token = portalWatchObserver { NotificationCenter.default.removeObserver(token) }
        portalWatchObserver = nil
    }

    /// The published jobs worth asking about, with their tokens: a quote
    /// (waiting on an answer), or a job that asked for a deposit the portal has
    /// not yet paid onto it. A void, or a page coming down, is not asked about.
    nonisolated static func portalJobsToWatch(_ jobs: [JSONValue]) -> [(id: String, token: String)] {
        jobs.compactMap { row in
            guard case .object(let o) = row, o["cloudPublished"] == .bool(true),
                  o[takedownPendingKey] != .bool(true), o["voidedAt"] == nil || o["voidedAt"] == .null,
                  case .string(let id)? = o["id"], case .string(let token)? = o["trackingToken"],
                  !token.isEmpty else { return nil }
            let status = plainString(o["status"]) ?? ""
            var depositAsked = false
            if case .number(let d)? = o["cloudDeposit"], d > 0 { depositAsked = true }
            var depositIn = false
            if case .array(let paid)? = o["portalPayments"], !paid.isEmpty { depositIn = true }
            guard status == "quote" || (depositAsked && !depositIn) else { return nil }
            return (id, token)
        }
    }

    /// One look at the portal for every job waiting on it.
    func checkPortalNow(now: Date = Date()) async {
        guard !portalWatchBusy, let engine, source.build != nil, portalReachable else { return }
        if let notBefore = portalWatchNotBefore, now < notBefore { return }
        if let last = portalWatchedAt, now.timeIntervalSince(last) < Self.portalWatchMinGap { return }
        // BUSY BEFORE THE FIRST AWAIT (#3067 review 4): a timer tick and
        // didBecomeActive each passing the guard above would run two looks,
        // two drains, two PUTs per owed job and a refusal counted twice.
        portalWatchBusy = true
        defer { portalWatchBusy = false }
        portalWatchedAt = now
        let waiting = Self.portalJobsToWatch(orderRows)
        // The customer's answers and payments first; republishing waits
        // behind them, never in front.
        if !waiting.isEmpty {
            // lock: system — the customer's own answer and their provider's payment, read back; no person acts here.
            let items: JSONValue
            do {
                let creds = try await portalCredentials()
                items = try await PortalClient.listPublished(baseUrl: creds.url, shopId: creds.shopId,
                                                             token: creds.token, engine: engine)
            } catch {
                if case PortalClient.Failure.owner(let said)? = error as? PortalClient.Failure, said.code == "rate" {
                    portalWatchNotBefore = now.addingTimeInterval(Self.portalWatchBackOff)
                    return   // the cloud asked us to wait: no republishing either
                }
                // Quietly: the next look tries again, and the sheet's button says why.
                await drainPortalRepublish(now: now)
                return
            }
            await answerWaiting(waiting, items: items, engine: engine)
        }
        await drainPortalRepublish(now: now)
    }

    /// What the portal says about each waiting job: a deposit paid, a quote
    /// approved.
    private func answerWaiting(_ waiting: [(id: String, token: String)], items: JSONValue,
                               engine: KhaytEngine) async {
        for job in waiting {
            _ = await takeInAnswer(job.id, token: job.token, items: items, engine: engine, quiet: true)
        }
    }

    /// One job's answer, taken in: a payment recorded once, an approved quote
    /// moved on. Nil when the job or the rule is not there to ask.
    func takeInAnswer(_ id: Order.ID, token: String, items: JSONValue, engine: KhaytEngine,
                      quiet: Bool) async -> (said: KhaytEngine.PortalResponse, money: PortalDepositDone?)? {
        // lock: system — the customer's own answer and their provider's payment, read back; no person acts here.
        let job = (id: id, token: token)
        guard let raw = portalRecord(job.id),
              let said = try? await portalAnswer(items, token: job.token, order: raw, engine: engine)
        else { return nil }
        await noteHeldApproval(job.id, said, engine: engine)
        var money: PortalDepositDone?
        if said.paid { money = await recordPortalDepositDetailed(job.id, items: items, token: job.token, quiet: quiet) }
        if said.advance, cloudRoleCanWrite, lockAllows("orders", "edit") {
            let kept = moveNotices
            // The customer's answer moved it, not whoever is at this Mac.
            await moveJob(job.id, to: .pending, byPersonHere: false, numberFor: .customerAccepted)
            if orders.first(where: { $0.id == job.id })?.status == "pending" {
                moveNotices = kept + [words.callIt("cloud.portal_approved_advanced")]
            }
        }
        return (said, money)
    }

    /// The shared rule's answer about one job's page, with the shop's settings
    /// and the job's customer, so that an approval is held to the price they saw.
    func portalAnswer(_ items: JSONValue, token: String, order: [String: JSONValue],
                      engine: KhaytEngine) async throws -> KhaytEngine.PortalResponse {
        let customer: [JSONValue]
        if case .string(let id)? = order["clientId"], !id.isEmpty {
            customer = clientRows.filter { Self.recordId($0) == id }
        } else { customer = [] }
        return try await engine.portalResponse(items: items, pubToken: token, order: .object(order),
                                               settings: settingsDict, clients: customer, today: Self.localDay())
    }

    /// Remember that a customer's approval waits on the shop, for the job's
    /// page and Today. In memory only: every look works it out again (the
    /// first one twenty seconds after launch), and a mark on the job would be
    /// an edit of it on every device.
    func noteHeldApproval(_ id: Order.ID, _ said: KhaytEngine.PortalResponse, engine: KhaytEngine) async {
        var key: String?
        if let held = said.held, !held.isEmpty {
            key = (try? await engine.portalResponseLine(said, advanced: false))?.key
        }
        if heldApprovals[id] != key { heldApprovals[id] = key }
    }

    /// The sentence for a quote whose approval waits; nil once it is no longer
    /// a quote.
    func heldApprovalLine(_ id: Order.ID) -> String? {
        guard let key = heldApprovals[id], let row = portalRecord(id), Self.plainString(row["status"]) == "quote",
              row["voidedAt"] == nil || row["voidedAt"] == .null else { return nil }
        return words.callIt(key)
    }
}
