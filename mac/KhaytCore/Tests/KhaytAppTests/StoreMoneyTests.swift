import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// An online order whose payment only its store knows: nothing on this Mac asks that customer for money.
@MainActor
struct StoreMoneyTests {

    /// The sample book, with one priced job carrying what a store said.
    private func job(_ marks: [String: JSONValue], status: String = "pending") async throws -> (Shop, Order.ID) {
        let shop = await MacConventionsTests.sample()
        let (job, row) = try #require(MacConventionsTests.jobWithParts(shop))
        var o = try #require(Shop.asObject(row))
        o["price"] = .number(200); o["priceSource"] = .string("override"); o["priceToSet"] = nil
        o["paidAmount"] = nil; o["paymentStatus"] = .string("unpaid"); o["status"] = .string(status)
        for (k, v) in marks { o[k] = v }
        let marked = JSONValue.object(o)
        shop.orderRows = shop.orderRows.map { Shop.recordId($0) == job.id ? marked : $0 }
        return (shop, job.id)
    }

    @Test("paid, amount unknown, price typed: no paper, no link, no reminder, and nobody is asked a question")
    func refused() async throws {
        let (shop, id) = try await job(["storePaidUnknown": .bool(true)])
        var asked = 0
        shop.storeQuestionForTests = { _ in asked += 1; return true }
        let before = shop.orderRows
        for proforma in [false, true] {
            guard case .refused(let why) = await shop.invoiceDocument(for: id, proforma: proforma) else {
                Issue.record("a paper asked for money the store has"); continue
            }
            #expect(why == shop.words.callIt("store.invoice_first"))
        }
        #expect(shop.orderRows == before, "a number was spent")
        #expect(await shop.payLinkPlan(for: id) == nil)
        for act in [StorePaymentAnswer.Act.payLink, .reminder] {
            #expect(await shop.storeRefuses(id, act) == shop.words.callIt("store.paid_hint"))
        }
        #expect(!shop.storeAllows(id, .auto))
        #expect(asked == 0)
    }

    @Test("refunded at the store: the person is asked, with the amount; a no stops it, and a batch asks nobody")
    func asked() async throws {
        let (shop, id) = try await job(["storePaymentState": .string("refunded")])
        var asked = 0, answer = false
        shop.storeQuestionForTests = { _ in asked += 1; return answer }
        #expect(await shop.storeRefuses(id, .payLink) == "")
        #expect(asked == 1)
        guard case .refused(let why) = await shop.invoiceDocument(for: id) else { Issue.record("drawn after a no"); return }
        #expect(!why.isEmpty, "a blank sheet, with no reason on it")
        guard case .refused = await shop.invoiceDocument(for: id, quiet: true) else { Issue.record("a batch went on"); return }
        #expect(asked == 2, "the batch asked")
        answer = true
        #expect(await shop.storeRefuses(id, .payLink) == nil)
        shop.storeAgreed = id
        #expect(await shop.storeRefuses(id, .invoice) == nil)
        #expect(asked == 3, "asked again for what was just agreed to")
    }

    /// Four times this year a shared rule had no caller. Each of these must ask before anything goes out.
    @Test("every road that asks a customer for money asks the rule first", arguments: [
        ("Shop+Conventions.swift", "func invoiceDocument(", "issueInvoiceNumberIfOwed"),
        ("Shop+Milestones.swift", "func showMilestoneProforma(", "Milestones.stamping"),
        ("Shop+InvoiceSend.swift", "func sendWithPayLink(", "reminderText(for: job"),
        ("Shop+Bnpl.swift", "func makeBnplLink(", "BnplClient.run(\"checkout\""),
        ("Shop+Quotes.swift", "func sendQuoteFollowUp(", "sendWhatsApp("),
        ("Shop+Reminders.swift", "func sendPaymentReminder(", "reminderText(for: job"),
    ])
    func wired(file: String, road: String, goes: String) throws {
        let text = try String(contentsOf: URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp/\(file)"), encoding: .utf8)
        let start = try #require(text.range(of: road)).lowerBound
        let body = text[start...]
        let asks = try #require(body.range(of: "storeRefuses(id"), "\(road) never asks").lowerBound
        let sends = try #require(body.range(of: goes)).lowerBound
        #expect(asks < sends, "\(road) asks after it has gone")
    }
}
