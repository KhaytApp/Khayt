import Foundation
import os
import KhaytCore

/// Integrations sent from this Mac: texts through the shop's SMS provider,
/// webhook deliveries with their log and retries, paid invoices pushed to the
/// accounting system, and the shop's own scheduled KPI email.
///
/// ── THE RULES ARE SHARED, THE SENDING IS HERE ─────────────────────────────
///
/// Each of these the desktop has done for a long time, from the same book.
/// What is decided — which request a provider gets, when an invoice is owed a
/// push, when the digest is due and what it says, how a failed delivery is
/// retried — is `lib/` (`sms-request.js`, `accounting-push.js`,
/// `email-digest.js`, `webhook-bus.js`), asked through `KhaytEngine`. This file
/// opens the sealed secrets at the point of use, posts, and writes down what
/// happened, in the fields the desktop writes.
///
/// ── NEVER TWICE, NEVER ON THE MAIN THREAD ─────────────────────────────────
///
/// Every send goes through `WebhookClient.post` (Network.framework, off the
/// main thread, both SSRF guards, no redirects) and is held in an in-flight
/// set for as long as it is out, so a second click or an overlapping pass
/// cannot send it again. What records a send — `accountingPushedAt`, the
/// digest's `lastSentDate`, the delivery log — is what stops the next pass
/// and the other app from sending it again.
///
/// ── OFF UNTIL SWITCHED ON ─────────────────────────────────────────────────
///
/// Nothing here sends unless the book's own switch is on: a provider other
/// than `none`, `webhooks.enabled`, `eventWebhooks.enabled`,
/// `accountingSync.enabled`, `emailDigest.enabled`. Every one defaults off.
/// And only on the Mac HOLDING the book: another machine with it open
/// read-only must not send for it.
@MainActor
extension Shop {

    // MARK: - The pass

    static let integrationsFirst: Duration = .seconds(45)
    static let integrationsEvery: Duration = .seconds(300)

    func startIntegrationsPass() {
        guard integrationsTask == nil else { return }
        integrationsTask = Task { [weak self] in
            try? await Task.sleep(for: Shop.integrationsFirst)
            while !Task.isCancelled {
                await self?.runIntegrationsPass()
                try? await Task.sleep(for: Shop.integrationsEvery)
            }
        }
    }

    func stopIntegrationsPass() {
        integrationsTask?.cancel()
        integrationsTask = nil
    }

    /// What is due now, in one pass. Quiet: a background send that fails is
    /// written to its own record (the delivery log, the order, nothing for the
    /// digest — it is tried again next hour), never thrown at whatever the
    /// shop is doing on screen.
    func runIntegrationsPass() async {
        guard let build = source.build, StoreLock.weOwnIt(build) else { return }
        await retryDueWebhooks()
        await drainOwedMessages()
        await retryDueConnectorEvents()
        await refreshConnectors()
        await tendWaitingNumbers()
        await retryFailedAccountingPushes()
        await sendDigestIfDue()
    }

    /// The book's writes in this file go through here: one read-modify-write
    /// of the settings block, on the book as it is on disk.
    private func updateSettingsOnDisk(_ change: @escaping (inout [String: JSONValue]) async throws -> Void) async -> Bool {
        guard let build = source.build else { return false }
        do {
            // lock: callers — recordWebhookAttempts, dropWebhookRetries, sendDigestIfDue, drainOwedMessages
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                var settings = Self.settings(root)
                try await change(&settings)
                root["settings"] = .object(settings)
            }
            await load(source)
            return true
        } catch {
            return false
        }
    }

    // MARK: - Webhooks: sending, the log and retries

    /// One attempt at one delivery, and what came of it. The secret is opened
    /// here and goes into the signature and nowhere else.
    struct WebhookTry: Sendable {
        let delivery: KhaytEngine.WebhookDelivery
        let status: Int?
        let error: String?
        /// Not sent: "Make no internet calls" refused it. Not a failure —
        /// no try is used and its 48 h does not start (`recordWebhookAttempts`).
        /// `error` then says the switch is on, for the resend and test buttons.
        var blocked = false
        var ok: Bool { !blocked && error == nil && status.map { (200..<300).contains($0) } == true }
    }

    func attemptWebhook(_ one: KhaytEngine.WebhookDelivery) async -> WebhookTry {
        guard let engine else { return WebhookTry(delivery: one, status: nil, error: words.callIt("mac.move_no_engine")) }
        guard let url = URL(string: one.url) else {
            return WebhookTry(delivery: one, status: nil, error: words.callIt("mac.webhook_bad_url"))
        }
        guard !webhookInFlight.contains(one.deliveryId) else {
            return WebhookTry(delivery: one, status: nil, error: words.callIt("mac.hook_in_flight"))
        }
        // ASKED BEFORE SENDING (#2907 read): refused by the gate, `deliver`
        // threw and the refusal was recorded as a failed try — a move made
        // with the switch on started the 48 h at the move and used a try.
        guard outboundGate.verdict(.webhooks).allowed else {
            // The switch's own sentence, for the resend and test buttons.
            return WebhookTry(delivery: one, status: nil, error: words.callIt("mac.net_row_on"), blocked: true)
        }
        webhookInFlight.insert(one.deliveryId)
        defer { webhookInFlight.remove(one.deliveryId) }
        do {
            // SEALED SECRETS ARE OPENED AT THE POINT OF USE (see `fire`).
            let secret = try await Secrets.open(one.secret, for: source)
            let status = try await WebhookClient.deliver(one.body, to: url, secret: secret,
                                                         event: one.event, engine: engine)
            return WebhookTry(delivery: one, status: status,
                              error: (200..<300).contains(status) ? nil : "HTTP \(status)")
        } catch {
            return WebhookTry(delivery: one, status: nil,
                              error: (error as? LocalizedError)?.errorDescription ?? self.said(error))
        }
    }

    /// Write attempts into the delivery log, queue the retries they are owed,
    /// and wake up for the soonest. Only deliveries with a subscription are
    /// logged — a test ping is not a delivery, as on the desktop.
    func recordWebhookAttempts(_ tries: [WebhookTry]) async {
        // lock: system — the log of deliveries the shop's own action already made, and their retries
        let subscribed = tries.filter { !($0.delivery.subscriptionId ?? "").isEmpty }
        // A try the gate refused is not a try (the desktop's `blocked`): no
        // log line, no attempt used, no 48 h started. One already on the
        // queue — a move's owed copy — is left exactly as it is; one that is
        // not is parked there with `waitingOnGate` (no firstAttemptAt), to be
        // sent when the switch is off.
        let held = subscribed.filter(\.blocked).map(\.delivery)
        if !held.isEmpty, let engine {
            let nowMs = Date().timeIntervalSince1970 * 1000
            _ = await updateSettingsOnDisk() { settings in
                let queued = Set(Self.pendingIds(settings["webhooks"]))
                let fresh = held.filter { !queued.contains($0.deliveryId) }
                guard !fresh.isEmpty else { return }
                settings["webhooks"] = try await engine.webhookOwedPending(
                    webhooks: settings["webhooks"] ?? .object([:]), deliveries: fresh, nowMs: nowMs, graceMs: 60_000)
            }
        }
        let logged = subscribed.filter { !$0.blocked }
        guard !logged.isEmpty, let engine else { return }
        var soonest: Double?
        let at = ISO8601DateFormatter().string(from: Date())
        let nowMs = Date().timeIntervalSince1970 * 1000
        _ = await updateSettingsOnDisk() { settings in
            var wh = settings["webhooks"] ?? .object([:])
            for t in logged {
                let next = try await engine.webhookAttempt(webhooks: wh, delivery: t.delivery, status: t.status,
                                                           error: t.ok ? nil : t.error, nowMs: nowMs, at: at)
                wh = next.webhooks
                if next.retry { soonest = min(soonest ?? next.afterMs, next.afterMs) }
            }
            settings["webhooks"] = wh
        }
        // The ladder's early rungs (30 s, 2 min) are sooner than the pass; a
        // one-off wake keeps them. The queue is on disk either way.
        if let soonest, soonest <= 600_000 {
            Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(Int(soonest) + 500))
                await self?.retryDueWebhooks()
            }
        }
    }

    /// The ids on the retry queue (`settings.webhooks.pending`).
    nonisolated static func pendingIds(_ webhooks: JSONValue?) -> [String] {
        guard case .object(let wh)? = webhooks, case .array(let list)? = wh["pending"] else { return [] }
        return list.compactMap { if case .object(let p) = $0 { return plainString(p["id"]) }; return nil }
    }

    /// Send every queued retry whose time has come, including ones that came
    /// due while the app was closed. A retry for a subscription the shop has
    /// since removed or switched off is dropped, never sent.
    // MARK: - Owed customer messages

    /// One owed message, built and ready, for `drainOwedMessages`' sender.
    enum OwedSend {
        case telegram(TelegramMessage)
        case email(OrderEmail)
        case portal(PortalRefresh)
        case whatsApp(before: JSONValue?, jobId: String)
    }

    /// Send what moves owe their customers (`settings.lanOwed`, recorded in
    /// each move's own write by `applyMove`), and mark each done only once it
    /// has gone: AT LEAST ONCE (Turki, Nov 30). After a move, at launch and
    /// with every integrations pass, so a quit or a crash between a move and
    /// its messages leaves them for the next drain, never lost.
    ///
    /// Each message is built again from the job as the book has it, by the
    /// rules that built it at the move, from the kind and status recorded
    /// (the book holds no copy of a message — see `applyMove`). A job since
    /// deleted, or a message its settings no longer produce, is done with
    /// nothing sent. A send that fails stays owed and is retried on the
    /// shared ladder (`lib/lan-owed.js recordFailure`, as the desktop): 1 min,
    /// 5 min, 30 min, 2 h, then every 6 h, given up 48 h after the first
    /// failed try (delivery audit M4, Dec 3: the Mac gave up after five
    /// passes, about 25 minutes). `send` is the tests' way in.
    /// The owed effects this app delivers. Any other type is done unsent.
    nonisolated static let owedTypesSent: Set<String> = ["telegram", "email", "republish_portal", "customer_update"]

    func drainOwedMessages(send: ((OwedSend) async -> Bool)? = nil) async {
        if case .array(let l)? = settingsDict["lanOwed"], !l.isEmpty {} else { owedForDesktop = 0 }
        guard let engine, let build = source.build, StoreLock.weOwnIt(build),
              case .array(let list)? = settingsDict["lanOwed"], !list.isEmpty else { return }
        let deliver: (OwedSend) async -> Bool = send ?? { [weak self] one in
            guard let self else { return false }
            switch one {
            case .telegram(let m): return await self.tell(m)
            case .email(let m): return await self.post(m)
            case .portal(let m): return await self.refresh(m, keepsFailure: false)   // lanOwed counts this one
            case .whatsApp(let before, let jobId): return await self.sendOwedWhatsApp(before: before, jobId: jobId)
            }
        }
        let settings = settingsDict, clients = clientRows
        let shopName = Self.plainString(settings["bizEn"]) ?? Self.plainString(settings["bizAr"]) ?? "Khayt"
        var done: [String] = [], failed: [String] = []
        // IN FLIGHT UNTIL WRITTEN DONE (#2899 review A). An id leaves
        // `owedInFlight` only after the write that marks it done (or counts
        // its try) has landed: a drain starting between the send and that
        // write reads a list still holding it, and must not send it again.
        var claimed: [String] = []
        defer { for id in claimed { owedInFlight.remove(id) } }
        func claim(_ id: String) { owedInFlight.insert(id); claimed.append(id) }
        // "MAKE NO INTERNET CALLS": what is owed WAITS (#2899 review B), as
        // `retryDueWebhooks` waits. Sent now it would only be refused, and
        // each refusal would use one of its tries until it was given up
        // unsent. Telegram, email and WhatsApp ask `.messaging`; the portal
        // asks `.cloud` — what `Telegram`, `EmailClient`, `WhatsAppCloud`
        // and `PortalClient` each `require`.
        func gateOpen(_ type: String) -> Bool {
            outboundGate.verdict(type == "republish_portal" ? .cloud : .messaging).allowed
        }
        // STILL OWED NOW, not only in the list this drain read when it began
        // (#2899 third read). A drain held up on one slow send walks on to
        // ids another drain has meanwhile sent, written done and let go:
        // unclaimed then, and gone from the book. Asked right after the
        // claim, with no await between, against the book as it is now.
        // The effect as the book holds it NOW (nil when it has gone): its
        // `retry` and `failed` are read from here, never from the list this
        // drain began with, which another drain may have moved on since.
        func liveEffect(_ id: String) -> [String: JSONValue]? {
            guard case .array(let now)? = settingsDict["lanOwed"] else { return nil }
            for case .object(let en) in now {
                guard case .array(let effects)? = en["effects"] else { continue }
                for case .object(let e) in effects where Self.plainString(e["id"]) == id { return e }
            }
            return nil
        }
        let nowDate = owedNow()
        let nowMs = nowDate.timeIntervalSince1970 * 1000
        // Owed effects only the desktop runs, still in the list (said in
        // Settings ▸ Integrations; never dropped).
        var waitingForDesktop = 0
        defer { owedForDesktop = waitingForDesktop }
        for case .object(let entry) in list {
            guard let orderId = Self.plainString(entry["orderId"]), case .array(let effects)? = entry["effects"] else { continue }
            let job = orderRows.first { Self.recordId($0) == orderId }.flatMap(Self.asObject)
            // WhatsApp first, as the move sent it: it writes the customer's log.
            let ordered = effects.sorted { a, _ in
                if case .object(let o) = a { return Self.plainString(o["type"]) == "customer_update" }
                return false
            }
            for case .object(let e) in ordered {
                guard let id = Self.plainString(e["id"]), let type = Self.plainString(e["type"]),
                      e["failed"] == nil, !owedInFlight.contains(id) else { continue }
                // A TYPE THIS DRAIN DOES NOT RUN — a webhook, a filament or
                // packaging deduction (exactly once), a status-page export, an
                // approval — is the DESKTOP's to deliver: it shares this book
                // and drains the same list whenever it holds it. Never marked
                // done here, never dropped (#2964 read, HIGH): doing so lost
                // deductions and webhooks. It is left owed, and COUNTED, so
                // the shop sees what waits for the other app.
                guard Self.owedTypesSent.contains(type) else {
                    waitingForDesktop += 1
                    continue
                }
                // Claimed at once, before any await: two drains must never
                // both pass the check above (the double-drain test).
                claim(id)
                // Still owed, not given up, and DUE by the shared ladder, read
                // from the book as it is now: a failed message waits its rung
                // (1 min, 5 min, …) however many moves drain meanwhile.
                guard let live = liveEffect(id), live["failed"] == nil,
                      (try? await engine.lanOwedIsDue(effect: .object(live), nowMs: nowMs)) == true else { continue }
                guard let order = job else { done.append(id); continue }
                // Superseded is asked BEFORE the gate: a message dropped for
                // the job moving on is done whether or not it could be sent.
                // NEVER AN OLDER MESSAGE AFTER A NEWER ONE: a message owed by a
                // move the job has since moved on from is done, unsent — no
                // "now printing" after "ready for pickup". The shared rule
                // (`lib/lan-owed.js dropAsSuperseded`, #2831), as the desktop's
                // drain asks it; a job with no transition to compare keeps it.
                if (try? await engine.lanOwedDropAsSuperseded(effect: .object(e), entry: .object(entry),
                                                               order: .object(order))) == true {
                    done.append(id); continue
                }
                // Switched off: left owed, no try used, and let go at the end.
                guard gateOpen(type) else { continue }
                // The message says the RECORDED status, never the job's
                // current one: built for `newStatus` below.
                let status = Self.plainString(e["newStatus"]) ?? Self.plainString(order["status"]) ?? ""
                // A message the rules no longer produce (nil) is done with
                // nothing sent; an engine that THREW is not that: it stays
                // owed for the next drain, no try used (#2899 review, minor).
                var went = true
                do {
                switch type {
                case "telegram":
                    if let m = try await engine.telegramMessage(order: .object(order), newStatus: status,
                                                                settings: settings, currency: Self.shopCurrencyOf(settings)) {
                        went = await deliver(.telegram(m))
                    }
                case "email":
                    if let m = try await engine.orderEmail(
                        order: .object(order), newStatus: status, settings: settings, clients: clients,
                        shopName: shopName, clientName: Self.emailClientName(for: order, in: clients),
                        statusLabel: words.callIt("queue." + status, fallback: status)) {
                        went = await deliver(.email(m))
                    }
                case "republish_portal":
                    if let m = try await engine.portalRefresh(
                        order: .object(order), settings: settings, clients: clients, shopName: shopName,
                        shopAddress: Self.plainString(settings["addrEn"]) ?? Self.plainString(settings["addrAr"]) ?? "",
                        stages: [
                            words.callIt("track.received", fallback: "Received"),
                            words.callIt("track.printing", fallback: "Printing"),
                            words.callIt("track.finishing", fallback: "Finishing"),
                            words.callIt("track.done", fallback: "Done"),
                            words.callIt("track.ready", fallback: "Ready for pickup"),
                        ],
                        orders: orderRows, today: Self.localDay(),
                        now: Date()) {
                        await markPagePublisher(orderId, still: false)
                        went = await deliver(.portal(m))
                    }
                default:
                    went = await deliver(.whatsApp(before: e["before"], jobId: orderId))
                }
                } catch { continue }
                // The switch turned on while this was being sent: the sender's
                // refusal is the gate's, not the provider's. Held, no try used
                // (#2926 read, 4), as `recordFailure` holds a blocked send.
                if !went, !gateOpen(type) { continue }
                if went { done.append(id) } else { failed.append(id) }
            }
        }
        guard !done.isEmpty || !failed.isEmpty else { return }
        var gaveUp = 0
        var nextDue: Double?
        var writtenAt = nowMs
        _ = await updateSettingsOnDisk { s in
            // NOW, at the write (#2926 read, 2): a slow drain offline would
            // otherwise put the first rung already in the past.
            writtenAt = self.owedNow().timeIntervalSince1970 * 1000
            // What WENT is marked done first and stays marked whatever the
            // failures do (#2926 read, 1): a throw recording them dropped the
            // done marks too, and sent messages went out again.
            guard case .object(var next) = try await engine.lanOwedMarkDone(settings: .object(s), ids: done) else { return }
            // The senders say only "went" or "not": a failure is a `network`
            // outcome, retried on the ladder. (A provider's permanent refusal
            // is told apart when the senders report their status — M12.)
            if !failed.isEmpty {
                do {
                    if case .object(let after) = try await engine.lanOwedRecordFailures(
                        settings: .object(next), ids: failed,
                        outcome: .object(["kind": .string("network")]), nowMs: writtenAt) {
                        next = after
                        gaveUp = Self.owedEffects(after).filter { failed.contains($0.id) && $0.failed }.count
                    }
                } catch {
                    // Left owed, untouched: tried again on the next drain.
                    Self.owedLog.error("owed failures not recorded: \(String(describing: error), privacy: .public)")
                }
            }
            s = next
            nextDue = try? await engine.lanOwedNextDueAt(settings: .object(next))
        }
        // The ladder's early rungs (1 min, 5 min) come before the next
        // integrations pass: a wake keeps them, as for webhooks — ONE pending
        // wake, the earliest (#2926 read, 3).
        if let nextDue, nextDue - writtenAt <= 600_000 {
            wakeOwedDrain(at: nextDue, now: writtenAt)
        }
        // Given up, and SAID: kept in `lanOwed` as failed, in the shape the
        // shared retry ladder uses (`failed: {at, reason}`), for the coming
        // "couldn't send" list; never dropped quietly (#2899 review, minor).
        if gaveUp > 0 {
            moveProblem = words.callIt("mac.owed_gave_up", ["n": .number(Double(gaveUp))])
        }
    }

    nonisolated static let owedLog = Logger(subsystem: "app.khayt.mac", category: "owed-messages")

    /// One pending wake for the owed drain, at the earliest due time asked
    /// for: a burst of moves arms one, not one each.
    func wakeOwedDrain(at dueMs: Double, now: Double) {
        if let pending = owedWakeAt, pending <= dueMs { return }
        owedWakeAt = dueMs
        let wait = max(1_000, dueMs - now + 500)
        owedWakeScheduler(wait) { [weak self] in
            guard let self else { return }
            self.owedWakeAt = nil
            await self.drainOwedMessages()
        }
    }

    /// Every owed effect's id and whether it has been given up.
    nonisolated static func owedEffects(_ settings: [String: JSONValue]) -> [(id: String, failed: Bool)] {
        guard case .array(let list)? = settings["lanOwed"] else { return [] }
        var out: [(id: String, failed: Bool)] = []
        for case .object(let en) in list {
            guard case .array(let effects)? = en["effects"] else { continue }
            for case .object(let e) in effects {
                if let id = plainString(e["id"]) { out.append((id, e["failed"] != nil)) }
            }
        }
        return out
    }

    /// What `lib/whatsapp-message.js milestoneOf` reads of the job as it
    /// was — all an owed WhatsApp update keeps of it. `settings` goes to a
    /// paired phone (`/api/store`), so the whole job is not stored there
    /// (#2899 review, minor).
    nonisolated static func milestoneFields(_ job: JSONValue) -> JSONValue {
        guard case .object(let o) = job else { return .null }
        var kept: [String: JSONValue] = [:]
        for key in ["status", "voidedAt", "deliveredAt", "shippedAt"] { if let v = o[key] { kept[key] = v } }
        return .object(kept)
    }

    func retryDueWebhooks() async {
        guard let engine, let build = source.build, StoreLock.weOwnIt(build) else { return }
        // "Make no internet calls": what is queued WAITS. A retry made now
        // would only be refused, and each refusal would use up one of the
        // delivery's tries until it was dropped unsent.
        guard outboundGate.verdict(.webhooks).allowed else { return }
        let nowMs = Date().timeIntervalSince1970 * 1000
        let at = ISO8601DateFormatter().string(from: Date())
        guard let due = try? await engine.webhookDue(settingsDict["webhooks"] ?? .null, nowMs: nowMs),
              !due.isEmpty else { return }
        var send: [KhaytEngine.WebhookDelivery] = []
        var drop: [String] = []
        for entry in due {
            guard case .object(let e) = entry, let id = Self.plainString(e["id"]) else { continue }
            if webhookInFlight.contains(id) { continue }
            if let one = try? await engine.webhookRedelivery(entry, settings: settingsDict, resend: false,
                                                             nowMs: nowMs, at: at) {
                send.append(one)
            } else {
                drop.append(id)
            }
        }
        if !drop.isEmpty { await dropWebhookRetries(drop) }
        var tries: [WebhookTry] = []
        for one in send { tries.append(await attemptWebhook(one)) }
        await recordWebhookAttempts(tries)
    }

    private func dropWebhookRetries(_ ids: [String]) async {
        // lock: system — forgets retries for subscriptions the shop already removed
        guard let engine else { return }
        _ = await updateSettingsOnDisk() { settings in
            settings["webhooks"] = try await engine.webhookDropPending(settings["webhooks"] ?? .null, ids: ids)
        }
    }

    /// The delivery log, newest first, as the settings screen lists it.
    struct WebhookLogLine: Identifiable, Hashable, Sendable {
        let id: String
        let subscriptionId: String
        let event: String
        let at: String
        let status: String
        let httpStatus: Int?
        let attempts: Int
        let error: String?
    }

    var webhookLog: [WebhookLogLine] { Self.webhookLog(in: settingsDict) }

    static func webhookLog(in settings: [String: JSONValue]) -> [WebhookLogLine] {
        guard case .object(let wh)? = settings["webhooks"], case .array(let rows)? = wh["deliveries"] else { return [] }
        var seen = Set<String>()
        return rows.reversed().compactMap { row -> WebhookLogLine? in
            guard case .object(let o) = row, let id = plainString(o["id"]), !id.isEmpty else { return nil }
            // A retry writes a line under the same id; the newest is the answer.
            let key = id + "|" + (plainString(o["at"]) ?? "")
            guard seen.insert(key).inserted else { return nil }
            return WebhookLogLine(
                id: key, subscriptionId: plainString(o["subscriptionId"]) ?? "",
                event: plainString(o["event"]) ?? "", at: plainString(o["at"]) ?? "",
                status: plainString(o["status"]) ?? "failed",
                httpStatus: plainNumber(o["httpStatus"]).map { Int($0) },
                attempts: plainNumber(o["attempts"]).map { Int($0) } ?? 1,
                error: plainString(o["error"]))
        }
    }

    /// Send a logged delivery again, as the desktop's Resend does: a fresh
    /// id, the same payload, to the subscription as it is now. Returns what
    /// to tell the shop.
    func resendWebhook(_ line: WebhookLogLine) async -> String {
        guard let engine else { return words.callIt("mac.move_no_engine") }
        guard lockAllows("settings", "edit") else { return words.callIt("mac.lock_not_allowed") }
        guard case .object(let wh)? = settingsDict["webhooks"], case .array(let rows)? = wh["deliveries"],
              let record = rows.last(where: { row in
                  guard case .object(let o) = row else { return false }
                  return (Self.plainString(o["id"]) ?? "") + "|" + (Self.plainString(o["at"]) ?? "") == line.id
              }) else { return words.callIt("mac.hook_resend_gone") }
        let nowMs = Date().timeIntervalSince1970 * 1000
        guard let one = try? await engine.webhookRedelivery(record, settings: settingsDict, resend: true, nowMs: nowMs,
                                                            at: ISO8601DateFormatter().string(from: Date())) else {
            return words.callIt("mac.hook_resend_gone")
        }
        let tried = await attemptWebhook(one)
        // Held by the switch: a Resend is a button, not an owed delivery.
        // Nothing is written, nothing parked to go out later (#2907 re-read);
        // the shop is told the switch is on and can press it again after.
        if tried.blocked { return "✗ " + (tried.error ?? "") }
        await recordWebhookAttempts([tried])
        return tried.ok ? "✓ " + words.callIt("hook.delivered") : "✗ " + (tried.error ?? "")
    }

    /// The desktop's "Test (send ping)": one ping to this address, signed with
    /// the shop's signing secret. Not logged — a test is not a delivery.
    func testWebhook(url: String) async -> String {
        guard let engine else { return words.callIt("mac.move_no_engine") }
        guard lockAllows("settings", "edit") else { return words.callIt("mac.lock_not_allowed") }
        var secret = ""
        if case .object(let wh)? = settingsDict["webhooks"] { secret = Self.plainString(wh["secret"]) ?? "" }
        guard let one = try? await engine.webhookPing(url: url, secret: secret,
                                                      nowMs: Date().timeIntervalSince1970 * 1000) else {
            return words.callIt("mac.move_no_engine")
        }
        let tried = await attemptWebhook(one)
        return tried.ok ? "✓ " + words.callIt("hook.delivered") : "✗ " + (tried.error ?? "")
    }

    /// The desktop's "Test (send sample)" for the signed event webhook.
    func testEventWebhook() async -> String {
        guard let engine else { return words.callIt("mac.move_no_engine") }
        guard lockAllows("settings", "edit") else { return words.callIt("mac.lock_not_allowed") }
        guard case .object(let ew)? = settingsDict["eventWebhooks"],
              let url = Self.plainString(ew["url"]), url.lowercased().hasPrefix("https://") else {
            return words.callIt("ewh.enter_url")
        }
        guard let one = try? await engine.eventWebhookSample(
            url: url, secret: Self.plainString(ew["secret"]) ?? "", shopName: shopName,
            currency: currency, at: ISO8601DateFormatter().string(from: Date()),
            nowMs: Date().timeIntervalSince1970 * 1000) else { return words.callIt("mac.move_no_engine") }
        let tried = await attemptWebhook(one)
        return tried.ok ? "✓ " + words.callIt("hook.delivered") : "✗ " + (tried.error ?? "")
    }

    // MARK: - SMS

    /// The provider the shop set up for texts, when it is one this app sends
    /// through — Twilio, Unifonic, or its own webhook. WhatsApp Business is
    /// `WhatsAppCloud.swift`, with approved templates.
    var smsProvider: String? {
        guard case .object(let c)? = settingsDict["smsConfig"],
              let p = Self.plainString(c["provider"]), ["twilio", "unifonic", "webhook"].contains(p) else { return nil }
        return p
    }

    /// Send one text. Nil when the provider took it; otherwise what to tell
    /// the shop. The secrets are opened here, put in the request and dropped.
    func sendText(_ message: String, to phone: String, channel: String? = nil) async -> String? {
        guard let engine else { return words.callIt("mac.move_no_engine") }
        guard let account = try? await engine.smsAccount(settings: settingsDict) else {
            return words.callIt("mac.move_no_engine")
        }
        guard account.ok else { return words.callIt("mac.sms_r_" + account.reason, fallback: words.callIt("mac.sms_r_not_set_up")) }
        guard case .object(var cfg)? = settingsDict["smsConfig"] else { return words.callIt("mac.sms_r_not_set_up") }
        do {
            for key in ["authToken", "appSid", "secret", "token"] {
                let stored = Self.plainString(cfg[key]) ?? ""
                if !stored.isEmpty { cfg[key] = .string(try await Secrets.open(stored, for: source)) }
            }
        } catch {
            return words.callIt("mac.sms_r_locked")
        }
        guard let req = try? await engine.smsRequest(provider: account.provider, config: cfg, to: phone,
                                                     message: message, channel: channel ?? account.channel) else {
            return words.callIt("mac.move_no_engine")
        }
        if let refused = req.error { return refused }
        guard let text = req.url, let url = URL(string: text), let body = req.body else {
            return words.callIt("mac.sms_r_not_set_up")
        }
        var headers: [(String, String)] = [("Content-Type", req.contentType ?? "application/json")]
        for (k, v) in (req.headers ?? [:]).sorted(by: { $0.key < $1.key }) { headers.append((k, v)) }
        do {
            let status = try await WebhookClient.post(Data(body.utf8), to: url, headers: headers, engine: engine, purpose: .messaging)
            let read = try await engine.smsResult(status: status, text: "")
            return read.ok ? nil : (read.error ?? "HTTP \(status)")
        } catch let failure as WebhookClient.Failure {
            return failure.errorDescription ?? words.callIt("mac.sms_r_failed")
        } catch {
            return self.said(error)
        }
    }

    /// The settings' "Send test": a text to the shop's own phone, the
    /// desktop's message.
    func testText() async -> String {
        guard lockAllows("settings", "edit") else { return words.callIt("mac.lock_not_allowed") }
        let phone = (Self.plainString(settingsDict["phone"]) ?? "").trimmingCharacters(in: .whitespaces)
        guard !phone.isEmpty else { return "✗ " + words.callIt("sms.need_phone") }
        if let problem = await sendText(words.callIt("mac.sms_test_message"), to: phone) {
            return "✗ " + problem
        }
        return "✓ " + words.callIt("sms.test_sent")
    }

    /// When this job's update at its milestone was last texted, or nil.
    func smsSentAt(for job: Order, milestone: String) async -> String? {
        guard let engine else { return nil }
        let log = clientRecord(for: job)?.client.commLog.map { JSONValue.object($0.raw) } ?? []
        return (try? await engine.smsSentAt(commLog: log, orderId: job.id, milestone: milestone)) ?? nil
    }

    /// Text the job's customer its update — the same words the WhatsApp
    /// button opens with — and write it to the customer's log. Nil when it
    /// went; otherwise what to tell the shop. A person's action, from the
    /// job's inspector: nothing is texted on its own (see the PR's question).
    func sendSmsUpdate(for job: Order) async -> String? {
        guard let engine else { return words.callIt("mac.move_no_engine") }
        guard permitted("orders", "edit") else { return moveProblem ?? words.callIt("mac.lock_not_allowed") }
        guard let provider = smsProvider else { return words.callIt("mac.sms_r_not_set_up") }
        guard let record = clientRecord(for: job) else { return whatsAppReason("no_customer") }
        guard let update = await whatsAppUpdate(for: job), !update.milestone.isEmpty else {
            return words.callIt("mac.sms_no_update")
        }
        let phone = record.client.phone.trimmingCharacters(in: .whitespaces)
        guard !phone.isEmpty else { return whatsAppReason("no_phone") }
        let key = job.id + "|" + update.milestone
        guard !smsSending.contains(key) else { return words.callIt("mac.sms_in_flight") }
        smsSending.insert(key)
        defer { smsSending.remove(key) }
        if let problem = await sendText(update.text, to: phone, channel: "sms") { return problem }
        guard case .object(let raw)? = try? await engine.smsCommEntry(
            id: Self.uid("CMM"), at: Date(), text: update.text, orderId: job.id,
            milestone: update.milestone, provider: provider),
            await addCommunication(CommEntry(raw: raw), to: record.client.id, gate: ("orders", "edit")) else {
            return words.callIt("mac.sms_sent_not_logged")
        }
        return nil
    }

    // MARK: - Accounting push

    /// Push this order's invoice if it is owed one — straight after a payment
    /// that made it paid, as the desktop does from its payment dialog. Quiet
    /// when nothing is owed; a failure is said, and written on the order so
    /// the next pass tries it again.
    func pushAccountingIfOwed(_ id: Order.ID) async {
        guard let engine, let order = orderRow(id),
              let decision = try? await engine.accountingWouldPush(order: order, settings: settingsDict),
              decision.push else { return }
        if let problem = await pushAccounting(id) {
            moveProblem = words.callIt("acct.push_failed") + " — " + problem
        } else if holdsInvoice(id) {
            moveNotices.append(words.callIt("mac.acct_waits"))
        }
    }

    /// Whether this job's invoice was held back for want of a number.
    private func holdsInvoice(_ id: Order.ID) -> Bool {
        guard let row = orderRow(id), !InvoiceNumberOwed.hasNoInvoiceForAccounts(row, settings: settingsDict)
        else { return false }
        let o = Self.asObject(row)
        return Self.plainString(o?["accountingPushError"]) == Self.noInvoiceNumberYet
            && (Self.plainString(o?["accountingPushedAt"]) ?? "").isEmpty
    }

    /// A move may have accepted the quote and given it its number: what waited for that goes
    /// now. Numbered any other way (a phone, the other app), the five-minute pass sends it.
    func sendHeldInvoice(_ id: Order.ID) async {
        guard holdsInvoice(id), let row = orderRow(id),
              !InvoiceNumberOwed.accountsWait(row, settings: settingsDict),
              outboundGate.verdict(.webhooks).allowed else { return }
        await pushAccountingIfOwed(id)
    }

    /// Send every invoice whose last push failed — only those, so switching
    /// sync on does not push the shop's whole history.
    func retryFailedAccountingPushes() async {
        guard let engine, let build = source.build, StoreLock.weOwnIt(build) else { return }
        // "Make no internet calls": what failed WAITS, as webhook retries do
        // (`retryDueWebhooks`). A push goes out as a webhook; made now, each
        // would only be refused and recorded as failed again (Nov 26 review, L3).
        guard outboundGate.verdict(.webhooks).allowed else { return }
        guard let ids = try? await engine.accountingRetryable(orders: orderRows, settings: settingsDict) else { return }
        for id in ids { _ = await pushAccounting(id) }
    }

    /// One push, and the order's record of it. Nil when the system took it.
    private func pushAccounting(_ id: Order.ID) async -> String? {
        guard let engine, let asked = orderRow(id) else { return nil }
        guard !accountingPushing.contains(id) else { return nil }
        accountingPushing.insert(id)
        defer { accountingPushing.remove(id) }
        // Asked again, on the order as it is now: a push the last pass made
        // while this one waited is not made twice.
        guard let decision = try? await engine.accountingWouldPush(order: asked, settings: settingsDict),
              decision.push, let order = await orderForAccounts(id) else { return nil }
        guard let payload = try? await engine.accountingPayload(
            order: order, settings: settingsDict, clients: clientRows, language: words.language,
            currencies: Invoice.currencyTable(self)) else { return nil }
        let problem = await postAccounting(payload)
        await recordAccountingPush(id, problem: problem)
        return problem
    }

    /// The job as the accounts may have it, or nil while it must wait.
    ///
    /// NEVER UNDER A QUOTE'S NUMBER: a job still owed its invoice number is given it first.
    /// When it can't be, or the quote is not accepted yet, the push is marked as failed so
    /// the next pass (`retryFailedAccountingPushes`) sends it. As the desktop does.
    func orderForAccounts(_ id: Order.ID) async -> JSONValue? {
        guard let order = orderRow(id),
              !InvoiceNumberOwed.hasNoInvoiceForAccounts(order, settings: settingsDict) else { return nil }
        guard InvoiceNumberOwed.accountsWait(order, settings: settingsDict) else { return order }
        // Asked quietly: the pass runs by itself, and must not tell a locked screen to sign in.
        if lockAllows("orders", "edit") { await issueInvoiceNumberIfOwed(id, for: .accounts) }
        guard let now = orderRow(id),
              !InvoiceNumberOwed.hasNoInvoiceForAccounts(now, settings: settingsDict) else { return nil }
        guard InvoiceNumberOwed.accountsWait(now, settings: settingsDict) else { return now }
        // Said once: each launch would write the same mark again.
        if Self.plainString(Self.asObject(now)?["accountingPushError"]) != Self.noInvoiceNumberYet {
            await recordAccountingPush(id, problem: Self.noInvoiceNumberYet)
        }
        return nil
    }

    /// The desktop's own mark in the book; `stuckAccountingPushes` says it in the shop's language.
    nonisolated static let noInvoiceNumberYet = "no invoice number yet"

    private func recordAccountingPush(_ id: Order.ID, problem: String?) async {
        guard let engine, let build = source.build else { return }
        let at = ISO8601DateFormatter().string(from: Date())
        guard let outcome = try? await engine.accountingOutcome(ok: problem == nil, at: at, error: problem) else { return }
        do {
            // lock: system — records a push already made; the payment that owed it asked the lock
            try await StoreWriter.updateRecordOffMain(build, collection: "printLog", id: id, forceStamp: true) { r in
                for (k, v) in outcome.set { r[k] = v }
                for k in outcome.clear { r.removeValue(forKey: k) }
            }
            await load(source)
        } catch {
            // The system has the invoice; the stamp is what is missing, and
            // the idempotency key makes the next attempt harmless.
        }
    }

    /// Post one payload to the shop's accounting webhook, its secret opened
    /// at the point of use. Nil when the system took it.
    private func postAccounting(_ payload: JSONValue) async -> String? {
        guard let engine else { return words.callIt("mac.move_no_engine") }
        guard case .object(let cfg)? = settingsDict["accountingSync"],
              let text = Self.plainString(cfg["webhookUrl"]), let url = URL(string: text) else {
            return words.callIt("acct.need_url")
        }
        // https ONLY (the desktop's transport says the same): the request
        // carries the shop's secret in a header.
        guard url.scheme?.lowercased() == "https" else { return words.callIt("mac.acct_https_only") }
        do {
            let secret = try await Secrets.open(Self.plainString(cfg["secret"]) ?? "", for: source)
            let req = try await engine.accountingRequest(payload: payload, secret: secret)
            let headers = req.headers.sorted(by: { $0.key < $1.key }).map { ($0.key, $0.value) }
            let status = try await WebhookClient.post(Data(req.body.utf8), to: url, headers: headers, engine: engine, purpose: .webhooks)
            return (200..<300).contains(status) ? nil : "HTTP \(status)"
        } catch let failure as WebhookClient.Failure {
            return failure.errorDescription ?? "failed"
        } catch let locked as Secrets.Failure {
            return locked.description
        } catch {
            return self.said(error)
        }
    }

    /// The settings' "Send test": the desktop's test payload.
    func testAccountingSync() async -> String {
        guard let engine else { return words.callIt("mac.move_no_engine") }
        guard lockAllows("settings", "edit") else { return words.callIt("mac.lock_not_allowed") }
        guard let payload = try? await engine.accountingTestPayload(
            settings: settingsDict, nowMs: (Date().timeIntervalSince1970 * 1000).rounded()) else {
            return words.callIt("mac.move_no_engine")
        }
        if let problem = await postAccounting(payload) { return "✗ " + problem }
        return "✓ " + words.callIt("acct.test_sent")
    }

    /// Invoices whose last push failed, with why — what the settings list.
    struct StuckInvoice: Identifiable, Hashable, Sendable {
        let id: String
        let failedAt: String
        let error: String
    }

    var stuckAccountingPushes: [StuckInvoice] {
        let settings = settingsDict
        return orderRows.compactMap { row in
            guard case .object(let o) = row, let id = Self.recordId(row),
                  Self.plainString(o["paymentStatus"]) == "paid",
                  (Self.plainString(o["accountingPushedAt"]) ?? "").isEmpty,
                  let failed = Self.plainString(o["accountingPushFailedAt"]), !failed.isEmpty,
                  !InvoiceNumberOwed.hasNoInvoiceForAccounts(row, settings: settings) else { return nil }
            let error = Self.plainString(o["accountingPushError"]) ?? ""
            return StuckInvoice(id: id, failedAt: failed,
                                error: error == Self.noInvoiceNumberYet ? words.callIt("mac.acct_no_number") : error)
        }
    }

    // MARK: - The local KPI email

    /// The email, built from the book as it is now.
    private func digestEmail(test: Bool, to recipient: String? = nil) async -> KhaytEngine.DigestEmail? {
        guard let engine else { return nil }
        return try? await engine.digestEmail(
            orders: orderRows, inventory: inventoryRows, waitingList: Self.rows(lanBook, "waitingList"),
            clients: clientRows, settings: settingsDict, shopName: shopName,
            localeTag: words.locale.identifier(.bcp47), nowMs: Date().timeIntervalSince1970 * 1000,
            test: test, recipient: recipient)
    }

    /// Send the digest if this is its hour and its period has not had one —
    /// the period key goes into the book BEFORE the send is reported, and the
    /// key is what stops either app sending it again.
    func sendDigestIfDue() async {
        // lock: system — the scheduled email the shop switched on; records only which period went
        guard !digestSending, let engine, let build = source.build, StoreLock.weOwnIt(build) else { return }
        guard await canEmailThrough(emailProvider) else { return }
        guard let due = try? await engine.digestDue(settings: settingsDict, nowMs: Date().timeIntervalSince1970 * 1000),
              due.due, let mail = await digestEmail(test: false) else { return }
        digestSending = true
        defer { digestSending = false }
        guard await sendDigestMail(mail) == nil else { return }
        _ = await updateSettingsOnDisk() { settings in
            settings["emailDigest"] = try await engine.digestSent(settings: settings, periodKey: due.periodKey)
        }
    }

    /// The settings' "Send test now". Nothing is recorded.
    func sendDigestTest(to recipient: String) async -> String {
        guard lockAllows("settings", "edit") else { return words.callIt("mac.lock_not_allowed") }
        guard await canEmailThrough(emailProvider) else { return "✗ " + words.callIt("mac.digest_needs_email") }
        let to = recipient.trimmingCharacters(in: .whitespaces)
        guard let mail = await digestEmail(test: true, to: to.isEmpty ? nil : to), !mail.to.isEmpty else {
            return "✗ " + words.callIt("mac.digest_no_recipient")
        }
        if let problem = await sendDigestMail(mail) { return "✗ " + problem }
        return "✓ " + words.callIt("mac.digest_test_sent")
    }

    /// Through the Mac's own mail path (`post`): SMTP, SendGrid or Mailgun.
    private func sendDigestMail(_ mail: KhaytEngine.DigestEmail) async -> String? {
        let saved = moveProblem
        moveProblem = nil
        await post(OrderEmail(to: mail.to, subject: mail.subject, html: mail.html, provider: emailProvider))
        let problem = moveProblem
        moveProblem = saved
        // `post` says "sent" through `moveNotices`; a digest is not a move.
        if problem == nil, let last = moveNotices.last, last == words.callIt("mac.email_sent") { moveNotices.removeLast() }
        return problem
    }
}
