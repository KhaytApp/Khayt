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
        let handled = file.entries.filter { portalKeyOnJob(jobId: $0.jobId, key: $0.key) }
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
            // Same, but the job no longer matches: nothing written, asked afresh.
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
