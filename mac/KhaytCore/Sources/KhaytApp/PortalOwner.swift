import Foundation
import KhaytCore

/// The shop's side of the customer portal: publish a job's link, take it
/// down, read what the customer did with it, and answer them.
///
/// The Mac only ever REPUBLISHED — a job the other app had published moved,
/// and the page followed. A job that existed only on this Mac could not be
/// put on the portal at all, so a shop on the Mac alone had a portal it could
/// not reach. Every decision here is `lib/portal-owner.js`'s or
/// `lib/portal-refresh.js`'s; this is the order the steps run in and the
/// writes to the book.
///
/// Writes go through `StoreWriter`, and `cloudPublished` is set only after the
/// cloud has taken the link — a job marked published that is not would have
/// every later move "refresh" a page nobody can open.
extension Shop {

    /// The portal is reachable: a verified cloud connection.
    var portalReachable: Bool { Self.cloudConnected(settingsDict) }

    /// The connection, with the bearer opened at the point of use (it is a
    /// sealed path; ciphertext as a bearer reads as an account that stopped
    /// working). Never stored.
    func portalCredentials() async throws -> (url: String, shopId: String, token: String) {
        var cloud: [String: JSONValue] = [:]
        if case .object(let c)? = settingsDict["cloud"] { cloud = c }
        let token = try await Secrets.open(Self.plainString(cloud["token"]) ?? "", for: source)
        return (Self.plainString(cloud["url"]) ?? "", Self.plainString(cloud["shopId"]) ?? "", token)
    }

    /// The five steps the customer's page shows, in the shop's language.
    var portalStages: [String] {
        [
            words.callIt("track.received", fallback: "Received"),
            words.callIt("track.printing", fallback: "Printing"),
            words.callIt("track.finishing", fallback: "Finishing"),
            words.callIt("track.done", fallback: "Done"),
            words.callIt("track.ready", fallback: "Ready for pickup"),
        ]
    }

    /// A job's record as the book holds it — `Order` does not carry the
    /// portal fields, and these are read from what is on disk anyway.
    func portalRecord(_ id: Order.ID) -> [String: JSONValue]? {
        orderRows.lazy.compactMap(Self.asObject).first { Self.plainString($0["id"]) == id }
    }

    /// The job's tracking token, or nil before one is minted.
    func portalToken(_ id: Order.ID) -> String? {
        guard let t = Self.plainString(portalRecord(id)?["trackingToken"]), !t.isEmpty else { return nil }
        return t
    }

    /// The job's link is up.
    func isPortalPublished(_ id: Order.ID) -> Bool {
        portalRecord(id)?["cloudPublished"] == .bool(true) && portalToken(id) != nil
    }

    /// The link a published job's customer is sent, or nil when it is not published.
    func portalLink(for id: Order.ID) async -> String? {
        guard let engine, isPortalPublished(id), let tok = portalToken(id) else { return nil }
        var cloud: [String: JSONValue] = [:]
        if case .object(let c)? = settingsDict["cloud"] { cloud = c }
        let url = (try? await engine.portalUrl(baseUrl: Self.plainString(cloud["url"]) ?? "", pubToken: tok)) ?? ""
        return url.isEmpty ? nil : url
    }

    /// Publish a job's link — for a quote, with an optional deposit and pay
    /// link. Returns the link on success; on failure says why in `moveProblem`.
    ///
    /// In this order, as the desktop's `publishOrderToCloudPortal`: connected,
    /// allowed to write, the trial allows it, the deposit is well-formed; then
    /// the token is minted (once), the deposit and the trial's start written;
    /// then the PUT; and only then `cloudPublished`.
    @discardableResult
    func publishPortal(_ id: Order.ID, deposit: String? = nil, payUrl: String? = nil) async -> String? {
        moveProblem = nil
        // The staff lock (#1788): putting a job in front of its customer is
        // editing the job. The portal was built beside the lock, not on it,
        // and every customer-facing write here went round it (alpha.62 review).
        guard permitted("orders", "edit") else { return nil }
        guard let build = source.build else { moveProblem = words.callIt("mac.move_sample"); return nil }
        guard let engine else { moveProblem = words.callIt("mac.move_no_engine"); return nil }
        guard portalReachable else { moveProblem = words.callIt("cloud.portal_need_connect"); return nil }
        guard cloudRoleCanWrite else { moveProblem = words.callIt("mac.portal_viewer"); return nil }
        // An erased customer's page still coming down is not put back up.
        guard !isPortalTakedownPending(id) else { moveProblem = words.callIt("mac.portal_takedown_pending"); return nil }
        if let why = priceNotSet(id) { moveProblem = why; return nil }
        var cloud: [String: JSONValue] = [:]
        if case .object(let c)? = settingsDict["cloud"] { cloud = c }
        guard let gate = try? await engine.portalTrialGate(cloud: cloud, now: Date()) else { return nil }
        guard gate.allowed else { moveProblem = words.callIt("trial.portal_over"); return nil }

        var form: KhaytEngine.DepositForm?
        if deposit != nil || payUrl != nil {
            guard let f = try? await engine.portalDepositForm(deposit: deposit ?? "", payUrl: payUrl ?? "") else { return nil }
            guard f.ok else {
                moveProblem = words.callIt(f.error == "pay_url" ? "cloud.deposit_bad_url" : "cloud.deposit_bad_amount")
                return nil
            }
            form = f
        }

        // The token, the deposit and the trial's start — one write, before the PUT.
        var written: [String: JSONValue]?
        do {
            // The async update: only this closure runs on the main actor.
            try await StoreWriter.updateAsync(build) { root in
                written = nil
                var log = Self.rows(root, "printLog")
                guard let at = log.firstIndex(where: { Self.recordId($0) == id }),
                      case .object(var record) = log[at] else { return }
                if (Self.plainString(record["trackingToken"]) ?? "").isEmpty {
                    record["trackingToken"] = .string(LanServer.randomToken(bytes: 16))
                }
                if let form {
                    record["cloudDeposit"] = form.cloudDeposit.map(JSONValue.number) ?? .null
                    record["cloudPayUrl"] = form.cloudPayUrl.map(JSONValue.string) ?? .null
                }
                StoreWriter.stamp(&record)
                log[at] = .object(record)
                root["printLog"] = .array(log)
                if gate.startAt != nil || form?.lastPayUrl != nil {
                    var settings = Self.settings(root)
                    var c: [String: JSONValue] = [:]
                    if case .object(let had)? = settings["cloud"] { c = had }
                    if let start = gate.startAt { c["portalTrialStartedAt"] = .string(start) }
                    if let last = form?.lastPayUrl { c["lastPayUrl"] = .string(last) }
                    settings["cloud"] = .object(c)
                    root["settings"] = .object(settings)
                }
                written = record
            }
        } catch {
            moveProblem = ErrorText.plain(error); return nil
        }
        await load(source)
        guard let record = written else { moveProblem = words.callIt("mac.move_gone"); return nil }

        do {
            let settings = settingsDict
            guard let request = try await engine.portalPayload(
                order: .object(record), settings: settings, clients: clientRows,
                shopName: Self.plainString(settings["bizEn"]) ?? Self.plainString(settings["bizAr"]) ?? "Khayt",
                shopAddress: Self.plainString(settings["addrEn"]) ?? Self.plainString(settings["addrAr"]) ?? "",
                stages: portalStages, orders: orderRows, today: Self.localDay()) else { return nil }
            let creds = try await portalCredentials()
            let note = try await PortalClient.publish(request, baseUrl: creds.url, shopId: creds.shopId,
                                                      token: creds.token, engine: engine)
            let me = Self.linkedComputerId(), publishedMs = Self.nowMs(Date()), print = PagePublisher.print(of: settingsDict)
            // Forced: the page IS up now, so this must win the next merge
            // even when the book already said true (see changeRecord).
            try await StoreWriter.updateRecordOffMain(build, collection: "printLog", id: id, forceStamp: true) { r in
                r["cloudPublished"] = .bool(true)
                // The page went up: whatever was owed or given up is settled,
                // as the desktop's publish settles it (#3067 review 2).
                PortalRepublish.settled.apply(to: &r)
                r[PagePublisher.key] = PagePublisher.published(r, by: me, nowMs: publishedMs, print: print)
            }
            await load(source)
            moveNotices = [words.callIt(note == nil ? "mac.portal_published" : "mac.portal_published_unlinked")]
            let link = (try? await engine.portalUrl(baseUrl: creds.url, pubToken: request.pubToken)) ?? ""
            return link.isEmpty ? nil : link
        } catch {
            moveProblem = portalSentence(error); return nil
        }
    }

    /// Take down the customer links of jobs that no longer exist. Best effort:
    /// the job is gone either way, and a link left up is said and kept for later (`takeDownDeletedPages`).
    /// `looked`: the pages were read for an answer just now. Not looked at, none comes down.
    func takeDownLinks(_ pages: [PagesToTakeDown.Entry], looked: Bool, engine: KhaytEngine) async {
        // Another job's page now, published: it stays up.
        let pages = pages.filter { !pageIsWanted($0.token) }
        guard !pages.isEmpty, let build = source.build else { return }
        // A viewer's cloud never lets this computer take a page down: that is the owner's to do.
        guard cloudRoleCanWrite else { moveProblem = words.callIt("mac.delete_portal_kept"); return }
        guard looked, portalReachable, let creds = try? await portalCredentials() else {
            keepPagesToTakeDown(pages); return
        }
        rememberDown(pages.map(\.token), shop: pagesShop, build: build)
        var held: [String: JSONValue] = [:]
        let down = await Self.takeDown(pages.map(\.token)) { tok in
            held[tok] = try await PortalClient.unpublish(pubToken: tok, baseUrl: creds.url, shopId: creds.shopId,
                                                         token: creds.token, engine: engine)
        }
        keepPagesToTakeDown(pages.filter { !down.contains($0.token) })
        // Given between the look and the take-down.
        for page in pages { if let h = held[page.token] { await heldAsItWentDown(page, held: h, engine: engine, build: build) } }
    }

    /// Each link in turn, a failure not stopping the rest. The tokens that
    /// came down.
    static func takeDown(_ tokens: [String], unpublish: (String) async throws -> Void) async -> Set<String> {
        var down: Set<String> = []
        for tok in tokens {
            do { try await unpublish(tok); down.insert(tok) } catch {}
        }
        return down
    }

    // MARK: - Pages an erase asked to take down

    /// The job field that says its page should come down and has not been
    /// seen to. Set by a full customer erase, cleared only by a DELETE that
    /// succeeded, so a failed one is never forgotten.
    nonisolated static let takedownPendingKey = "portalTakedownPending"

    /// This job's page is waiting to come down.
    func isPortalTakedownPending(_ id: Order.ID) -> Bool {
        portalRecord(id)?[Self.takedownPendingKey] == .bool(true) && portalToken(id) != nil
    }

    /// The jobs waiting, with their tokens, in book order.
    nonisolated static func pendingTakedowns(_ jobs: [JSONValue]) -> [(id: String, token: String)] {
        jobs.compactMap { row in
            guard case .object(let o) = row, o[takedownPendingKey] == .bool(true),
                  case .string(let id)? = o["id"], case .string(let token)? = o["trackingToken"],
                  !token.isEmpty else { return nil }
            return (id, token)
        }
    }

    /// The write after the DELETEs: the jobs whose pages came down are no
    /// longer pending (nor published). Any other job is left as it is.
    nonisolated static func clearTakedowns(_ tokens: Set<String>, in root: inout [String: JSONValue]) {
        guard !tokens.isEmpty else { return }
        var log = rows(root, "printLog")
        var changed = false
        for i in log.indices {
            guard case .object(var o) = log[i], o[takedownPendingKey] != nil,
                  case .string(let token)? = o["trackingToken"], tokens.contains(token) else { continue }
            o[takedownPendingKey] = nil
            o["cloudPublished"] = .bool(false)
            PortalRepublish.settled.apply(to: &o)
            log[i] = .object(o)
            changed = true
        }
        if changed { root["printLog"] = .array(log) }
    }

    /// Take down every page still pending: straight after an erase (`say`,
    /// so a page that stays up is told), and again on the customer-records
    /// loop, at launch and every ten minutes, quietly, until each is down.
    /// The erase was the person's decision; the retry needs no one signed in.
    func takeDownPendingLinks(say: Bool) async {
        let pending = Self.pendingTakedowns(orderRows)
        guard !pending.isEmpty, let build = source.build, let engine else { return }
        guard portalReachable, cloudRoleCanWrite, let creds = try? await portalCredentials() else {
            if say { moveProblem = words.callIt("mac.delete_portal_kept") }
            return
        }
        // lock: system — background: finishing a full erase a person confirmed; the pages must come down.
        var held: [String: JSONValue] = [:]
        let down = await Self.takeDown(pending.map(\.token)) { tok in
            held[tok] = try await PortalClient.unpublish(pubToken: tok, baseUrl: creds.url, shopId: creds.shopId,
                                                         token: creds.token, engine: engine)
        }
        // Money the customer paid there belongs on the job, erased or not. An approval moves nothing any more.
        for one in pending {
            if let h = held[one.token] { await takeErasedPayment(one.id, token: one.token, held: h, build: build) }
        }
        if !down.isEmpty {
            do {
                try await StoreWriter.updateAsync(build) { root in Self.clearTakedowns(down, in: &root) }
                await load(source)
            } catch {
                // Still pending on disk: the next look sends the DELETE again,
                // which the cloud answers the same for a page already gone.
            }
        }
        if say, down.count < Set(pending.map(\.token)).count {
            moveProblem = words.callIt("mac.delete_portal_kept")
        }
    }

    /// Take a job's link down; the job stops refreshing it.
    func unpublishPortal(_ id: Order.ID) async {
        moveProblem = nil
        guard permitted("orders", "edit") else { return }
        guard let build = source.build, let engine, let tok = portalToken(id) else { return }
        guard cloudRoleCanWrite else { moveProblem = words.callIt("mac.portal_viewer"); return }
        do {
            let creds = try await portalCredentials()
            let page = pageToTakeDown(id)
            let held = try await PortalClient.unpublish(pubToken: tok, baseUrl: creds.url, shopId: creds.shopId,
                                                        token: creds.token, engine: engine)
            // Forced: the page IS down now (see changeRecord).
            try await StoreWriter.updateRecordOffMain(build, collection: "printLog", id: id, forceStamp: true) { r in
                r["cloudPublished"] = .bool(false)
                r[Self.takedownPendingKey] = nil
                // No page, so nothing owed and nothing given up (#3067 review 2).
                PortalRepublish.settled.apply(to: &r)
            }
            await load(source)
            moveNotices = [words.callIt("cloud.portal_unpublished")]
            if let held, let page { await heldAsItWentDown(page, held: held, engine: engine, build: build) }
        } catch {
            moveProblem = portalSentence(error)
        }
    }

    /// What the customer did with a quote's link. An approval moves a job
    /// still a quote to Pending through `moveJob` — the status rule, with
    /// everything a move owes outward — as the desktop's "Check response" did.
    /// `moved` is whether the job actually reached Pending — not whether the
    /// rule said it should. A view-only cloud role, the staff lock or the
    /// status rule itself can each refuse the move, and the sheet said
    /// "moved to Pending" regardless (alpha.62 review).
    ///
    /// A deposit the customer paid is RECORDED on the job, once
    /// (`recordPortalDeposit`); `deposit` is the sentence saying what happened
    /// to it, nil when nothing did (nothing paid, or recorded before).
    func checkPortalResponse(_ id: Order.ID) async
        -> (said: KhaytEngine.PortalResponse, moved: Bool, deposit: String?, line: KhaytEngine.PortalLine)? {
        moveProblem = nil
        guard let engine, let tok = portalToken(id), let raw = portalRecord(id) else { return nil }
        do {
            let creds = try await portalCredentials()
            let items = try await PortalClient.listPublished(baseUrl: creds.url, shopId: creds.shopId,
                                                             token: creds.token, engine: engine)
            let said = try await portalAnswer(items, token: tok, order: raw, engine: engine)
            await noteHeldApproval(id, said, engine: engine)
            // The money first: a deposit paid with the approval is on the job
            // before the move, so the move's own messages see it paid.
            let deposit = said.paid ? await recordPortalDeposit(id, items: items, token: tok, quiet: false) : nil
            var moved = false
            if said.advance, cloudRoleCanWrite {
                await moveJob(id, to: .pending, numberFor: .customerAccepted)
                moved = orders.first(where: { $0.id == id })?.status == "pending"
            }
            // The words for it come from the shared rule, after the move, so
            // "…moved to Pending" is said only when it was.
            return (said, moved, deposit, try await engine.portalResponseLine(said, advanced: moved))
        } catch {
            moveProblem = portalSentence(error); return nil
        }
    }

    /// Record a payment the customer made through the portal on job `id` —
    /// once, through the shop's payment rule (`lib/portal-owner.js
    /// recordPortalPayment`) — and say what happened, on screen and in the
    /// activity log. Returns that sentence, or nil when nothing changed: not
    /// paid, or recorded already (by this Mac, a second look, or the other app
    /// after a sync).
    ///
    /// A `.system` write: the payment provider confirmed it, no person at this
    /// Mac did anything. Otherwise exactly a recorded payment — the webhooks,
    /// the receipt email and the portal republish a typed-in payment owes, and
    /// the same refusal when one of them is a channel this app cannot carry.
    ///
    /// `quiet` is the timer: a refusal is not put on screen every fifteen
    /// minutes; "Check portal" says it.
    ///
    /// `asking` (payments design rev 3, R1; Figma page 31 D–F): a payment of the
    /// same figure the shop already typed in, within three days, is NOT
    /// recorded here — not even as `matched`, which would use its key up — but
    /// held as a question for a person (`PortalQuestions`). `another` is that
    /// person's answer, passed to the shared rule only when they said so.
    @discardableResult
    func recordPortalDeposit(_ id: Order.ID, items: JSONValue, token: String, quiet: Bool,
                             another: Bool = false, asking: Bool = true) async -> String? {
        await recordPortalDepositDetailed(id, items: items, token: token, quiet: quiet,
                                          another: another, asking: asking).said
    }

    /// What one look at a portal payment did: the sentence said, and the
    /// rule's outcome (`none`, `already`, `recorded`, `matched`, `settled`,
    /// `overpaid`, `no_amount`), or the Mac's own reasons it did nothing:
    /// `held` (asked of a person), `changed` (a "Same" answer the job no longer
    /// matches), `job_gone`, or nil when the write failed (`moveProblem` says why).
    struct PortalDepositDone: Equatable {
        var said: String?
        var outcome: String?
    }

    func recordPortalDepositDetailed(_ id: Order.ID, items: JSONValue, token: String, quiet: Bool,
                                     another: Bool = false, asking: Bool = true) async -> PortalDepositDone {
        guard let engine, source.build != nil else { return PortalDepositDone(outcome: nil) }
        guard let raw = portalRecord(id) else { return PortalDepositDone(outcome: "job_gone") }
        // A "Same payment" answer: the rule must say `matched` on the job as it
        // is, or nothing is written — Same never adds money (#3058 review 2).
        let mustMatch = !asking && !another
        if asking {
            // A payment held as a question is a PERSON's to decide: the timer
            // never records it, whatever the rule would say now (review 1).
            if let item = PortalQuestions.item(in: items, token: token), case .object(let it) = item,
               case .object(let payment)? = it["payment"] {
                let key = PortalPaymentQuestion.paymentKey(token, payment)
                if portalQuestionHeld(jobId: id, key: key) { return PortalDepositDone(outcome: "held") }
            }
            let q = PortalPaymentQuestion.ask(items: items, pubToken: token, order: .object(raw), today: Self.localDay())
            if q.ask {
                holdPortalQuestion(id, items: items, token: token, question: q, order: raw)
                return PortalDepositDone(outcome: "held")
            }
        }
        // A look before the write: almost every check finds nothing new, and
        // a write that changes nothing still takes the book's lock.
        let peek: KhaytEngine.PortalPayment
        do {
            peek = try await engine.portalRecordPayment(
                items: items, pubToken: token, order: .object(raw), today: Self.localDay(),
                settings: settingsDict, clients: clientRows, another: another,
                orders: orderRows, overpaidWrites: Self.overpaidWrites,
                overpaidSameCurrency: Self.portalOverpaidSameCurrency)
        } catch {
            if !quiet { moveProblem = self.said(error) }
            return PortalDepositDone(outcome: nil)
        }
        if mustMatch, peek.outcome != "matched", peek.outcome != "already" {
            return PortalDepositDone(outcome: "changed")
        }
        guard peek.changesTheJob else { return PortalDepositDone(outcome: peek.outcome) }
        var holdInstead = false
        var changedSince = false

        let keptProblem = moveProblem
        let keptNotices = moveNotices
        var result: KhaytEngine.PortalPayment?
        var owed: [KhaytEngine.WebhookDelivery] = []
        var mail: OrderEmail?
        // Not on Edit ▸ Undo: putting the record back WITHOUT its key would
        // have the next check record the payment again. The way back is
        // `undoPortalDeposit`, offered on the notice and in the inspector.
        let wrote = await writeToOneOrder(id, named: words.callIt("pay.modal_title"),
                                          as: .system("a payment the provider confirmed through the customer portal"),
                                          undoable: false) {
            order, engine, root in
            let settings = Self.settings(root)
            let clients = Self.rows(root, "clients")
            let done = try await engine.portalRecordPayment(
                items: items, pubToken: token, order: order, today: Self.localDay(),
                settings: settings, clients: clients, another: another,
                orders: Self.rows(root, "printLog"), overpaidWrites: Self.overpaidWrites,
                overpaidSameCurrency: Self.portalOverpaidSameCurrency)
            result = done
            // Decided again INSIDE the write, on the book as it is on disk: a
            // payment typed in a moment ago makes the timer's look `matched`,
            // which would use the key up with nobody asked (review 4) — and a
            // "Same" answer the job no longer matches must not record (review 2).
            if asking, done.outcome == "matched" {
                holdInstead = true
                throw MoveRefused(sentence: "", code: "portalq_hold")
            }
            if mustMatch, done.outcome != "matched", done.outcome != "already" {
                changedSince = true
                throw MoveRefused(sentence: "", code: "portalq_changed")
            }
            guard done.changesTheJob else { return OneOrderEdit(order: order) }
            if done.outcome == "recorded" {
                // The same question `recordPayment` asks before keeping money.
                let reaches = (try? await engine.paymentOutbound(
                    order: order, settings: settings, clients: clients)) ?? []
                let cannotSend = await Self.channelsThisAppCannotSend(reaches, settings: settings, engine: engine)
                if !cannotSend.isEmpty {
                    throw MoveRefused(sentence: self.words.outboundRefusal(cannotSend))
                }
                if let asked = done.webhookEffects, !asked.isEmpty {
                    owed = (try? await engine.webhookDeliveries(
                        order: done.order, effects: asked, settings: DevConnectors.withDev(settings),
                        shopName: Self.plainString(settings["bizEn"])
                            ?? Self.plainString(settings["bizAr"]) ?? "Khayt",
                        clientName: Self.emailClientName(for: Self.asObject(done.order) ?? [:], in: clients),
                        currency: PortalPaymentQuestion.jobCurrency(done.order, settings: settings, clients: clients),
                        at: ISO8601DateFormatter().string(from: Date()),
                        nowMs: Date().timeIntervalSince1970 * 1000)) ?? []
                }
                mail = await Self.paymentEmail(
                    after: done.asPayment, settings: settings, clients: clients, engine: engine,
                    statusLabel: self.words.callIt("mac.payment_received_label"))
            }
            return OneOrderEdit(order: done.order,
                                activity: "\(id) → " + self.portalDepositSentence(done, another: another, log: true, answered: !asking))
        }
        if holdInstead || changedSince {
            // The write was abandoned because the book ON DISK moved (a
            // payment typed in meanwhile, or another computer's): read it
            // again before asking from it, or the question would quote the
            // figures this Mac had before (#92).
            await load(source)
        }
        if holdInstead {
            moveProblem = keptProblem; moveNotices = keptNotices
            if let live = portalRecord(id) {
                let q = PortalPaymentQuestion.ask(items: items, pubToken: token, order: .object(live), today: Self.localDay())
                holdPortalQuestion(id, items: items, token: token, question: q.ask ? q : PortalPaymentQuestion.Answer(
                    ask: true, outcome: nil, amount: result?.amount, day: Self.localDay(),
                    recordedOn: Self.plainString(live["paidAt"])), order: live)
            }
            return PortalDepositDone(outcome: "held")
        }
        if changedSince {
            moveProblem = keptProblem
            return PortalDepositDone(outcome: "changed")
        }
        guard wrote, let done = result else {
            if quiet { moveProblem = keptProblem; moveNotices = keptNotices }
            return PortalDepositDone(outcome: nil)
        }
        guard done.changesTheJob else { return PortalDepositDone(outcome: done.outcome) }
        let said = portalDepositSentence(done, another: another, item: PortalQuestions.item(in: items, token: token),
                                         answered: !asking)
        moveNotices = (quiet ? keptNotices : []) + [said]
        // Paid after the invoice was voided or credited: recorded, and said —
        // the shop owes a refund or a new invoice (#2960). The job page keeps
        // saying so (`Order.paidAfterVoid`).
        if done.paidAfterVoid == true { moveNotices.append(words.callIt("inv.paid_after_void")) }
        // Undo for the one case the rule cannot see: the same deposit typed in
        // by hand further apart than its matching window.
        if done.outcome == "recorded" { portalDepositUndo = PortalDepositUndo(id: id, key: done.key, notice: said) }
        if let mail { await post(mail) }
        if !owed.isEmpty { await fire(owed) }
        if done.outcome == "recorded" { await republishPortalIfPublished(id) }
        return PortalDepositDone(said: said, outcome: done.outcome)
    }

    /// The undo a "Deposit received through the portal" notice offers.
    struct PortalDepositUndo: Equatable {
        let id: Order.ID
        let key: String
        let notice: String
    }

    /// The question an owner's matched note answered, rebuilt from the note
    /// and the job so its payment key is the note's: `ref:` from the
    /// reference, `at:<token>:<ms>` from the moment, `tok:` from the link.
    /// Nil for any other note.
    func portalQuestionForOwnerSame(_ id: Order.ID, key: String) -> PortalQuestions.Entry? {
        guard let job = portalRecord(id), case .array(let log)? = job["portalPayments"] else { return nil }
        guard let note = log.reversed().compactMap(Self.asObject).first(where: {
            Self.plainString($0["key"]) == key && $0["outcome"] == .string("matched") && $0["byOwner"] == .bool(true)
        }), let token = Self.plainString(job["trackingToken"]) else { return nil }
        var payment: [String: JSONValue] = ["status": .string("paid")]
        let amount = PortalPaymentQuestion.number(note["amount"]) ?? 0
        payment["amount"] = .string(PortalPaymentQuestion.jsNumberString(amount))
        if key.hasPrefix("ref:") { payment["ref"] = .string(String(key.dropFirst(4))) }
        else if key.hasPrefix("at:" + token + ":"), let ms = Double(key.dropFirst(4 + token.count)) { payment["at"] = .number(ms) }
        else if key != "tok:" + token { return nil }
        guard PortalPaymentQuestion.paymentKey(token, payment) == key else { return nil }
        let currency = PortalPaymentQuestion.jobCurrency(.object(job), settings: settingsDict, clients: clientRows)
        var q = PortalQuestions.Entry(jobId: id, token: token, key: key, amount: amount, currency: currency,
                                      day: Self.plainString(note["day"]) ?? Self.localDay(),
                                      recordedOn: Self.plainString(job["paidAt"]),
                                      item: .object(["token": .string(token), "payment": .object(payment)]),
                                      askedAt: StoreWriter.iso(Date()))
        q.paidNow = PortalPaymentQuestion.number(job["paidAmount"]) ?? 0
        q.paidNowCurrency = currency
        return q
    }

    /// The portal payment recorded on job `id` most recently and not yet
    /// taken back, by its key — what the inspector's undo link acts on.
    func undoablePortalDeposit(_ id: Order.ID) -> String? {
        guard case .array(let log)? = portalRecord(id)?["portalPayments"] else { return nil }
        for entry in log.reversed() {
            guard case .object(let o) = entry else { continue }
            if o["outcome"] == .string("recorded"), let key = Self.plainString(o["key"]) { return key }
            // The owner's own "Same" (#92, noteSame): no money moved, and the
            // undo takes the note off so the payment is asked about again.
            if o["outcome"] == .string("matched"), o["byOwner"] == .bool(true),
               let key = Self.plainString(o["key"]) { return key }
        }
        return nil
    }

    /// Take a portal payment back off the job (`undoPortalPayment`): what it
    /// added comes off the paid figure, and its note stays, marked undone, so
    /// no later check — this Mac's or the other app's — records it again.
    func undoPortalDeposit(_ id: Order.ID, key: String) async {
        // Undoing the owner's own "Same" (#3099 re-check): the question is held
        // again BEFORE the note comes off, so no look in between records the
        // payment. Taken back off if the undo does not happen.
        let rehold = portalQuestionForOwnerSame(id, key: key)
        if let q = rehold, let build = source.build {
            let file = PortalQuestions.holding(PortalQuestions.load(beside: build.storeURL), q)
            if (try? PortalQuestions.save(file, beside: build.storeURL)) != nil { portalQuestions = file.entries }
        }
        var back: KhaytEngine.PortalUndo?
        let wrote = await writeToOneOrder(id, named: words.callIt("mac.undo_portal_deposit"),
                                          as: .person("invoicing", "edit")) { order, engine, root in
            let out = try await engine.portalUndoPayment(order: order, key: key, settings: Self.settings(root),
                                                         orders: Self.rows(root, "printLog"),
                                                         clients: Self.rows(root, "clients"))
            guard out.ok else { throw MoveRefused(sentence: self.words.callIt("mac.move_gone")) }
            back = out
            return OneOrderEdit(order: out.order,
                                activity: "\(id) → " + self.words.callIt("mac.undo_portal_deposit"))
        }
        if portalDepositUndo?.key == key { portalDepositUndo = nil }
        if !(wrote && back != nil), let q = rehold, let build = source.build {
            // The note is still on the job: the question it answered goes again.
            let file = PortalQuestions.removing(PortalQuestions.load(beside: build.storeURL), id: q.id)
            if (try? PortalQuestions.save(file, beside: build.storeURL)) != nil { portalQuestions = file.entries }
        }
        guard wrote, let back else { return }
        moveNotices = [words.callIt("cloud.portal_deposit_undone",
                                    ["amount": .string(Money.text(back.amount, back.currency))])]
        await republishPortalIfPublished(id)
    }

    /// What happened to a portal payment, in the shop's words.
    func portalDepositSentence(_ done: KhaytEngine.PortalPayment, another: Bool = false, log: Bool = false,
                               item: JSONValue? = nil, answered: Bool = false) -> String {
        let amount: [String: JSONValue] = ["amount": .string(Money.text(done.amount, done.currency))]
        let order: [String: JSONValue] = { if case .object(let o) = done.order { return o }; return [:] }()
        // A person's answer to "Same payment, or another?" says what it did in
        // the words the question was asked in (Figma page 31, F).
        if answered, done.outcome == "matched" {
            return words.callIt("portalq.same_done", ["amount": amount["amount"]!,
                                                      "day": .string(Self.plainString(order["paidAt"]).map { String($0.prefix(10)) } ?? "")])
        }
        if answered, another, done.outcome == "recorded" {
            let day: String = {
                guard case .array(let notes)? = order["portalPayments"], case .object(let n)? = notes.last,
                      case .string(let d)? = n["day"] else { return "" }
                return d
            }()
            let paid: Double = { if case .number(let n)? = order["paidAmount"] { return n }; return 0 }()
            return words.callIt("portalq.another_done", ["amount": amount["amount"]!, "day": .string(day),
                                                         "paid": .string(Money.text(paid, done.currency))])
        }
        // Another, said by a person, on a job that owes nothing more: real money
        // came twice. The rule keeps it off the job; the shop is told what to do
        // (Dev Hub, Dec 5; Figma page 31 F), and the job's log keeps the fact.
        // Chosen by the OUTCOME the rule returned, never by the answer given
        // (Dev Hub, Dec 5): the text can never say "not added" when the rule
        // recorded it. `overpaid` (#3055, once the lib carries it): owed back.
        if done.outcome == "overpaid" {
            return words.callIt("portalq.overpaid_recorded", amount)
        }
        if another, done.outcome == "settled" {
            let day: String = {
                guard case .object(let o) = done.order, case .array(let notes)? = o["portalPayments"],
                      case .object(let n)? = notes.last, case .string(let d)? = n["day"] else { return "" }
                return d
            }()
            if log {
                return words.callIt("portalq.another_settled_log", ["amount": amount["amount"]!, "day": .string(day)])
            }
            let provider = item.flatMap(PortalQuestions.provider) ?? words.callIt("portalq.provider_generic")
            return words.callIt("portalq.another_settled", ["amount": amount["amount"]!, "provider": .string(provider)])
        }
        switch done.outcome {
        case "recorded": return words.callIt("cloud.portal_deposit_recorded", amount)
        case "matched": return words.callIt("cloud.portal_deposit_matched", amount)
        case "settled": return words.callIt("cloud.portal_deposit_settled", amount)
        default: return words.callIt("cloud.portal_deposit_no_amount")
        }
    }

    /// The conversation behind a published job's link.
    func portalThread(_ id: Order.ID) async throws -> [KhaytEngine.PortalMessage] {
        guard let engine, let tok = portalToken(id) else { return [] }
        let creds = try await portalCredentials()
        return try await PortalClient.messages(pubToken: tok, baseUrl: creds.url, shopId: creds.shopId,
                                               token: creds.token, engine: engine)
    }

    /// Answer the customer, as the shop. A viewer cannot; the sheet hides it.
    func replyOnPortal(_ id: Order.ID, text: String) async throws {
        // A message to the customer, in the shop's name: the lock's edit.
        guard permitted("orders", "edit") else { throw CocoaError(.userCancelled) }
        let said = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !said.isEmpty, let engine, let tok = portalToken(id) else { return }
        let creds = try await portalCredentials()
        try await PortalClient.reply(pubToken: tok, text: String(said.prefix(2000)), baseUrl: creds.url,
                                     shopId: creds.shopId, token: creds.token, engine: engine)
    }

    /// Republish a published job's page after an edit that is not a move —
    /// shipped, a tracking update, a payment — as the desktop's
    /// `order-flows.js` does after each. Nothing when the job owes nothing
    /// (`requestFor` decides: published, connected, trial allows).
    @discardableResult
    func republishPortalIfPublished(_ id: Order.ID, quiet: Bool = false, still: Bool = false) async -> Bool {
        guard engine != nil, let raw = portalRecord(id) else { return false }
        let token = Self.plainString(raw["trackingToken"])
        let built: PortalRefresh?
        do {
            built = try await portalPage(.object(raw), settings: settingsDict, clients: clientRows,
                                         orders: orderRows, now: Date())
        } catch {
            // The engine THREW: not "nothing to publish". Kept owed, tried again
            // on the ladder, never cleared (#3067 review 5).
            if let token { await keepRepublishFailed(token, status: nil) }
            return false
        }
        guard let portal = built else {
            // Nothing to publish now (unpublished, cloud off): nothing is owed either.
            if let token { await keepRepublish(token, PortalRepublish.settled) }
            return false
        }
        await markPagePublisher(id, still: still)
        return await refresh(portal, quiet: quiet)
    }

    /// The portal look's share of republishing (`renderer/portal-watch.js`):
    /// a failed republish whose wait is over is tried again, and a published
    /// quote whose last day has passed is republished ONCE per expiry date so
    /// its deposit comes off the page and the `due`. Quiet: the job page says
    /// a page the cloud refused for good.
    ///
    /// Only on a book this Mac owns, by a role that may publish (#3067 review
    /// 3): a read-only Mac cannot keep the outcome, so it would PUT every owed
    /// job and expired quote again on every look, for ever.
    /// `pull`: for tests, in place of asking the cloud.
    func drainPortalRepublish(now: Date = Date(), pull: (@MainActor () async -> Bool)? = nil) async {
        guard let build = source.build, StoreLock.weOwnIt(build), cloudRoleCanWrite else {
            if !pagesLeft.isEmpty { pagesLeft = [] }
            return
        }
        let nowMs = Self.nowMs(now)
        readPageWaits(build)
        let hadWaits = pageWaits
        func due() -> [(id: String, others: Bool)] {
            orderRows.compactMap { r in
                guard case .object(let o) = r, PortalRepublish.due(o, nowMs: nowMs), let id = Self.recordId(r),
                      pageTurn(o, key: Self.owedPageKey(id), nowMs: nowMs) else { return nil }
                return (id, isOthersPage(o))
            }
        }
        var owed = due()
        if owed.contains(where: \.others) {
            let answered: Bool
            if let pull { answered = await pull() } else { answered = await pullBeforeTakingOver() }
            guard source.build?.storeURL == build.storeURL, StoreLock.weOwnIt(build), cloudRoleCanWrite else { return }
            // As the book is now: a page sent elsewhere meanwhile is owed no more.
            owed = due().filter {
                !$0.others || Self.mayTakeOver(answered: answered, seenAt: pageWaits[Self.owedPageKey($0.id)], nowMs: nowMs)
            }
        }
        for (id, _) in owed { await republishPortalIfPublished(id, quiet: true, still: true) }
        let expired = PortalRepublish.expiredQuotes(orderRows, today: Self.localDay(now)).compactMap { r -> (String, String)? in
            guard case .object(let o) = r, let id = Self.recordId(r), let day = Self.plainString(o["quoteExpiresAt"]) else { return nil }
            // A quote already owed a retry waits for it, through the same backoff;
            // one the cloud refused (given up) is not asked again here (portal-watch.js).
            if o["portalRepublishOwed"] == .bool(true) || o["portalRepublishGaveUp"] == .bool(true) { return nil }
            guard pageTurn(o, key: Self.expiredPageKey(id, day: day), nowMs: nowMs) else { return nil }
            return (id, day)
        }
        defer { keepPageWaits(build, had: hadWaits, nowMs: nowMs) }
        for (id, day) in expired where await republishPortalIfPublished(id, quiet: true, still: true) {
            // lock: system — the page went up without the deposit; owed once per expiry date.
            _ = try? await StoreWriter.updateRecordOffMain(build, collection: "printLog", id: id) { r in
                r["portalExpiryPublished"] = .string(day)
            }
            await load(source)
        }
    }

    /// A portal failure in words a shop can act on.
    func portalSentence(_ error: Error) -> String {
        if case PortalClient.Failure.owner(let said)? = error as? PortalClient.Failure {
            switch said.code {
            case "viewer": return words.callIt("mac.portal_viewer")
            case "other_shop": return words.callIt("mac.portal_other_shop")
            case "rate": return words.callIt("mac.portal_rate")
            case "not_this_shop": return words.callIt("mac.portal_not_here")
            default: return words.callIt("mac.portal_failed") + " " + said.text
            }
        }
        if let failure = error as? PortalClient.Failure {
            return words.callIt("mac.portal_failed") + " " + (failure.errorDescription ?? "")
        }
        return words.callIt("mac.portal_failed") + " " + ErrorText.plain(error)
    }
}
