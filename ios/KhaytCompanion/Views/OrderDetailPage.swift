import SwiftUI
import KhaytCore

/// One job, as the 2026 redesign draws it (Figma R9W19Jakt19nKs1yM5GEde 38:93
/// light, 39:136 dark; the shared rules on 39:265 and the Mac's 90:865): a
/// PAGE pushed onto the stack, in six regions and in this order —
///
/// 1. the header: the job's name, `S-1041 · customer · due`, ONE stage pill
///    in its stage colour and, only when late, "N days late" beside it;
/// 2. the next step: ONE verb from the shared rule (`JobSteps`), pinned at the
///    bottom above the tab bar so it is always in view, with More beside it
///    for everything else the page can do;
/// 3. the stage track: the five stages, tappable — for the job sent back
///    from QC;
/// 4. parts: what is being made, on which printer, and how far it is;
/// 5. money: Price, Paid and Owing — Owing red only when it is overdue;
/// 6. activity: shipping, the customer, the messages, the photos and the
///    shop's connectors.
///
/// A QUOTE has no stages to pick yet. Its next step is Approve; Decline sits
/// in More behind a confirmation, and its price and how long it stands are in
/// the money region when the Quotes list handed the record over.
struct OrderDetailPage: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var settings: ConnectionSettings
    @EnvironmentObject private var printers: LivePrinters

    @State private var order: QueueOrder
    @State private var scanningLabel = false
    let facts: OrderFacts?
    /// The quote's own record, from the Quotes list: its price and last day.
    /// Read again after a revision moves its price.
    @State private var quote: OrderLogEntry?
    /// Called after a write, so the screen underneath is current when the page
    /// is popped.
    let onChanged: () async -> Void

    @State private var machines: [MachineInfo] = []
    /// "Printed outside Khayt", being shown.
    @State private var showingOutside = false
    /// Set when "Printing on" was refused because the job had stopped
    /// printing and the queue no longer holds it to say what it is now.
    @State private var stoppedPrinting = false
    @State private var isUpdating = false
    /// A stage dot one step forward waits under Undo; backwards or a jump is
    /// asked first (UI review J4).
    @StateObject private var moves = DeferredMove()
    @State private var askingMove: String?
    @State private var errorMessage: String?
    @State private var payment: BookWriter.PaymentState?
    /// The job's price is still to be set (`PriceToSet`), and by which parts.
    @State private var priceNeeded: [String]?
    /// What only the online store knows of its payment (`StoreMarks`).
    @State private var storeSaid: StoreSaid?
    /// No book here, and the computer did not send this job.
    @State private var storeUnknown = false
    @State private var storeQuestion: StoreQuestion?
    @State private var askingNotPaid = false
    /// `priceNeeded` was read: until then nothing with a price is offered.
    @State private var priceRead = false
    private var hasPrice: Bool { priceRead && priceNeeded == nil }
    @State private var margin: BookWriter.JobMargin?
    @State private var currency: String?
    @State private var recordingPayment = false
    /// Item 80 B: what the job keeps owed back to its customer, and its
    /// Record refund… (Figma 403:3 · D).
    @State private var owedBack: Double = 0
    @State private var recordingRefund = false
    /// The card's Refund answer's own figure (#3328 Fable MED 1): Record
    /// refund opens on it, not on all the credit the job holds.
    @State private var refundAfterCut: Double?
    /// #120 / item 105: Record refund opened from the question, which it answers.
    @State private var refundingAbove: AboveRefund?
    /// Plan questions folded by Not now (their keys), for as long as this page is open.
    @State private var aboveLater: Set<String> = []
    /// An answer is being written (#3275 review LOW 1).
    @State private var answeringAbove = false
    /// The job's payment plan on the S1 rule (Figma 408:3 · A, B): its line on
    /// the Money card, and the plan sheet.
    @State private var plan: PlanSheetState?
    @State private var planning = false
    #if DEBUG
    static var planShown = false
    #endif
    #if DEBUG
    static var priceCutShown = false
    #endif
    /// The invoice and what has been taken back from it (iPhone parity phase 1).
    @State private var reversal: InvoiceReversalState?
    @State private var crediting = false
    @State private var voiding = false
    /// "Duplicate job" (Figma 455:372), built by the host (duplicate-job-lan.md).
    @State private var duplicating = false
    /// The duplicate sheet asked for the list: this page closes after it.
    @State private var lookForCopy = false
    @EnvironmentObject private var ordersNav: OrdersNavigationState
    @Environment(\.dismiss) private var closePage
    /// Send to printer (frame 563:3).
    @State private var sendingToPrinter = false
    @EnvironmentObject private var health: ConnectionHealth
    /// Fail QC (Figma 531:3): what the sheet opens on, read off the book.
    @State private var failingQc: QcFailPhone.State?
    /// The screenshots' sample form (debug); nil opens the sheet empty.
    @State private var qcFailStart: QcFailPhone.Form?
    @State private var creditPaper: CreditPaperSubject?
    #if DEBUG
    private static var reversalShown = false
    /// `-KhaytJ11 more|cancel|handover|delivered|approve` (DEBUG): Figma 497:3's states.
    private static var j11Shown = false
    @State private var j11More = false
    #endif
    @State private var whatsApp: KhaytAPIClient.WhatsAppOffer?
    @State private var writingWhatsApp = false
    @State private var photoAccess: KhaytAPIClient.PhotoAccess?
    /// The job's own photos of the finished print, from the book.
    @State private var printPhotos: [JobPrintPhoto] = []
    /// What the print drew from a metering plug, when one measured it.
    @State private var energy: JobEnergy?
    /// Filament per head (U1), when the Mac or the desktop wrote the split.
    @State private var heads: HeadFilament?
    /// A phone the Mac enrolled can send a photo of the print (not a quote).
    private var canAddPhoto: Bool { api.canAddJobPhoto && order.status != "quote" && order.status != "cancelled" }
    @State private var showingInvoice = false
    @State private var showingProforma = false
    /// The job's milestones (parity 5a, frame 397:2).
    @State private var showingMilestones = false
    /// The carriers to ship with, when this job is finished and not yet sent.
    @State private var shipChoices: [KhaytEngine.CarrierChoice]?
    @State private var shipping = false
    @State private var editing: KhaytAPIClient.OrderEditState?
    /// The job's saved customer, for Call / WhatsApp / Email.
    @State private var customer: Client?
    @State private var saleProblems: [ModelLicence.SaleProblem] = []
    @State private var moveNotes: [String] = []
    /// A packing slip, delivery note or work order, being shown.
    @State private var paper: PaperSubject?
    /// A quote's version, follow-ups and kept versions, from the book.
    @State private var quoteState: KhaytAPIClient.QuoteState?
    @State private var revising: RevisingQuote?
    @State private var showingHistory = false
    @State private var followingUp = false
    @State private var confirmingDecline = false
    /// Cancel job, asking first (J11, Figma 497:270).
    @State private var confirmingCancel = false
    /// Hand over: Handed over, or Ship… (J11, Figma 497:368).
    @State private var handingOver = false
    /// The shared rule's answer for this job (`lib/order-next-step.js`).
    @State private var rule: KhaytEngine.NextSteps?
    /// The quote's customer link, being shared (Send quote).
    @State private var sharingQuote: ShareItem?
    @Environment(\.openURL) private var openURL

    init(order: QueueOrder, facts: OrderFacts?, quote: OrderLogEntry? = nil,
         onChanged: @escaping () async -> Void) {
        _order = State(initialValue: order)
        self.facts = facts
        _quote = State(initialValue: quote)
        self.onChanged = onChanged
    }

    private var isQuote: Bool { order.status == OrderStatus.quote.rawValue }
    private var isCancelled: Bool { order.status == "cancelled" }
    /// Send to printer: a job still to print (not a quote, cancelled or
    /// delivered), a Mac that serves it, a phone whose role controls machines,
    /// and a printer with a connection.
    private var offersSendToPrinter: Bool {
        api.maySendToPrinter && !isQuote && !isCancelled && order.status != "delivered" && !order.voided
            && !sendPrinters.isEmpty
    }
    private var sendPrinters: [MachineInfo] {
        #if DEBUG
        if let stub = KhaytAPIClient.debugSendPrinters { return stub }
        #endif
        return PrinterSend.printers(machines)
    }
    /// Steps that are money or the customer (a quote, a payment, a hand-over
    /// or shipment with its address): never offered on a floor phone.
    static let moneySteps: Set<String> = ["send_quote", "take_job", "record_payment", "hand_over", "ship"]
    private var canShip: Bool { !(shipChoices ?? []).isEmpty }
    private var offersPrintedOutside: Bool {
        api.canAddJobPhoto && PrintedOutside.offered(status: order.status) && !order.voided
            && !PrintedOutside.printers(machines).isEmpty
    }
    /// Not on an operator's phone: a payment is the owner's book or a
    /// manager's `invoicing:write` route (#2975 read).
    private var canRecordPayment: Bool {
        guard api.mayTakePayment, let payment else { return false }
        // Item 80 B: paid above a price cut since, unanswered: the owner's
        // sheet asks what happens to the difference (Figma 403:3 · D0).
        return payment.status != "paid" || (api.mayWriteBook && payment.aboveBill > 0)
    }

    /// The customer page link for this job, when there is one to send.
    /// None while the price is still to be set: the customer would read 0
    /// there, and could accept it. None while only the store knows what was
    /// paid: the page asks for the balance.
    private var mayShareLink: Bool { hasPrice && !storeUnknown && storeSaid?.mayShowPage != false }

    private var customerLink: URL? {
        guard mayShareLink else { return nil }
        switch photoAccess {
        case .ready(let token)?, .viewOnly(let token)?: return api.customerLink(token: token)
        default: return nil
        }
    }

    /// The page's next step and the others, from the shared rule (`JobSteps`).
    private var steps: (primary: JobSteps.Step?, secondary: [JobSteps.Step]) {
        guard let rule else { return (nil, []) }
        let all = JobSteps.arranged(rule, hasCustomerLink: customerLink != nil)
        // A floor phone moves the job along; a quote and a payment are money
        // and stay on the Mac (frame 255:28; the Mac refuses them anyway).
        guard settings.isFloorPhone else { return all }
        let kept = { (s: JobSteps.Step) in !Self.moneySteps.contains(s.code) }
        return (all.primary.flatMap { kept($0) ? $0 : nil }, all.secondary.filter(kept))
    }
    private var stepCodes: Set<String> {
        Set(([steps.primary].compactMap { $0 } + steps.secondary).map(\.code))
    }
    /// Re-asked whenever the job or what it owes changes.
    private var ruleKey: String { "\(order.id)|\(order.status)|\(order.voided)|\(payment?.owed ?? -1)|\(api.canWrite)" }

    /// Whether the activity region has anything to show.
    private var hasActivity: Bool {
        whatsApp != nil || canShip
            || (customer.map { $0.dialNumber != nil || !($0.email ?? "").isEmpty } ?? false)
            || api.holdsBook || !printPhotos.isEmpty || canAddPhoto
            || photoAccess.map { $0 != .notPublished } ?? false
    }

    var body: some View {
        ScrollViewReader { scroller in
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                // 1 · Header. Asked where the sale is, as on the Mac: a model
                // that may not be sold has a designer on the other end.
                OrderDetailHeader(order: order, pillStage: rule?.pill.stage, late: rule?.late,
                                  voided: reversal?.voided == true)
                    // C4 C (Figma 455:372): long-press the job for its menu.
                    .contextMenu { headerMenu }
                if settings.isFloorPhone {
                    FloorBanner(text: L10n.tr(settings.can("orders:write") ? "floor.job.banner.operator"
                                                                           : "floor.job.banner.viewer"))
                }
                if !saleProblems.isEmpty {
                    LicenceNote(problems: saleProblems)
                }
                // 2 · The next step is the bar pinned below (`nextBar`).
                // 3 · Stage track · 4 · Parts.
                OrderDetailContent(order: order, facts: facts,
                                   live: order.status == "printing" ? printers.reading(for: order.machineId) : nil,
                                   liveIsEstimate: !printers.isLive,
                                   trackCurrent: rule.flatMap(JobSteps.trackCurrent),
                                   track: rule?.track,
                                   mayMarkDelivered: api.mayMarkDelivered,
                                   isUpdating: isUpdating || moves.pending != nil, machines: machines,
                                   printingOnOffered: !stoppedPrinting,
                                   onSetStatus: { st in Task { await tapStage(st) } },
                                   onDelivered: { Task { await markDelivered() } },
                                   onAssignMachine: { id in Task { await assignMachine(id) } })
                    // A viewer's cloud sign-in moves nothing (`ReadOnlyGate`).
                    .disabled(!api.canWrite)
                partsExtras
                // 5 · Money. Not on a floor phone (D-P6 a): no prices there.
                if !settings.isFloorPhone { moneyRegion }
                // 6 · Activity.
                if hasActivity { activityRegion }
            }
            .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 20)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { nextBar }
        .task(id: ruleKey) { rule = await api.nextSteps(orderId: order.id) }
        // J11 B2: a phone that does not write the book asks the Mac which of
        // Cancel, Decline and Delivered it takes from this phone (signed `can`).
        // Send to printer asks too (`printer-send`, the Mac's `computer`), on
        // any phone that may control a printer this shop can send to.
        .task {
            if !api.mayWriteBook || (settings.can("machines:control") && !PrinterSend.printers(machines).isEmpty) {
                await api.refreshMacCan()
            }
        }
        #if DEBUG
        .task { if KhaytAPIClient.debugDuplicateShot != nil { duplicating = true } }
        #if DEBUG
        .task { if UserDefaults.standard.string(forKey: "KhaytSendStep") != nil, offersSendToPrinter { sendingToPrinter = true } }
        #endif
        .task {
            if let mode = KhaytAPIClient.debugQcFailShot, order.status == "qc",
               let state = api.qcFailState(orderId: order.id) {
                KhaytAPIClient.debugQcFailShot = nil
                qcFailStart = KhaytAPIClient.debugQcFailForm(mode)
                failingQc = state
            }
        }
        #endif
        // Send quote: the customer page link through the share sheet. Only a
        // share the sheet reports done (a send, or Copy Link) marks it sent.
        .sheet(item: $sharingQuote) { item in
            ShareSheet(items: [item.url]) { _, completed in
                sharingQuote = nil
                Task {
                    do {
                        guard try await api.quoteShareEnded(orderId: order.id, completed: completed) else { return }
                        rule = await api.nextSteps(orderId: order.id)
                        await onChanged()
                    } catch { errorMessage = ErrorWords.say(error) }
                }
            }
            .presentationDetents([.medium, .large])
        }
        .sheet(isPresented: $showingOutside) {
            PrintedOutsideSheet(order: order, machines: machines) {
                await refresh(status: order.status, machineId: order.machineId, machine: order.machine)
            }
        }
        .sheet(isPresented: $showingMilestones) {
            MilestonesSheet(order: order, currency: currency)
                .presentationDetents([.large])
        }
        .sheet(isPresented: $crediting) {
            if let reversal {
                CreditNoteSheet(order: order, state: reversal, currency: currency, onStuck: { said in
                    errorMessage = said
                    await loadPayment()
                    await onChanged()
                }) { id in
                    await loadPayment()
                    await onChanged()
                    if let id { creditPaper = CreditPaperSubject(noteId: id) }
                }
                .presentationDetents([.medium, .large])
            }
        }
        .sheet(item: $failingQc) { state in
            QcFailSheet(order: order, state: state, onDone: { done in
                // What the move to Pending said (QC reprints off), as any move's.
                moveNotes = done.notes
                if let unmade = done.unmade { errorMessage = unmade }
                Task { await onChanged() }
            }, start: qcFailStart)
                .presentationDetents([.large])
        }
        .sheet(isPresented: $sendingToPrinter) {
            SendToPrinterSheet(jobId: order.id, jobTitle: [order.reference, order.project].compactMap { $0 }.joinedLine(),
                               jobMachineId: order.machineId, printers: sendPrinters,
                               road: api.printerSendRoad(macInReach: health.macInReach),
                               clearBed: api.sendBedClearer(macInReach: health.macInReach))
        }
        .sheet(isPresented: $duplicating, onDismiss: {
            guard lookForCopy else { return }
            lookForCopy = false
            closePage()
            ordersNav.lookFor(quote: isQuote)
        }) {
            DuplicateJobSheet(order: order, isQuote: isQuote, machines: machines, currency: currency,
                              lookForCopy: { lookForCopy = true })
                .presentationDetents([.medium, .large])
        }
        .sheet(isPresented: $voiding) {
            VoidInvoiceSheet(order: order) {
                await loadPayment()
                await onChanged()
            }
            .presentationDetents([.medium, .large])
        }
        .navigationDestination(item: $creditPaper) { CreditNotePage(orderId: order.id, noteId: $0.noteId) }
        .sheet(isPresented: $recordingPayment) {
            if let payment {
                RecordPaymentSheet(orderId: order.id, state: payment, currency: currency, job: jobHeading) {
                    await loadPayment()
                    await onChanged()
                }
            }
        }
        .sheet(isPresented: $planning) {
            PaymentPlanSheet(orderId: order.id) {
                await loadPayment()
                await onChanged()
            }
        }
        .sheet(item: $refundingAbove, onDismiss: { Task { await loadPayment() } }) { due in
            if let payment {
                RecordPaymentSheet(orderId: order.id, state: payment, currency: currency, job: jobHeading, refundOnly: due.amount,
                                   answersAboveBill: (key: due.key, amount: due.amount)) {
                    await loadPayment()
                    await onChanged()
                }
            }
        }
        .sheet(isPresented: $recordingRefund, onDismiss: { refundAfterCut = nil }) {
            if let payment, owedBack > 0 {
                RecordPaymentSheet(orderId: order.id, state: payment, currency: currency, job: jobHeading,
                                   refundOnly: Self.refundOpensOn(cut: refundAfterCut, owedBack: owedBack)) {
                    await loadPayment()
                    await onChanged()
                }
            }
        }
        .sheet(isPresented: $shipping) {
            if let shipChoices {
                ShipSheet(orderId: order.id, carriers: shipChoices) {
                    self.shipChoices = await api.shipChoices(orderId: order.id)
                }
            }
        }
        .sheet(isPresented: $writingWhatsApp, onDismiss: { Task { whatsApp = await api.whatsAppOffer(orderId: order.id) } }) {
            WhatsAppSheet(orderId: order.id)
        }
        .confirmationDialog(L10n.tr("quote.decline_q"), isPresented: $confirmingDecline, titleVisibility: .visible) {
            Button(L10n.tr("quote.decline"), role: .destructive) { Task { await answerQuote(.decline) } }
            Button(L10n.tr("common.cancel"), role: .cancel) {}
        } message: {
            Text(L10n.tr("quote.decline_body"))
        }
        #if DEBUG
        .sheet(isPresented: $j11More) { List { moreMenu }.presentationDetents([.large]) }
        #endif
        .confirmationDialog(L10n.tr("job.cancel_q"), isPresented: $confirmingCancel, titleVisibility: .visible) {
            Button(L10n.tr("job.cancel"), role: .destructive) { Task { await cancelJob() } }
            Button(L10n.tr("job.cancel_keep"), role: .cancel) {}
        } message: {
            Text(L10n.tr("job.cancel_body"))
        }
        .confirmationDialog(handOverQuestion, isPresented: $handingOver, titleVisibility: .visible) {
            if api.mayMarkDelivered {
                Button(L10n.tr("job.handover.handed")) { Task { await markDelivered() } }
            }
            if canShip {
                Button(L10n.tr("job.handover.ship")) { shipping = true }
            }
            Button(L10n.tr("job.handover.not_now"), role: .cancel) {}
        } message: {
            if api.mayMarkDelivered, canShip { Text(L10n.tr("job.handover_body")) }
        }
        .asksAboutStore($storeQuestion)
        .alert(L10n.tr("store.paid_not_q"), isPresented: $askingNotPaid) {
            Button(L10n.tr("store.paid_not")) { Task { await sayNotPaid() } }
            Button(L10n.tr("common.cancel"), role: .cancel) {}
        } message: {
            Text(L10n.tr("store.paid_not_body"))
        }
        .navigationDestination(isPresented: $showingInvoice) { InvoicePage(orderId: order.id) }
        .navigationDestination(isPresented: $showingProforma) { InvoicePage(orderId: order.id, proforma: true) }
        .navigationDestination(item: $paper) { ShopPaperPage(subject: $0) }
        .sheet(item: $revising) { r in
            // Revise is the Edit sheet with the quote's own terms below
            // (`EditOrderSheet`'s note).
            EditOrderSheet(orderId: order.id, start: r.edit, currency: currency, revising: r.state) {
                await quoteRevised()
                await loadPayment()
            }
        }
        .sheet(isPresented: $showingHistory) {
            if let quoteState { QuoteHistorySheet(state: quoteState, currency: currency) }
        }
        .background(KhaytDesign.ground.ignoresSafeArea())
        .toolbar(.visible, for: .navigationBar)
        .toolbar {
            // Frame A: the label scanner from the job, as Home's +.
            ToolbarItem(placement: .topBarTrailing) { ScanLabelToolbarButton(scanning: $scanningLabel) }
            ToolbarItem(placement: .primaryAction) {
                if api.holdsBook, !settings.isFloorPhone, !isCancelled {
                    Button(L10n.tr("edit.title")) { Task { await startEditing() } }
                        .disabled(!api.canWrite)
                }
            }
        }
        .labelScanning(isPresented: $scanningLabel)
        .sheet(item: Binding(get: { editing.map(EditingJob.init) }, set: { if $0 == nil { editing = nil } })) { e in
            EditOrderSheet(orderId: order.id, start: e.state, currency: currency) {
                // The price moved: the money card and its margin read again.
                await loadPayment()
                await onChanged()
            }
        }
        .moveNotes($moveNotes)
        .defersMoves(moves)
        .confirmationDialog(askingMove.map { L10n.format(Self.isBack(from: order.status, to: $0) ? "move.back_ask" : "move.jump_ask",
                                                         order.reference, DeferredMove.stageName($0)) } ?? "",
                            isPresented: Binding(get: { askingMove != nil }, set: { if !$0 { askingMove = nil } }),
                            titleVisibility: .visible, presenting: askingMove) { to in
            Button(L10n.tr(Self.isBack(from: order.status, to: to) ? "move.confirm_back" : "move.confirm")) {
                Task { await setStatus(to) }
            }
            Button(L10n.tr("common.cancel"), role: .cancel) {}
        }
        .navigationBarTitleDisplayMode(.inline)
        .task {
            machines = (try? await api.fetchMachines()) ?? []
            await api.learnDuplicates()
            await loadPayment()
            whatsApp = await api.whatsAppOffer(orderId: order.id)
            shipChoices = await api.shipChoices(orderId: order.id)
            customer = api.customer(orderId: order.id)
            photoAccess = api.photoAccess(orderId: order.id)
            printPhotos = api.printPhotos(orderId: order.id)
            energy = api.jobEnergy(orderId: order.id)
            heads = api.headFilament(orderId: order.id)
            saleProblems = await api.saleProblems(orderId: order.id)
            if isQuote { quoteState = await api.quoteState(orderId: order.id) }
            #if DEBUG
            // `-KhaytWASheet YES` with `-KhaytOpen order:<id>`: the sheet, for screenshots.
            if whatsApp != nil, UserDefaults.standard.bool(forKey: "KhaytWASheet") { writingWhatsApp = true }
            // `-KhaytInvoice YES` with `-KhaytOpen order:<id>`: the invoice, for screenshots.
            if UserDefaults.standard.bool(forKey: "KhaytInvoice") { showingInvoice = true }
            // `-KhaytMoveShot undo|back` with `-KhaytOpen order:<id>`: Figma 436:3 · D (and the
            // toast), for screenshots. Held 60 s; nothing is written while it waits.
            switch UserDefaults.standard.string(forKey: "KhaytMoveShot") {
            case "undo"?:
                if let next = OrderStatus(rawValue: order.status)?.nextInQueue {
                    moves.delay = .seconds(60)
                    await moves.start(.init(orderId: order.id, reference: order.reference, to: next.rawValue)) {}
                }
            case "back"?:
                if let i = DeferredMove.track.firstIndex(of: order.status), i > 0 { askingMove = DeferredMove.track[i - 1] }
            default: break
            }
            // `-KhaytMilestones list|add|detail` with the sample shop and
            // `-KhaytOpen order:<id>`: frame 397:2's screens, for screenshots.
            if settings.isSampleShop, UserDefaults.standard.string(forKey: "KhaytMilestones") != nil, !Self.milestonesShown {
                Self.milestonesShown = true
                await api.seedMilestonesForScreenshots(orderId: order.id)
                try? await Task.sleep(for: .milliseconds(1200))
                showingMilestones = true
            }
            // `-KhaytPaper packingSlip|deliveryNote|workOrder`: that paper, for screenshots.
            if let k = UserDefaults.standard.string(forKey: "KhaytPaper"), let kind = KhaytEngine.ShopPaper(rawValue: k) {
                paper = .job(kind, orderId: order.id)
            }
            // `-KhaytQuoteHistory YES` on a quote: its history, for screenshots.
            if quoteState != nil, UserDefaults.standard.bool(forKey: "KhaytQuoteHistory") { showingHistory = true }
            // `-KhaytRevise YES` on a quote: its Revise sheet, for screenshots.
            if quoteState != nil, UserDefaults.standard.bool(forKey: "KhaytRevise") { await startRevising() }
            // `-KhaytScrollEnergy YES`: the energy card in view, for screenshots.
            // `-KhaytScrollConnectors YES`: the connectors card in view, for screenshots.
            if UserDefaults.standard.bool(forKey: "KhaytScrollConnectors") {
                try? await Task.sleep(for: .milliseconds(600))
                scroller.scrollTo("connectors", anchor: .center)
            }
            // `-KhaytScrollMoney YES`: the money card in view, for screenshots.
            if UserDefaults.standard.bool(forKey: "KhaytScrollMoney") {
                try? await Task.sleep(for: .milliseconds(2500))
                scroller.scrollTo("money", anchor: .center)
            }
            if energy != nil, UserDefaults.standard.bool(forKey: "KhaytScrollEnergy") {
                try? await Task.sleep(for: .milliseconds(300))
                scroller.scrollTo("energy", anchor: .center)
            }
            #endif
        }
        .watchesPrinters(when: order.status == "printing" && order.machineId != nil)
        }
    }

    // MARK: - 4 · Parts, the card beside the parts card

    @ViewBuilder
    private var partsExtras: some View {
        // What the print drew from the wall, when a smart plug metered
        // enough of it. Nothing at all otherwise.
        if let energy {
            EnergyCard(energy: energy).id("energy")
        }
        if let heads {
            HeadFilamentCard(split: heads)
        }
    }

    // MARK: - 5 · Money

    /// The synced cut's question (#120, item 105): Refund opens Record refund
    /// with the question's amount, whose save answers it; Keep answers it now;
    /// Not now folds a plan's buttons until the job is opened again.
    private func answerAbove(_ choice: String) {
        guard let q = payment?.question, !answeringAbove else { return }
        if choice == "later" { aboveLater.insert(q.key); return }
        answeringAbove = true
        Task {
            defer { answeringAbove = false }
            if choice == "refund" {
                // Read again first (#3275 review LOW 3): a question answered or
                // changed elsewhere is not opened at its old amount.
                await loadPayment()
                if let now = payment?.question, now.key == q.key, now.amount > 0 {
                    refundingAbove = AboveRefund(key: now.key, amount: now.amount)
                }
                return
            }
            do {
                try await api.answerAboveBill(orderId: order.id, answer: "keep", shown: (q.key, q.amount))
                errorMessage = nil
                CompanionHaptics.success()
            } catch {
                errorMessage = ErrorWords.say(error)
                CompanionHaptics.warning()
            }
            await loadPayment()
            await onChanged()
        }
    }

    /// Item 6 (Figma 448:3 · M1): Refund… / Keep for a cut made on this phone.
    /// The book is read again and the question asked on that copy; the answer
    /// is the only write (`answerPriceCut`). Refund: then Record refund with
    /// what is now kept as customer credit; leaving it keeps the credit.
    private func answerCut(_ choice: KhaytEngine.PriceCutAnswer.Choice) {
        guard !answeringAbove else { return }
        answeringAbove = true
        Task {
            defer { answeringAbove = false }
            do {
                guard let shown = payment?.aboveBill, let fresh = await api.paymentState(orderId: order.id) else {
                    errorMessage = L10n.tr("pay.price_below_gone")
                    CompanionHaptics.warning()
                    await loadPayment()
                    return
                }
                // A question synced in meanwhile (#3328 LOW 2): that one is
                // answered on its own line; this tap writes nothing.
                guard fresh.question == nil else {
                    errorMessage = L10n.tr("above.changed")
                    CompanionHaptics.warning()
                    await loadPayment()
                    return
                }
                guard let outcome = try await api.answerPriceCut(orderId: order.id, fresh: fresh, shown: shown,
                                                                 choice: choice, sheetKey: "manual:" + UUID().uuidString)
                else {
                    // Answered or undone elsewhere: nothing written, said.
                    errorMessage = L10n.tr("pay.price_below_gone")
                    CompanionHaptics.warning()
                    await loadPayment()
                    return
                }
                errorMessage = nil
                CompanionHaptics.success()
                await loadPayment()
                await onChanged()
                if choice == .refund, case .kept(_, let refund?) = outcome, refund > 0, owedBack > 0 {
                    refundAfterCut = refund
                    recordingRefund = true
                }
            } catch {
                errorMessage = ErrorWords.say(error)
                CompanionHaptics.warning()
                await loadPayment()
            }
        }
    }

    struct AboveRefund: Identifiable { let key: String; let amount: Double; var id: String { key } }

    /// The job named at the top of the payment sheet.
    private var jobHeading: JobHeading {
        JobHeading(project: order.project, reference: order.reference, client: order.client)
    }

    /// Record refund after the card's Refund: the answer's own figure, never
    /// more than the job holds; the whole credit only when opened otherwise.
    nonisolated static func refundOpensOn(cut: Double?, owedBack: Double) -> Double {
        guard let cut, cut > 0 else { return owedBack }
        return min(cut, owedBack)
    }

    @ViewBuilder
    private var moneyRegion: some View {
        if payment != nil || priceNeeded != nil || storeSaid != nil || (isQuote && quote != nil) || reversal?.voided == true || reversal?.credits.isEmpty == false {
            JobMoneyCard(order: order, payment: payment, quote: isQuote ? quote : nil, currency: currency,
                         margin: margin, priceNeeded: priceNeeded, storeSaid: storeSaid,
                         answerElsewhere: api.storeAnswerElsewhere(storeSaid),
                         onNotPaid: api.canWrite && storeSaid?.waits == true && api.storeAnswerElsewhere(storeSaid) == nil ? { askingNotPaid = true } : nil,
                         onRecord: canRecordPayment && api.canWrite ? { recordingPayment = true } : nil,
                         onRemind: api.canWrite && !(order.client ?? "").isEmpty && !storeUnknown && storeSaid?.mayRemind != false ? { Task { await remind() } } : nil,
                         owedBack: owedBack,
                         onRefund: api.mayWriteBook && api.canWrite && owedBack > 0 ? { recordingRefund = true } : nil,
                         onAnswer: api.mayWriteBook && api.canWrite ? { answerAbove($0) } : nil,
                         onCut: api.mayWriteBook && api.canWrite ? { answerCut($0) } : nil,
                         questionFolded: payment?.question.map { aboveLater.contains($0.key) } ?? false,
                         answering: answeringAbove,
                         plan: plan,
                         onPlan: offersPlan ? { planning = true } : nil,
                         reversal: reversal,
                         onCredit: { creditPaper = CreditPaperSubject(noteId: $0) })
                .id("money")
        }
        if isQuote {
            Text(L10n.tr("quote.approve_note"))
                .font(.khayt(12, relativeTo: .caption))
                .foregroundStyle(KhaytDesign.note)
                .fixedSize(horizontal: false, vertical: true)
            if let quoteState {
                QuoteToolsCard(state: quoteState, followingUp: followingUp,
                               onRevise: { Task { await startRevising() } },
                               onFollowUp: { Task { await followUp() } },
                               onHistory: { showingHistory = true })
                    .disabled(!api.canWrite)
            } else if !api.holdsBook {
                // No LAN route revises or follows up a quote: say so, rather
                // than offer what this phone cannot do.
                V2Note(text: L10n.tr("quote.needs_book"), tone: KhaytDesign.note)
            }
        }
        // A quote or a cancelled job has no invoice; the page says why for
        // the rarer cases (waiting for approval, not numbered yet).
        if !isQuote, !isCancelled {
            Button { showingInvoice = true } label: { InvoiceCard() }
                .buttonStyle(.plain)
        }
        // Accepted, not yet finished: a proforma to ask for payment with.
        if hasPrice, BookReader.offersProforma(status: order.status), reversal?.voided != true {
            Button { showingProforma = true } label: { InvoiceCard(proforma: true) }
                .buttonStyle(.plain)
        }
    }

    // MARK: - 6 · Activity

    private var activityRegion: some View {
        VStack(alignment: .leading, spacing: 16) {
            JobRegionTitle(text: L10n.tr("job.section.activity"))
            if canShip, !settings.isFloorPhone {
                Button { shipping = true } label: { ShipCard() }
                    .buttonStyle(.plain)
                    .disabled(!api.canWrite)
            }
            if let whatsApp, !settings.isFloorPhone {
                WhatsAppCard(offer: whatsApp) { writingWhatsApp = true }
            }
            if let customer, !settings.isFloorPhone, customer.dialNumber != nil || !(customer.email ?? "").isEmpty {
                ContactCard(client: customer)
            }
            // The finished print, as the Mac and the desktop keep it — the
            // printer's own snapshot at the end of a print among them.
            if !printPhotos.isEmpty || canAddPhoto {
                PrintPhotosCard(photos: printPhotos, add: canAddPhoto ? { jpeg in
                    let reply = await api.addJobPhoto(orderId: order.id, jpeg: jpeg)
                    printPhotos = api.printPhotos(orderId: order.id)
                    return reply
                } : nil)
            }
            // The print's time-lapse, when its printer recorded one (the Mac
            // says; signed frame 7b). Nothing for a quote: it was never printed.
            if !isQuote {
                JobTimelapseCard(orderId: order.id, jobName: order.project ?? order.id)
            }
            // The papers besides the invoice, from the book. A quote is not
            // work yet; a cancelled job is nothing to pack or make.
            if api.holdsBook, !settings.isFloorPhone, !isQuote, !isCancelled {
                JobPapersCard { kind in paper = .job(kind, orderId: order.id) }
            }
            // Only an order the Mac has published has a page to put a photo on.
            if let photoAccess, photoAccess != .notPublished, !settings.isFloorPhone {
                OrderPhotosCard(access: photoAccess)
            }
            // The customer's page: its link, and the messages on it.
            // On a quote, a share from here is a send, stamped as Send quote's is.
            if settings.isFloorPhone {
                // The customer's page is the customer's: not on a floor phone.
            } else if case .ready(let token)? = photoAccess {
                PortalCard(token: token, canShare: mayShareLink, held: hasPrice ? storeSaid?.words : nil, quoteId: isQuote ? order.id : nil, onQuoteShared: quoteShared)
            } else if case .viewOnly(let token)? = photoAccess {
                PortalCard(token: token, canShare: mayShareLink, held: hasPrice ? storeSaid?.words : nil, quoteId: isQuote ? order.id : nil, onQuoteShared: quoteShared)
            }
            // The shop's connectors: their buttons for a job, and their own
            // fields on it (read-only). Nothing is drawn without one.
            if api.holdsBook, !settings.isFloorPhone {
                ConnectorsCard(place: .order(order.id), outer: EdgeInsets())
                    .id("connectors")
            }
        }
    }

    // MARK: - 2 · The next step, pinned

    /// "Next" and the verb, More for everything else, and the verb's button.
    /// Pinned above the tab bar so it never scrolls away. A step the phone
    /// may not take says why in a quiet line under it.
    private var nextBar: some View {
        let primary = steps.primary
        return JobNextBar(verb: primary.flatMap(JobSteps.verb), stageDone: !isCancelled && !isQuote && reversal?.voided != true,
                          isUpdating: isUpdating, canWrite: api.canWrite,
                          blocked: primary?.blocked.map(JobSteps.blockedText),
                          refusal: errorMessage,
                          onPrimary: { if let primary { run(primary) } }) {
            moreMenu
        }
    }

    /// The header's long-press menu (C4 C, Figma 455:372): the reference to
    /// paste, the invoice with its Share, Duplicate job (once the host builds
    /// copies), then the next step. A floor phone gets no invoice, as in More.
    @ViewBuilder
    private var headerMenu: some View {
        Button { LocalPasteboard.copy(order.reference) } label: {
            Label(L10n.tr("job.copy_reference"), systemImage: "doc.on.doc")
        }
        if !settings.isFloorPhone, !isQuote, !isCancelled {
            Button { showingInvoice = true } label: { Label(L10n.tr("invoice.open"), systemImage: "doc.text") }
        }
        // Figma 455:372: Copy reference, the invoice, Duplicate job, then the step.
        // Only once the host has said, signed, that it builds copies.
        if api.mayDuplicate(isQuote: isQuote) {
            Button { duplicating = true } label: {
                Label(L10n.tr("dup.menu"), systemImage: "plus.square.on.square")
            }
        }
        if let primary = steps.primary, let verb = JobSteps.verb(primary) {
            Button { run(primary) } label: { Label(verb, systemImage: "arrow.forward.circle") }
                .disabled(primary.blocked != nil || !api.canWrite || isUpdating)
        }
    }

    /// Everything else the page can do, besides the one next step.
    @ViewBuilder
    private var moreMenu: some View {
        // The rule's other steps for this stage, first.
        ForEach(steps.secondary, id: \.code) { step in
            if let verb = JobSteps.verb(step) {
                Button { run(step) } label: { Text(verb) }
                    .disabled(step.blocked != nil || !api.canWrite || isUpdating)
            }
        }
        // A print that never went through Khayt, found in the printer's own
        // history (Mac #2751): a signed phone that may write jobs, a job that
        // is not a quote or cancelled, and a printer that keeps a history.
        if offersPrintedOutside {
            Button { showingOutside = true } label: { Label(L10n.tr("outside.menu"), systemImage: "clock.arrow.circlepath") }
                .disabled(!api.canWrite || isUpdating)
        }
        // Below this line everything is money, a customer or the book's
        // papers: none of it is a floor phone's (D-P6 a), whatever is left
        // in a book it could not yet forget.
        if offersSendToPrinter {
            Button { sendingToPrinter = true } label: { Label(L10n.tr("send.title"), systemImage: "printer") }
        }
        if !settings.isFloorPhone { ownerMore }
    }

    @ViewBuilder
    private var ownerMore: some View {
        if isQuote {
            if quoteState != nil {
                Button { Task { await startRevising() } } label: { Label(L10n.tr("quote.revise"), systemImage: "pencil.and.list.clipboard") }
                    .disabled(!api.canWrite)
                Button { Task { await followUp() } } label: { Label(L10n.tr("quote.followup"), systemImage: "message") }
                    .disabled(!api.canWrite || followingUp)
                Button { showingHistory = true } label: { Label(L10n.tr("quote.history"), systemImage: "clock.arrow.circlepath") }
            }
            // Only where it can be done: the phone that writes the book (`mayDeclineQuote`).
            if api.mayDeclineQuote {
                Button(role: .destructive) { confirmingDecline = true } label: { Label(L10n.tr("quote.decline"), systemImage: "xmark") }
                    .disabled(!api.canWrite || isUpdating)
            }
        }
        if canRecordPayment, !stepCodes.contains("record_payment") {
            Button { recordingPayment = true } label: { Label(L10n.tr("pay.modal_title"), systemImage: "banknote") }
                .disabled(!api.canWrite)
        }
        if offersPlan {
            Button { planning = true } label: { Label(L10n.tr("plan.menu"), systemImage: "calendar.badge.clock") }
        }
        if canShip, stepCodes.isDisjoint(with: ["hand_over", "ship"]) {
            Button { shipping = true } label: { Label(L10n.tr("ship.open"), systemImage: "shippingbox") }
                .disabled(!api.canWrite)
        }
        if whatsApp != nil {
            Button { writingWhatsApp = true } label: { Label(L10n.tr("wa.update"), systemImage: "message.fill") }
        }
        if !isQuote, !isCancelled {
            Button { showingInvoice = true } label: { Label(L10n.tr("invoice.open"), systemImage: "doc.text") }
        }
        if hasPrice, BookReader.offersProforma(status: order.status), reversal?.voided != true {
            Button { showingProforma = true } label: { Label(L10n.tr("proforma.open"), systemImage: "doc.text.below.ecg") }
            // Offered where a proforma is, as the Mac (`offersMilestones`):
            // owner and manager, with the book on this phone.
            if api.holdsBook, api.mayEditMilestones(settings) {
                Button { showingMilestones = true } label: {
                    Label(L10n.tr("milestones.menu"), systemImage: "chart.bar.doc.horizontal")
                    Text(Self.milestonesLine(api.milestones(orderId: order.id).rows))
                }
            }
        }
        reversalItems
        if api.holdsBook, !isQuote, !isCancelled {
            Menu {
                ForEach(KhaytEngine.ShopPaper.allCases, id: \.self) { kind in
                    Button(L10n.tr(PaperSubject.titleKey(kind))) { paper = .job(kind, orderId: order.id) }
                }
            } label: { Label(L10n.tr("paper.section"), systemImage: "doc.on.doc") }
        }
        if api.holdsBook, !isCancelled {
            Button { Task { await startEditing() } } label: { Label(L10n.tr("edit.title"), systemImage: "square.and.pencil") }
                .disabled(!api.canWrite)
        }
        // Cancel job, last and in red (J11, Figma 497:244): the Mac's Cancel
        // Job, never on a quote (it has Decline), a cancelled or a voided job.
        // Without the book this phone cannot: greyed, with why (497:297).
        if Self.offersCancel(status: order.status, voided: order.voided || reversal?.voided == true) {
            if api.mayCancelJob {
                Button(role: .destructive) { confirmingCancel = true } label: {
                    Label(L10n.tr("job.cancel"), systemImage: "xmark.circle")
                }
                .disabled(!api.canWrite || isUpdating || moves.pending != nil)
            } else {
                Button {} label: {
                    Image(systemName: "xmark.circle")
                    Text(L10n.tr("job.cancel_on_mac"))
                    Text(L10n.tr("job.cancel_on_mac.why"))
                }
                .disabled(true)
            }
        } else if Self.qcHoldsCancel(status: order.status, voided: order.voided || reversal?.voided == true) {
            // A job in QC is never cancelled (Turki, Dec 16): it is failed —
            // scrapped, reprinted or sent back to Pending — so the pass rate and
            // the scrap cost count it. On the phone that holds the book, the
            // QC-fail sheet (531:3); elsewhere a greyed row to the Mac (QF·6).
            if api.mayFailQc {
                Button(role: .destructive) { openQcFail() } label: {
                    Label(L10n.tr("qcfail.title"), systemImage: "xmark.seal")
                }
                .disabled(!api.canWrite || isUpdating || moves.pending != nil)
            } else {
                Button {} label: {
                    Image(systemName: "xmark.seal")
                    Text(L10n.tr("qcfail.on_mac"))
                    Text(L10n.tr("qcfail.on_mac.why"))
                }
                .disabled(true)
            }
        }
    }

    /// The QC-fail sheet, on the phone that holds the book; elsewhere why not.
    private func openQcFail() {
        if let state = api.qcFailState(orderId: order.id) { failingQc = state }
        else { errorMessage = api.qcFailRefusal(orderId: order.id) }
    }

    /// Whether More lists Cancel job at all (either row): not on a quote,
    /// which has Decline; not on a job already cancelled or voided; and not
    /// on a job in QC, which the Mac fails rather than cancels.
    nonisolated static func offersCancel(status: String, voided: Bool) -> Bool {
        status != OrderStatus.quote.rawValue && status != "cancelled" && status != "qc" && !voided
    }

    /// A job in QC: More shows "Record the QC result on the Mac", greyed.
    nonisolated static func qcHoldsCancel(status: String, voided: Bool) -> Bool {
        status == "qc" && !voided
    }

    /// "How did Acme Studio get it?"
    private var handOverQuestion: String {
        let who = (order.client ?? "").trimmingCharacters(in: .whitespaces)
        return who.isEmpty ? L10n.tr("job.handover_q.nobody") : L10n.format("job.handover_q", who)
    }

    #if DEBUG
    static var milestonesShown = false
    #endif

    /// "3 parts · 2 asked for" under Milestones… (frame 397:2 · A).
    static func milestonesLine(_ rows: [Milestone]) -> String {
        rows.isEmpty ? L10n.tr("milestones.menu.none")
            : L10n.format("milestones.menu.sub", rows.count, rows.filter { !($0.issuedAt ?? "").isEmpty }.count)
    }

    /// Credit note and Void invoice (signed frame 270:3 · A): once the job
    /// has an invoice, for a phone that may write the shop's book. Without
    /// the book on this phone they are shown and say what they need.
    @ViewBuilder
    private var reversalItems: some View {
        if api.mayReverseInvoices(settings), !isQuote, !isCancelled {
            if let reversal, api.holdsBook {
                if reversal.hasInvoice, reversal.giftCardPaid, !reversal.voided {
                    // Interim (Dev Hub, Dec 9): the card's money must go back
                    // with it, and only the Mac does that for now.
                    Button {} label: {
                        Text(L10n.tr("reversal.credit.menu"))
                        Text(L10n.tr("reversal.gift_card_on_mac"))
                    }
                    .disabled(true)
                    Button {} label: {
                        Text(L10n.tr("reversal.void.menu"))
                        Text(L10n.tr("reversal.gift_card_on_mac"))
                    }
                    .disabled(true)
                } else if reversal.hasInvoice {
                    Button { crediting = true } label: {
                        Text(L10n.tr("reversal.credit.menu"))
                        Text(reversal.voided ? L10n.tr("reversal.void.already")
                             : reversal.mayCredit ? L10n.format("reversal.credit.room", Money.text(reversal.room, currency, places: reversal.places))
                             : L10n.tr("reversal.credit.nothing_left"))
                    }
                    .disabled(!reversal.mayCredit || isUpdating)
                    Button(role: .destructive) { voiding = true } label: {
                        Text(L10n.tr("reversal.void.menu"))
                        Text(reversal.voided ? L10n.tr("reversal.void.already") : L10n.format("reversal.void.menu.sub", order.reference))
                    }
                    .disabled(!reversal.mayVoid || isUpdating)
                }
            } else if !api.holdsBook {
                Button {} label: {
                    Text(L10n.tr("reversal.credit.menu"))
                    Text(L10n.tr("reversal.needs_book"))
                }
                .disabled(true)
                Button {} label: {
                    Text(L10n.tr("reversal.void.menu"))
                    Text(L10n.tr("reversal.needs_book"))
                }
                .disabled(true)
            }
        }
    }

    /// A step, done the way the page always did it: a quote taken through
    /// the quote's own Approve; a stage move through the status update (the
    /// shop's rules then ask for actuals or a reason as they always have);
    /// hand-over and payment through their sheets.
    private func run(_ step: JobSteps.Step) {
        guard step.blocked == nil else { return }
        switch step.code {
        case "send_quote":
            if let link = customerLink { sharingQuote = ShareItem(url: link) }
        case "take_job": Task { await answerQuote(.approve) }
        // Hand over asks how (497:368) where Handed over can be written;
        // elsewhere it is the Ship sheet, as before.
        case "hand_over":
            if api.mayMarkDelivered { handingOver = true } else { shipping = true }
        case "ship": shipping = true
        case "record_payment": recordingPayment = true
        // Leaving inspection for anywhere but Completed is a failed check: the
        // QC-fail sheet, never a bare move that records no failure.
        case "fail_check": openQcFail()
        default:
            if let to = step.to { Task { await setStatus(to) } }
        }
    }

    private func startEditing() async {
        editing = await api.editState(orderId: order.id)
    }

    /// Payment plan… (Figma 408:3 · A): the owner's phone, with the book, on
    /// a job whose plan may change (lib `planFrozen`: not voided or cancelled)
    /// and that is not a quote, as the desktop's Money card offers it.
    private var offersPlan: Bool {
        api.mayWriteBook && api.holdsBook && api.canWrite && !isQuote && !isCancelled && reversal?.voided != true
            && payment != nil
    }

    private func loadPayment() async {
        // First, before anything waits: the page's offers follow it.
        priceNeeded = api.priceNeeded(orderId: order.id)
        storeSaid = api.storeSaid(orderId: order.id)
        // No book here: the computer's own answer about the job.
        if let job = await api.wiFiJob(orderId: order.id) {
            priceNeeded = job.priceToSet?.on == true ? [] : nil
            storeSaid = StoreSaid(job.storeFields)
            storeUnknown = false
        } else {
            storeUnknown = api.book?.exists != true
        }
        priceRead = true
        currency = await api.orderCurrency(orderId: order.id)
        payment = await api.paymentState(orderId: order.id)
        plan = await api.planLine(orderId: order.id)
        #if DEBUG
        // `-KhaytPlan sheet` with `-KhaytOpen order:<id>`: Figma 408:3 · B, for screenshots.
        if UserDefaults.standard.string(forKey: "KhaytPlan") == "sheet", !Self.planShown, payment != nil {
            Self.planShown = true
            planning = true
        }
        #endif
        owedBack = await api.owedBack(orderId: order.id)
        margin = await api.jobMargin(orderId: order.id)
        reversal = await api.reversalState(orderId: order.id)
        #if DEBUG
        // `-KhaytPaySheet YES` with `-KhaytOpen order:<id>`: the sheet, for screenshots.
        if payment != nil, UserDefaults.standard.bool(forKey: "KhaytPaySheet") { recordingPayment = true }
        // `-KhaytReversal credit|void|credited|voided|paper` with the sample
        // shop and `-KhaytOpen order:<id>`: frame 270:3's states, for screenshots.
        if settings.isSampleShop, let ask = UserDefaults.standard.string(forKey: "KhaytReversal"), !Self.reversalShown {
            Self.reversalShown = true
            // After the push has settled: a sheet asked for mid-navigation is dropped.
            try? await Task.sleep(for: .milliseconds(1200))
            switch ask {
            case "credit": crediting = true
            case "void": voiding = true
            case "credited", "paper":
                if let room = await api.reversalState(orderId: order.id)?.room, let id = try? await api.issueCreditNote(orderId: order.id, amount: 40, reason: "One arm cracked in delivery", seenRoom: room) {
                    await loadPayment()
                    if ask == "paper" { creditPaper = CreditPaperSubject(noteId: id) }
                }
            case "voided":
                try? await api.voidInvoice(orderId: order.id, reason: "Duplicate invoice", logWaste: false)
                await loadPayment()
            default: break
            }
        }
        // `-KhaytJ11 more|cancel|handover|delivered|approve` with the sample shop and
        // `-KhaytOpen order:<id>`: Figma 497:3's states, for screenshots. A
        // SwiftUI menu cannot be opened from code, so `more` lists More's own
        // items (the same builder) in a sheet.
        if settings.isSampleShop, let ask = UserDefaults.standard.string(forKey: "KhaytJ11"), !Self.j11Shown {
            Self.j11Shown = true
            try? await Task.sleep(for: .milliseconds(1200))
            switch ask {
            case "more": j11More = true
            case "cancel": confirmingCancel = true
            case "handover": handingOver = true
            case "delivered": await markDelivered()
            case "approve": await answerQuote(.approve)
            default: break
            }
        }
        // `-KhaytThisPayment empty|typed|above|correct` with the sample shop and
        // `-KhaytOpen order:<id>`: Figma 431:3's A–D. The sample job is paid
        // 30% of its bill first, then Record payment opens.
        if settings.isSampleShop, UserDefaults.standard.string(forKey: "KhaytThisPayment") != nil, !Self.priceCutShown,
           let payment {
            Self.priceCutShown = true
            try? await api.debugSetPaid(orderId: order.id, paid: (payment.billed * 0.3).rounded())
            await loadPayment()
            try? await Task.sleep(for: .milliseconds(800))
            recordingPayment = true
        }
        // `-KhaytPriceCut card|question|refund|kept` with the sample shop and
        // `-KhaytOpen order:<id>`: Figma 403:3's states (D0, A, C, D). The
        // sample job is paid 150 above its price first.
        if settings.isSampleShop, let ask = UserDefaults.standard.string(forKey: "KhaytPriceCut"), !Self.priceCutShown,
           let payment {
            Self.priceCutShown = true
            try? await api.debugPayAbovePrice(orderId: order.id, by: 150, price: payment.billed)
            await loadPayment()
            try? await Task.sleep(for: .milliseconds(1200))
            switch ask {
            case "question", "refund", "cancel": recordingPayment = true
            case "kept":
                if let p = self.payment {
                    _ = try? await api.recordPayment(orderId: order.id, totalPaid: p.paid, method: "cash", sheetKey: "manual:debug",
                                                     answer: .init(choice: .keep, excess: p.aboveBill))
                    await loadPayment()
                }
            default: break
            }
        }
        #endif
    }

    /// A quote's link was shared from its customer-page card: the next step
    /// and the list read again, as after Send quote.
    private func quoteShared() async {
        rule = await api.nextSteps(orderId: order.id)
        await onChanged()
    }

    /// Open Revise on the quote as the book holds it now.
    private func startRevising() async {
        guard let state = quoteState, let edit = await api.editState(orderId: order.id) else { return }
        revising = RevisingQuote(state: state, edit: edit)
    }

    /// A revision landed: the quote's tools, its price and the list under
    /// the page read again.
    private func quoteRevised() async {
        quoteState = await api.quoteState(orderId: order.id)
        priceNeeded = api.priceNeeded(orderId: order.id)
        storeSaid = api.storeSaid(orderId: order.id)
        if let fresh = (try? await api.fetchRecentOrders(limit: 200, status: OrderStatus.quote.rawValue))?
            .first(where: { $0.id == order.id }) { quote = fresh }
        await onChanged()
    }

    /// "It wasn't paid", asked first. If the job changed meanwhile nothing is
    /// written, and the page shows what it holds now.
    private func sayNotPaid() async {
        do {
            try await api.storeNotPaid(orderId: order.id)
            errorMessage = nil
        } catch {
            errorMessage = ErrorWords.say(error)
            CompanionHaptics.warning()
        }
        await loadPayment()
        await onChanged()
    }

    /// Send reminder (C1): WhatsApp opens on the customer with the Owed
    /// screen's words and what this job owes, and the message goes in their
    /// log, as Owed's Remind does.
    private func remind(asked: Bool = false) async {
        guard let payment else { return }
        if !asked {
            switch await api.storeGate(orderId: order.id, act: .reminder, amount: payment.shown(payment.owed, currency)) {
            case .allow: break
            case .refuse(let why): errorMessage = why; return
            case .ask(let text): storeQuestion = .init(text: text) { Task { await remind(asked: true) } }; return
            }
        }
        let name = order.displayTitle.isEmpty ? order.reference : order.displayTitle
        let text = L10n.format("owed.remind.text", name, payment.shown(payment.owed, currency))
        let (url, reason) = await api.whatsAppLink(orderId: order.id, text: text)
        guard let url else {
            errorMessage = L10n.tr(reason == "no_customer" ? "owed.remind.no_customer" : "owed.remind.no_phone")
            return
        }
        errorMessage = nil
        openURL(url)
        await api.logWhatsApp(orderId: order.id, text: text, milestone: nil, lang: nil)
    }

    /// Follow up on the quote: recorded in the book first, then WhatsApp
    /// opens with the shop's words, and the message goes in the customer's
    /// log — as the Mac's Follow up does.
    private func followUp(asked: Bool = false) async {
        guard !followingUp else { return }
        if !asked, case .ask(let text) = await api.storeGate(orderId: order.id, act: .followUp) {
            storeQuestion = .init(text: text) { Task { await followUp(asked: true) } }
            return
        }
        followingUp = true
        defer { followingUp = false }
        do {
            let chat = try await api.followUpQuote(orderId: order.id)
            errorMessage = nil
            openURL(chat.url)
            await api.logWhatsApp(orderId: order.id, text: chat.text, milestone: nil, lang: nil)
            CompanionHaptics.success()
            quoteState = await api.quoteState(orderId: order.id)
            await onChanged()
        } catch {
            errorMessage = ErrorWords.say(error)
            CompanionHaptics.warning()
        }
    }

    /// A stage dot: one step forward waits under Undo, anything else is asked.
    private func tapStage(_ to: String) async {
        guard to != order.status, !isUpdating else { return }
        switch DeferredMove.gate(from: order.status, to: to) {
        case .undo:
            await moves.start(.init(orderId: order.id, reference: order.reference, to: to)) { await setStatus(to) }
        case .ask:
            await moves.send()
            askingMove = to
        }
    }

    /// Whether `to` is behind `from` on the stage track.
    nonisolated static func isBack(from: String, to: String) -> Bool {
        guard let a = DeferredMove.track.firstIndex(of: from), let b = DeferredMove.track.firstIndex(of: to) else { return false }
        return b < a
    }

    private func advance() async {
        guard let next = OrderStatus(rawValue: order.status)?.nextInQueue else { return }
        await setStatus(next.rawValue)
    }

    /// Cancel job (J11): the shop's status rule on this phone's book, as the
    /// Mac's Cancel Job (`engine.moveJob` → `cancelled`). No money is written
    /// here: payments stay on the job, as the rule leaves them.
    private func cancelJob() async {
        guard api.mayCancelJob else { return }
        let id = order.id
        let outcome = await Self.confirmCancel(
            busy: { isUpdating },
            dropWaitingMove: { moves.undo() },
            lookAgain: { api.cancelSnapshot(orderId: id, shown: (order.status, order.voided || reversal?.voided == true)) },
            cancel: { await setStatus("cancelled") })
        switch outcome {
        case .cancelled: break
        case .busy:
            errorMessage = L10n.tr("job.cancel.busy")
            CompanionHaptics.warning()
        case .notCancellable:
            // Moved, cancelled or voided meanwhile: show it as it is now.
            await refresh(status: api.cancelSnapshot(orderId: id)?.status ?? order.status,
                          machineId: order.machineId, machine: order.machine)
        }
    }

    enum CancelOutcome: Equatable { case cancelled, busy, notCancellable }

    /// What a confirmed Cancel does, in order (Fable review of #3404):
    ///
    /// 1. A stage tap still in its Undo window is DROPPED, not sent: sending
    ///    QC → Completed first would take filament, stamp a completion and
    ///    have the Mac text the customer, all for a job being cancelled.
    /// 2. Another write in flight is waited for (`wait` at most), never met
    ///    with a silent return: past it, `.busy`, which the page says.
    /// 3. The job is looked at again in the book, and cancelled only if it
    ///    still may be (`offersCancel`).
    static func confirmCancel(busy: () -> Bool,
                              dropWaitingMove: () -> Void,
                              lookAgain: () -> (status: String, voided: Bool)?,
                              cancel: () async -> Void,
                              wait: Duration = .seconds(10),
                              step: Duration = .milliseconds(100)) async -> CancelOutcome {
        dropWaitingMove()
        var waited = Duration.zero
        while busy() {
            guard waited < wait else { return .busy }
            try? await Task.sleep(for: step)
            waited += step
        }
        guard let now = lookAgain(), offersCancel(status: now.status, voided: now.voided) else {
            return .notCancellable
        }
        await cancel()
        return .cancelled
    }

    /// Handed over (J11): `engine.markDelivered` on the book. The status stays
    /// Completed; the track then rings Delivered.
    private func markDelivered() async {
        await moves.send()
        guard api.mayMarkDelivered, order.status == OrderStatus.completed.rawValue, !isUpdating else { return }
        isUpdating = true
        defer { isUpdating = false }
        do {
            try await api.markDelivered(orderId: order.id)
            CompanionHaptics.success()
            errorMessage = nil
            rule = await api.nextSteps(orderId: order.id)
            shipChoices = await api.shipChoices(orderId: order.id)
            await onChanged()
        } catch {
            errorMessage = ErrorWords.say(error)
            CompanionHaptics.warning()
        }
    }

    /// The customer's answer. Only from a quote: a second tap after the first
    /// has landed finds a pending or cancelled job and writes nothing.
    private func answerQuote(_ answer: QuoteAnswer) async {
        guard order.status == OrderStatus.quote.rawValue else { return }
        await setStatus(answer.status)
    }

    private func setStatus(_ status: String) async {
        // One write at a time: a double tap must not send two moves.
        guard status != order.status, !isUpdating else { return }
        // Every move here (stepper, next-step bar, Undo) passes this: a job in
        // QC sent back would skip recording the failure and its waste.
        if OrderStatus.qcHoldsMove(from: order.status, to: status) {
            errorMessage = L10n.tr("job.cancel_qc.why")
            CompanionHaptics.warning()
            return
        }
        isUpdating = true
        defer { isUpdating = false }
        do {
            moveNotes = try await api.updateOrderStatus(orderId: order.id, status: status)
            CompanionHaptics.success()
            errorMessage = nil
            await refresh(status: status, machineId: order.machineId, machine: order.machine)
        } catch {
            errorMessage = ErrorWords.say(error)
            CompanionHaptics.warning()
            // No answer to the move: show the job as the Mac has it now.
            if error is MoveUnconfirmed {
                await refresh(status: order.status, machineId: order.machineId, machine: order.machine)
            }
        }
    }

    private func assignMachine(_ machineId: String?) async {
        guard !isUpdating else { return }
        isUpdating = true
        defer { isUpdating = false }
        let printingOn = order.status == OrderStatus.printing.rawValue
        do {
            try await api.assignMachine(orderId: order.id, machineId: machineId, onlyWhilePrinting: printingOn)
            CompanionHaptics.success()
            errorMessage = nil
            let name = machines.first { $0.id == machineId }?.name
            await refresh(status: order.status, machineId: machineId, machine: machineId == nil ? nil : name)
        } catch {
            errorMessage = ErrorWords.say(error)
            CompanionHaptics.warning()
            // It stopped printing since the page was drawn: show it as it is,
            // so the picker goes away with the stage that offered it.
            if error is BookWriter.NotPrinting {
                await onChanged()
                if let fresh = (try? await api.fetchQueue())?.first(where: { $0.id == order.id }) {
                    order = fresh
                }
                // Gone from the queue is finished or cancelled: not printing
                // either way, whatever the page last read.
                stoppedPrinting = order.status == OrderStatus.printing.rawValue
            }
        }
    }

    /// The written job, re-read from the queue when it is still in it. A job
    /// moved to Done leaves the queue, so the page keeps what it wrote rather
    /// than going blank under the person who just finished it.
    private func refresh(status: String, machineId: String?, machine: String?) async {
        stoppedPrinting = false
        await onChanged()
        if let fresh = (try? await api.fetchQueue())?.first(where: { $0.id == order.id }) {
            order = fresh
        } else {
            var kept = QueueOrder(id: order.id, project: order.project, client: order.client, status: status,
                                  machine: machine, machineId: machineId, dueDate: order.dueDate,
                                  priority: order.priority, jobNumber: order.jobNumber)
            kept.voided = order.voided
            order = kept
        }
    }
}

/// "Ship it": carrier and tracking number, for a finished job not yet sent.
struct ShipCard: View {
    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "shippingbox.fill").foregroundStyle(KhaytDesign.brandV2)
            VStack(alignment: .leading, spacing: 2) {
                Text(L10n.tr("ship.open"))
                    .font(.khayt(14.5, .semibold, relativeTo: .subheadline))
                    .foregroundStyle(KhaytDesign.ink)
                Text(L10n.tr("ship.open.sub"))
                    .font(.khayt(12, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.note)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.forward")
                .font(.caption).foregroundStyle(KhaytDesign.note)
        }
        .padding(14)
        .card()
    }
}

/// Call, WhatsApp or email the job's customer, straight from the job.
struct ContactCard: View {
    let client: Client
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(client.displayName)
                .font(.khayt(14.5, .semibold, relativeTo: .subheadline))
                .foregroundStyle(KhaytDesign.ink)
            HStack(spacing: 10) {
                if let dial = client.dialNumber, let url = URL(string: "tel:\(dial)") {
                    button(L10n.tr("clients.call"), "phone.fill") { openURL(url) }
                }
                if let wa = client.whatsappNumber, let url = URL(string: "https://wa.me/\(wa)") {
                    button(L10n.tr("clients.whatsapp"), "message.fill") { openURL(url) }
                }
                if let email = client.email, !email.isEmpty, let url = URL(string: "mailto:\(email)") {
                    button(L10n.tr("clients.email"), "envelope.fill") { openURL(url) }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .card()
    }

    private func button(_ title: String, _ icon: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: icon)
                .font(.khayt(13.5, .semibold, relativeTo: .subheadline))
                .frame(maxWidth: .infinity, minHeight: 44)
                .foregroundStyle(KhaytDesign.brand)
                .background(KhaytDesign.brand.opacity(0.1), in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
        }
        .buttonStyle(.plain)
    }
}

/// The way into a job's invoice.
struct InvoiceCard: View {
    var proforma = false

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "doc.text.fill").foregroundStyle(KhaytDesign.brandV2)
            VStack(alignment: .leading, spacing: 2) {
                Text(L10n.tr(proforma ? "proforma.open" : "invoice.open"))
                    .font(.khayt(14.5, .semibold, relativeTo: .subheadline))
                    .foregroundStyle(KhaytDesign.ink)
                Text(L10n.tr(proforma ? "proforma.open.sub" : "invoice.open.sub"))
                    .font(.khayt(12, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.note)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.forward")
                .font(.caption).foregroundStyle(KhaytDesign.note)
        }
        .padding(14)
        .card()
    }
}

/// A stage's look, by the shared rules: one pill in the stage's own colour.
enum JobStageLook {
    /// Waiting on someone else.
    static let steel = Color(light: 0x5E6C84, dark: 0xA9B8CF)
    static let steelWash = Color(light: 0xEDF0F4, dark: 0x3A4658)

    /// The pill's words and its wash: the stage's own colour
    /// (`KhaytDesign.statusColor` / `statusSoft`, where Printing is amber and
    /// On hold violet). A quote waits on the customer, so it is steel.
    static func pill(_ status: String) -> (text: Color, wash: Color) {
        if status == "quote" { return (steel, steelWash) }
        if status == "paid" { return (KhaytDesign.done, KhaytDesign.okSoft) }
        return (KhaytDesign.statusColor(for: status), KhaytDesign.statusSoft(for: status))
    }

    /// The stage track's thread colour, up to the job's stage.
    static func track(_ status: String) -> Color { KhaytDesign.statusColor(for: status) }

    static func name(_ status: String) -> String {
        if status == "paid" { return L10n.tr("job.pill.paid") }
        return OrderStatus(rawValue: status)?.localizedLabel ?? (status == "cancelled" ? L10n.tr("status.cancelled") : status)
    }
}

/// A region's small heading: "PARTS", "MONEY", "ACTIVITY".
struct JobRegionTitle: View {
    let text: String
    var body: some View {
        Text(text.uppercased())
            .font(.khayt(10.5, .bold, relativeTo: .caption2))
            .khaytTracking(1.05)
            .foregroundStyle(KhaytDesign.note)
            .padding(.horizontal, 2)
            .accessibilityAddTraits(.isHeader)
    }
}

/// 1 · The header: the job's name, `S-1041 · customer · due`, ONE stage pill
/// in its stage colour, and "N days late" beside it only when late.
struct OrderDetailHeader: View {
    let order: QueueOrder
    /// The shared rule's pill stage (`shipped`, `delivered` and `paid` too);
    /// the job's status when the rule has not answered.
    var pillStage: String? = nil
    /// The shared rule's late flag, when it has answered.
    var late: Bool? = nil
    /// The invoice was voided (signed frame 270:3 · F).
    var voided = false
    var today = Date()
    @Environment(\.hidesClients) private var hidesClients

    private var line: String {
        var parts = hidesClients ? [order.reference] : [order.reference, order.displayClient]
        if let due = order.formattedDueDate { parts.append(L10n.format("job.header.due", due)) }
        return parts.joinedLine()
    }

    private var daysLate: Int? {
        (late ?? order.isOverdue) ? JobDue.daysLate(due: order.dueDate, today: today) : nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(order.displayTitle)
                .font(.khaytDisplay(28, .semibold, relativeTo: .largeTitle))
                .tracking(-0.6)
                .foregroundStyle(KhaytDesign.ink)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            Text(line)
                .font(.khayt(13.5, relativeTo: .subheadline))
                .foregroundStyle(KhaytDesign.note)
                .fixedSize(horizontal: false, vertical: true)
            // J9: the pills wrap onto a second row at large sizes and in German.
            FlowLayout(spacing: 8) {
                let stage = pillStage ?? order.status
                let look = JobStageLook.pill(stage)
                HStack(spacing: 6) {
                    Circle().fill(look.text).frame(width: 6, height: 6).accessibilityHidden(true)
                    Text(JobStageLook.name(stage))
                        .font(.khayt(12.5, .semibold, relativeTo: .caption))
                        .foregroundStyle(look.text)
                }
                .padding(.horizontal, 10).padding(.vertical, 4)
                .background(look.wash, in: Capsule())
                .accessibilityElement(children: .combine)
                if let daysLate {
                    Text(daysLate == 1 ? L10n.tr("job.day_late") : L10n.format("job.days_late", daysLate))
                        .font(.khayt(12.5, .semibold, relativeTo: .caption))
                        .foregroundStyle(KhaytDesign.late)
                        .padding(.horizontal, 10).padding(.vertical, 4)
                        .background(KhaytDesign.late.opacity(0.12), in: Capsule())
                }
                if voided {
                    HStack(spacing: 6) {
                        Circle().fill(KhaytDesign.late).frame(width: 6, height: 6).accessibilityHidden(true)
                        Text(L10n.tr("reversal.pill.void"))
                            .font(.khayt(12.5, .semibold, relativeTo: .caption))
                            .foregroundStyle(KhaytDesign.late)
                    }
                    .padding(.horizontal, 10).padding(.vertical, 4)
                    .background(KhaytDesign.late.opacity(0.12), in: Capsule())
                    .accessibilityElement(children: .combine)
                }
                if order.isRush { RushBadge() }
            }
            .padding(.top, 4)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 4)
    }
}

/// 3 · The stage track and 4 · the parts card. Its own view so the layout can
/// be rendered and checked on its own — `ImageRenderer` draws no navigation
/// stack.
struct OrderDetailContent: View {
    let order: QueueOrder
    var facts: OrderFacts? = nil
    /// The printer's live reading, while this job is printing on it.
    var live: MachineLiveStatus? = nil
    /// That reading is not live (the relayed word is over two minutes old):
    /// its finish clock is an estimate, drawn with "~".
    var liveIsEstimate = false
    /// The stage the track rings, from the shared rule (a held job where it
    /// was held); the job's status when the rule has not answered.
    var trackCurrent: OrderStatus? = nil
    /// The shared rule's own track (J11, Figma 497:63): six stages, Quote in
    /// front for a former quote, Shipped for the last while in the post. Nil
    /// until the rule answers; today's five are drawn then.
    var track: [KhaytEngine.NextSteps.TrackNode]? = nil
    /// Delivered can be set here (the book is on this phone).
    var mayMarkDelivered = false
    let isUpdating: Bool
    var machines: [MachineInfo] = []
    /// False once a "Printing on" write found the job no longer printing.
    var printingOnOffered = true
    let onSetStatus: (String) -> Void
    /// Delivered tapped: hand the job over (`markDelivered`).
    var onDelivered: (() -> Void)? = nil
    var onAssignMachine: ((String?) -> Void)? = nil

    /// What the track draws while the rule has not answered: today's five.
    static let fallbackStages: [OrderStatus] = [.pending, .printing, .post, .qc, .completed]

    /// The rule's track as stages; the five when there is none, or when it
    /// names a stage this build does not know (it is not drawn half-known).
    nonisolated static func stages(from track: [KhaytEngine.NextSteps.TrackNode]?) -> [OrderStatus] {
        guard let track, !track.isEmpty else { return fallbackStages }
        let known = track.compactMap { OrderStatus(rawValue: $0.stage) }
        return known.count == track.count ? known : fallbackStages
    }

    /// The stage the track rings. One the drawn stages lack (Delivered on the
    /// five) rings where the job's status is.
    nonisolated static func ringed(_ current: OrderStatus?, on stages: [OrderStatus]) -> OrderStatus? {
        guard let current, !stages.contains(current) else { return current }
        return current == .delivered || current == .shipped ? .completed : current
    }

    /// The stages a tap does nothing on: Quote (a job does not go back to
    /// one), Shipped (the Ship sheet's), Delivered unless it can be set here
    /// on a finished job, and Completed once it was handed over.
    nonisolated static func inert(status: String, current: OrderStatus?, mayMarkDelivered: Bool) -> Set<OrderStatus> {
        var out: Set<OrderStatus> = [.quote, .shipped]
        // A job in QC is not stepped back: that is a failed check (the Mac's).
        if status == OrderStatus.qc.rawValue { out.formUnion(OrderStatus.qcSendsBack) }
        if !(mayMarkDelivered && status == OrderStatus.completed.rawValue) { out.insert(.delivered) }
        if current == .delivered || current == .shipped { out.insert(.completed) }
        return out
    }

    private var stages: [OrderStatus] { Self.stages(from: track) }
    private var current: OrderStatus? { Self.ringed(trackCurrent ?? OrderStatus(rawValue: order.status), on: stages) }
    private var isQuote: Bool { current == .quote }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if !isQuote, order.status != "cancelled" {
                StageStepper(stages: stages, current: current, disabled: isUpdating,
                             inert: Self.inert(status: order.status, current: current, mayMarkDelivered: mayMarkDelivered)) { stage in
                    if stage == .delivered { onDelivered?() } else { onSetStatus(stage.rawValue) }
                }
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel(L10n.tr("pulse.move_to"))
            }
            parts
        }
    }

    // MARK: - Parts

    private var parts: some View {
        VStack(alignment: .leading, spacing: 0) {
            JobRegionTitle(text: L10n.tr("job.section.parts"))
                .padding(.horizontal, 14).padding(.vertical, 12)
            Divider().overlay(KhaytDesign.hairline)
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(order.displayTitle)
                        .font(.khayt(15.5, .semibold, relativeTo: .headline))
                        .foregroundStyle(KhaytDesign.ink)
                    if let quantity = facts?.quantity {
                        Text("×\(quantity)")
                            .font(.khayt(15.5, .semibold, relativeTo: .headline).monospacedDigit())
                            .foregroundStyle(KhaytDesign.ink)
                            .environment(\.layoutDirection, .leftToRight)
                    }
                }
                if let material = facts?.material {
                    Text(material)
                        .font(.khayt(13, relativeTo: .footnote))
                        .foregroundStyle(KhaytDesign.note)
                }
                if let live, live.isPrinting, let progress = live.progress {
                    printProgress(live, progress)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            Divider().overlay(KhaytDesign.hairline)
            printerRow
        }
        .background(KhaytDesign.surface)
        .khaytCardChrome(clips: true)
    }

    /// The design's print progress: a thin amber bar, and the printer, the
    /// figure and how long is left — or, for a print that has only just
    /// started, that there is no estimate yet.
    private func printProgress(_ live: MachineLiveStatus, _ progress: Int) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            LevelBar(fraction: Double(min(100, max(0, progress))) / 100, color: KhaytDesign.thread, height: 4)
                .animation(.easeOut(duration: 0.45), value: progress)
                .accessibilityHidden(true)
            Text(progressLine(live, progress))
                .font(.khayt(12.5, .medium, relativeTo: .footnote).monospacedDigit())
                .foregroundStyle(KhaytDesign.attention)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, 4)
        // One element, not a 4 pt bar of its own (the a11y audit's only
        // hit-area flag): "Print progress", then the line it draws.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L10n.tr("order.detail.print_progress"))
        .accessibilityValue(progressLine(live, progress))
    }

    /// "On Bambu X1C · 28% · 2 h 8 m left · Ends 2:20 PM", or no estimate yet.
    /// The finish clock is the Mac's (#3260): "tomorrow", a weekday, "~" for
    /// a reading that is not live.
    private func progressLine(_ live: MachineLiveStatus, _ progress: Int) -> String {
        var parts: [String] = []
        if let machine = order.machine { parts.append(L10n.format("job.parts.on_machine", machine)) }
        parts.append("\(progress)%")
        if let eta = live.etaLocalized {
            parts.append(L10n.format("machines.time_left", eta))
            if let ends = EndsAtWords.line(live, estimate: liveIsEstimate) { parts.append(ends) }
        } else {
            parts.append(L10n.tr("order.detail.no_estimate"))
        }
        return parts.joined(separator: " · ")
    }

    private var isPrinting: Bool { order.status == OrderStatus.printing.rawValue && printingOnOffered }
    /// The printers a job can be on: not retired, not under service — the
    /// same in-service list the Mac's "Printing on" menu offers.
    private var inService: [MachineInfo] { machines.filter(\.isAssignable) }
    /// The in-service printer this job names, if it names one.
    private var printingOnMachine: MachineInfo? {
        guard let id = order.machineId, !id.isEmpty else { return nil }
        return inService.first { $0.id == id }
    }

    @ViewBuilder
    private var printerRow: some View {
        if isPrinting {
            printingOnRow
        } else if let onAssignMachine, !machines.isEmpty {
            Menu {
                Button { onAssignMachine(nil) } label: {
                    Label(L10n.tr("common.unassigned"), systemImage: order.machineId == nil ? "checkmark" : "circle")
                }
                ForEach(machines.filter { $0.isAssignable || $0.id == order.machineId }) { m in
                    Button { onAssignMachine(m.id) } label: {
                        Label(m.name ?? m.id, systemImage: order.machineId == m.id ? "checkmark" : "printer")
                    }
                }
            } label: {
                row(L10n.tr("order.detail.printer")) {
                    HStack(spacing: 6) {
                        Text(order.machine ?? "—").foregroundStyle(KhaytDesign.ink)
                        Image(systemName: "chevron.up.chevron.down")
                            .font(.caption2).foregroundStyle(KhaytDesign.note)
                    }
                }
            }
            .disabled(isUpdating)
        } else {
            row(L10n.tr("order.detail.printer")) { Text(order.machine ?? "—").foregroundStyle(KhaytDesign.ink) }
        }
    }

    /// "Printing on" (Mac #2745, Figma page 29 frame 5): for a job that is
    /// printing only. A print started on the printer itself has no printer in
    /// Khayt, so its finish photo and time-lapse have no job to go to until
    /// one is chosen here. No "Unassigned": the job is printing somewhere.
    private var printingOnRow: some View {
        let current = printingOnMachine
        return VStack(alignment: .leading, spacing: 0) {
            if let onAssignMachine, !inService.isEmpty {
                Menu {
                    ForEach(inService) { m in
                        Button { onAssignMachine(m.id) } label: {
                            Label(m.name ?? m.id, systemImage: current?.id == m.id ? "checkmark" : "printer")
                        }
                    }
                } label: {
                    printingOnValue(current, chevron: true)
                }
                .disabled(isUpdating)
            } else {
                printingOnValue(current, chevron: false)
            }
            printingOnNote(current)
        }
    }

    /// The row: the printer, or "Choose a printer…" in amber. The same view
    /// inside the menu and without it (no write, or the shots: `ImageRenderer`
    /// cannot draw a `Menu`).
    private func printingOnValue(_ current: MachineInfo?, chevron: Bool) -> some View {
        let name = current.map { $0.name ?? $0.id } ?? (inService.isEmpty ? order.machine : nil)
        return row(L10n.tr("order.detail.printing_on")) {
            HStack(spacing: 6) {
                Text(name ?? L10n.tr("order.detail.choose_printer"))
                    .foregroundStyle(name == nil ? KhaytDesign.attention : KhaytDesign.ink)
                if chevron {
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.caption2).foregroundStyle(KhaytDesign.note)
                }
            }
        }
    }

    /// Amber when Khayt does not know the printer (none, or one that is not in
    /// service); otherwise what choosing it does. Nothing while the printers
    /// are still being read and the job names one.
    @ViewBuilder
    private func printingOnNote(_ current: MachineInfo?) -> some View {
        if let current {
            Text(L10n.format("order.detail.printing_on_kept", current.name ?? current.id))
                .font(.khayt(12.5, relativeTo: .footnote))
                .foregroundStyle(KhaytDesign.note)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 14).padding(.bottom, 12)
        } else if (order.machineId ?? "").isEmpty || !machines.isEmpty {
            Label {
                Text(L10n.tr("order.detail.printing_on_unknown"))
                    .fixedSize(horizontal: false, vertical: true)
            } icon: {
                Image(systemName: "exclamationmark.triangle.fill")
            }
            .font(.khayt(12.5, .medium, relativeTo: .footnote))
            .foregroundStyle(KhaytDesign.attention)
            .padding(.horizontal, 14).padding(.bottom, 12)
        }
    }

    private func row<V: View>(_ label: String, @ViewBuilder value: () -> V) -> some View {
        HStack(spacing: 12) {
            Text(label)
                .font(.khayt(14, relativeTo: .subheadline))
                .foregroundStyle(KhaytDesign.note)
            Spacer(minLength: 12)
            value()
                .font(.khayt(14.5, .medium, relativeTo: .subheadline))
                .multilineTextAlignment(.trailing)
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 48)
        .contentShape(Rectangle())
    }
}

/// 5 · Money: Price, Paid, Owing. Owing is red only when it is past its
/// payment date (`PastPaymentDate`, not the delivery date). A
/// quote shows its price, when it was made and how long it stands.
struct JobMoneyCard: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let order: QueueOrder
    let payment: BookWriter.PaymentState?
    var quote: OrderLogEntry? = nil
    let currency: String?
    /// The margin it was priced at (`marginOf`); the last row, after the
    /// money the customer sees. Nil hides the row (no book to read it from).
    var margin: BookWriter.JobMargin? = nil
    /// Its price is still to be set: said in place of any amount (`PriceToSet`).
    var priceNeeded: [String]? = nil
    /// Paid, reserved, refunded… at the online store (`StoreMarks`).
    var storeSaid: StoreSaid? = nil
    /// Paid or reserved at the store, on a phone that can't answer it: who can.
    var answerElsewhere: String? = nil
    /// "It wasn't paid", where this phone may write it (Figma 613:3).
    var onNotPaid: (() -> Void)? = nil
    /// Record payment, when the job owes and the phone may write.
    var onRecord: (() -> Void)? = nil
    /// Send reminder (C1): the customer's WhatsApp, with what is owed.
    var onRemind: (() -> Void)? = nil
    /// Money the job keeps owed back to its customer (item 80 B), and the
    /// way to record its refund on the owner's phone.
    var owedBack: Double = 0
    var onRefund: (() -> Void)? = nil
    /// The question a price cut from another device left (#120; a payment
    /// plan's, item 105; Figma 422:3), answered "keep", "refund" or, on a
    /// plan's, "later". Nil on a phone that may not write: the line alone.
    var onAnswer: ((String) -> Void)? = nil
    /// A cut made on this phone, not answered (UI review item 6, Figma 448:3):
    /// Refund… and Keep on the card itself, as for a synced cut. Owner's phone.
    var onCut: ((KhaytEngine.PriceCutAnswer.Choice) -> Void)? = nil
    /// A plan's question folded by Not now, until the job is opened again.
    var questionFolded = false
    /// An answer is being written: the buttons wait (a second tap is not a second answer).
    var answering = false
    /// The job's payment plan (Figma 408:3 · A): "1 of 3 paid · next …", and
    /// the plan sheet when this phone may change it.
    var plan: PlanSheetState? = nil
    var onPlan: (() -> Void)? = nil
    /// The invoice's void and credit notes, from the book.
    var reversal: InvoiceReversalState? = nil
    /// Open a credit note's paper.
    var onCredit: ((String) -> Void)? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            JobRegionTitle(text: L10n.tr("job.section.money"))
                .padding(.horizontal, 14).padding(.vertical, 12)
            if let priceNeeded {
                line(L10n.tr("job.money.price")) { Text(L10n.tr("job.price_tbd")).foregroundStyle(KhaytDesign.attention) }
                Text(PriceToSet.sentence(project: order.displayTitle, parts: priceNeeded))
                    .font(.khayt(12.5, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 14).padding(.bottom, 12)
            }
            if let storeSaid {
                VStack(alignment: .leading, spacing: 4) {
                    Text(storeSaid.words)
                        .font(.khayt(14, .semibold, relativeTo: .subheadline))
                        .foregroundStyle(KhaytDesign.attention)
                    if let hint = storeSaid.hint {
                        Text(hint)
                            .font(.khayt(12.5, relativeTo: .caption))
                            .foregroundStyle(KhaytDesign.note)
                    }
                    if let answerElsewhere {
                        Text(answerElsewhere)
                            .font(.khayt(12.5, .semibold, relativeTo: .caption))
                            .foregroundStyle(KhaytDesign.ink)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 14).padding(.bottom, 12)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("money.store")
                if let onNotPaid {
                    V2SecondaryButton(title: L10n.tr("store.paid_not"), action: onNotPaid)
                        .padding(.horizontal, 14).padding(.bottom, 12)
                        .accessibilityIdentifier("money.not_paid")
                }
            }
            if let quote {
                if priceNeeded == nil, let price = quote.price {
                    line(L10n.tr("job.money.price")) { Text(Money.text(price, currency)).foregroundStyle(KhaytDesign.ink) }
                }
                if let made = DueDateParser.display(quote.date) {
                    line(L10n.tr("quote.field.made")) { Text(made).foregroundStyle(KhaytDesign.ink) }
                }
                // Sent only when it really was: `quoteSharedAt`, not the
                // `quoteSentAt` every quote is given when it is made.
                if let sent = DueDateParser.display(quote.quoteSharedAt) {
                    line(L10n.tr("job.money.quote_sent")) { Text(sent).foregroundStyle(KhaytDesign.ink) }
                }
                if let last = DueDateParser.display(quote.quoteExpiresAt) {
                    let expired = quote.isQuoteExpired()
                    line(L10n.tr("quote.field.valid_until")) {
                        Text(expired ? L10n.format("quote.expired_on", last) : last)
                            .foregroundStyle(expired ? KhaytDesign.late : KhaytDesign.ink)
                    }
                }
                markupLine
            } else if let payment {
                let overdue = payment.owed > 0.005 && payment.pastPaymentDate
                // C1 (Figma 454:3): Total (incl. VAT), VAT, Paid, then Owed large.
                VStack(alignment: .leading, spacing: 4) {
                    MoneyBlockRow(label: MoneyBlock.totalLabel(hasVat: payment.vatLabel != nil),
                                  value: payment.shown(payment.billed, currency))
                    if let vatLabel = payment.vatLabel {
                        MoneyBlockRow(label: vatLabel, value: payment.shown(payment.vat, currency), indent: true)
                    }
                    MoneyBlockRow(label: L10n.tr("job.money.paid"), value: payment.shown(payment.paid, currency),
                                  tone: payment.paid > 0 ? KhaytDesign.done : KhaytDesign.ink)
                    MoneyBlockHero(label: L10n.tr("job.money.owing"),
                                   note: MoneyBlock.owedNote(owed: payment.owed, overdue: overdue, days: payment.daysPastPayment),
                                   value: payment.shown(payment.owed, currency),
                                   tone: MoneyBlock.owedTone(owed: payment.owed, overdue: overdue))
                        .padding(.top, 6)
                    if payment.owed > 0.005, onRecord != nil || onRemind != nil {
                        // J9: one above the other at accessibility sizes.
                        let buttons = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 10))
                            : AnyLayout(HStackLayout(spacing: 10))
                        buttons {
                            if let onRecord {
                                V2PrimaryButton(title: L10n.tr("pay.modal_title"), busy: false, disabled: false, action: onRecord)
                                    .accessibilityIdentifier("money.record")
                            }
                            if let onRemind {
                                V2SecondaryButton(title: L10n.tr("job.money.remind"), action: onRemind)
                                    .accessibilityIdentifier("money.remind")
                            }
                        }
                        .padding(.top, 8)
                    }
                }
                .padding(.horizontal, 14).padding(.bottom, 14)
                creditLines
                // Item 80 B (Figma 403:3 · D0, D): paid above a price cut since,
                // not answered yet; then what is kept owed back for the customer.
                if payment.aboveBill > 0 {
                    line(L10n.tr("pay.above_price"), sub: L10n.tr("pay.above_price_sub")) {
                        Text(payment.shown(payment.aboveBill, currency)).foregroundStyle(KhaytDesign.attention)
                    }
                    if let onCut, payment.question == nil {
                        cutAnswers(payment.shown(payment.aboveBill, currency), onCut)
                    }
                }
                if owedBack > 0 {
                    line(L10n.tr("pay.owed_back"), sub: L10n.tr("pay.owed_back_sub")) {
                        Text(payment.shown(owedBack, currency)).fontWeight(.semibold).foregroundStyle(KhaytDesign.ink)
                    }
                }
                if let q = payment.question { aboveQuestion(q, payment) }
                if let plan { planLine(plan) }
                markupLine
                if let onRefund, payment.question == nil {
                    Divider().overlay(KhaytDesign.hairline)
                    Button(action: onRefund) {
                        Text(L10n.tr("pay.record_refund"))
                            .font(.khayt(14.5, .semibold, relativeTo: .subheadline))
                            .foregroundStyle(KhaytDesign.brand)
                            .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
                            .padding(.horizontal, 14)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
                if let onRecord, payment.owed <= 0.005 {
                    // Nothing owed: Record payment stays reachable (a correction).
                    Divider().overlay(KhaytDesign.hairline)
                    Button(action: onRecord) {
                        Text(L10n.tr("pay.modal_title"))
                            .font(.khayt(14.5, .semibold, relativeTo: .subheadline))
                            .foregroundStyle(KhaytDesign.brand)
                            .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
                            .padding(.horizontal, 14)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            } else if let reversal, reversal.voided || !reversal.credits.isEmpty {
                // Voided or credited in full: nothing is collected any more
                // (`paymentState` is nil), so the card says what happened.
                if reversal.voided {
                    line(L10n.tr("reversal.money.voided")) {
                        Text(DueDateParser.display(reversal.voidedAt) ?? "—").foregroundStyle(KhaytDesign.late)
                    }
                    if !reversal.voidedReason.isEmpty {
                        line(L10n.tr("reversal.money.reason")) {
                            Text(reversal.voidedReason).foregroundStyle(KhaytDesign.ink).lineLimit(3)
                        }
                    }
                }
                creditLines
            }
        }
        .background(KhaytDesign.surface)
        .khaytCardChrome(clips: true)
    }

    /// One line per credit note (signed frame 270:3 · E): its id and reason,
    /// and the amount taken off. Tapping one opens its paper.
    @ViewBuilder
    private var creditLines: some View {
        if let reversal {
            ForEach(reversal.credits) { credit in
                Button { onCredit?(credit.id) } label: {
                    line(L10n.tr("reversal.credit.title"),
                         sub: [credit.reason, DueDateParser.display(credit.issuedAt) ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")) {
                        Text("− " + Money.text(credit.amount, currency, places: reversal.places)).foregroundStyle(KhaytDesign.late)
                    }
                }
                .buttonStyle(.plain)
                .disabled(onCredit == nil)
            }
        }
    }

    /// "Payment plan · 1 of 3 paid · next 373.33 SAR on 18 Jan" (Figma 408:3 ·
    /// A), the next date in red once it has passed; opens the plan sheet.
    @ViewBuilder
    private func planLine(_ plan: PlanSheetState) -> some View {
        let next = plan.next
        let late = next.map { plan.late($0) } ?? false
        let values = ["paid": "\(plan.paidCount)", "total": "\(plan.rows.count)",
                      "amount": Money.text(next?.amount ?? 0, plan.currency),
                      "date": DueDateParser.display(next?.dueDate) ?? "—"]
        let sub = PaymentPlanSheet.fill(next == nil ? "plan.line_done" : "plan.line", values)
        Divider().overlay(KhaytDesign.hairline)
        Button { onPlan?() } label: {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(L10n.tr("ppd.title")).font(.khayt(15, relativeTo: .body)).foregroundStyle(KhaytDesign.ink)
                    Text(sub).font(.khayt(12.5, relativeTo: .caption))
                        .foregroundStyle(late ? KhaytDesign.late : KhaytDesign.note)
                }
                Spacer(minLength: 8)
                if onPlan != nil {
                    Image(systemName: "chevron.forward").font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(KhaytDesign.note)
                }
            }
            .padding(.horizontal, 14).frame(minHeight: 54)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(onPlan == nil)
    }

    /// "38%", or "—" where the rule cannot say (a typed price, no parts).
    @ViewBuilder
    private var markupLine: some View {
        if let margin {
            line(L10n.tr("mac.markup")) {
                Text(margin.text)
                    .foregroundStyle(margin.percent == nil ? KhaytDesign.note : KhaytDesign.ink)
            }
        }
    }

    /// #120 / item 105 (Figma 422:3): the desktop's job-page question, in its
    /// words. Owner's phone: Refund… and Keep, or a plan's Keep and Not now.
    @ViewBuilder
    private func aboveQuestion(_ q: BookWriter.AboveQuestion, _ payment: BookWriter.PaymentState) -> some View {
        let amount = payment.shown(q.amount, currency)
        let day = q.at.flatMap { DueDateParser.display($0) } ?? (q.at ?? "")
        let words = L10n.tr(q.kind == .plan ? "above.plan_held" : q.kind == .again ? "above.ask_again" : "above.ask")
            .replacingOccurrences(of: "{amount}", with: amount).replacingOccurrences(of: "{date}", with: day)
        VStack(alignment: .leading, spacing: 10) {
            V2Note(text: words, tone: KhaytDesign.attention)
            if let onAnswer, !(q.kind == .plan && questionFolded) {
                if q.kind == .plan {
                    V2PrimaryButton(title: L10n.tr("above.plan_keep").replacingOccurrences(of: "{amount}", with: amount),
                                    busy: answering, disabled: answering) { onAnswer("keep") }
                    aboveLink(L10n.tr("above.plan_not_now")) { onAnswer("later") }
                } else {
                    V2PrimaryButton(title: L10n.tr("above.refund").replacingOccurrences(of: "{amount}", with: amount),
                                    busy: answering, disabled: answering) { onAnswer("refund") }
                    aboveLink(L10n.tr("above.keep")) { onAnswer("keep") }.disabled(answering)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    /// M1 of Figma 448:3: the synced question's two buttons, for a cut made here.
    private func cutAnswers(_ amount: String, _ onCut: @escaping (KhaytEngine.PriceCutAnswer.Choice) -> Void) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            V2PrimaryButton(title: L10n.tr("above.refund").replacingOccurrences(of: "{amount}", with: amount),
                            busy: answering, disabled: answering) { onCut(.refund) }
                .accessibilityIdentifier("money.cut.refund")
            aboveLink(L10n.tr("above.keep")) { onCut(.keep) }
                .disabled(answering)
                .accessibilityIdentifier("money.cut.keep")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    private func aboveLink(_ title: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.khayt(15, .semibold, relativeTo: .body))
                .foregroundStyle(KhaytDesign.brand)
                .frame(maxWidth: .infinity, minHeight: 44)
                .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl).stroke(KhaytDesign.brand, lineWidth: 1))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func line<V: View>(_ label: String, sub: String = "", @ViewBuilder value: () -> V) -> some View {
        VStack(spacing: 0) {
            Divider().overlay(KhaytDesign.hairline)
            // J9: the figure under its label at accessibility sizes.
            SideOrStacked(alignment: .center) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(label)
                        .font(.khayt(14.5, relativeTo: .subheadline))
                        .foregroundStyle(KhaytDesign.note)
                        .fixedSize(horizontal: false, vertical: true)
                    if !sub.isEmpty {
                        Text(sub)
                            .font(.khayt(12, relativeTo: .caption))
                            .foregroundStyle(KhaytDesign.note)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            } value: {
                value()
                    .font(.khayt(14.5, .medium, relativeTo: .subheadline).monospacedDigit())
                    .multilineTextAlignment(.trailing)
            }
            .padding(.vertical, 6)
            .padding(.horizontal, 14)
            .frame(minHeight: 46)
        }
        .accessibilityElement(children: .combine)
    }
}

/// 2 · The next step, pinned above the tab bar: "Next" and the verb, More,
/// and the verb's own button. With no next step it says the job is done (or
/// that there is nothing to do), and More stays.
struct JobNextBar<More: View>: View {
    /// The next step's verb; nil when the job has none.
    let verb: String?
    /// A job past its stages (done and paid) rather than a cancelled one.
    let stageDone: Bool
    let isUpdating: Bool
    let canWrite: Bool
    /// Why the step cannot be done now (the shared rule's `blocked`).
    var blocked: String? = nil
    /// The last write's refusal, said at the control.
    var refusal: String? = nil
    let onPrimary: () -> Void
    /// The More button's width as laid out (`NextBarMoreTests`).
    var onMoreWidth: ((CGFloat) -> Void)? = nil
    @ViewBuilder let more: () -> More

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                if verb == nil || !typeSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(L10n.tr("job.next"))
                            .font(.khayt(11.5, relativeTo: .caption))
                            .foregroundStyle(KhaytDesign.note)
                        Text(verb ?? L10n.tr(stageDone ? "job.next.done" : "job.next.none"))
                            .font(.khayt(15, .semibold, relativeTo: .subheadline))
                            .foregroundStyle(verb == nil && stageDone ? KhaytDesign.done : KhaytDesign.ink)
                            .lineLimit(2)
                    }
                    .accessibilityElement(children: .combine)
                    Spacer(minLength: 4)
                }
                Menu { more() } label: {
                    Text(L10n.tr("job.more"))
                        .font(.khayt(15.5, .semibold, relativeTo: .body))
                        .foregroundStyle(KhaytDesign.ink)
                        // One line, never squeezed: at the accessibility sizes
                        // the step's button takes the rest of the row, and it
                        // pressed "More" into one letter a line (Dec 16).
                        .lineLimit(1)
                        .fixedSize()
                        .padding(.horizontal, 18)
                        .frame(minWidth: 44, minHeight: 50)
                        .background(KhaytDesign.sunk, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl, style: .continuous))
                        .contentShape(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl, style: .continuous))
                }
                .accessibilityLabel(L10n.tr("job.more.label"))
                // The whole button keeps its width, not only its word.
                .fixedSize(horizontal: true, vertical: false)
                .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { onMoreWidth?($0) }
                if let verb {
                    Button(action: onPrimary) {
                        ZStack {
                            if isUpdating { ProgressView().tint(KhaytDesign.onBrand) }
                            Text(verb).opacity(isUpdating ? 0 : 1)
                        }
                        .font(.khayt(15.5, .semibold, relativeTo: .body))
                        .lineLimit(2).multilineTextAlignment(.center)
                        .padding(.horizontal, 16)
                        .frame(minWidth: 44, maxWidth: typeSize.isAccessibilitySize ? .infinity : nil, minHeight: 50)
                        .primaryFill(off: !canWrite || blocked != nil)
                        .contentShape(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    // On the glass card the row is 32 pt narrower: the verb on its
                    // button keeps one line, and the "Next" label beside it wraps first.
                    .layoutPriority(1)
                    .disabled(isUpdating || !canWrite || blocked != nil)
                    .accessibilityLabel(verb)
                }
            }
            // Anything that can refuse says why, quietly, at the control.
            if let refusal {
                Text(refusal)
                    .font(.khayt(12, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.late)
                    .fixedSize(horizontal: false, vertical: true)
            } else if verb != nil, let why = blocked ?? (canWrite ? nil : L10n.tr("cloud.read_only.line")) {
                Text(why)
                    .font(.khayt(12, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        // C4 C (Figma 455:372): the pinned next step sits on the same glass as
        // the tab bar, a card floating above it, not an opaque slab.
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusCard, style: .continuous))
        .padding(.horizontal, 16).padding(.bottom, 8)
    }
}


/// The redesign's stage track: the stages as dots on one thread, the ones
/// behind the job filled, the job's own ringed in its colour. Any dot can be
/// tapped to put the job there directly — for the job sent back from QC.
///
/// The stages are the shared rule's (J11): with more than five, only the
/// ringed stage and the one either side are named, at full size, as the
/// Mac's `StageTrack.labelled` (UI review O7). Every stage keeps its full name
/// for VoiceOver.
struct StageStepper: View {
    let stages: [OrderStatus]
    let current: OrderStatus?
    let disabled: Bool
    /// Stages a tap does nothing on (`OrderDetailContent.inert`).
    var inert: Set<OrderStatus> = []
    let onPick: (OrderStatus) -> Void

    private var at: Int { current.flatMap { stages.firstIndex(of: $0) } ?? -1 }
    @Environment(\.dynamicTypeSize) private var typeSize

    /// Whether a stage's name is written under its dot: the Mac's rule.
    nonisolated static func labelled(_ index: Int, current: Int, count: Int) -> Bool {
        count <= 5 || abs(index - current) <= 1
    }

    var body: some View {
        // Down the card at the accessibility text sizes: five across cut
        // every name to "Pen… Pri… Pos…" (a11y audit, Dec 1 2026).
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(stages.enumerated()), id: \.offset) { i, stage in
                        row(i, stage)
                    }
                }
            } else if stages.count <= 5 {
                HStack(alignment: .top, spacing: 0) {
                    ForEach(Array(stages.enumerated()), id: \.offset) { i, stage in
                        step(i, stage, named: true)
                    }
                }
            } else {
                // Over five: the dots across, and only the named stages'
                // words under them, kept apart and inside the card.
                VStack(spacing: 7) {
                    HStack(alignment: .top, spacing: 0) {
                        ForEach(Array(stages.enumerated()), id: \.offset) { i, stage in
                            step(i, stage, named: false)
                        }
                    }
                    let named = stages.indices.filter { Self.labelled($0, current: at, count: stages.count) }
                    TrackLabels(count: stages.count, columns: named) {
                        ForEach(named, id: \.self) { i in label(i, stages[i]) }
                    }
                    .accessibilityHidden(true)
                }
            }
        }
        .padding(.vertical, 12).padding(.horizontal, 6)
        .khaytCardChrome()
    }

    private func tappable(_ i: Int, _ stage: OrderStatus) -> Bool {
        !disabled && i != at && !inert.contains(stage)
    }

    /// One stage as a row, for the accessibility text sizes.
    private func row(_ i: Int, _ stage: OrderStatus) -> some View {
        let on = i == at
        let passed = at >= 0 && i < at
        let tone = JobStageLook.track((current ?? stage).rawValue)
        return Button { onPick(stage) } label: {
            HStack(spacing: 12) {
                Circle()
                    .fill(on || passed ? tone : KhaytDesign.surface)
                    .frame(width: 14, height: 14)
                    .overlay(Circle().strokeBorder(on || passed ? tone : KhaytDesign.note.opacity(0.6), lineWidth: 1.5))
                Text(stage.localizedLabel)
                    .font(.khayt(15, on ? .semibold : .medium, relativeTo: .body))
                    .foregroundStyle(on ? KhaytDesign.ink : KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!tappable(i, stage))
        .accessibilityLabel(stage.localizedLabel)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityValue(passed ? L10n.tr("stage.a11y.done") : "")
    }

    private func label(_ i: Int, _ stage: OrderStatus) -> some View {
        let on = i == at
        // One line, shrunk if need be. At the larger text sizes five
        // labels filled their columns edge to edge and read as one
        // ("Pending Printing Post-proc…"): there each keeps a gap and
        // may shrink further. Two lines broke "Completed" mid-word.
        return Text(stage.localizedLabel)
            .font(.khayt(11.5, on ? .semibold : .medium, relativeTo: .caption2))
            .foregroundStyle(on ? KhaytDesign.ink : KhaytDesign.note)
            .lineLimit(1)
            .minimumScaleFactor(typeSize >= .xLarge ? 0.55 : 0.7)
    }

    private func step(_ i: Int, _ stage: OrderStatus, named: Bool) -> some View {
        let on = i == at
        let passed = at >= 0 && i < at
        let tone = JobStageLook.track((current ?? stage).rawValue)
        return Button { onPick(stage) } label: {
            VStack(spacing: 7) {
                ZStack {
                    // The thread either side of the dot, coloured up to the job.
                    HStack(spacing: 0) {
                        Rectangle().fill(i == 0 ? .clear : (i <= at ? tone : KhaytDesign.hairline))
                        Rectangle().fill(i == stages.count - 1 ? .clear : (i < at ? tone : KhaytDesign.hairline))
                    }
                    .frame(height: 2)
                    Circle()
                        .fill(on || passed ? tone : KhaytDesign.surface)
                        .frame(width: on ? 16 : 12, height: on ? 16 : 12)
                        .overlay(Circle().strokeBorder(on || passed ? tone : KhaytDesign.note.opacity(0.6), lineWidth: 1.5))
                        .background(Circle().fill(tone.opacity(on ? 0.25 : 0)).frame(width: 26, height: 26))
                }
                .frame(height: 26)
                if named {
                    label(i, stage)
                        .padding(.horizontal, typeSize >= .xLarge ? 4 : 0)
                }
            }
            .frame(maxWidth: .infinity, minHeight: named ? 52 : 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!tappable(i, stage))
        .accessibilityLabel(stage.localizedLabel)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityValue(passed ? L10n.tr("stage.a11y.done") : "")
    }
}

/// The named stages' words under a track of more than five dots: each as near
/// its own dot as it can be, never over another's word or past the card's
/// edge. They share the span from half a column before the first to half a
/// column after the last, so a long name ("Post-processing") shrinks only
/// as far as that span needs.
struct TrackLabels: Layout {
    /// How many dots the track has.
    let count: Int
    /// The dot each word belongs to, in order.
    let columns: [Int]
    static let gap: CGFloat = 4

    /// The width each word may take, for a track `width` wide.
    func share(_ width: CGFloat) -> CGFloat {
        guard count > 0, let lo = columns.min(), let hi = columns.max(), !columns.isEmpty else { return width }
        let col = width / CGFloat(count)
        let left = max(0, (CGFloat(lo) - 0.5) * col), right = min(width, (CGFloat(hi) + 1.5) * col)
        return max(0, (right - left) / CGFloat(columns.count) - Self.gap)
    }

    /// Each word's left edge: centred under its dot, then pushed apart and
    /// inside `0...width`.
    func lefts(widths: [CGFloat], width: CGFloat) -> [CGFloat] {
        let col = width / CGFloat(max(count, 1))
        var xs = zip(columns, widths).map { (CGFloat($0) + 0.5) * col - $1 / 2 }
        for k in xs.indices {
            xs[k] = max(xs[k], k == 0 ? 0 : xs[k - 1] + widths[k - 1] + Self.gap)
        }
        for k in xs.indices.reversed() {
            xs[k] = min(xs[k], k == xs.count - 1 ? width - widths[k] : xs[k + 1] - Self.gap - widths[k])
        }
        return xs
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 320
        let s = share(width)
        let h = subviews.map { $0.sizeThatFits(ProposedViewSize(width: s, height: nil)).height }.max() ?? 0
        return CGSize(width: width, height: h)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let s = share(bounds.width)
        let widths = subviews.map { min($0.sizeThatFits(ProposedViewSize(width: s, height: nil)).width, s) }
        for (k, x) in lefts(widths: widths, width: bounds.width).enumerated() where k < subviews.count {
            subviews[k].place(at: CGPoint(x: bounds.minX + x, y: bounds.minY), anchor: .topLeading,
                              proposal: ProposedViewSize(width: widths[k], height: nil))
        }
    }
}

/// The Edit sheet's subject, identified for `.sheet(item:)`.
private struct RevisingQuote: Identifiable {
    let state: KhaytAPIClient.QuoteState
    let edit: KhaytAPIClient.OrderEditState
    var id: Int { state.version }
}

private struct EditingJob: Identifiable {
    let state: KhaytAPIClient.OrderEditState
    var id: String { "\(state.dueDate ?? "")|\(state.priorityLevel)|\(state.price)" }
}

/// A link handed to the share sheet.
struct ShareItem: Identifiable {
    let url: URL
    var id: String { url.absoluteString }
}
