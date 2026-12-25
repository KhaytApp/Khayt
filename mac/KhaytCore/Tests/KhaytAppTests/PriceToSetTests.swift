import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A job from the phone that nobody has priced (`priceToSet`): no invoice, link or quote
/// goes out for it, and typing 0 is an answer.
@MainActor
struct PriceToSetTests {

    /// The sample book, with one of its jobs waiting for a price.
    private func waiting(status: String = "pending") async throws -> (Shop, Order.ID) {
        let shop = await MacConventionsTests.sample()
        let (job, row) = try #require(MacConventionsTests.jobWithParts(shop))
        var o = try #require(Shop.asObject(row))
        o["priceToSet"] = .bool(true)
        o["price"] = .number(0)
        o["priceSource"] = nil
        o["status"] = .string(status)
        o["project"] = .string("Lantern set")
        o["parts"] = .array([.object(["name": .string("Lid"), "printFileId": .string("PF1"), "qty": .number(1)])])
        let marked = JSONValue.object(o)
        shop.orderRows = shop.orderRows.map { Shop.recordId($0) == job.id ? marked : $0 }
        return (shop, job.id)
    }

    @Test("invoice, proforma and quotation are refused, naming the part, and nothing is numbered")
    func papers() async throws {
        let (shop, id) = try await waiting()
        let why = try #require(shop.priceNotSet(id))
        #expect(why.contains("Lid"))
        let before = shop.orderRows
        for proforma in [false, true] {
            switch await shop.invoiceDocument(for: id, proforma: proforma) {
            case .paper: Issue.record("a paper was drawn for a job without a price")
            case .refused(let said): #expect(said == why)
            }
        }
        #expect(shop.orderRows == before)
        #expect(await shop.payLinkPlan(for: id) == nil)
    }

    @Test("the portal page, the quote link and the follow-up are refused")
    func links() async throws {
        let (shop, id) = try await waiting(status: "quote")
        #expect(await shop.publishPortal(id) == nil)
        #expect(await shop.quoteLink(for: id) == nil)
        await shop.sendQuoteFollowUp(id)
        #expect(shop.moveProblem != nil)
    }

    @Test("a price of 0 without the mark is a price")
    func free() async throws {
        let (shop, id) = try await waiting()
        shop.orderRows = shop.orderRows.map { row in
            guard Shop.recordId(row) == id, var o = Shop.asObject(row) else { return row }
            o["priceToSet"] = nil
            return .object(o)
        }
        #expect(shop.priceNotSet(id) == nil)
    }

    @Test("a typed 0 is handed over as a price")
    func typedZero() {
        var now = JobSheet.Form()
        now.price = "0"
        #expect(JobSheet.fields(opened: JobSheet.Form(), now: now)["price"] == .number(0))
    }
}
