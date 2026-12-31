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
        #expect(inspector.contains("InvoiceBlock(shop: shop, job: job, actions: !embedded)"))
        // A voided invoice offers no payment, checkout or reminder.
        #expect(inspector.contains("if shop.canMoveJobs, !job.voided {"))
    }

    /// #2954 read (LOW): a credit note issued at 00:30 in Riyadh is stored as
    /// 21:30Z the day before. The block read the UTC day; the paper prints the
    /// local day (`Shop.creditNoteDay`). Both must say the 15th.
    @Test("a timestamp shows on the shop's local day, not UTC's (TZ=Asia/Riyadh)")
    func localDay() throws {
        let riyadh = try #require(TimeZone(identifier: "Asia/Riyadh"))
        let words = Words()
        let issued = "2026-11-14T21:30:00.000Z"
        let shown = JobPage.dayText(issued, words: words, timeZone: riyadh)
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = riyadh
        let fifteenth = try #require(cal.date(from: DateComponents(year: 2026, month: 11, day: 15, hour: 12)))
        var style = Date.FormatStyle.dateTime.day().month(.abbreviated)
        style.timeZone = riyadh
        #expect(shown == words.say(fifteenth, style), "read the UTC day: \(shown ?? "nil")")
        // UTC itself still says the 14th — the instant is read, not shifted.
        let utc = try #require(TimeZone(identifier: "UTC"))
        var utcStyle = style
        utcStyle.timeZone = utc
        #expect(JobPage.dayText(issued, words: words, timeZone: utc) == words.say(fifteenth.addingTimeInterval(-86_400), utcStyle))
        // A bare calendar day is that day, whatever the zone.
        let bare = try #require(Order.day("2026-11-14"))
        #expect(JobPage.dayText("2026-11-14", words: words, timeZone: riyadh)
                == words.say(bare, .dateTime.day().month(.abbreviated)))
        // The block passes the note's stored timestamp through dayText.
        let block = try Self.source("InvoiceBlock.swift")
        #expect(block.contains("JobPage.dayText(issued, words: w)"))
    }

    @Test("the block: reversals only for a role that may reverse, never on a voided job; Print again prints the note as stored")
    func block() throws {
        let block = try Self.source("InvoiceBlock.swift")
        #expect(block.contains("if actions, !job.voided, shop.canReverseInvoices {"), "reversals shown to a role without invoicing, or on a voided job")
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
        #expect(room.room >= 0)
    }
}
