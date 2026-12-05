import Foundation
import KhaytCore

/// Portal payments a person decides (payments design rev 3, R1; Figma page 31
/// D–F; Dev Hub, Dec 5). `recordPortalDeposit` holds a payment of the same
/// figure the shop typed in within three days as a question (`PortalQuestions`)
/// instead of recording it; here the owner, or a manager with invoicing,
/// answers it:
///
///   Same payment     the shared rule with `another` false: `matched`, noted on
///                    the job, nothing added.
///   Another payment  `another: true`: recorded on top, still once per payment,
///                    never past what is owed (`settled` is said, with what to
///                    do about money that came twice, and logged on the job).
///
/// The answer is decided AGAIN by the rule on the job as it is at that moment
/// (paid, voided or credited since), never on what the timer saw. Nothing
/// answers a question but a person; it survives a restart.
extension Shop {

    /// May whoever is at this Mac answer? The owner, or a manager with invoicing.
    var portalQuestionsVisible: Bool { lockAllows("invoicing", "edit") }

    /// Read the waiting questions (after every load of the book).
    func refreshPortalQuestions() {
        guard let build = source.build else { portalQuestions = []; return }
        portalQuestions = PortalQuestions.load(beside: build.storeURL).entries
    }

    /// The questions about one job.
    func portalQuestions(for jobId: Order.ID) -> [PortalQuestions.Entry] {
        portalQuestions.filter { $0.jobId == jobId }
    }

    /// Hold a payment as a question, once (`recordPortalDeposit`, asking).
    func holdPortalQuestion(_ id: Order.ID, items: JSONValue, token: String,
                            question q: PortalPaymentQuestion.Answer, order: [String: JSONValue]) {
        guard let build = source.build, let item = PortalQuestions.item(in: items, token: token),
              case .object(let it) = item, case .object(let payment)? = it["payment"] else { return }
        let entry = PortalQuestions.Entry(
            jobId: id, token: token, key: PortalPaymentQuestion.paymentKey(token, payment),
            amount: q.amount ?? 0, currency: orderCurrencyCode(order), day: q.day ?? Self.localDay(),
            recordedOn: q.recordedOn, item: item, askedAt: StoreWriter.iso(Date()))
        let file = PortalQuestions.load(beside: build.storeURL)
        let next = PortalQuestions.holding(file, entry)
        guard next != file, (try? PortalQuestions.save(next, beside: build.storeURL)) != nil else { return }
        portalQuestions = next.entries
    }

    /// The job's own currency, for saying an amount before anything is recorded.
    private func orderCurrencyCode(_ order: [String: JSONValue]) -> String {
        Self.plainString(order["currency"]) ?? Self.shopCurrencyOf(settingsDict)
    }

    /// Answer one question. Returns what was done, in the words the shop sees,
    /// or nil (the reason in `moveProblem`, the question still waiting).
    @discardableResult
    func answerPortalQuestion(_ entry: PortalQuestions.Entry, another: Bool) async -> String? {
        guard !portalAnswering.contains(entry.id) else { return nil }
        guard permitted("invoicing", "edit") else { return nil }
        guard let build = source.build else { moveProblem = words.callIt("mac.move_sample"); return nil }
        portalAnswering.insert(entry.id)
        defer { portalAnswering.remove(entry.id) }
        moveProblem = nil
        let said = await recordPortalDeposit(entry.jobId, items: .array([entry.item]), token: entry.token,
                                             quiet: false, another: another, asking: false)
        // Settled by the rule on the job as it is now — or a write that did not
        // happen, which leaves the question waiting.
        let onJob: Bool = {
            guard case .array(let notes)? = portalRecord(entry.jobId)?["portalPayments"] else { return false }
            return notes.contains { if case .object(let o) = $0 { return o["key"] == .string(entry.key) }; return false }
        }()
        guard onJob || (said == nil && moveProblem == nil) else { return nil }
        let file = PortalQuestions.removing(PortalQuestions.load(beside: build.storeURL), id: entry.id)
        do { try PortalQuestions.save(file, beside: build.storeURL) } catch { moveProblem = self.said(error); return said }
        portalQuestions = file.entries
        if portalQuestions.isEmpty { reviewingPortalQuestions = false }
        return said ?? words.callIt("portalq.already")
    }
}
