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

    @Test("Another on a job that owes nothing: not added, the refund said, the job's log keeps it")
    @MainActor func answerAnotherSettled() async throws {
        try await withPerfBook(Self.portalBook(price: 300, paid: 300)) { shop, url in
            await shop.recordPortalDeposit("J1", items: Self.portalItems(), token: "tok1", quiet: true)
            let q = try #require(shop.portalQuestions.first)
            let said = await shop.answerPortalQuestion(q, another: true)
            #expect(said == shop.words.callIt("portalq.another_settled", ["amount": .string(Money.text(300, "SAR")),
                                                                         "provider": .string("Moyasar")]))
            let j = try Self.job(url)
            #expect(j["paidAmount"] == .number(300))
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
