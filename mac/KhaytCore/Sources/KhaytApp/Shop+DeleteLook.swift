import Foundation
import KhaytCore

/// Before published jobs are deleted: one look at their pages for an answer
/// this Mac has not seen (the desktop's `answersBeforeDelete`).
///
/// Taking a page down also deletes what the customer did on it, so an
/// approval or a payment given since the last look went with it. What is
/// found is taken in as any answer is, and the job stays. When the pages could not be read, every job
/// with a page stays too (Dev Hub, Dec 25): the cloud can be slow or refuse once, and a moment later take
/// the page down with an answer nobody has seen.
extension Shop {

    enum JustAnswered: Equatable, Sendable { case approved, paid, unchecked }

    /// How long the look may hold a delete up. After it, the jobs with a page stay.
    static let answerWait: Duration = .seconds(5)

    /// A published job about to be deleted, as it is at the click.
    struct AskedToDelete: Sendable {
        let id: String
        let token: String
        let wasQuote: Bool
        let payments: Int
    }

    private func portalPaymentCount(_ row: [String: JSONValue]) -> Int {
        guard case .array(let log)? = row["portalPayments"] else { return 0 }
        return log.count
    }

    /// The jobs to keep, and why. Empty when nothing is new, and when there is no cloud to ask.
    ///
    /// An approval counts once: a second delete of the same job goes through,
    /// or a quote nobody here may move on could never be deleted. A payment,
    /// and an approval that moved the job, are the delete rule's own matter
    /// from then on.
    // lock: callers — deleteJobs
    func answersBeforeDelete(_ ids: [Order.ID], wait: Duration = answerWait,
                             look: (@MainActor @Sendable () async throws -> JSONValue)? = nil) async -> [Order.ID: JustAnswered] {
        guard let engine, portalReachable else { return [:] }
        let asked: [AskedToDelete] = ids.compactMap { id in
            guard isPortalPublished(id), let token = portalToken(id), let row = portalRecord(id) else { return nil }
            return AskedToDelete(id: id, token: token, wasQuote: Self.plainString(row["status"]) == "quote",
                                 payments: portalPaymentCount(row))
        }
        guard !asked.isEmpty else { return [:] }
        let slow = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(700))
            guard !Task.isCancelled, let self else { return }
            self.moveNotices = [self.words.callIt("cloud.portal_checking")]
        }
        let ask: @MainActor @Sendable () async throws -> JSONValue = look ?? { [weak self] in
            guard let self else { return .null }
            return try await self.publishedPages(engine)
        }
        // Asked even while the automatic look waits out a refusal (`portalWatchNotBefore`, an hour): a person
        // is deleting, it is one request, and refused again the jobs only stay.
        let items = await Self.answer(within: wait, of: ask)
        slow.cancel()
        moveNotices = []
        guard let items else { return Dictionary(uniqueKeysWithValues: asked.map { ($0.id, .unchecked) }) }

        var kept: [Order.ID: JustAnswered] = [:]
        for one in asked {
            // The job as it is now: a merge, or the automatic look, may have
            // changed it while the cloud was asked.
            guard portalToken(one.id) == one.token, let page = PortalQuestions.item(in: items, token: one.token)
            else { continue }
            guard let took = await takeInAnswer(one.id, token: one.token, items: items, engine: engine, quiet: true)
            else { kept[one.id] = .unchecked; continue }
            let nowPaid = portalRecord(one.id).map { portalPaymentCount($0) > one.payments } ?? false
            let paid = nowPaid || (took.money.map(\.isNews) ?? false)
            let key = one.token + "|" + Self.answeredAt(page)
            let approved = one.wasQuote && took.said.response == "approved" && took.said.stale != true
                && !deleteAnswersSaid.contains(key)
            guard paid || approved else { continue }
            if approved { deleteAnswersSaid.insert(key) }
            kept[one.id] = paid ? .paid : .approved
        }
        moveNotices = []
        return kept
    }

    /// What the shop is told about jobs that stayed: the answer itself for
    /// one, a count for several.
    func saidKept(_ kept: [Order.ID: JustAnswered], ofOne: Bool) -> String? {
        guard let first = kept.values.first else { return nil }
        let unchecked = kept.filter { $0.value == .unchecked }.map(\.key).sorted()
        if !unchecked.isEmpty {
            if ofOne { return words.callIt("oe.not_checked") }
            var names = unchecked.prefix(3).map { id in
                Figure.isolated(orders.first { $0.id == id }.flatMap { $0.project.isEmpty ? nil : $0.project } ?? id)
            }.joined(separator: " · ")
            if unchecked.count > 3 {
                names = words.callIt("mac.sync_and_more", ["list": .string(names), "n": .string(words.numeral(unchecked.count - 3))])
            }
            return words.callIt("oe.kept_unchecked", ["list": .string(names)])
        }
        guard ofOne else {
            // Arabic has a form for two, for three to ten and for eleven up,
            // in the shared catalogue, where `counting` does not look.
            let n = kept.count, key = "oe.kept_answered"
            let form = n == 2 ? "_two" : (3...10).contains(n % 100) ? "_few" : n % 100 > 10 ? "_many" : ""
            if words.language == "ar", !form.isEmpty, words.callIt(key + form) != key + form {
                return words.callIt(key + form, ["n": .string(words.numeral(n))])
            }
            return words.counting(n, key)
        }
        return words.callIt(first == .paid ? "oe.just_paid" : "oe.just_approved")
    }

    /// Every published page with what its customer did.
    private func publishedPages(_ engine: KhaytEngine) async throws -> JSONValue {
        let creds = try await portalCredentials()
        do {
            return try await PortalClient.listPublished(baseUrl: creds.url, shopId: creds.shopId,
                                                        token: creds.token, engine: engine)
        } catch {
            if case PortalClient.Failure.owner(let said)? = error as? PortalClient.Failure, said.code == "rate" {
                portalWatchNotBefore = Date().addingTimeInterval(Self.portalWatchBackOff)
            }
            throw error
        }
    }

    /// When the customer answered, as the page says it: which answer was told.
    nonisolated static func answeredAt(_ page: JSONValue) -> String {
        guard case .object(let o) = page, case .object(let action)? = o["action"] else { return "" }
        switch action["at"] {
        case .string(let s)?: return s
        case .number(let n)?: return String(n)
        default: return ""
        }
    }

    /// The answer, or nil when it fails or takes longer than `wait`. The
    /// caller goes on at once: an answer that comes later is not waited for.
    static func answer(within wait: Duration,
                       of ask: @escaping @MainActor @Sendable () async throws -> JSONValue) async -> JSONValue? {
        let (first, tell) = AsyncStream<JSONValue?>.makeStream(bufferingPolicy: .bufferingOldest(1))
        let asking = Task { @MainActor in _ = tell.yield(try? await ask()) }
        let clock = Task {
            try? await Task.sleep(for: wait)
            if !Task.isCancelled { _ = tell.yield(nil) }
        }
        defer { asking.cancel(); clock.cancel(); tell.finish() }
        for await got in first {
            if case .array? = got { return got }
            return nil
        }
        return nil
    }
}

extension Shop.PortalDepositDone {
    /// The look found a payment this job did not have: recorded, held as a
    /// question, unreadable, or not written (`nil`), which must not let the
    /// page be deleted either.
    var isNews: Bool {
        switch outcome {
        case "none", "already", "changed", "job_gone": false
        default: true
        }
    }

    /// A payment is there and the job doesn't have it: not written, or its amount can't be read. The page must
    /// stay. (One held as a question is kept with everything the answer needs.)
    var isUnwritten: Bool { outcome == nil || outcome == "changed" || outcome == "no_amount" }

    /// The same once the page is gone, or the job went while its payment was being written: it is nowhere now.
    var isLost: Bool { isUnwritten || outcome == "job_gone" }
}
