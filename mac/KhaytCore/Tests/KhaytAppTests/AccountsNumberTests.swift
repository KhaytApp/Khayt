import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A paid job goes to the accounting system under its INVOICE number, never the quote's.
/// Nothing is posted here: `orderForAccounts` is what the push asks for the job.
extension LibraryEditPerfTests {

    static func paidJob(_ id: String, _ more: [String: JSONValue]) -> JSONValue {
        .object(["id": .string(id), "date": .string("2026-12-01"), "price": .number(115), "paidAmount": .number(115),
                 "paymentStatus": .string("paid"), "status": .string("pending")].merging(more) { $1 })
    }

    @Test("an accepted quote gets its invoice number before the accounts do; one still waiting is held and named")
    @MainActor func accountsGetTheInvoiceNumber() async throws {
        var root = PerfBook.synthesize(models: 2)
        root["printLog"] = .array([
            Self.paidJob("QUO-2026-0007", ["quoteAcceptedAt": .string("2026-12-02T09:00:00.000Z")]),
            Self.paidJob("QUO-2026-0008", ["status": .string("quote")]),
            Self.paidJob("INV-2026-0003", [:]),
        ])
        try await withPerfBook(root) { shop, _ in
            func field(_ id: String, _ key: String) -> String {
                Shop.plainString(shop.orderRow(id).flatMap(Shop.asObject)?[key]) ?? ""
            }
            let accepted = try #require(await shop.orderForAccounts("QUO-2026-0007"))
            let number = Shop.plainString(Shop.asObject(accepted)?["invoiceNumber"]) ?? ""
            #expect(!number.isEmpty && !number.hasPrefix("QUO"), "\(number)")
            #expect(field("QUO-2026-0007", "invoiceNumber") == number, "the book holds the number that was sent")

            #expect(await shop.orderForAccounts("QUO-2026-0008") == nil)
            #expect(field("QUO-2026-0008", "invoiceNumber").isEmpty, "a quote nobody accepted spends no number")
            let failedAt = field("QUO-2026-0008", "accountingPushFailedAt")
            #expect(!failedAt.isEmpty, "the next pass looks at it again")
            #expect(shop.stuckAccountingPushes.map(\.error) == [shop.words.callIt("mac.acct_no_number")])
            #expect(await shop.orderForAccounts("QUO-2026-0008") == nil)
            #expect(field("QUO-2026-0008", "accountingPushFailedAt") == failedAt, "said once, not at every launch")

            // Nothing goes out while it still waits, whatever asks.
            await shop.sendHeldInvoice("QUO-2026-0008")
            #expect(field("QUO-2026-0008", "accountingPushFailedAt") == failedAt)

            // A job that never was a quote is its own number.
            #expect(await shop.orderForAccounts("INV-2026-0003") != nil)
            #expect(field("INV-2026-0003", "invoiceNumber").isEmpty)
        }
    }
}
