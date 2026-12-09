import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// "Same payment, or another one?" on a real book (payments design rev 3, R1;
/// Figma page 31 D–F). The rule's own cases are `PortalPaymentVectorTests`.
///
/// In `LibraryEditPerfTests`, which is `@Suite(.serialized)`: store-backed shops.
extension LibraryEditPerfTests {

    /// A job paid 300 by hand today, and a portal item paid 300 today.
    static func portalBook(price: Double = 1000, paid: Double = 300) -> [String: JSONValue] {
        ["printFiles": .array([]),
         "printLog": .array([.object([
            "id": .string("J1"), "status": .string("pending"), "project": .string("Desk organiser"),
            "price": .number(price), "paidAmount": .number(paid), "paidAt": .string(Shop.localDay()),
            "paymentStatus": .string(paid >= price ? "paid" : "partial"), "trackingToken": .string("tok1"),
            "rev": .number(2),
         ])]),
         "settings": .object(["currency": .string("SAR")])]
    }

    static func portalItems(amount: Double = 300) -> JSONValue {
        .array([.object(["token": .string("tok1"), "kind": .string("order"), "action": .null,
                         "payment": .object(["status": .string("paid"), "amount": .string(String(Int(amount))),
                                             "ref": .string("moyasar:pay_9"),
                                             "at": .number((Date().timeIntervalSince1970 * 1000).rounded())])])])
    }

    static func job(_ url: URL) throws -> [String: JSONValue] {
        let (_, root) = try StoreWriter.readBook(url)
        guard case .array(let jobs)? = root["printLog"], case .object(let j)? = jobs.first else { return [:] }
        return j
    }

    @Test("the same figure typed in today is held as a question: nothing recorded, the key not used up")
    @MainActor func heldNotRecorded() async throws {
        try await withPerfBook(Self.portalBook()) { shop, url in
            let said = await shop.recordPortalDeposit("J1", items: Self.portalItems(), token: "tok1", quiet: true)
            #expect(said == nil)
            #expect(shop.portalQuestions.count == 1)
            let j = try Self.job(url)
            #expect(j["paidAmount"] == .number(300))
            #expect(j["portalPayments"] == nil, "a held question was noted on the job (its key used up)")
            // The timer again: the same question, held once.
            _ = await shop.recordPortalDeposit("J1", items: Self.portalItems(), token: "tok1", quiet: true)
            #expect(shop.portalQuestions.count == 1)
            // It survives a restart: read again from the sidecar.
            shop.portalQuestions = []
            shop.refreshPortalQuestions()
            #expect(shop.portalQuestions.count == 1)
        }
    }

    @Test("Same payment: noted as matched, nothing added, said in the question's words")
    @MainActor func answerSame() async throws {
        try await withPerfBook(Self.portalBook()) { shop, url in
            await shop.recordPortalDeposit("J1", items: Self.portalItems(), token: "tok1", quiet: true)
            let q = try #require(shop.portalQuestions.first)
            let said = await shop.answerPortalQuestion(q, another: false)
            #expect(said == shop.words.callIt("portalq.same_done", ["amount": .string(Money.text(300, "SAR")),
                                                                   "day": .string(Shop.localDay())]))
            let j = try Self.job(url)
            #expect(j["paidAmount"] == .number(300))
            guard case .array(let notes)? = j["portalPayments"], case .object(let n)? = notes.last else {
                Issue.record("not noted"); return
            }
            #expect(n["outcome"] == .string("matched"))
            #expect(shop.portalQuestions.isEmpty)
        }
    }

    @Test("Another payment: recorded on top, once")
    @MainActor func answerAnother() async throws {
        try await withPerfBook(Self.portalBook()) { shop, url in
            await shop.recordPortalDeposit("J1", items: Self.portalItems(), token: "tok1", quiet: true)
            let q = try #require(shop.portalQuestions.first)
            let said = await shop.answerPortalQuestion(q, another: true)
            #expect(said?.contains(Money.text(600, "SAR")) == true, "\(said ?? "")")
            let j = try Self.job(url)
            #expect(j["paidAmount"] == .number(600))
            #expect(shop.portalQuestions.isEmpty)
            // The portal looked at again: this payment is on the job now.
            let again = await shop.recordPortalDeposit("J1", items: Self.portalItems(), token: "tok1", quiet: true)
            #expect(again == nil)
            #expect(try Self.job(url)["paidAmount"] == .number(600), "recorded twice")
        }
    }

    // Since the #3160 follow-ups (Dev Hub option A), a same-currency portal payment above the bill
    // keeps the excess as owed back (order.overpaid) instead of leaving it off the book.
    @Test("Another on a job that owes nothing: not added to paid, kept as owed back and said so, the job's log keeps it")
    @MainActor func answerAnotherSettled() async throws {
        try await withPerfBook(Self.portalBook(price: 300, paid: 300)) { shop, url in
            await shop.recordPortalDeposit("J1", items: Self.portalItems(), token: "tok1", quiet: true)
            let q = try #require(shop.portalQuestions.first)
            let said = await shop.answerPortalQuestion(q, another: true)
            #expect(said == shop.words.callIt("portalq.overpaid_recorded", ["amount": .string(Money.text(300, "SAR"))]))
            let j = try Self.job(url)
            #expect(j["paidAmount"] == .number(300))
            #expect(j["overpaid"] != nil, "the excess is not kept as owed back")
            let (_, root) = try StoreWriter.readBook(url)
            guard case .array(let log)? = root["auditLog"] else { Issue.record("no log"); return }
            let logged = log.contains { if case .object(let o) = $0, case .string(let d)? = o["detail"] { return d.contains("J1") && d.contains(Money.text(300, "SAR")) }; return false }
            #expect(logged, "the job's log does not say the money came twice")
        }
    }

    @Test("the answer is decided on the job as it is now: paid in full since, Another adds nothing")
    @MainActor func answerOnLiveJob() async throws {
        try await withPerfBook(Self.portalBook()) { shop, url in
            await shop.recordPortalDeposit("J1", items: Self.portalItems(), token: "tok1", quiet: true)
            let q = try #require(shop.portalQuestions.first)
            // Paid in full on this Mac after the question was asked.
            try await StoreWriter.update(storeURL: url, owns: { true }, whoHasIt: { nil }) { root in
                guard case .array(var jobs)? = root["printLog"], case .object(var j) = jobs[0] else { return }
                j["paidAmount"] = .number(1000); j["paymentStatus"] = .string("paid")
                StoreWriter.stamp(&j)
                jobs[0] = .object(j); root["printLog"] = .array(jobs)
            }
            await shop.load(shop.source)
            _ = await shop.answerPortalQuestion(q, another: true)
            #expect(try Self.job(url)["paidAmount"] == .number(1000), "Another added past what was owed")
        }
    }
}

/// The message is chosen by the OUTCOME the rule returned, never by the answer
/// (Dev Hub, Dec 5): one case per outcome.
@MainActor
struct PortalAnswerWordsTests {
    static func done(_ outcome: String, amount: Double = 300, order: String = #"{"paidAmount":600,"paidAt":"2026-11-03","portalPayments":[{"day":"2026-11-03"}]}"#) throws -> KhaytEngine.PortalPayment {
        let json = #"{"outcome":"\#(outcome)","amount":\#(amount),"currency":"SAR","key":"ref:x","order":\#(order),"effects":[]}"#
        return try JSONDecoder().decode(KhaytEngine.PortalPayment.self, from: Data(json.utf8))
    }

    @Test("each outcome says what the rule did, whatever the answer")
    func byOutcome() async throws {
        let shop = Shop()
        let w = shop.words
        let amount = JSONValue.string(Money.text(300, "SAR"))
        // overpaid: owed back — said even for a Same answer, never "not added".
        for another in [true, false] {
            #expect(shop.portalDepositSentence(try Self.done("overpaid"), another: another, answered: true)
                    == w.callIt("portalq.overpaid_recorded", ["amount": amount]))
        }
        // settled after Another: the refund wording, the provider named from the item.
        let item: JSONValue = .object(["token": .string("t"), "payment": .object(["ref": .string("moyasar:pay_1")])])
        #expect(shop.portalDepositSentence(try Self.done("settled"), another: true, item: item, answered: true)
                == w.callIt("portalq.another_settled", ["amount": amount, "provider": .string("Moyasar")]))
        // settled with no Another (the timer, a provider-only payment): the plain words.
        #expect(shop.portalDepositSentence(try Self.done("settled"), another: false)
                == w.callIt("cloud.portal_deposit_settled", ["amount": amount]))
        // matched after Same: the question's words.
        #expect(shop.portalDepositSentence(try Self.done("matched"), answered: true)
                == w.callIt("portalq.same_done", ["amount": amount, "day": .string("2026-11-03")]))
        // recorded after Another: the question's words, with what is paid now.
        #expect(shop.portalDepositSentence(try Self.done("recorded"), another: true, answered: true)
                == w.callIt("portalq.another_done", ["amount": amount, "day": .string("2026-11-03"),
                                                     "paid": .string(Money.text(600, "SAR"))]))
        // recorded with no question: as before.
        #expect(shop.portalDepositSentence(try Self.done("recorded"))
                == w.callIt("cloud.portal_deposit_recorded", ["amount": amount]))
    }
}

/// #3058 Fable review: each finding, as it would have failed.
extension LibraryEditPerfTests {

    /// Write the job on disk without the shop reloading it.
    static func setJob(_ url: URL, _ change: @escaping (inout [String: JSONValue]) -> Void) async throws {
        try await StoreWriter.update(storeURL: url, owns: { true }, whoHasIt: { nil }) { root in
            guard case .array(var jobs)? = root["printLog"], case .object(var j) = jobs[0] else { return }
            change(&j)
            StoreWriter.stamp(&j)
            jobs[0] = .object(j); root["printLog"] = .array(jobs)
        }
    }

    @Test("1 · a held payment is never recorded by the timer, even once the rule stops matching")
    @MainActor func timerNeverAnswers() async throws {
        try await withPerfBook(Self.portalBook()) { shop, url in
            await shop.recordPortalDeposit("J1", items: Self.portalItems(), token: "tok1", quiet: true)
            #expect(shop.portalQuestions.count == 1)
            // The owner types another 200 by hand: 500 paid, the rule no longer matches 300.
            try await Self.setJob(url) { $0["paidAmount"] = .number(500) }
            await shop.load(shop.source)
            let said = await shop.recordPortalDeposit("J1", items: Self.portalItems(), token: "tok1", quiet: true)
            #expect(said == nil)
            #expect(try Self.job(url)["paidAmount"] == .number(500), "the timer recorded a held payment")
            #expect(shop.portalQuestions.count == 1, "the question was dropped")
        }
    }

    @Test("2 · Same never adds money: the job changed, nothing written, the question stays")
    @MainActor func sameNeverAdds() async throws {
        try await withPerfBook(Self.portalBook()) { shop, url in
            await shop.recordPortalDeposit("J1", items: Self.portalItems(), token: "tok1", quiet: true)
            let q = try #require(shop.portalQuestions.first)
            try await Self.setJob(url) { $0["paidAmount"] = .number(500) }
            await shop.load(shop.source)
            let said = await shop.answerPortalQuestion(q, another: false)
            #expect(said == shop.words.callIt("portalq.changed", ["amount": .string(Money.text(300, "SAR"))]))
            #expect(try Self.job(url)["paidAmount"] == .number(500), "Same added money")
            #expect(shop.portalQuestions.count == 1)
        }
    }

    @Test("3 · a deleted job keeps the question and says where the money is")
    @MainActor func jobGoneKeeps() async throws {
        try await withPerfBook(Self.portalBook()) { shop, url in
            await shop.recordPortalDeposit("J1", items: Self.portalItems(), token: "tok1", quiet: true)
            let q = try #require(shop.portalQuestions.first)
            try await StoreWriter.update(storeURL: url, owns: { true }, whoHasIt: { nil }) { root in root["printLog"] = .array([]) }
            await shop.load(shop.source)
            let said = await shop.answerPortalQuestion(q, another: true)
            #expect(said == shop.words.callIt("portalq.job_gone", ["amount": .string(Money.text(300, "SAR")),
                                                                   "provider": .string("Moyasar")]))
            #expect(shop.portalQuestions.count == 1, "a question was dropped with nothing recorded")
        }
    }

    @Test("4 · decided inside the write: a hand payment already on disk is held, not consumed as matched")
    @MainActor func heldInsideTheWrite() async throws {
        try await withPerfBook(Self.portalBook(paid: 0)) { shop, url in
            // On disk only: 300 typed by hand today. The shop's memory still says 0 paid.
            try await Self.setJob(url) { $0["paidAmount"] = .number(300); $0["paymentStatus"] = .string("partial") }
            let said = await shop.recordPortalDeposit("J1", items: Self.portalItems(), token: "tok1", quiet: true)
            #expect(said == nil)
            let j = try Self.job(url)
            #expect(j["portalPayments"] == nil, "the key was used up with nobody asked")
            #expect(j["paidAmount"] == .number(300))
            #expect(shop.portalQuestions.count == 1)
        }
    }

    @Test("5 · a question answered on another device is let go, and said so")
    @MainActor func handledElsewhere() async throws {
        try await withPerfBook(Self.portalBook()) { shop, url in
            await shop.recordPortalDeposit("J1", items: Self.portalItems(), token: "tok1", quiet: true)
            let q = try #require(shop.portalQuestions.first)
            try await Self.setJob(url) { $0["portalPayments"] = .array([.object(["key": .string(q.key), "outcome": .string("matched")])]) }
            await shop.load(shop.source)
            #expect(shop.portalQuestions.isEmpty)
            #expect(shop.moveNotices.contains(shop.words.counting(1, "portalq.handled_elsewhere_n")))
        }
    }

    @Test("6 · a payment in another currency is said in its own, with the job's beside it")
    @MainActor func ownCurrency() async throws {
        try await withPerfBook(Self.portalBook()) { shop, _ in
            var items = Self.portalItems()
            if case .array(var list) = items, case .object(var it) = list[0], case .object(var p)? = it["payment"] {
                p["currency"] = .string("usd"); it["payment"] = .object(p); list[0] = .object(it); items = .array(list)
            }
            await shop.recordPortalDeposit("J1", items: items, token: "tok1", quiet: true)
            let q = try #require(shop.portalQuestions.first)
            #expect(q.currency == "USD" && q.jobCurrency == "SAR")
            #expect(PortalQuestionAsk.line(q, words: shop.words).contains(
                shop.words.callIt("portalq.currency_differs", ["paid": .string("USD"), "job": .string("SAR")])))
        }
    }
}

/// #3058 review 7: Arabic-Indic digits never crash a look.
struct PortalQuestionDigitsTests {
    @Test("a paidAt written in Arabic-Indic digits is no day, not a crash")
    func arabicDigits() {
        let order: JSONValue = .object(["paidAmount": .number(300), "paidAt": .string("٢٠٢٦-١١-٠٣")])
        let items: JSONValue = .array([.object(["token": .string("t"), "payment": .object([
            "status": .string("paid"), "amount": .string("300"), "at": .number(1_793_700_000_000)])])])
        let a = PortalPaymentQuestion.ask(items: items, pubToken: "t", order: order, today: "2026-11-04",
                                          zone: TimeZone(identifier: "UTC")!)
        #expect(a.ask == false && a.outcome == "record")
    }
}
