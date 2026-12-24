import Foundation
import AppKit
import KhaytCore

/// Tabby and Tamara pay-later links: made from a job, and finished on their own.
///
/// ── WHAT THE DESKTOP DOES, AND THIS DOES THE SAME ─────────────────────────
///
/// A link is made from the job (`renderer/integrations.js openBnplModal`): what
/// is still owed on it (`KhaytBnplRequests.checkoutArgs` — the bill, tax on top
/// included, less what was paid), its document number as the reference, the customer's name,
/// phone and email. The provider's id for it is remembered on the job as
/// `order.bnplLinks[]` (`lib/bnpl-confirm.js linkRecord` / `addLink`).
///
/// Neither provider can tell Khayt the customer has paid — Khayt has no public
/// address — so while the app is open it ASKS (`renderer/bnpl-watch.js`):
/// every open link younger than 30 days is checked, the step the provider is
/// waiting for is taken (Tamara's authorise, due within 72 hours of approval;
/// Tabby's capture, without which nothing is settled), and a paid link is
/// recorded on its job through the payment rule, with the receipt email and
/// webhooks the Record Payment sheet would send. A Tamara order Khayt
/// authorised is then captured once its job has shipped or been handed over.
///
/// The requests themselves are `lib/bnpl-requests.js`, carried by
/// `BnplClient`; the record-keeping is the shared rules', called through the
/// engine. Nothing here decides what "paid" means.
///
/// ── HOW OFTEN ─────────────────────────────────────────────────────────────
///
/// Every ten minutes, as the desktop does, and when the app comes to the front
/// — at most once a minute. A provider that answers 429 holds the watch off for
/// an hour. A link that cannot be checked is left open and asked about again
/// next time, quietly; only a STEP that failed (an authorise or a capture
/// refused) is said, because that is money waiting on the shop.
extension Shop {

    static let bnplWatchEvery: Duration = .seconds(10 * 60)
    static let bnplWatchMinGap: TimeInterval = 60
    static let bnplWatchBackOff: TimeInterval = 60 * 60
    static let bnplProviders = ["tabby", "tamara"]

    /// The real round trip; a test puts a stub here. No test reaches a provider.
    nonisolated(unsafe) static var bnplFetch: BnplClient.Fetch = { r in try await URLSession.shared.data(for: r) }

    // MARK: - Settings

    /// `settings.bnpl[provider]`, as stored.
    func bnplConfig(_ provider: String) -> [String: JSONValue] {
        guard case .object(let b)? = settingsDict["bnpl"], case .object(let row)? = b[provider] else { return [:] }
        return row
    }

    /// Switched on (`bnplWatchEnabled`).
    func bnplEnabled(_ provider: String) -> Bool {
        Self.plainBool(bnplConfig(provider)["enabled"]) == true
    }

    /// The providers a link can be made with now: switched on AND holding a
    /// key — the desktop's pay-later dialog lists exactly these.
    var bnplProvidersOffered: [String] {
        Self.bnplProviders.filter { bnplEnabled($0) && !(Self.plainString(bnplConfig($0)["apiKey"]) ?? "").isEmpty }
    }

    /// Whether a job offers "Pay later link": Tabby or Tamara switched on, as
    /// the desktop's card button is offered on any job then.
    func offersBnpl(_ job: Order?) -> Bool {
        // Never on a voided invoice: there is nothing to pay.
        guard let job, !job.voided else { return false }
        return Self.bnplProviders.contains(where: bnplEnabled)
    }

    /// The shop's key for a provider, opened from the book — never what a
    /// field holds.
    private func bnplKey(_ provider: String) async throws -> String {
        try await Secrets.open(Self.plainString(bnplConfig(provider)["apiKey"]) ?? "", for: source)
    }

    // MARK: - Making a link

    /// What making a link came to: the link, or the provider's own words.
    struct BnplLinkOutcome: Equatable {
        var url: String?
        var problem: String?
        /// False when the provider gave a link but no id to follow, so this
        /// app cannot finish the payment by itself.
        var watched = false
        /// What the customer is asked for, when that is not in the job's currency.
        var asks: String?
    }

    /// Make a checkout link for job `id`, and remember it on the job so the
    /// watch can finish the payment.
    func makeBnplLink(_ id: Order.ID, provider: String) async -> BnplLinkOutcome {
        guard permitted("invoicing", "edit") else {
            return BnplLinkOutcome(problem: words.callIt(needsSignIn ? "mac.lock_sign_in_first" : "mac.lock_not_allowed"))
        }
        guard Self.bnplProviders.contains(provider) else { return BnplLinkOutcome(problem: "Unknown provider") }
        guard source.build != nil else { return BnplLinkOutcome(problem: words.callIt("mac.move_sample")) }
        guard let engine, let raw = portalRecord(id) else { return BnplLinkOutcome(problem: words.callIt("mac.move_gone")) }
        // A voided invoice is asked for no money (#2954 read).
        if Self.invoiceVoided(.object(raw)) { return BnplLinkOutcome(problem: words.callIt("inv.already_voided")) }
        if let why = priceNotSet(id) { return BnplLinkOutcome(problem: why) }
        if let why = await storeRefuses(id, .payLink) { return BnplLinkOutcome(problem: why.isEmpty ? nil : why) }
        let result: BnplResult
        let args: JSONValue
        do {
            let order = JSONValue.object(raw)
            args = try await engine.bnplCheckoutArgs(
                order: order, provider: provider, settings: settingsDict, clients: clientRows,
                buyerName: Self.emailClientName(for: raw, in: clientRows), orders: orderRows)
            if case .object(let a) = args, let why = a["refused"] {
                // Each reason in its own words: a job with no saved rate still owes its money.
                let key = switch Self.plainString(why) {
                case "no_rate": "bnpl.no_rate"
                case "voided": "inv.already_voided"
                default: "inst.nothing_owed"
                }
                return BnplLinkOutcome(problem: words.callIt(key, [
                    "job": .string(Self.plainString(a["jobCurrency"]) ?? ""),
                    "currency": .string(Self.plainString(a["currency"]) ?? ""),
                    "service": .string(provider == "tamara" ? "Tamara" : "Tabby")]))
            }
            let key = try await bnplKey(provider)
            result = try await BnplClient.run("checkout", args: args, key: key, engine: engine, fetch: Self.bnplFetch)
        } catch {
            return BnplLinkOutcome(problem: said(error))
        }
        guard result.ok, let url = result.url, !url.isEmpty else {
            return BnplLinkOutcome(problem: result.error ?? "Failed")
        }
        // Remembered on the job, as the desktop does it — only for a link the
        // provider actually made. Not on Undo: taking the record back would
        // leave a customer's payment nobody finishes.
        var watched = false
        await writeToOneOrder(id, named: words.callIt("mac.bnpl_title"), as: .person("invoicing", "edit"),
                              undoable: false) { order, engine, _ in
            guard let next = try await engine.bnplAddLink(
                order: order, provider: provider, created: result, asked: args,
                at: ISO8601DateFormatter.bnpl.string(from: Date())) else { return OneOrderEdit(order: order) }
            watched = true
            return OneOrderEdit(order: next)
        }
        var asks: String?
        if case .object(let a) = args, let code = Self.plainString(a["currency"]),
           code != Self.plainString(a["jobCurrency"]), let amount = Self.plainNumber(a["amount"]) {
            asks = Self.bnplPaidText(amount, code)
        }
        return BnplLinkOutcome(url: url, problem: nil, watched: watched, asks: asks)
    }

    // MARK: - The watch

    func startWatchingBnpl() {
        guard bnplWatchTask == nil else { return }
        bnplWatchTask = Task { [weak self] in
            // After the window has settled, as the desktop waits 20 s.
            try? await Task.sleep(for: .seconds(20))
            while !Task.isCancelled {
                await self?.checkBnplNow()
                try? await Task.sleep(for: Self.bnplWatchEvery)
            }
        }
        if bnplWatchObserver == nil {
            bnplWatchObserver = NotificationCenter.default.addObserver(
                forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    Task { await self.checkBnplNow() }
                }
            }
        }
    }

    func stopWatchingBnpl() {
        bnplWatchTask?.cancel()
        bnplWatchTask = nil
        if let token = bnplWatchObserver { NotificationCenter.default.removeObserver(token) }
        bnplWatchObserver = nil
    }

    /// One look at every open link: never two at a time, and one failing link
    /// never stops the rest (`checkBnplLinks`).
    func checkBnplNow(now: Date = Date()) async {
        guard !bnplWatchBusy, let engine, source.build != nil else { return }
        guard Self.bnplProviders.contains(where: bnplEnabled) else { return }
        if let notBefore = bnplWatchNotBefore, now < notBefore { return }
        if let last = bnplWatchedAt, now.timeIntervalSince(last) < Self.bnplWatchMinGap { return }
        bnplWatchBusy = true
        defer { bnplWatchBusy = false }
        bnplWatchedAt = now
        let at = ISO8601DateFormatter.bnpl.string(from: now)
        // lock: system — a payment the customer made at their provider, finished and recorded; no person acts here.
        let due = (try? await engine.bnplLinksToCheck(orders: orderRows, now: at)) ?? []
        for link in due {
            let r: BnplResult
            do {
                let key = try await bnplKey(link.provider)
                r = try await BnplClient.run("check", args: .object([
                    "provider": .string(link.provider), "id": .string(link.id),
                    "currency": link.currency.map(JSONValue.string) ?? .null,
                ]), key: key, engine: engine, fetch: Self.bnplFetch)
            } catch {
                continue   // the Keychain, or the engine: quietly, and again next time
            }
            if r.status == 429 { bnplWatchNotBefore = now.addingTimeInterval(Self.bnplWatchBackOff); break }
            await recordBnplCheck(link, result: r, at: at)
        }
        await captureShippedTamara(now: now)
    }

    /// Write what one check found onto its job — as `checkBnplLinks` does,
    /// against the job as it is NOW (it may have changed while the provider
    /// was being asked).
    func recordBnplCheck(_ link: KhaytEngine.BnplDue, result r: BnplResult, at: String) async {
        guard let engine, let raw = portalRecord(link.orderId) else { return }
        let today = Self.localDay()
        // A look before the write: most checks find nothing new, and a write
        // that changes nothing still takes the book's lock.
        guard let peek = try? await engine.bnplApplyCheck(
            order: .object(raw), provider: link.provider, id: link.id, result: r, today: today, at: at,
            settings: settingsDict, orders: orderRows, clients: clientRows,
            overpaidWrites: Self.bnplOverpaidWrites)
        else { return }
        let name = link.provider == "tamara" ? "Tamara" : "Tabby"
        let project = Self.plainString(raw["project"]).flatMap { $0.isEmpty ? nil : $0 }
            ?? Self.plainString(raw["jobNumber"]) ?? link.orderId
        switch peek.outcome {
        case "failed":
            if peek.stepFailed == true {
                moveNotices.append(words.callIt("bnpl.confirm_failed", [
                    "service": .string(name), "project": .string(project), "error": .string(r.error ?? "")]))
            }
            return
        case "gone", "same":
            return
        default:
            break
        }

        let keptProblem = moveProblem
        let keptNotices = moveNotices
        var outcome = ""
        var afterVoid = false
        var unapplied = false
        var overpaid = 0.0
        var got = ""
        var heldKey: String?
        var askedShort: Double?
        var owed: [KhaytEngine.WebhookDelivery] = []
        var mail: OrderEmail?
        // Not on Undo: putting the link back to open would have the next look
        // record the same payment again.
        let wrote = await writeToOneOrder(link.orderId, named: words.callIt("pay.modal_title"),
                                          as: .system("a pay-later payment the provider confirmed"),
                                          undoable: false) { order, engine, root in
            let settings = Self.settings(root)
            let clients = Self.rows(root, "clients")
            // The money is recorded in the same crossing, by lib/bnpl-confirm.js
            // recordPaid (#3141): what the job owes now onto it, the rest of
            // THIS link's money owed back to the customer (order.overpaid),
            // and a job already paid in full moves no money and holds the link
            // for review (Apply / It was the same payment). Never capped at the
            // bill and dropped (#3139), once per link.
            let checked = try await engine.bnplApplyCheck(
                order: order, provider: link.provider, id: link.id, result: r, today: today, at: at,
                settings: settings, orders: Self.rows(root, "printLog"), clients: clients,
                overpaidWrites: Self.bnplOverpaidWrites)
            outcome = checked.outcome
            guard checked.outcome == "paid", let done = checked.recorded else {
                return OneOrderEdit(order: checked.order)
            }
            got = Self.bnplPaidText(checked.got?.amount ?? 0, checked.got?.currency ?? "")
            heldKey = Self.bnplHeldKey(checked.heldFor)
            askedShort = checked.askedShort
            unapplied = done.unapplied == true
            overpaid = done.overpaid ?? 0
            let moved = !unapplied && done.repeat != true
            // The same question `recordPayment` asks before keeping money —
            // only when money moved: a held link sends nothing.
            // The provider has the customer's money: RECEIVED. On an invoice
            // voided since the link was made it is recorded and flagged, never
            // refused (#2960) — refusing would drop money already taken.
            afterVoid = done.paidAfterVoid == true
            try Self.throwIfRefused(done, words: self.words, settings: settings)
            if moved {
                (owed, mail) = try await self.bnplMoneyEffects(done, settings: settings, clients: clients, engine: engine)
            }
            return OneOrderEdit(order: done.order)
        }
        // Quiet: a refused write (a channel this app cannot send on) leaves the
        // link open and is asked about again; the shop's own banner is theirs.
        guard wrote else { moveProblem = keptProblem; moveNotices = keptNotices; return }
        moveNotices = keptNotices
        guard outcome == "paid" else { return }
        // What came in is said in the currency it came in; what is owed, or owed back, in the job's.
        let jobCode = PortalPaymentQuestion.jobCurrency(.object(raw), settings: settingsDict, clients: clientRows)
        let said: [String: JSONValue] = ["service": .string(name), "project": .string(project), "amount": .string(got)]
        if let heldKey {
            // How much, or what it is worth in the job's currency, is not known: nothing was
            // recorded, and the shop checks it with the provider.
            moveNotices.append(words.callIt(heldKey, said))
        } else if unapplied {
            // Already paid in full: nothing moved, the link waits on the job
            // and in Needs attention for Apply or "It was the same payment".
            moveNotices.append(words.callIt("bnpl.already_paid", said))
        } else {
            moveNotices.append(words.callIt("bnpl.confirmed", ["service": .string(name), "project": .string(project)]))
        }
        if let askedShort {
            // A link from an older Khayt asked for the job's bare number: the rest is still owed.
            moveNotices.append(words.callIt("bnpl.asked_short", said.merging([
                "owed": .string(Money.text(askedShort, jobCode, digits: CurrencyDigits.minor(jobCode)))]) { _, new in new }))
        }
        if overpaid > 0.0005 {
            moveNotices.append(words.callIt("pay.overpaid", [
                "amount": .string(Money.text(overpaid, jobCode, digits: CurrencyDigits.minor(jobCode)))]))
        }
        if afterVoid { moveNotices.append(words.callIt("inv.paid_after_void")) }
        if let mail { await post(mail) }
        if !owed.isEmpty { await fire(owed) }
        await republishPortalIfPublished(link.orderId)
    }

    /// "Apply to this job" on a held Tabby/Tamara payment (#3141): what the
    /// job owes now onto it, the rest owed back (lib/bnpl-confirm.js
    /// `applyUnapplied`, refused `over_owed` / `would_lower` with nothing
    /// changed). Invoicing's, as the desktop's `settleUnapplied`.
    func applyHeldBnpl(_ id: Order.ID, linkId: String) async {
        guard permitted("invoicing", "edit") else { return }
        let today = Self.localDay()
        var overpaid = 0.0
        var currencyCode = currency
        let held = orders.first { $0.id == id }
        let project = held.map { $0.project.isEmpty ? $0.reference : $0.project } ?? id
        var owed: [KhaytEngine.WebhookDelivery] = []
        var mail: OrderEmail?
        let wrote = await writeToOneOrder(id, named: words.callIt("bnpl.apply"),
                                          as: .person("invoicing", "edit")) { order, engine, root in
            let settings = Self.settings(root)
            let clients = Self.rows(root, "clients")
            let out = try await engine.bnplApplyHeld(
                order: order, linkId: linkId, today: today, settings: settings,
                orders: Self.rows(root, "printLog"), clients: clients, overpaidWrites: Self.bnplOverpaidWrites)
            // Already applied or dismissed (another computer): nothing to do.
            // Refused (`would_lower`; `over_owed` only without overpaidWrites):
            // still held, nothing changed. Gone: applied or dismissed already.
            // `amount` / `currency` / `no_rate`: still not known in the job's currency. Said as that,
            // with what came in, never as a job that would be shown as paid less.
            if out.outcome == "refused", let key = Self.bnplHeldKey(out.recorded?.refused) {
                let provider = BnplHeld.links(order).first { JSSemantics.text($0["id"]) == linkId }?["provider"]
                throw MoveRefused(sentence: self.words.callIt(key, [
                    "service": .string(provider == .string("tamara") ? "Tamara" : "Tabby"),
                    "project": .string(project),
                    "amount": .string(Self.bnplPaidText(out.got?.amount ?? 0, out.got?.currency ?? ""))]))
            }
            guard out.outcome == "applied", let done = out.recorded else {
                throw MoveRefused(sentence: self.words.callIt(
                    out.outcome == "refused" ? Self.bnplRefusalKey(out.recorded?.refused) : "mac.bnpl_settled"))
            }
            // Applying moves money, as a confirmation does: the same question
            // before keeping it, and the same receipt after (renderer/job-page.js
            // settleUnapplied runs runPaymentEffects).
            (owed, mail) = try await self.bnplMoneyEffects(done, settings: settings, clients: clients, engine: engine)
            overpaid = done.overpaid ?? 0
            if let c = done.currency, !c.isEmpty { currencyCode = c }
            return OneOrderEdit(order: done.order)
        }
        guard wrote else { return }
        moveNotices = [overpaid > 0.0005
            ? words.callIt("pay.overpaid", ["amount": .string(Money.text(overpaid, currencyCode,
                                                                          digits: CurrencyDigits.minor(currencyCode)))])
            : words.callIt("bnpl.applied")]
        if let mail { await post(mail) }
        if !owed.isEmpty { await fire(owed) }
        await republishPortalIfPublished(id)
    }

    /// The words for an Apply the rule refused, one per reason: `over_owed`
    /// (more than the job owes, only without overpaidWrites) and `would_lower`
    /// (recording it would lower what the job shows as paid).
    nonisolated static func bnplRefusalKey(_ reason: String?) -> String {
        reason == "over_owed" ? "mac.bnpl_apply_over_owed" : "mac.bnpl_apply_refused"
    }

    /// "It was the same payment": the held link is marked and NO money moves
    /// (native `BnplHeld.dismiss`, lib/bnpl-confirm.js `dismissUnapplied`).
    func dismissHeldBnpl(_ id: Order.ID, linkId: String) async {
        guard permitted("invoicing", "edit") else { return }
        let now = ISO8601DateFormatter().string(from: Date())
        // One held because its worth was not known was never "the same payment": the shop took care
        // of it. Its line going is the answer; the sentence for the other kind would be untrue.
        let handled = orders.first { $0.id == id }?.heldBnpl.first { $0.id == linkId }?.heldFor != nil
        let wrote = await writeToOneOrder(id, named: words.callIt(handled ? "bnpl.handled" : "bnpl.same_payment"),
                                          as: .person("invoicing", "edit")) { order, _, _ in
            guard let out = BnplHeld.dismiss(order, linkId: linkId, now: now) else {
                throw MoveRefused(sentence: self.words.callIt("mac.bnpl_settled"))
            }
            return OneOrderEdit(order: out, republish: false)
        }
        if wrote { moveNotices = handled ? [] : [words.callIt("bnpl.dismissed")] }
    }

    /// The job's currency, the shop's and the job's saved rate, as `BnplReview` reads them.
    func bnplMoney(_ job: Order) -> BnplReview.Money {
        BnplReview.Money(job: jobMoneyCode(job), shop: currency, fxRate: job.payLaterRate ?? 0)
    }

    /// Payments an older version booked at the bare number, still to be checked.
    func bnplBookedBare(_ job: Order) -> [BnplReview.Bare] {
        job.payLater.isEmpty ? [] : BnplReview.bookedBare(job.payLater, money: bnplMoney(job))
    }

    func canApplyHeld(_ l: Order.HeldBnpl, on job: Order) -> Bool {
        BnplReview.canApply(heldFor: l.heldFor, amount: l.amount, currency: l.currency, money: bnplMoney(job))
    }

    /// "I've checked it": the payment is not listed again. No money moves.
    func reviewBookedBnpl(_ id: Order.ID, linkId: String) async {
        guard permitted("invoicing", "edit") else { return }
        let now = ISO8601DateFormatter().string(from: Date())
        await writeToOneOrder(id, named: words.callIt("bnpl.checked"), as: .person("invoicing", "edit")) { order, _, _ in
            guard let out = BnplReview.reviewed(order, linkId: linkId, now: now) else {
                throw MoveRefused(sentence: self.words.callIt("mac.bnpl_settled"))
            }
            return OneOrderEdit(order: out, republish: false)
        }
    }

    /// What a pay-later payment that MOVED money owes the world outside the
    /// book, for a confirmation and for Apply alike: refused first when a
    /// channel it reaches cannot be sent from this app (`recordPayment`'s own
    /// question), then the webhooks and the customer's receipt.
    func bnplMoneyEffects(_ done: PaymentRecorded, settings: [String: JSONValue], clients: [JSONValue],
                          engine: KhaytEngine) async throws -> ([KhaytEngine.WebhookDelivery], OrderEmail?) {
        let reaches = (try? await engine.paymentOutbound(
            order: done.order, settings: settings, clients: clients)) ?? []
        let cannotSend = await Self.channelsThisAppCannotSend(reaches, settings: settings, engine: engine)
        if !cannotSend.isEmpty { throw MoveRefused(sentence: words.outboundRefusal(cannotSend)) }
        let owed = await Self.bnplWebhooks(done, settings: settings, clients: clients, engine: engine)
        let mail = await Self.paymentEmail(after: done, settings: settings, clients: clients, engine: engine,
                                           statusLabel: words.callIt("mac.payment_received_label"))
        return (owed, mail)
    }

    /// The webhooks a recorded pay-later payment owes (a check that moved
    /// money, or Apply on a held link): one place, so both answer alike.
    nonisolated static func bnplWebhooks(_ done: PaymentRecorded, settings: [String: JSONValue],
                                         clients: [JSONValue], engine: KhaytEngine) async -> [KhaytEngine.WebhookDelivery] {
        guard let asked = done.webhookEffects, !asked.isEmpty else { return [] }
        return (try? await engine.webhookDeliveries(
            order: done.order, effects: asked, settings: DevConnectors.withDev(settings),
            shopName: plainString(settings["bizEn"]) ?? plainString(settings["bizAr"]) ?? "Khayt",
            clientName: emailClientName(for: asObject(done.order) ?? [:], in: clients),
            currency: PortalPaymentQuestion.jobCurrency(done.order, settings: settings, clients: clients),
            at: ISO8601DateFormatter().string(from: Date()),
            nowMs: Date().timeIntervalSince1970 * 1000)) ?? []
    }

    /// The BNPL path keeps money above the bill as owed back (#3141, Dev Hub
    /// Dec 8): dropping it was #3139, and the Mac shows owed-back money. The
    /// portal's own path stays on `overpaidWrites` until its screens are in.
    nonisolated static let bnplOverpaidWrites = true

    /// What a pay-later customer paid, in the currency they paid in (the desktop's `bnplPaidText`).
    /// With no readable currency it is the bare figure, never the job's symbol beside it.
    nonisolated static func bnplPaidText(_ amount: Double, _ currency: String) -> String {
        guard currency.wholeMatch(of: /[A-Z]{3}/) != nil else { return Words.plain(.number(amount)) }
        return Money.text(amount, currency, digits: CurrencyDigits.minor(currency))
    }

    /// The sentence for a payment whose value in the job's currency is not known (the desktop's
    /// `bnplHeldKey`), or nil for any other reason, `over_owed` and `would_lower` included.
    nonisolated static func bnplHeldKey(_ reason: String?) -> String? {
        switch reason {
        case "amount": "bnpl.held_amount"
        case "currency", "no_rate": "bnpl.held"
        default: nil
        }
    }

    /// Tamara: capture each authorised order whose job has gone out
    /// (`captureShippedTamara`, rule `linksToCapture`).
    func captureShippedTamara(now: Date = Date()) async {
        guard let engine, source.build != nil, bnplEnabled("tamara") else { return }
        if let notBefore = bnplWatchNotBefore, now < notBefore { return }
        let at = ISO8601DateFormatter.bnpl.string(from: now)
        let due = (try? await engine.bnplLinksToCapture(orders: orderRows, now: at)) ?? []
        for link in due {
            let r: BnplResult
            do {
                let key = try await bnplKey("tamara")
                r = try await BnplClient.run("capture", args: .object([
                    "provider": .string("tamara"), "id": .string(link.id), "shipping": link.shipping ?? .null,
                ]), key: key, engine: engine, fetch: Self.bnplFetch)
            } catch { continue }
            if r.status == 429 { bnplWatchNotBefore = now.addingTimeInterval(Self.bnplWatchBackOff); break }
            guard let raw = portalRecord(link.orderId),
                  let peek = try? await engine.bnplApplyCapture(order: .object(raw), id: link.id, result: r, at: at),
                  peek.changed else { continue }
            let keptProblem = moveProblem
            let keptNotices = moveNotices
            var say: String?
            // lock: system — Tamara told the shipment the shop already made; no person acts here.
            let wrote = await writeToOneOrder(link.orderId, named: words.callIt("pay.modal_title"),
                                              as: .system("Tamara told a shipment the shop made"),
                                              undoable: false) { order, engine, _ in
                let out = try await engine.bnplApplyCapture(order: order, id: link.id, result: r, at: at)
                say = out.sayFailure ? out.error : nil
                return OneOrderEdit(order: out.order)
            }
            moveProblem = keptProblem
            moveNotices = keptNotices
            if wrote, let err = say {
                let project = Self.plainString(raw["project"]).flatMap { $0.isEmpty ? nil : $0 }
                    ?? Self.plainString(raw["jobNumber"]) ?? link.orderId
                moveNotices.append(words.callIt("bnpl.capture_failed", [
                    "project": .string(project), "error": .string(err)]))
            }
        }
    }
}

extension ISO8601DateFormatter {
    /// `new Date().toISOString()`: UTC, with milliseconds.
    static var bnpl: ISO8601DateFormatter {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }
}
