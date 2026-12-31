import Foundation
import KhaytCore

/// Portal payments a person decides (payments design rev 3, R1; Figma page 31
/// D–F; Dev Hub, Dec 5). `recordPortalDeposit` holds a payment of the same
/// figure the shop typed in within three days as a question (`PortalQuestions`)
/// instead of recording it; here the owner, or a manager with invoicing,
/// answers it:
///
///   Same payment     the shared rule with `another` false, and it must say
///                    `matched` on the job as it is — Same never adds money.
///                    If the job changed so it no longer matches, nothing is
///                    written and the question stays, asked afresh.
///   Another payment  `another: true`: recorded on top, still once per payment,
///                    never past what is owed (`settled` / `overpaid` said as
///                    the rule returned them).
///
/// A held payment is never recorded by the timer: only an answer releases it.
/// A question is cleared only by an outcome that settles it (matched,
/// recorded, settled, overpaid, already) — never by a failure, a deleted job
/// or a missing engine, which keep it waiting and say what happened.
extension Shop {

    /// May whoever is at this Mac answer? The owner, or a manager with invoicing.
    var portalQuestionsVisible: Bool { lockAllows("invoicing", "edit") }

    /// The outcomes that settle a question: the rule did something final with the payment.
    nonisolated static let portalAnswerSettles: Set<String> = ["matched", "recorded", "settled", "overpaid", "already"]

    /// Read the waiting questions (after every load of the book). One whose
    /// payment is already on its job — answered on another device, or by the
    /// other app on a shared book — is let go, and said so (#3058 review 5).
    func refreshPortalQuestions() {
        guard let build = source.build else { portalQuestions = []; return }
        let file = PortalQuestions.load(beside: build.storeURL)
        // Not one this Mac is answering right now: its own write noted it, and
        // the answer removes it (#3099 re-check: no false "answered elsewhere").
        let handled = file.entries.filter {
            !portalAnswering.contains($0.id) && portalKeyOnJob(jobId: $0.jobId, key: $0.key)
        }
        guard !handled.isEmpty else { portalQuestions = file.entries; return }
        var next = file
        for e in handled { next = PortalQuestions.removing(next, id: e.id) }
        if (try? PortalQuestions.save(next, beside: build.storeURL)) != nil {
            portalQuestions = next.entries
            moveNotices.append(words.counting(handled.count, "portalq.handled_elsewhere_n"))
        } else {
            portalQuestions = file.entries
        }
    }

    /// A full erase: what the customer typed leaves the questions about their jobs; the payment stays asked.
    func forgetAnswersInQuestions(of jobs: Set<Order.ID>) {
        guard let build = source.build else { return }
        var file = PortalQuestions.load(beside: build.storeURL)
        for i in file.entries.indices where jobs.contains(file.entries[i].jobId) {
            file.entries[i].item = PortalQuestions.paymentOnly(file.entries[i].item)
        }
        guard file.entries != portalQuestions else { return }
        // lock: callers — eraseCustomer
        if (try? PortalQuestions.save(file, beside: build.storeURL)) != nil { portalQuestions = file.entries }
    }

    /// Is this payment already noted on its job?
    func portalKeyOnJob(jobId: Order.ID, key: String) -> Bool {
        guard case .array(let notes)? = portalRecord(jobId)?["portalPayments"] else { return false }
        return notes.contains { if case .object(let o) = $0 { return o["key"] == .string(key) }; return false }
    }

    /// Is this payment held as a question? Read from the sidecar, not memory.
    func portalQuestionHeld(jobId: Order.ID, key: String) -> Bool {
        guard let build = source.build else { return false }
        return PortalQuestions.load(beside: build.storeURL).entries.contains { $0.jobId == jobId && $0.key == key }
    }

    /// The questions about one job.
    func portalQuestions(for jobId: Order.ID) -> [PortalQuestions.Entry] {
        portalQuestions.filter { $0.jobId == jobId }
    }

    /// Hold a payment as a question, once (`recordPortalDeposit`, asking). The
    /// amount is said in the PAYMENT's currency when the portal names one, and
    /// the job's beside it when they differ (#3058 review 6).
    func holdPortalQuestion(_ id: Order.ID, items: JSONValue, token: String,
                            question q: PortalPaymentQuestion.Answer, order: [String: JSONValue]) {
        guard let build = source.build, let item = PortalQuestions.item(in: items, token: token),
              case .object(let it) = item, case .object(let payment)? = it["payment"] else { return }
        let jobCurrency = Self.plainString(order["currency"]) ?? Self.shopCurrencyOf(settingsDict)
        let paidIn = Self.plainString(payment["currency"]).map { $0.uppercased() } ?? jobCurrency
        let entry = PortalQuestions.Entry(
            jobId: id, token: token, key: PortalPaymentQuestion.paymentKey(token, payment),
            amount: q.amount ?? 0, currency: paidIn, day: q.day ?? Self.localDay(),
            recordedOn: q.recordedOn, item: item, askedAt: StoreWriter.iso(Date()),
            jobCurrency: jobCurrency == paidIn ? nil : jobCurrency)
        let file = PortalQuestions.load(beside: build.storeURL)
        let next = PortalQuestions.holding(file, entry)
        guard next != file, (try? PortalQuestions.save(next, beside: build.storeURL)) != nil else { return }
        portalQuestions = next.entries
    }

    /// "Same: it's already in the {paid}" (#92): the owner says the portal
    /// payment IS money already in the job's paid figure, after the job changed
    /// since the question was asked. Noted `matched` under its key (native
    /// `PortalPaymentQuestion.noteSame`, the lib's notePortalPaymentSame);
    /// NO money is added. Not on Edit ▸ Undo, like every portal note: the way
    /// back is the inspector's "Undo portal deposit", which offers an owner's
    /// matched note (`undoablePortalDeposit`), takes it off and HOLDS the
    /// question again first: without the hold, the next look would record the
    /// payment (lib vector 6), the opposite of "undo my Same".
    ///
    /// The figure the owner agreed to is checked AGAIN inside the write,
    /// against the job on disk (#3099 review): a payment typed in or synced
    /// since the button was drawn means "Same" no longer refers to the figure
    /// on screen, so nothing is written and the question is asked again.
    @discardableResult
    func notePortalSame(_ entry: PortalQuestions.Entry) async -> String? {
        guard !portalAnswering.contains(entry.id) else { return nil }
        guard permitted("invoicing", "edit") else { return nil }
        guard let build = source.build else { moveProblem = words.callIt("mac.move_sample"); return nil }
        guard case .object(let it) = entry.item, let payment = it["payment"] else { return nil }
        // Never against nothing paid: "Same" says the money is already in the
        // paid figure, and there is none (#3099 review).
        guard let agreed = entry.paidNow, agreed > 0 else { return nil }
        portalAnswering.insert(entry.id)
        defer { portalAnswering.remove(entry.id) }
        moveProblem = nil
        let now = StoreWriter.iso(Date())
        let done = words.callIt("portalq.same_done", ["amount": .string(Money.text(entry.amount, entry.currency)),
                                                      "day": .string(String((entry.recordedOn ?? entry.day).prefix(10)))])
        // The question STAYS on disk until the note is written (#3099
        // re-check): while it is held, neither a timer look during the write
        // nor the next launch after a crash records the payment. The reload
        // after the write skips it (`portalAnswering`), and it is removed
        // only once the note is in the book.
        var refused: String?
        var movedTo: (paid: Double, currency: String, recordedOn: String?)?
        let wrote = await writeToOneOrder(entry.jobId, named: words.callIt("portalq.same"),
                                          as: .person("invoicing", "edit"), undoable: false) { order, _, root in
            #if DEBUG
            self.portalSameDuringWriteForTests?()
            #endif
            let settings = Self.settings(root), clients = Self.rows(root, "clients")
            // The figure on disk, to the currency's minor unit, against the one agreed to.
            let code = PortalPaymentQuestion.jobCurrency(order, settings: settings, clients: clients)
            let onDisk: Double = { if case .object(let o) = order { return PortalPaymentQuestion.number(o["paidAmount"]) ?? 0 }; return 0 }()
            if PortalPaymentQuestion.minorUnits(onDisk, code) != PortalPaymentQuestion.minorUnits(agreed, code) {
                let at: String? = { if case .object(let o) = order, case .string(let s)? = o["paidAt"] { return s }; return nil }()
                movedTo = (onDisk, code, at)
                throw MoveRefused(sentence: "", code: "portalq_same_moved")
            }
            let r = PortalPaymentQuestion.noteSame(order: order, key: entry.key, payment: payment,
                                                   settings: settings, clients: clients,
                                                   today: Self.localDay(), now: now, pubToken: entry.token)
            guard r.ok else {
                refused = r.refused
                throw MoveRefused(sentence: "", code: "portalq_same_" + (r.refused ?? "refused"))
            }
            return OneOrderEdit(order: r.order, activity: "\(entry.jobId) → " + done)
        }
        // Noted, or already noted elsewhere: either way nothing waits.
        guard wrote || refused == "already" else {
            // Not written: the question waits again, asked with what the job
            // holds now when that is why.
            var again = entry
            if let moved = movedTo {
                await load(source)
                again.paidNow = moved.paid
                again.paidNowCurrency = moved.currency
                again.recordedOn = moved.recordedOn ?? again.recordedOn
            }
            let file = PortalQuestions.replacing(PortalQuestions.load(beside: build.storeURL), again)
            if (try? PortalQuestions.save(file, beside: build.storeURL)) != nil { portalQuestions = file.entries }
            if refused != nil || movedTo != nil { moveProblem = nil }
            if movedTo != nil {
                return words.callIt("portalq.changed", ["amount": .string(Money.text(entry.amount, entry.currency))])
            }
            return refused == "not_paid" ? words.callIt("portalq.not_paid") : (moveProblem ?? words.callIt("portalq.not_recorded"))
        }
        // Noted: the question goes now, and only now.
        let file = PortalQuestions.removing(PortalQuestions.load(beside: build.storeURL), id: entry.id)
        do { try PortalQuestions.save(file, beside: build.storeURL) } catch { moveProblem = self.said(error) }
        portalQuestions = file.entries
        if portalQuestions.isEmpty { reviewingPortalQuestions = false }
        if refused == "already" { return words.callIt("portalq.already") }
        return done
    }

    /// The job is GONE from the book on disk, as the book was last read — not
    /// merely missing from the decoded list (which drops rows it cannot read)
    /// and never on a book that did not load (#3099 review).
    func portalQuestionJobGone(_ entry: PortalQuestions.Entry) -> Bool {
        guard source.build != nil, lastLoadReadBook else { return false }
        return portalRecord(entry.jobId) == nil
    }

    /// "Dismiss: I'll handle it in {provider}" for a question whose job no
    /// longer exists (#92): nothing is recorded anywhere; the question goes.
    func dismissPortalQuestion(_ entry: PortalQuestions.Entry) {
        guard permitted("invoicing", "edit"), let build = source.build else { return }
        guard portalQuestionJobGone(entry) else { return }
        let file = PortalQuestions.removing(PortalQuestions.load(beside: build.storeURL), id: entry.id)
        do { try PortalQuestions.save(file, beside: build.storeURL) } catch { moveProblem = self.said(error); return }
        portalQuestions = file.entries
        if portalQuestions.isEmpty { reviewingPortalQuestions = false }
    }

    /// Answer one question. Returns what was done, in the words the shop sees.
    /// The question stays waiting unless the rule's outcome settles it.
    @discardableResult
    func answerPortalQuestion(_ entry: PortalQuestions.Entry, another: Bool) async -> String? {
        guard !portalAnswering.contains(entry.id) else { return nil }
        guard permitted("invoicing", "edit") else { return nil }
        guard let build = source.build else { moveProblem = words.callIt("mac.move_sample"); return nil }
        portalAnswering.insert(entry.id)
        defer { portalAnswering.remove(entry.id) }
        moveProblem = nil
        let amount = Money.text(entry.amount, entry.currency)
        let done = await recordPortalDepositDetailed(entry.jobId, items: .array([entry.item]), token: entry.token,
                                                     quiet: false, another: another, asking: false)
        switch done.outcome {
        case let o? where Self.portalAnswerSettles.contains(o):
            let file = PortalQuestions.removing(PortalQuestions.load(beside: build.storeURL), id: entry.id)
            do { try PortalQuestions.save(file, beside: build.storeURL) } catch { moveProblem = self.said(error); return done.said }
            portalQuestions = file.entries
            if portalQuestions.isEmpty { reviewingPortalQuestions = false }
            return done.said ?? words.callIt("portalq.already")
        case "changed"?:
            // Same, but the job no longer matches: nothing written. Asked
            // AGAIN with what the job holds now (#92), so "Same" can note it
            // as the money already in the paid figure.
            // From the book as it is NOW: the look before the write that said
            // "changed" read this Mac's memory (#3099 review).
            await load(source)
            if let live = portalRecord(entry.jobId) {
                var again = entry
                again.paidNow = PortalPaymentQuestion.number(live["paidAmount"]) ?? 0
                again.paidNowCurrency = PortalPaymentQuestion.jobCurrency(.object(live), settings: settingsDict,
                                                                          clients: clientRows)
                if case .string(let at)? = live["paidAt"] { again.recordedOn = at }
                let file = PortalQuestions.replacing(PortalQuestions.load(beside: build.storeURL), again)
                if (try? PortalQuestions.save(file, beside: build.storeURL)) != nil { portalQuestions = file.entries }
            }
            return words.callIt("portalq.changed", ["amount": .string(amount)])
        case "job_gone"?:
            let provider = PortalQuestions.provider(of: entry.item) ?? words.callIt("portalq.provider_generic")
            return words.callIt("portalq.job_gone", ["amount": .string(amount), "provider": .string(provider)])
        case "none"?:
            return words.callIt("portalq.not_paid")
        default:
            // The write did not happen (`moveProblem` says why): still waiting.
            return moveProblem ?? words.callIt("portalq.not_recorded")
        }
    }
}
