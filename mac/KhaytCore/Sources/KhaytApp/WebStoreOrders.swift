import Foundation
import KhaytCore

/// One web-store order that became a job, for the notice and the sheet.
struct WebStoreArrival: Identifiable, Equatable, Sendable {
    /// The cloud's queue item it came from.
    let intakeId: String
    /// The platform's own reference, `medusa:#1042`.
    let reference: String
    let jobId: String
    let customer: String
    /// Made by the automatic pass, not by a button.
    let automatic: Bool

    var id: String { intakeId + "→" + jobId }
}

/// The web store's orders, both ways, with nobody pressing a button.
///
/// ── IN ─────────────────────────────────────────────────────────────────────
///
/// A paid order placed on the shop's storefront reaches Khayt Cloud's intake
/// queue within seconds (the Medusa subscriber, or a platform's own webhook,
/// POSTs it to `/import/{platform}`). Until this, it then sat there until
/// somebody opened Online orders and pressed a button — and a shop that sells
/// online does not open that sheet between customers.
///
/// Now this Mac looks every couple of minutes and records each PAID web-store
/// order itself, through exactly the write the button uses
/// (`writeOnlineOrder`): the job, the customer, the shelf and the payment.
/// What is not certainly a paid web-store order — a typed request, a Salla
/// cash-on-delivery order, one with no reference of its own — is left for a
/// person, and the sheet says why. `lib/webstore-order.js` decides.
///
/// ── NEVER TWICE ────────────────────────────────────────────────────────────
///
/// The write asks, inside the book's write chain, whether the book already
/// holds this platform order (by its reference) or this queue item. So a pass
/// that recorded an order and then failed to drain it simply drains it next
/// time, and two passes that overlap cannot make two jobs.
///
/// ── OUT ────────────────────────────────────────────────────────────────────
///
/// Khayt Cloud has no route for a job's progress yet. `WebStoreStatusPublisher`
/// is the Mac half against the contract in
/// docs/handoffs/webstore-order-status.md, and it goes quiet on the 404 a
/// cloud without the route answers — as the quote sheet did before its route
/// shipped.
@MainActor
extension Shop {

    /// How long after a book opens before the first look, and how often after.
    static let webStoreFirst: Duration = .seconds(20)
    static let webStoreEvery: Duration = .seconds(120)

    func startWatchingWebStoreOrders() {
        guard webStoreOrdersTask == nil else { return }
        webStoreOrdersTask = Task { [weak self] in
            try? await Task.sleep(for: Shop.webStoreFirst)
            while !Task.isCancelled {
                await self?.recordPaidWebStoreOrders()
                await self?.publishWebStoreStatuses()
                try? await Task.sleep(for: Shop.webStoreEvery)
            }
        }
    }

    func stopWatchingWebStoreOrders() {
        webStoreOrdersTask?.cancel()
        webStoreOrdersTask = nil
    }

    // MARK: - In

    /// Record every paid web-store order waiting in the queue. Returns how
    /// many became jobs on this pass.
    ///
    /// Only on the Mac holding the book: another machine that has it open
    /// read-only must not write, and would be refused if it tried.
    @discardableResult
    func recordPaidWebStoreOrders(fetch: CloudIntake.Fetch? = nil) async -> Int {
        // lock: system — automatic: the web-store pass the owner switched on,
        // run on a timer, never a person's click.
        guard case .store(let build) = source, cloudConnected, let engine,
              StoreLock.weOwnIt(build), !webStoreAutoBusy else { return 0 }
        webStoreAutoBusy = true
        defer { webStoreAutoBusy = false }

        let items: [CloudIntake.Item]
        do {
            let connection = try CloudReader.connection(settingsDict)
            let token = try await Secrets.open(connection.storedToken, for: build)
            guard !token.isEmpty else { return 0 }
            items = try await CloudIntake.list(connection, token: token,
                                               fetch: fetch ?? Self.webStoreNetwork)
        } catch CloudIntake.Failure.notConnected {
            quoteRequestsWaiting = 0
            return 0
        } catch {
            webStoreAutoProblem = (error as? LocalizedError)?.errorDescription
                ?? ErrorText.plain(error)
            return 0
        }
        webStoreAutoProblem = nil
        noteQuoteRequests(items)

        var made = 0
        var changed = false
        // Never a request that carries a file: draining it would delete the
        // file on the cloud, and only the button downloads it first.
        // Nor a quote-form request: a visitor's request is the shop's to
        // answer, never recorded by itself.
        for item in items where !webStoreGaveUp.contains(item.id) && item.file == nil && !item.isQuoteForm {
            // Read against the shelf as it is NOW — a previous order on this
            // pass may just have taken the last one.
            guard let order = try? await Self.onlineOrder(
                item, products: productRows, stock: Self.stockCounts(settingsDict), engine: engine),
                  let decision = order.decision, decision.auto else { continue }

            switch await writeOnlineOrder(order, paid: decision.paid) {
            case .failure(let problem):
                // Once per session. A write that fails will fail the same way
                // in two minutes, and the button is still there.
                webStoreGaveUp.insert(item.id)
                webStoreAutoProblem = problem.sentence
                continue
            case .success(.alreadyThere):
                break
            case .success(.made(let jobId, _, _, _)):
                made += 1
                webStoreArrived.append(WebStoreArrival(
                    intakeId: item.id, reference: item.reference, jobId: jobId,
                    customer: order.customer, automatic: true))
            }
            changed = true
            // Recorded, or found recorded: now it may leave the queue. A drain
            // that fails is tried again on the next pass, which finds the job
            // already in the book and writes nothing.
            if let problem = await drainOnlineOrder(order, fetch: fetch) {
                webStoreAutoProblem = problem
            }
            // The shelf and the catalogue the next order is read against.
            await load(source)
        }
        // QUOTE-FORM REQUESTS, only when the shop asked for them to come in by
        // themselves (Settings › Online, this Mac). Each becomes an unnumbered
        // QUOTE — never an order, never paid — so nothing is agreed or owed
        // until the shop sends it. A file is downloaded and filed before the
        // drain, as the button does; a file the cloud lost stays for a person.
        if Self.quoteAutoImport {
            var quotesIn = 0
            for item in items where item.isQuoteForm && !webStoreGaveUp.contains(item.id)
                && !quoteFormsInFlight.contains(item.id) {
                guard let order = try? await Self.onlineOrder(
                    item, products: productRows, stock: Self.stockCounts(settingsDict), engine: engine) else { continue }
                var jobId: String?
                if let meta = item.file {
                    switch await importQuoteForm(order, meta: meta, fetch: fetch) {
                    case .failure(let problem):
                        webStoreGaveUp.insert(item.id)
                        if case .refused(.missingEarly, _) = problem { quoteFilesMissing.insert(item.id) }
                        if !problem.said.isEmpty { webStoreAutoProblem = problem.said }
                        continue
                    case .success(let result):
                        if !result.webhooks.isEmpty { await fire(result.webhooks) }
                        if case .made(let id, _, _, _)? = result.recorded { jobId = id }
                        if let problem = result.drainProblem { webStoreAutoProblem = problem }
                    }
                } else {
                    switch await writeOnlineOrder(order, paid: false) {
                    case .failure(let problem):
                        webStoreGaveUp.insert(item.id)
                        webStoreAutoProblem = problem.sentence
                        continue
                    case .success(.alreadyThere):
                        break
                    case .success(.made(let id, _, _, _)):
                        jobId = id
                    }
                    if let problem = await drainOnlineOrder(order, fetch: fetch) {
                        webStoreAutoProblem = problem
                    }
                }
                if let jobId {
                    made += 1
                    quotesIn += 1
                    webStoreArrived.append(WebStoreArrival(
                        intakeId: item.id, reference: item.reference, jobId: jobId,
                        customer: order.customer, automatic: true))
                }
                changed = true
                await load(source)
            }
            quoteRequestsWaiting = max(0, quoteRequestsWaiting - quotesIn)
        }
        if changed, showingOnlineOrders { await readOnlineOrders(fetch: fetch) }
        return made
    }

    /// Quote-form requests come in as quotes by themselves — a choice made
    /// per Mac, since only the Mac holding the book runs the pass.
    nonisolated static let quoteAutoImportKey = "quoteForm.autoImport"
    nonisolated static var quoteAutoImport: Bool {
        UserDefaults.standard.bool(forKey: quoteAutoImportKey)
    }

    private static let webStoreNetwork: CloudIntake.Fetch = { request in
        try await CloudReader.session.data(for: request)
    }

    /// The web-store jobs in the book, newest first — what the Online orders
    /// sheet shows as "became jobs". Read from the book, so it survives a
    /// restart and includes what another Mac or the desktop recorded.
    func webStoreJobs(limit: Int = 8) -> [WebStoreJob] {
        let rows = orderRows.compactMap { row -> WebStoreJob? in
            guard case .object(let o) = row,
                  let id = Self.plainString(o["id"]),
                  let ref = Self.plainString(o["sourceOrderId"]), !ref.isEmpty else { return nil }
            let paid = Self.plainString(o["paymentStatus"]) == "paid"
            return WebStoreJob(
                jobId: id, reference: ref,
                project: Self.plainString(o["project"]) ?? "",
                customer: Self.plainString(o["client"]) ?? "",
                status: Self.plainString(o["status"]) ?? "",
                shipped: Self.plainString(o["shippedAt"]) != nil,
                delivered: Self.plainString(o["deliveredAt"]) != nil,
                paid: paid,
                needsPrice: PartFigures.priceNeeded(row) != nil,
                at: Self.plainString(o["timestamp"]) ?? Self.plainString(o["date"]) ?? "")
        }
        return Array(rows.sorted { $0.at > $1.at }.prefix(limit))
    }

    struct WebStoreJob: Identifiable, Equatable, Sendable {
        let jobId: String
        let reference: String
        let project: String
        let customer: String
        let status: String
        let shipped: Bool
        let delivered: Bool
        let paid: Bool
        /// Nobody has set its price (`Order.needsPrice`).
        let needsPrice: Bool
        let at: String
        var id: String { jobId }

        /// The stage a person reads, as the board names it.
        var stage: Stage? {
            if delivered { return .delivered }
            if shipped { return .shipped }
            return Stage(rawValue: status)
        }
    }

    /// The arrival banner: how many came in by themselves, and how many of those wait for a price.
    func webStoreArrivedText(_ arrived: [WebStoreArrival]) -> String {
        let ids = Set(arrived.map(\.jobId))
        let waiting = orderRows.filter { row in
            Self.recordId(row).map(ids.contains) == true && PartFigures.priceNeeded(row) != nil
        }.count
        return [words.callIt("mac.webstore_arrived", ["n": .number(Double(arrived.count))]),
                waiting == 0 ? "" : words.callIt("mac.webstore_price_to_set", ["n": .number(Double(waiting))])]
            .filter { !$0.isEmpty }.joined(separator: " \u{00B7} ")
    }

    // MARK: - Out

    /// Tell the store where each web-store job has got to — what changed
    /// since it was last told.
    ///
    /// `sent` is this Mac's memory of what it delivered, per shop. Losing it
    /// costs a resend of every unfinished order's state, which is harmless:
    /// each update is a STATE, and the store applies it idempotently.
    func publishWebStoreStatuses(fetch: CloudIntake.Fetch? = nil,
                                 memory: UserDefaults = .standard) async {
        guard let build = source.build, cloudConnected, let engine,
              !webStoreStatusNotOffered else { return }
        do {
            let connection = try CloudReader.connection(settingsDict)
            let key = Self.webStoreSentKey(connection.shopId)
            var sent = (memory.dictionary(forKey: key) as? [String: String]) ?? [:]
            // Finished business older than a month is not news.
            let notBefore = StoreWriter.iso(Date().addingTimeInterval(-30 * 86_400))
            let owed = try await engine.webStoreStatusesOwed(printLog: orderRows, sent: sent,
                                                             notBefore: notBefore)
            guard !owed.isEmpty else { return }
            let token = try await Secrets.open(connection.storedToken, for: build)
            guard !token.isEmpty else { return }
            try await WebStoreStatusPublisher.publish(connection, token: token, updates: owed,
                                                      fetch: fetch ?? Self.webStoreNetwork)
            for update in owed {
                sent[update.ref] = try await engine.webStoreFingerprint(update)
            }
            memory.set(sent, forKey: key)
            webStoreStatusSaid = words.callIt("mac.webstore_status_sent",
                                              ["n": .number(Double(owed.count))])
        } catch CloudReader.Failure.notConnected {
            webStoreStatusSaid = nil
        } catch WebStoreStatusPublisher.Failure.notOffered {
            // Khayt Cloud has not shipped the route. Expected until it does;
            // said once on the sheet, not raised.
            webStoreStatusNotOffered = true
            webStoreStatusSaid = words.callIt("mac.webstore_status_not_offered")
        } catch {
            webStoreStatusSaid = words.callIt("mac.webstore_status_failed") + " "
                + (ErrorText.plain(error))
        }
    }

    static func webStoreSentKey(_ shopId: String) -> String {
        "khayt.webStoreStatusSent." + shopId
    }
}

/// Sending a job's progress to Khayt Cloud, for the store to pick up.
///
/// `POST /v1/shops/{shopId}/order-status` with `{ updates: [...] }` — the
/// contract in docs/handoffs/webstore-order-status.md, which Khayt Cloud has
/// not built yet. Built on `CloudReader.request` for the `x-delta-capable`
/// header every route records (see `CloudIntake`).
@MainActor
enum WebStoreStatusPublisher {
    enum Failure: Error, LocalizedError, Equatable {
        case unauthorised
        case readOnly
        /// The cloud has no such route yet. Expected; said quietly.
        case notOffered
        case http(Int, String)

        var errorDescription: String? {
            switch self {
            case .unauthorised: "Khayt Cloud did not accept this shop's token."
            case .readOnly: "This sign-in can read this shop but not update its orders."
            case .notOffered: "Khayt Cloud does not take order statuses yet."
            case .http(let code, let body):
                "Khayt Cloud answered \(code)" + (body.isEmpty ? "" : ": \(body)")
            }
        }
    }

    private struct Body: Encodable { let updates: [KhaytEngine.WebStoreStatus] }

    static func publish(_ connection: CloudReader.Connection, token: String,
                        updates: [KhaytEngine.WebStoreStatus],
                        fetch: CloudIntake.Fetch) async throws {
        var request = try CloudReader.request(connection, token: token, method: "POST",
                                              tail: "/order-status")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(Body(updates: updates))
        let (data, response) = try await fetch(request)
        switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
        case 200, 204: return
        case 401: throw Failure.unauthorised
        case 403: throw Failure.readOnly
        case 404, 405: throw Failure.notOffered
        case let code: throw Failure.http(code, CloudWriter.said(data))
        }
    }
}
