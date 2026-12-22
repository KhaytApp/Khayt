import AppKit
import Foundation
import SwiftUI
import Testing
import KhaytCore
@testable import KhaytApp

/// Jobs ▸ List and the job page (S1 B1, Figma 90:768): the third view, the
/// pinned next step from `lib/order-next-step.js`, and the stamp that says a
/// quote has gone out.
@MainActor
struct JobPageTests {

    static func shop() async -> Shop {
        let shop = Shop()
        await shop.load(.sample)
        return shop
    }

    @Test("three views; a window saved as \"list\" is still the Table")
    func layouts() {
        #expect(Shop.JobsLayout.allCases == [.board, .page, .list], "Board · List · Table")
        #expect(Shop.JobsLayout(rawValue: "list") == .list)
        #expect(Shop.JobsLayout.list.titleKey == "mac.view_table")
        #expect(Shop.JobsLayout.page.titleKey == "mac.view_list")
        #expect(Shop.JobsLayout(rawValue: "page") == .page)
        // A NEW window opens on the List (S1 B5). One that was saved keeps
        // what it saved, so a window left on the Table is still the Table
        // (Turki, Q1): the stored word wins over this default.
        #expect(MenuCoverageTests.source("ShopWindow.swift")
            .contains("@SceneStorage(\"jobs.layout\") private var storedJobsLayout = Shop.JobsLayout.page.rawValue"))
    }

    @Test("the List shows the page, any stage, and has no side panel beside it")
    func showing() async {
        let shop = await Self.shop()
        shop.shelf = .jobs(nil)
        #expect(!shop.showingJobPage)
        shop.chooseJobsLayout(.page)
        #expect(shop.showingJobPage && !shop.showingBoard)
        shop.shelf = .jobs(.printing)
        #expect(shop.showingJobPage, "a stage filters the list, as it filters the table")
        shop.shelf = .customers
        #expect(!shop.showingJobPage)
        let window = MenuCoverageTests.source("ShopWindow.swift")
        #expect(window.contains("&& !shop.showingJobPage"))
        #expect(window.contains("JobsList(shop: shop)"))
    }

    @Test("every step the rule can name has a word, in every language the Mac speaks")
    func words() async {
        let shop = await Self.shop()
        let codes = ["send_quote", "take_job", "start_printing", "mark_printed", "send_to_check", "mark_ready",
                     "resume", "hand_over", "record_payment", "hold", "ship", "fail_check"]
        for code in codes {
            let key = try? #require(Shop.stepTitleKey(code), "\(code)")
            guard let key else { continue }
            let said = shop.words.callIt(key)
            #expect(said != key && !said.isEmpty, "\(code): \(key)")
        }
        #expect(Shop.stepTitleKey("something_newer") == nil, "an unknown code is not shown raw")
        // Every code the sample book's rule answers with is one of these.
        for steps in shop.nextSteps.values {
            for step in [steps.primary].compactMap({ $0 }) + steps.secondary {
                #expect(Shop.stepTitleKey(step.code) != nil, "\(step.code)")
            }
        }
    }

    @Test("a step that cannot be done says why; one that can, says nothing")
    func refusals() async throws {
        let shop = await Self.shop()
        defer { shop.pretendsControl = false }
        let printing = try #require(shop.orders.first { Stage.of($0) == .printing })
        let step = try #require(shop.pageSteps(for: printing)?.primary)
        #expect(step.code == "mark_printed")
        // The sample is not a book this Mac may change.
        #expect(shop.stepRefusal(step) == shop.words.callIt("mac.jp_read_only"))
        shop.pretendsControl = true
        #expect(shop.stepRefusal(step) == nil)
        // The gate's refusal, in the gate's own words.
        let paused = KhaytEngine.NextSteps.Step(code: "start_printing", to: "printing", asks: nil,
                                                blocked: .init(code: "production_paused", params: [:]))
        #expect(shop.stepRefusal(paused) == shop.words.callIt("prod.paused_block"))
        // An answer for a stage the job has left is not used.
        let pending = try #require(shop.orders.first { Stage.of($0) == .pending })
        shop.nextSteps[printing.id] = shop.nextSteps[pending.id]
        #expect(shop.pageSteps(for: printing) == nil)
    }

    @Test("steps that open a sheet open it; a refused step does nothing")
    func taking() async throws {
        let shop = await Self.shop()
        defer { shop.pretendsControl = false; shop.pendingPayment = nil; shop.pendingInvoice = nil }
        let job = try #require(shop.orders.first { Stage.of($0) == .printing })
        let pay = KhaytEngine.NextSteps.Step(code: "record_payment", to: nil, asks: "payment", blocked: nil)
        shop.takeStep(pay, on: job)
        #expect(shop.pendingPayment == nil, "the sample may not be changed")
        shop.pretendsControl = true
        shop.takeStep(pay, on: job)
        #expect(shop.pendingPayment?.id == job.id)
        let send = KhaytEngine.NextSteps.Step(code: "send_quote", to: nil, asks: "send", blocked: nil)
        shop.takeStep(send, on: job)
        #expect(shop.pendingInvoice?.id == job.id)
        // Blocked by the gate: nothing opens.
        shop.pendingPayment = nil
        let blocked = KhaytEngine.NextSteps.Step(code: "record_payment", to: nil, asks: nil,
                                                 blocked: .init(code: "read_only", params: [:]))
        shop.takeStep(blocked, on: job)
        #expect(shop.pendingPayment == nil)
    }

    @Test("a quote is stamped as shared wherever it really goes out")
    func quoteSharedIsWired() async throws {
        let portal = MenuCoverageTests.source("PortalSheets.swift")
        #expect(portal.components(separatedBy: "await shop.noteQuoteShared(job.id)").count - 1 == 5,
                "publish, WhatsApp (app and copied fallback), email, copy")
        #expect(MenuCoverageTests.source("InvoiceSheet.swift").contains("await shop.noteQuoteShared(subject.id)"))
        #expect(MenuCoverageTests.source("Shop+Quotes.swift").contains("await noteQuoteShared(id)"))
        // Since `quoteIsDraft` (#2524) a send path that does not stamp leaves
        // the quote a "draft" whose price moves without asking. The four that
        // were missing until beta.40: the quote's own approval link copied
        // from the inspector, its paper saved as a PDF or printed, and any
        // WhatsApp message about it (stamped in the one function they pass).
        let inspector = MenuCoverageTests.source("OrderInspector.swift")
        let copied = try #require(inspector.range(of: "mac.quote_link_copied"))
        #expect(inspector[copied.upperBound...].prefix(400).contains("await shop.noteQuoteShared(job.id)"),
                "Copy quote link")
        let sheet = MenuCoverageTests.source("InvoiceSheet.swift")
        #expect(sheet.components(separatedBy: "await shop.noteQuoteShared(subject.id)").count - 1 == 2, "share, save as PDF")
        let printing = MenuCoverageTests.source("Shop+Conventions.swift")
        #expect(printing.contains("if await paper.printWithPanel(title: number ?? id, over: window) {\n                    await noteQuoteShared(id)"),
                "printed, and only when the panel was not cancelled")
        let whatsApp = MenuCoverageTests.source("WhatsApp.swift")
        let send = try #require(whatsApp.range(of: "func sendWhatsApp(for job: Order"))
        let next = try #require(whatsApp.range(of: "func openWhatsAppChat"))
        #expect(whatsApp[send.upperBound..<next.lowerBound].contains("await noteQuoteShared(job.id)"),
                "every WhatsApp message about a job passes here")
        // Only a quote, only once, and never on the sample: no write is tried.
        let shop = await Self.shop()
        let quote = try #require(shop.orders.first { $0.status == "quote" })
        await shop.noteQuoteShared(quote.id)
        #expect(shop.writeProblem == nil || shop.source.build == nil)
        let code = MenuCoverageTests.source("Shop+JobPage.swift")
        #expect(code.contains("o[\"status\"] == .string(\"quote\")"))
        #expect(code.contains("Self.plainString(o[\"quoteSharedAt\"]) == nil"))
        #expect(code.contains("write(as: .person(\"orders\", \"edit\"))"))
    }

    @Test("the page reuses the inspector's sections, and the next step is never hidden")
    func pageIsBuiltFromTheSameParts() {
        let page = MenuCoverageTests.source("JobPage.swift")
        #expect(page.contains("JobDetail(job: job, shop: shop, split: split, embedded: true)"))
        #expect(page.contains("NextStepBar(job: job, steps: steps, shop: shop)"))
        #expect(page.contains("mac.jp_nothing_next"))
        #expect(page.contains(".disabled(shop.stepRefusal(step) != nil)"))
        let inspector = MenuCoverageTests.source("OrderInspector.swift")
        #expect(inspector.contains("if !embedded { header }"))
        #expect(inspector.contains("shop.nextStep(for: job.id)"), "the inspector's own button is unchanged")
    }

    @Test("a step's name is never broken one letter a line; the bar lays itself out again instead")
    @MainActor
    func stepNamesNeverBreak() {
        // Measured, not drawn: no window is opened. Squeezed to 20 pt, the button
        // keeps its one line and its whole width (it broke into one letter a line
        // at a 1024 pt window: help shot order-flow/stages, Dec 20).
        for primary in [true, false] {
            let button = NSHostingController(rootView: Button("Start printing") {}
                .buttonStyle(StepButtonStyle(primary: primary)))
            let roomy = button.sizeThatFits(in: CGSize(width: 1000, height: 1000))
            let squeezed = button.sizeThatFits(in: CGSize(width: 20, height: 1000))
            #expect(squeezed.height == roomy.height, "one line, primary: \(primary)")
            #expect(squeezed.width >= roomy.width - 0.5, "the whole name, primary: \(primary)")
        }
        let page = MenuCoverageTests.source("JobPage.swift")
        #expect(page.contains("ViewThatFits(in: .horizontal)"), "narrower, the menus take a line of their own")
    }

    @Test("the list leads with open work; finished and cancelled jobs follow, newest first")
    func listOrder() async {
        let shop = await Self.shop()
        let rows = JobsList.ordered(shop.orders)
        #expect(rows.count == shop.orders.count)
        let over: Set<Stage> = [.completed, .shipped, .delivered, .cancelled]
        let firstOver = rows.firstIndex { Stage.of($0).map(over.contains) ?? false } ?? rows.count
        #expect(rows[..<firstOver].allSatisfy { !(Stage.of($0).map(over.contains) ?? false) })
        #expect(rows[firstOver...].allSatisfy { Stage.of($0).map(over.contains) ?? false }, "no open job below a finished one")
        #expect(firstOver > 0, "the sample has open work")
    }

    // MARK: - The page is home (B5)

    @Test("opening a job lands on its page, from the board, a stage, or another screen")
    func openingAJob() async throws {
        let shop = await Self.shop()
        let job = try #require(shop.orders.first)
        for start: Shop.Shelf in [.jobs(nil), .jobs(.printing), .customers, .dashboard] {
            shop.shelf = start
            shop.jobsLayout = .board
            shop.search = "nothing matches this"
            shop.openJobPage(job.id)
            #expect(shop.showingJobPage, "from \(start)")
            #expect(shop.shelf == .jobs(nil) && shop.selection == job.id)
            #expect(shop.search.isEmpty, "a search left on would hide the job that was opened")
        }
    }

    @Test("every way of saying 'this job' goes through the one function")
    func theEntryPointsAreWired() {
        #expect(MenuCoverageTests.source("Kanban.swift").contains("shop.openJobPage(job.id)"))
        #expect(MenuCoverageTests.source("OrdersTable.swift").contains("shop.openJobPage(id)"))
        #expect(MenuCoverageTests.source("Shop+GoTo.swift").contains("openJobPage(entry.id)"))
        #expect(MenuCoverageTests.source("Shop+StoreOrders.swift").contains("func goToJob(_ id: Order.ID) { openJobPage(id) }"))
        // Today's rows, the ledger, a spending line and a scanned label too
        // (Dev Hub, before beta.37): "open a job" behaves one way everywhere.
        let dashboard = MenuCoverageTests.source("Dashboard.swift")
        #expect(dashboard.components(separatedBy: "shop.openJobPage(").count - 1 == 3)
        for (file, call) in [("Ledger.swift", "shop.openJobPage(order.id)"),
                             ("TodayPieces.swift", "shop.openJobPage(order.id)"),
                             ("Spending.swift", "shop.openJobPage(row.orderId)"),
                             ("Shop+Jobs.swift", "openJobPage(job.id)")] {
            #expect(MenuCoverageTests.source(file).contains(call), "\(file) opens a job its own way")
        }
        // And none of them still does it by hand: the table with a row chosen.
        // (The dashboard and the board also go to Jobs with NO job, which is right.)
        for file in ["Ledger.swift", "TodayPieces.swift", "Spending.swift"] {
            #expect(!MenuCoverageTests.source(file).contains("shop.shelf = .jobs(nil)"),
                    "\(file) goes to Jobs without opening the job")
        }
    }

    @Test("⌘K and a khayt://job link open the page")
    func paletteAndLink() async throws {
        let shop = await Self.shop()
        let job = try #require(shop.orders.first)
        shop.shelf = .dashboard
        shop.goTo(GoToIndex.Entry(kind: .job, id: job.id, title: job.id, fields: []))
        #expect(shop.showingJobPage && shop.selection == job.id)
    }

}
