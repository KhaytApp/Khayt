import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The Money card's invoice block (Figma page 31, Dec 3): parity with the
/// desktop's job page. What decides it is checked here; the dialogs it opens
/// are the existing ones (`ReversalSheets`), and `lib/invoice-reversal.js`
/// decides what they do.
@MainActor
struct InvoiceBlockTests {
    static func source(_ name: String) throws -> String {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        return try String(contentsOf: dir.appending(path: name), encoding: .utf8)
    }

    @Test("the inspector shows the block for an invoiced job and keeps the plain link for a quote")
    func wired() throws {
        let inspector = try Self.source("OrderInspector.swift")
        #expect(inspector.contains("if job.status != \"quote\", Shop.hasInvoice(job) {"))
        #expect(inspector.contains("InvoiceBlock(shop: shop, job: job)"))
        // A voided invoice offers no payment, checkout or reminder.
        #expect(inspector.contains("if shop.canMoveJobs, !job.voided {"))
    }

    @Test("the block: reversals only for a role that may reverse, never on a voided job; Print again prints the note as stored")
    func block() throws {
        let block = try Self.source("InvoiceBlock.swift")
        #expect(block.contains("if !job.voided, shop.canReverseInvoices {"), "reversals shown to a role without invoicing, or on a voided job")
        #expect(block.contains("if job.status != \"quote\", Shop.hasInvoice(job) {"), "a block on a quote")
        // The note the book holds, not one rebuilt from the job today.
        #expect(block.contains("row[\"creditNotes\"]"))
        // …marked a reprint, so a note issued before snapshots says it is
        // printed from current details (#2977).
        #expect(block.contains("shop.showCreditNote(job.id, note: note, reprint: true)"))
        // Email only with an address, and never for a voided invoice.
        #expect(block.contains("if !job.voided, shop.customerEmail(of: job) != nil {"))
    }

    @Test("Print again dates the note the day it was ISSUED, never the day it is reprinted (#2954 read)")
    func noteDay() throws {
        let note: JSONValue = .object(["id": .string("cn1"), "amount": .number(200),
                                       "issuedAt": .string("2026-10-12T09:30:00.000Z")])
        let issued = try #require(Shop.creditNoteDay(note))
        let expected = Shop.localDay(try Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse("2026-10-12T09:30:00.000Z"))
        #expect(issued == expected)
        #expect(issued != Shop.localDay(), "dated today")
        #expect(Shop.creditNoteDay(.object(["amount": .number(1)])) == nil)
        let source = try Self.source("Shop+OrderTools.swift")
        #expect(source.contains("today: Self.creditNoteDay(note) ?? Self.localDay()"))
    }

    @Test("a voided invoice takes no payment and no pay-later link, from any door (#2954 read)")
    func voidedTakesNoMoney() throws {
        #expect(Shop.invoiceVoided(.object(["voidedAt": .string("2026-10-14")])))
        #expect(Shop.invoiceVoided(.object(["creditedAt": .string("2026-10-14")])))
        #expect(!Shop.invoiceVoided(.object(["voidedAt": .null, "creditedAt": .string("")])))
        let money = try Self.source("Shop+Money.swift")
        #expect(money.contains("if orders.first(where: { $0.id == id })?.voided == true {"), "recordPayment's own refusal")
        #expect(money.contains("if Self.invoiceVoided(order) {"), "asked again on the live book in the write")
        let bnpl = try Self.source("Shop+Bnpl.swift")
        #expect(bnpl.contains("guard let job, !job.voided else { return false }"), "offersBnpl")
        #expect(bnpl.contains("if Self.invoiceVoided(.object(raw)) {"), "makeBnplLink")
        #expect(try Self.source("Menus.swift").contains(".disabled(!canMove || job?.voided == true)"))
        #expect(try Self.source("OrdersTable.swift").contains(".disabled(!shop.canMoveJobs || job.voided)"))
        #expect(try Self.source("Shop+GoTo.swift").contains("if self == .recordPayment, job.voided {"))
    }

    @Test("a customer with no address offers no Email; what is left to credit comes from the shared rule")
    func facts() async throws {
        let shop = Shop()
        await shop.load(.sample)
        let job = try #require(shop.orders.first { $0.status != "quote" && Shop.hasInvoice($0) })
        if let cid = job.clientId, let email = shop.clients.first(where: { $0.id == cid })?.email, !email.isEmpty {
            #expect(shop.customerEmail(of: job) == email)
        } else {
            #expect(shop.customerEmail(of: job) == nil)
        }
        let room = try #require(await shop.creditRoom(of: job.id))
        #expect(room >= 0)
    }
}
