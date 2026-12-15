import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// The job page's Invoice, Documents and More menus (UI review C4, Figma 410:327): what each holds
/// for a job, what is greyed and why, and that an item starts the action that already existed.
///
/// | job | what it is                         |
/// |-----|------------------------------------|
/// | A   | pending, invoiced, unpaid          |
/// | V   | pending, its invoice voided        |
/// | S   | printing, paid in full             |
/// | Q   | a quote                            |
@MainActor
@Suite(.serialized)
struct JobActionsTests {

    static func book() -> [String: JSONValue] {
        func job(_ id: String, _ status: String, price: Double, paid: Double = 0,
                 extra: [String: JSONValue] = [:]) -> JSONValue {
            var o: [String: JSONValue] = ["id": .string(id), "status": .string(status), "date": .string("2026-12-01"),
                                          "project": .string("Job " + id), "price": .number(price),
                                          "paidAmount": .number(paid), "currency": .string("SAR")]
            if paid > 0 { o["paidAt"] = .string("2026-12-01"); o["paymentMethod"] = .string("cash"); o["paidGross"] = .bool(true) }
            for (k, v) in extra { o[k] = v }
            return .object(o)
        }
        return [
            "settings": .object(["currency": .string("SAR")]),
            "printLog": .array([
                job("A", "pending", price: 500),
                job("V", "pending", price: 300, extra: ["voidedAt": .string("2026-12-02")]),
                job("S", "printing", price: 200, paid: 200),
                job("Q", "quote", price: 150),
            ]),
        ]
    }

    private func titles(_ groups: [[JobAction]]) -> [[String]] { groups.map { $0.map(\.title) } }

    @Test("an invoiced job: Print, Save PDF, Send reminder, then Credit note and a red Void, all open")
    func invoiceMenu() async throws {
        try await withPerfBook(Self.book()) { shop, _ in
            let w = shop.words
            let a = try #require(shop.orders.first { $0.id == "A" })
            let groups = shop.jobActions(.invoice, for: a)
            #expect(titles(groups) == [
                [w.callIt("common.print"), w.callIt("mac.save_pdf"), w.callIt("mac.send_reminder")],
                [w.callIt("mac.ja_credit_note") + "\u{2026}", w.callIt("mac.ja_void_invoice") + "\u{2026}"],
            ])
            // Sentence case, as the frame writes them; the menu bar keeps its Title Case.
            #expect(w.callIt("mac.ja_credit_note") == "Credit note")
            #expect(w.callIt("mac.ja_void_invoice") == "Void invoice")
            let allOpen = groups.joined().allSatisfy { $0.enabled }
            #expect(allOpen)
            #expect(groups[1].map(\.destructive) == [false, true], "only Void is drawn as taking something back")
        }
    }

    @Test("a voided invoice: printing stays, every reversal and the reminder are greyed with the reason")
    func voided() async throws {
        try await withPerfBook(Self.book()) { shop, _ in
            let v = try #require(shop.orders.first { $0.id == "V" })
            #expect(v.voided)
            let items = Dictionary(uniqueKeysWithValues: shop.jobActions(.invoice, for: v).joined().map { ($0.kind.debugKey, $0) })
            let reason = shop.words.callIt("inv.already_voided")
            #expect(items["print"]?.enabled == true)
            #expect(items["savePdf"]?.enabled == true)
            #expect(items["sendReminder"]?.why == reason)
            #expect(items["creditNote"]?.why == reason)
            #expect(items["voidInvoice"]?.why == reason)
        }
    }

    @Test("a paid job's reminder says nothing is owed; a quote has no Invoice or Documents menu, but More")
    func settledAndQuote() async throws {
        try await withPerfBook(Self.book()) { shop, _ in
            let s = try #require(shop.orders.first { $0.id == "S" })
            let reminder = shop.jobActions(.invoice, for: s).joined().first { $0.kind == .sendReminder }
            #expect(reminder?.why == shop.words.callIt("mac.ja_nothing_owed"))
            let q = try #require(shop.orders.first { $0.id == "Q" })
            #expect(shop.jobActions(.invoice, for: q).isEmpty)
            #expect(shop.jobActions(.documents, for: q).isEmpty)
            #expect(shop.jobActions(.more, for: q).joined().map(\.kind)
                    == [.duplicate, .editJob, .orderDetails, .timeline])
        }
    }

    @Test("Documents: the proforma and the three papers, then Milestones on its own")
    func documents() async throws {
        try await withPerfBook(Self.book()) { shop, _ in
            let a = try #require(shop.orders.first { $0.id == "A" })
            let groups = shop.jobActions(.documents, for: a)
            #expect(groups.count == 2)
            #expect(groups[0].map(\.kind) == [.proforma] + KhaytEngine.ShopPaper.allCases.map { .paper($0) })
            #expect(groups[1].map(\.kind) == [.milestones])
        }
    }

    @Test("an item starts the existing sheet; a greyed one starts nothing")
    func runs() async throws {
        try await withPerfBook(Self.book()) { shop, _ in
            let a = try #require(shop.orders.first { $0.id == "A" })
            let void = try #require(shop.jobActions(.invoice, for: a).joined().first { $0.kind == .voidInvoice })
            shop.runJobAction(void, on: a)
            #expect(shop.pendingVoid?.id == "A")
            shop.pendingVoid = nil

            let v = try #require(shop.orders.first { $0.id == "V" })
            let greyed = try #require(shop.jobActions(.invoice, for: v).joined().first { $0.kind == .voidInvoice })
            shop.runJobAction(greyed, on: v)
            #expect(shop.pendingVoid == nil)

            let edit = try #require(shop.jobActions(.more, for: a).joined().first { $0.kind == .editJob })
            shop.runJobAction(edit, on: a)
            #expect(shop.pendingEdit?.id == "A")
            shop.pendingEdit = nil
        }
    }

    @Test("the bar carries the menus; the job page's money section no longer repeats them, the inspector does")
    func wiring() {
        let page = MenuCoverageTests.source("JobPage.swift")
        #expect(page.contains("JobActionMenuButton(menu: menu, job: job, shop: shop)"))
        #expect(page.contains("RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Khayt.brand)"))
        let detail = MenuCoverageTests.source("OrderInspector.swift")
        #expect(detail.contains("if !embedded, job.status != \"quote\", !job.isSettled {"))
        #expect(detail.contains("InvoiceBlock(shop: shop, job: job, actions: !embedded)"))
        #expect(detail.contains("if !embedded, Shop.offersProforma(job), !shop.professionalOnly(\"proforma\") {"))
        #expect(detail.contains("if !embedded, job.status != \"quote\" {\n                JobPaperButtons(shop: shop, job: job)"))
        // The menus start what was already there: the same sheets, not new ones.
        let actions = MenuCoverageTests.source("JobActions.swift")
        #expect(actions.contains("case .voidInvoice: pendingVoid = hold"))
        #expect(actions.contains("case .creditNote: pendingCredit = hold"))
        #expect(actions.contains("case .sendReminder: Task { await sendPaymentReminder(job.id) }"))
        #expect(actions.contains(".help(action.why ?? \"\")"))
    }
}

private extension JobAction.Kind {
    var debugKey: String {
        switch self {
        case .print: "print"
        case .savePdf: "savePdf"
        case .email: "email"
        case .sendReminder: "sendReminder"
        case .creditNote: "creditNote"
        case .voidInvoice: "voidInvoice"
        default: "other"
        }
    }
}
