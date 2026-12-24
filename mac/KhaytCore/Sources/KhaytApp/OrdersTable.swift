import SwiftUI
import KhaytCore

/// The book. A real `Table`, which means AppKit's column resizing, column
/// reordering, click-to-sort, type-select, and rows that stay put under the
/// keyboard — none of which the web version manages convincingly.
struct OrdersTable: View {
    @Bindable var shop: Shop
    // Sort order and column layout both survive a relaunch. A Mac table whose
    // columns snap back to the developer's idea of the right ones every morning
    // is a table nobody bothers to arrange.
    @SceneStorage("jobs.sort") private var storedSort = "date:down"
    @SceneStorage("jobs.columns") private var columns: TableColumnCustomization<Order>
    @State private var order: [KeyPathComparator<Order>] = [
        .init(\.date, order: .reverse)
    ]
    /// Whether the one-time look at the book has already happened.
    ///
    /// STORED BESIDE THE COLUMNS, not in `@State`. As view state it reset on
    /// every launch, so the hiding ran again each time the window opened —
    /// re-hiding a column the shop had deliberately put back, which is exactly
    /// the behaviour the note below calls worse than never hiding anything.
    @SceneStorage("jobs.columnsChosen") private var decided = false

    private var rows: [Order] { shop.shown.sorted(using: order) }

    /// A COLUMN OF DASHES IS NOT A COLUMN.
    ///
    /// A shop whose jobs are auto-logged from its printers names no customer
    /// and promises no date on any of them, and this table gave two of its six
    /// columns to saying so on every row — on the book this app was written
    /// against, four of the six carried nothing at all.
    ///
    /// HIDDEN, not removed — and it stays that way now the app's floor is 26
    /// and a conditional column is available. Hiding is the better answer on
    /// its own merits: the column is in the header's own menu, so a shop that wants it
    /// back can have it and the choice sticks. Only ever done ONCE, the first
    /// time a book is opened — after that the customization is the shop's, and
    /// a screen that keeps re-hiding a column somebody deliberately showed is
    /// worse than one that never hid it.
    private func hideWhatThisBookDoesNotUse() {
        guard !decided else { return }
        decided = true
        if !shop.anyJobHasAClient { columns[visibility: "client"] = .hidden }
        if !shop.anyJobHasADueDate { columns[visibility: "due"] = .hidden }
        if !shop.orders.contains(where: { !($0.operatorId ?? "").isEmpty }) {
            columns[visibility: "operator"] = .hidden
        }
    }

    /// False until the restored column widths have been dropped. The `Table`
    /// is not built before then, because one built with stale widths keeps
    /// them however narrow its slot — see `ColumnWidths`, where that was
    /// measured.
    @State private var widthsFresh = false

    var body: some View {
        if widthsFresh {
            table
        } else {
            Color.clear.onAppear {
                ColumnWidths.forget(&columns)
                widthsFresh = true
            }
        }
    }

    /// The job cell's floor: the thumbnail's own height.
    static let jobRowHeight: CGFloat = 20

    private var table: some View {
        // Sorted ONCE per draw: `rows` is computed, and reading it twice ran
        // the filter and the sort over every job twice (Mac review, Nov 2026).
        let rows = self.rows
        // Asked once per draw, not per row: it walks every spool's history.
        let lots = shop.lotReasons(rows)
        // SEVERAL ROWS AT ONCE (⌘/⇧-click), for Delete…: `selectJobs` keeps
        // `selection` — the job the details pane and the Job menu act on —
        // one of them.
        return Table(rows, selection: Binding(get: { shop.jobSelection }, set: { shop.selectJobs($0) }),
              sortOrder: $order,
              columnCustomization: $columns) {
            TableColumn(shop.words.callIt("mac.job"), value: \.project) { job in
                JobTitleCell(shop: shop, job: job, thumbnail: shop.modelThumbnail(for: job),
                             matchedLot: lots[job.id])
            }
            // ── IDEALS THAT FIT, BECAUSE THEY ARE A FLOOR ────────────────────
            //
            // Measured in the running app (alpha.51 review): a SwiftUI `Table`
            // grows its columns past their ideal widths to fill the row, but
            // never shrinks them BELOW their ideals. The ideals were 280 / 180 /
            // 130 / 96 / 100 / 120 — 1,023pt with the spacing — in an 887pt slot
            // beside the detail panel, so the row ran on under the panel and the
            // far column was drawn and covered. The far column is Owed; in
            // Arabic it is on the left. The ideals now sit near the minimums
            // (about 810pt with every column shown) and the table grows them
            // into whatever room the window has.
            // 200, not 220: seven columns now share the room the ideals have
            // to fit in (see above, and `ColumnWidthsTests.idealsFit`).
            .width(min: 200, ideal: 200)

            // A COLUMN OF DASHES IS NOT A COLUMN.
            //
            // A shop whose jobs are auto-logged from its printers has no
            // customer and no promised date on any of them, and this table gave
            // two of its six columns to saying so on every row — for the shop
            // whose own book this is, four columns of the six carried nothing.
            // The column comes back the moment one job has a client, because
            // the test is the data rather than a setting somebody has to find.
            TableColumn(shop.words.callIt("mac.customer"), value: \.client) { job in
                Text(job.client.isEmpty ? "—" : job.client)
                    .foregroundStyle(job.client.isEmpty ? AnyShapeStyle(Khayt.faint) : AnyShapeStyle(.primary))
                    .lineLimit(1)
            }
            .width(min: 100, ideal: 110)
            .customizationID("client")

            // WHO HAS IT. The board card says; the table, where a shop lives,
            // did not. Hidden, like the client column, for a book where no job
            // has anybody on it. A name that left keeps its label — see
            // `Shop.operatorLabel`.
            TableColumn(shop.words.callIt("op.assigned")) { job in
                if let label = shop.operatorLabel(job.operatorId) {
                    // The first name, which is what a shop calls its people:
                    // the column is narrow, and "Noura Al-Q…" was neither.
                    // The whole label — and "no longer on the list" — in the
                    // tooltip.
                    // Only a current, active person's name is shortened — "An
                    // operator no longer on the list" is a sentence, and
                    // "Reem · inactive" has to keep saying so.
                    let current = shop.shopOperator(job.operatorId ?? "").map(\.active) == true
                    Text(current ? (label.split(separator: " ").first.map(String.init) ?? label) : label)
                        .lineLimit(1)
                        .help(label)
                } else {
                    Text("—").foregroundStyle(Khayt.faint)
                }
            }
            .width(min: 64, ideal: 76)
            .customizationID("operator")

            // By where the job IS in the work, not by the stored word: sorted
            // on `status` the column read cancelled, completed, in_progress,
            // pending, quote — alphabetical in English and nothing in Arabic.
            TableColumn(shop.words.callIt("mac.stage"), value: \.stageRank) { job in
                StageCell(shop: shop, job: job)
            }
            .width(min: 100, ideal: 100)

            TableColumn(shop.words.callIt("doc.due")) { job in
                DueDate(words: shop.words, job: job)
            }
            .width(min: 78, ideal: 80)
            .customizationID("due")

            TableColumn(shop.words.callIt("common.total"), value: \.price) { job in
                // ── A JOB WITH NO PRICE HAS NO TOTAL ──────────────────────
                //
                // Not 0.00. This shop's book is twenty finished jobs and one
                // price: a column of `0.00` states twenty totals that were
                // never set, and 0 is a figure a shop can genuinely charge.
                // The dash is what every other column here draws when there
                // is nothing to say.
                // WITH ITS CURRENCY. A bare "50.00" in the one column a shop
                // reads money from, beside a figure summary and a dashboard
                // that both carry the mark, read as a count of something. The
                // job's own currency, since a book can price in more than one.
                // What the job is settled AGAINST (`due`): on a shop that adds
                // tax on top, the price plus the tax — the figure the Paid and
                // Owed beside it are measured against — except on a job paid
                // in full before tax on top was owed, settled at its price.
                if job.needsPrice {
                    // Two lines: "Preis wird noch festgelegt" does not fit one at this width.
                    Text(shop.words.callIt("job.price_tbd")).font(TypeScale.caption())
                        .foregroundStyle(Khayt.attention)
                        .lineLimit(2).multilineTextAlignment(.trailing)
                        .fixedSize(horizontal: false, vertical: true)
                        .help(shop.words.callIt("job.price_tbd"))
                } else if job.price > 0 {
                    Text(Money.text(job.figures?.due ?? job.price,
                                    job.currency.isEmpty ? shop.currency : job.currency))
                        .moneyStyle()
                } else {
                    Text("—").foregroundStyle(.quaternary)
                }
            }
            .width(min: 80, ideal: 80)
            .alignment(.trailing)

            TableColumn(shop.words.callIt("flow.owed"), value: \.owed) { job in
                Owed(job: job, words: shop.words, shopCurrency: shop.currency)
            }
            .width(min: 92, ideal: 92)
            .alignment(.trailing)
        }
        .tableStyle(.inset(alternatesRowBackgrounds: false))
        // The app's ground shows through rather than the system's white — the
        // pane beside this one sits on it, and an opaque table drew a seam
        // down the middle of the window. The alternating row stripes are the
        // system's and still draw.
        .scrollContentBackground(.hidden)
        // After the book is loaded, not while it is empty: asked of a shop with
        // no orders yet, every column looks unused and all of them would go.
        .onChange(of: shop.orders.isEmpty) { _, empty in
            if !empty { hideWhatThisBookDoesNotUse() }
        }
        .onAppear { if !shop.orders.isEmpty { hideWhatThisBookDoesNotUse() } }
        // Right-click, which every other table in this app already answered and
        // the one holding the shop's jobs did not. Same actions as the Job
        // menu, reached where the hand already is.
        .contextMenu(forSelectionType: Order.ID.self) { ids in
            if ids.count > 1 {
                // Several chosen: the one thing that acts on all of them.
                JobDeleteItems(shop: shop, ids: shop.orders.map(\.id).filter { ids.contains($0) })
            } else if let id = ids.first, let job = shop.orders.first(where: { $0.id == id }) {
                JobActions(shop: shop, job: job)
            }
        } primaryAction: { ids in
            // Double-click opens the job (Turki, Q5): its page, where the
            // invoice is one of the things on it. It used to open the invoice.
            if let id = ids.first { shop.openJobPage(id) }
        }
        // ⌫ asks to delete the chosen jobs — and says why when it may not.
        .onDeleteCommand { shop.askToDeleteFrontmost() }
        .overlay {
            if rows.isEmpty { EmptyBook(shop: shop) }
        }
        // A MODEL DROPPED ON THE JOBS IS A NEW JOB FOR IT — "New job from
        // model", after the file is in the library. See `Shop.newJob(fromDropped:)`.
        // Refused (the drop springs back) for anything that is not a model
        // file, and on a book this Mac may only read.
        .dropDestination(for: URL.self) { urls, _ in
            guard shop.canMoveJobs, !shop.importing, !Shop.droppableModels(urls).isEmpty else { return false }
            Task { await shop.newJob(fromDropped: urls) }
            return true
        }
        .background(Khayt.ground)
        // Two or more chosen: what applies to all of them (Figma page 33).
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if shop.jobSelection.count > 1 {
                JobsBulkBar(shop: shop, ids: rows.map(\.id).filter { shop.jobSelection.contains($0) })
            }
        }
        .screenToolbar { NewJobButton(shop: shop) }
    }
}

/// The Job column's cell: picture, title, why-no-money tag, number, colours.
/// Its own view so it can be photographed — a `Table` cannot be.
struct JobTitleCell: View {
    let shop: Shop
    let job: Order
    /// `Shop.modelThumbnail(for:)`, handed in.
    let thumbnail: ThumbnailSource?
    /// The lot a search found this job by, when nothing else in the row
    /// says why it is there (`Shop.lotReasons`).
    var matchedLot: String? = nil

    var body: some View {
        HStack(spacing: 8) {
            if job.priority {
                Image(systemName: "flag.fill")
                    .foregroundStyle(Khayt.attention)
                    .help(shop.words.callIt("mac.is_urgent"))
            }
            // WHAT IT LOOKED LIKE. A shop scanning this table is
            // looking for the thing it made, and the picture was in the
            // library all along — every other screen showed it and this
            // one, the one people live in, did not. Absent for a job
            // that never named a model, and the row simply starts at
            // its title, so a book with no links is not a column of
            // grey squares.
            if let thumb = thumbnail {
                Thumbnail(source: thumb)
                    .frame(width: OrdersTable.jobRowHeight, height: OrdersTable.jobRowHeight)
                    .clipShape(RoundedRectangle(cornerRadius: 4))
            }
            // ONE LINE, NOT TWO.
            //
            // The name over the order number made every row 55pt tall,
            // so a 900pt window showed twelve jobs where the same table
            // ruled at 28 shows twenty-two. This is the screen a shop
            // lives in, and the thing it wants from it is to see the
            // work — the number is a reference you read once you have
            // found the row, not something you scan down.
            // Never a printer's hash — see `JobTitle`. Display only.
            Text(shop.shownTitle(of: job)).lineLimit(1)
            // WHY ITS MONEY COLUMNS ARE DASHES. A job kept out of the
            // business has no due date, total or balance to show, and
            // three dashes with nothing beside them read as missing
            // data. Never truncated: the title gives way first.
            if job.nonBusiness == true {
                Text(shop.words.callIt("mac.own_print"))
                    .font(TypeScale.caption())
                    .padding(.horizontal, 5).padding(.vertical, 1)
                    .overlay(Capsule().strokeBorder(.tertiary, lineWidth: 1))
                    .foregroundStyle(.secondary)
                    .lineLimit(1).fixedSize()
                    .help(shop.words.callIt("oe.non_business"))
            }
            // MONEY PAID AFTER A VOID, still owed back (Figma 220:151 B): the
            // desktop's red flag, in its words, so the row says it before the
            // job is opened. Never truncated, like "Own print".
            if job.paidAfterVoid != nil {
                Text(shop.words.callIt("log.paid_after_void"))
                    .font(TypeScale.caption(weight: .semibold))
                    .padding(.horizontal, 5).padding(.vertical, 1)
                    .background(Capsule().fill(Khayt.late.opacity(0.15)))
                    .foregroundStyle(Khayt.late)
                    .lineLimit(1).fixedSize()
                    .help(shop.words.callIt("inv.paid_after_void"))
            }
            if let matchedLot {
                Text(shop.words.callIt("mac.lot_label", ["lot": .string(matchedLot)]))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .lineLimit(1).fixedSize()
            }
            // THE ID WHOLE OR NOT AT ALL. Squeezed by the "Own print" tag it
            // was clipped to its first letter — a "C" that is nobody's job
            // number. A reference is either readable or left out; the row
            // still opens the job either way.
            ViewThatFits(in: .horizontal) {
                Text(job.reference)
                    .font(TypeScale.caption()).monospacedDigit().foregroundStyle(Khayt.faint)
                    .lineLimit(1).fixedSize()
                Color.clear.frame(width: 0, height: 0)
            }
            .layoutPriority(-1)
            // The colours it was printed in, as WORDS — the shop's own,
            // which is how it would be asked for over the counter. Not
            // swatches: nothing here maps "sand" to a colour, and a
            // guess would be this app's opinion of a physical thing.
            //
            // WHOLE OR NOT AT ALL, like the id. Each pill had `layoutPriority(-1)`
            // and no fixed size, so a narrow column squeezed them to empty
            // capsules — a grey lozenge that is nobody's colour. Two pills, then
            // one, then none: the first arrangement that fits is drawn.
            ViewThatFits(in: .horizontal) {
                ForEach(Self.pillChoices(shop.partColours(of: job)), id: \.self) { shown in
                    HStack(spacing: 4) {
                        ForEach(shown, id: \.self) { colour in ColourPill(text: colour) }
                    }
                }
            }
            .layoutPriority(-1)
        }
        // ONE ROW HEIGHT. The thumbnail is 20pt and a line of text is
        // less, so a job with a picture stood about 6pt taller than
        // one without and the table read ragged. Every row is at least
        // the picture's height, with or without one.
        .frame(minHeight: OrdersTable.jobRowHeight)
    }

    /// The arrangements `ViewThatFits` tries, widest first: the first two
    /// colours, then the first, then none — never a pill cut short.
    static func pillChoices(_ colours: [String]) -> [[String]] {
        let firstTwo = Array(colours.prefix(2))
        var out: [[String]] = []
        for n in stride(from: firstTwo.count, through: 0, by: -1) { out.append(Array(firstTwo.prefix(n))) }
        return out
    }
}

/// One colour, as the shop wrote it, at its full width.
private struct ColourPill: View {
    let text: String

    var body: some View {
        Text(text)
            .font(TypeScale.caption())
            .padding(.horizontal, 5).padding(.vertical, 1)
            .background(Khayt.recessed, in: Capsule())
            .foregroundStyle(.secondary)
            .lineLimit(1).fixedSize()
    }
}

/// Where a job is — and, when it is on a bed right now, how far through.
///
/// ── A DOT AND THE WORD, not an icon and the word ──────────────────────────
///
/// The same borrowed symbol repeated down forty-two rows carries one bit the
/// word beside it already carries, and costs the height that made this table
/// 55pt a row. A dot in the stage's own colour scans as well and takes 6pt.
/// Colour only where the stage means something the palette has a word for —
/// see `Stage.tint`. On a book whose jobs are all delivered this column is
/// still one colour, and that is the honest answer rather than a decorated one.
///
/// ── AND THE PRINTING ROW SHOWS THE PRINT ──────────────────────────────────
///
/// A job printing on a linked machine said "Printing" and nothing else, for
/// however many hours the print took, on the screen a shop spends its day on.
/// The percentage was known the whole time — `Shop.livePrint` is where it was
/// already coming from for the Dashboard.
///
/// So a live row drops the word and draws the print instead: the layer stack
/// this app uses for a print everywhere else, and the figure. The word is no
/// loss — a growing stack of amber layers says "printing" more plainly than
/// the word did, and the word is still in the row's tooltip with the file and
/// the time left. It also FITS: the bar and the figure come to about 76pt
/// where "Printing" and its dot came to 70, so a shop that narrowed this
/// column years ago does not find it truncated today.
///
/// Every other row is exactly what it was.
private struct StageCell: View {
    let shop: Shop
    let job: Order
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body: some View {
        let stage = Stage.of(job)
        if let stage, let live = shop.livePrint(for: job) {
            HStack(spacing: 6) {
                // The one movement reserved for work in progress, on the one
                // row that is work in progress.
                Circle().fill(Khayt.thread).frame(width: 6, height: 6).alive()
                LayerProgress(progress: Double(live.progress) / 100, height: 14)
                    .frame(width: 32)
                Text(verbatim: shop.words.numeral(live.progress) + "%")
                    .monospacedDigit()
                    // A print gains a percent every few minutes and the figure
                    // used to be a different number with no moment in between.
                    .contentTransition(.numericText())
                    // Ink beside the amber dot and bar: amber is about 2:1
                    // on a white row, and a figure has to be read.
                    .foregroundStyle(.primary)
                    .lineLimit(1)
            }
            .help(tooltip(stage: stage, live: live))
            // The bar and the dot are pictures; this is what the row says.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(shop.words.callIt(stage.key) + " · " + shop.words.numeral(live.progress) + "%")
        } else if let stage {
            // The redesign's pill: the stage's tint, its dot, the word in
            // ordinary ink — a coloured word on a tint of itself fails
            // contrast in half the palette.
            StatusPill(label: shop.words.callIt(stage.key), stage: .pending, tint: stage.dot)
            // MOVING A JOB ALONG IS THE COMMONEST THING A SHOP DOES HERE, and
            // the row simply WAS a different stage afterwards — the same
            // complaint `Motion` opens with, about figures, applied to the
            // thing this table is for. The colour travels, so an eye that was
            // on the menu knows which row answered. Only this row: the value
            // is the stage of one job, so a reload that changes nothing
            // animates nothing.
            .animation(Motion.of(Motion.figure, unless: reduced), value: stage)
        } else {
            Text(job.status).foregroundStyle(Khayt.faint)
        }
    }

    /// The word the bar replaced, and the two facts a shop asks next.
    private func tooltip(stage: Stage, live: KhaytEngine.PrinterStatus) -> String {
        var said = shop.words.callIt(stage.key) + " · " + shop.words.numeral(live.progress) + "%"
        if let left = live.timeRemaining, left > 0 {
            said += " · " + PrinterWatch.spell(left, shop.words) + EndsAtText.suffix(live, words: shop.words)
        }
        if !live.filename.isEmpty { said += " · " + live.filename }
        return said
    }
}

/// Taking a job, where a shop can see it.
///
/// The machines, spools, expense and waste screens all put their own "+" in the
/// toolbar. The screen holding the shop's ACTUAL WORK had none: ⌘N and the File
/// menu were the only ways in, so somebody who had not read the menus could not
/// take a job at all.
///
/// NO `.buttonStyle(.borderedProminent)`, AND THAT WAS MEASURED.
///
/// The HIG says to use a prominent style for a key action, and I put one here
/// first. On macOS 26 it renders the item PALE and breaks it out of the shared
/// capsule the system draws around a toolbar group — the plus looked disabled
/// beside an enabled Details button, which is how it was noticed. The same
/// guidance says why, two paragraphs up: "Reduce the use of toolbar backgrounds
/// and tinted controls. Any custom backgrounds and appearances you use might
/// overlay or interfere with background effects that the system provides", and
/// "prefer system-provided symbols without borders … the section provides a
/// visible container".
///
/// So: a plain symbol, and the system groups and styles it. Checked by
/// rendering all three versions and comparing the crops — with the style, and
/// then with `.disabled` alone, to be sure which of the two was doing it.
struct NewJobButton: ToolbarContent {
    let shop: Shop

    var body: some ToolbarContent {
        ToolbarItem {
            Button(shop.words.callIt("mac.new_job"), systemImage: "plus") {
                shop.takingAJob = true
            }
            .disabled(!shop.canMoveJobs)
            .help(shop.words.callIt("mac.new_job"))
        }
        // Enquiries waiting for an answer — only when there are some, so a
        // shop that takes none sees nothing new.
        if shop.intakeOpenCount > 0 {
            ToolbarItem {
                Button(shop.words.callIt("waiting.title") + " (\(shop.intakeOpenCount))",
                       systemImage: "tray.full") { shop.showingIntake = true }
                    .help(shop.words.callIt("waiting.title"))
            }
        }
        // "Paid after void" (Figma 220:151 B, the desktop's log filter): every
        // job with money received after a void still owed back. Only while
        // there is one — or while it is on, so it can always be turned off.
        // "Past payment date": on from Today's Chase, and shown only while it
        // is on, so a list of six jobs always says why it is six.
        if shop.pastPaymentOnly {
            ToolbarItem {
                Toggle(isOn: Binding(get: { shop.pastPaymentOnly }, set: { shop.pastPaymentOnly = $0 })) {
                    Label(shop.words.callIt("mac.past_payment_filter"), systemImage: "calendar.badge.exclamationmark")
                }
                .help(shop.words.callIt("mac.chase_help"))
            }
        }
        if shop.paidAfterVoidOnly || shop.orders.contains(where: { $0.paidAfterVoid != nil }) {
            ToolbarItem {
                Toggle(isOn: Binding(get: { shop.paidAfterVoidOnly }, set: { shop.paidAfterVoidOnly = $0 })) {
                    Label(shop.words.callIt("log.paid_after_void"), systemImage: "arrow.uturn.backward.circle")
                }
                .help(shop.words.callIt("inv.paid_after_void"))
            }
        }
    }
}

/// What can be done to a job, wherever it is asked for.
///
/// The Job menu's items are built with the menu bar and their titles are frozen
/// there (see `ModelMenu`); these are built fresh each time the menu opens, so
/// they can say which job they are about.
struct JobActions: View {
    let shop: Shop
    let job: Order

    var body: some View {
        // WHERE THE JOB GOES, ON THE JOB ITSELF.
        //
        // This menu had every other thing you do to a job and not the one thing
        // a shop does most: move it along. Changing a status meant selecting the
        // row, going to the menu bar and finding Job ▸ — for a decision already
        // made about the row under the pointer. The board was worse: a card
        // could only be DRAGGED, so a stage change needed a drag across as many
        // as six columns.
        //
        // `Stage.destinations`, `questionFor` and `moveJob` are the menu bar's
        // own, so a move made from here leaves exactly the record a move made
        // from there leaves.
        Menu(shop.words.callIt("mac.move_to")) {
            ForEach(Stage.destinations) { stage in
                Button(shop.words.callIt(stage.key)) {
                    if let ask = shop.questionFor(job.id, moving: stage) { ask(); return }
                    Task { await shop.moveJob(job.id, to: stage) }
                }
                .disabled(!shop.canMoveJobs || Stage.of(job) == stage)
            }
        }
        .disabled(!shop.canMoveJobs)
        Divider()
        Button(shop.words.callIt("mac.edit_job")) {
            shop.pendingEdit = Shop.PendingHold(id: job.id, project: job.project)
        }
        .disabled(!shop.canMoveJobs)
        // Page 29, frame 6: a print the printer ran without Khayt, found in
        // its own history and kept with this job.
        Button(shop.words.callIt("mac.outside_menu")) {
            shop.pendingOutside = Shop.PendingHold(id: job.id, project: job.project)
        }
        .disabled(!shop.mayKeepOutsidePrint(job))
        Button(shop.words.callIt("mac.order_details") + "\u{2026}") {
            shop.pendingDetails = Shop.PendingHold(id: job.id, project: job.project)
        }
        .disabled(!shop.canMoveJobs)
        Button(shop.words.callIt("pay.modal_title")) {
            shop.pendingPayment = Shop.PendingHold(id: job.id, project: job.project)
        }
        .disabled(!shop.canMoveJobs || job.voided)
        // A test, a gift, something for the shop itself. A toggle, because the
        // same menu is how a shop takes it back.
        Toggle(shop.words.callIt("mac.not_business"), isOn: Binding(
            get: { job.nonBusiness == true },
            set: { on in Task { await shop.setNonBusiness(job.id, on) } }))
                Button(shop.words.callIt("ord.hold_btn")) {
            shop.pendingHold = Shop.PendingHold(id: job.id, project: job.project)
        }
        .disabled(!shop.canMoveJobs || job.status == "on_hold")
        Divider()
        Button(shop.words.callIt("queue.mark_shipped")) {
            Task { await shop.markShipped(job.id) }
        }
        .disabled(!shop.canMoveJobs || job.status != "completed"
                  || job.shippedAt != nil || job.deliveredAt != nil)
        Button(shop.words.callIt("mac.send_title") + "…") {
            shop.pendingSend = Shop.PendingHold(id: job.id, project: job.project)
        }
        .disabled(!shop.canMoveJobs || shop.sendablePrinters.isEmpty)
        Button(shop.words.callIt(job.shippingStatus != nil ? "ship.manage_title" : "ship.title") + "…") {
            shop.pendingShipment = Shop.PendingHold(id: job.id, project: job.project)
        }
        .disabled(!shop.canMoveJobs || job.status != "completed"
                  || (job.deliveredAt != nil && job.shippingStatus == nil))
        Button(shop.words.callIt("queue.delivered")) {
            Task { await shop.markDelivered(job.id) }
        }
        .disabled(!shop.canMarkDelivered(job))
        Divider()
        JobRecordItems(shop: shop, job: job)
        Divider()
        // Not gated on the book being ours: showing a shop what it would hand a
        // customer changes nothing, and refusing to draw the sample's invoice
        // would hide the thing this app is for.
        Button(shop.words.callIt("doc.invoice")) { shop.showInvoice(job.id) }
        JobInvoiceItems(shop: shop, job: job)
        if Shop.offersProforma(job), !shop.professionalOnly("proforma") {
            Button(shop.words.callIt("ord.gen_proforma")) { shop.showProforma(job.id) }
            Button(shop.words.callIt("mac.milestones") + "\u{2026}") { shop.showMilestones(job.id) }
                .disabled(!shop.canMoveJobs)
        }
        if job.status == "quote" {
            Divider()
            QuoteItems(shop: shop, job: job)
        } else {
            JobPaperItems(shop: shop, job: job)
        }
        Divider()
        JobDeleteItems(shop: shop, ids: [job.id])
    }
}

/// "Delete…", for one job or several — and, where the rule refuses, why, with
/// "Cancel Job" in its place for a single job (`Shop+Delete.swift`).
///
/// Greyed with the reason beside it rather than hidden: an item that is
/// simply missing on an invoiced job reads as a bug, and the reason is what
/// tells the shop the way out is cancelling.
struct JobDeleteItems: View {
    let shop: Shop
    let ids: [Order.ID]

    var body: some View {
        let refusals = ids.compactMap { shop.jobDeleteRefusal($0) }
        let free = ids.count - refusals.count
        // The question names how many, and how many were left out.
        Button(shop.words.callIt("common.delete") + "\u{2026}", role: .destructive) {
            shop.askToDeleteJobs(ids)
        }
        .disabled(!shop.mayDeleteJobs || free == 0)
        if free == 0, let why = refusals.first {
            // A line of its own, greyed: the reason Delete is off.
            Text(why)
            if ids.count == 1, let id = ids.first,
               shop.orders.first(where: { $0.id == id })?.status != "cancelled" {
                Button(shop.words.callIt("mac.cancel_job")) {
                    Task { await shop.cancelInstead(id) }
                }
                .disabled(!shop.canMoveJobs)
            }
        }
    }
}

/// A due date, or nothing.
///
/// Late is stated in words rather than by colour alone — a colour-only signal is
/// unreadable to a good number of people, and this is the cell that decides
/// whether someone gets a phone call today.
private struct DueDate: View {
    let words: Words
    let job: Order

    var body: some View {
        if let due = Order.day(job.dueDate) {
            let late = job.isOverdue()
            VStack(alignment: .leading, spacing: 1) {
                Text(words.say(due, .dateTime.day().month(.abbreviated)))
                    .monospacedDigit()
                    .foregroundStyle(late ? AnyShapeStyle(Khayt.attention) : AnyShapeStyle(.secondary))
                if late { Text(words.callIt("mac.late_tile")).font(TypeScale.caption(weight: .medium)) }
            }
                .help(late
                      ? words.callIt("mac.late_help")
                      : words.callIt("mac.due_on",
                                     ["date": .string(words.say(due, Date.FormatStyle(date: .abbreviated, time: .omitted)))]))
        } else {
            Text("—").foregroundStyle(.quaternary)
        }
    }
}

/// What is still owed on this job, and how far through paying the customer is.
///
/// The one piece of decoration in the table, and it is carrying information: the
/// bar is the fraction already paid. A shop scanning this column can see at a
/// glance the difference between a job with a deposit down and one that has not
/// paid a riyal — which the number alone does not tell you without the total
/// next to it.
private struct Owed: View {
    let job: Order
    let words: Words
    @Environment(\.accessibilityReduceMotion) private var reduced

    /// The shop's own currency, so a job in another one carries its mark.
    let shopCurrency: String

    // By the same owed figure printed above the meter (`settledFraction`),
    // so credit notes and gift cards move both.
    private var paidFraction: Double { job.settledFraction }

    var body: some View {
        // ── "SETTLED" IS A CLAIM THAT MONEY CHANGED HANDS ─────────────────
        //
        // `isSettled` is `owed < 0.005`, which is also true of a job that was
        // never priced — and plenty of shops use Khayt as a print log rather
        // than a ledger. Photographed against a book of twenty finished,
        // unpriced jobs, this column read "settled" twenty times: the app
        // telling a shop it had been paid for work it never charged for.
        //
        // Nothing was owed and nothing was paid. That is a dash.
        //
        // The same for a quote, a cancelled job, a voided or a credited one:
        // nothing was ever charged, so "settled" is not what happened
        // (Nov 11 2026 UI review, B8).
        if job.price <= 0 || job.needsPrice || !job.owesAtAll {
            Text("—")
                .foregroundStyle(.quaternary)
                .frame(maxWidth: .infinity, alignment: .trailing)
        } else if job.isSettled {
            Text(words.callIt("mac.settled"))
                .font(TypeScale.caption())
                .foregroundStyle(Khayt.faint)
                .frame(maxWidth: .infinity, alignment: .trailing)
        } else {
            VStack(alignment: .trailing, spacing: 3) {
                // The job's OWN currency, like the Price column beside it.
                Text(Money.figure(job.owedInOwnCurrency, currency: job.currency, shop: shopCurrency))
                    .monospacedDigit()
                    // Recording a payment changes this number and the meter
                    // below it, and both used to simply BE different.
                    .contentTransition(.numericText())
                Capsule()
                    .fill(.quaternary)
                    // ── NOT THE FULL WIDTH OF THE CELL ──────────────────
                    //
                    // It was, and a 2pt hairline spanning a table cell edge
                    // to edge is a RULE, not a meter. It landed on the row
                    // separator underneath it and the two read as one line,
                    // so the column looked like a table with a rendering
                    // fault rather than one carrying a figure.
                    //
                    // Sixty points, right-aligned, is about the width of the
                    // figure above it: short enough that nothing else in the
                    // table is that shape, and tied to the number it belongs
                    // to rather than to the cell it happens to sit in.
                    .frame(width: 60, height: 2)
                    .overlay(alignment: .leading) {
                        GeometryReader { geo in
                            Capsule()
                                .fill(job.isOverdue() ? AnyShapeStyle(Khayt.attention) : AnyShapeStyle(.tint))
                                .frame(width: geo.size.width * paidFraction)
                        }
                    }
                    // ── AND IT GROWS TO ITS READING ─────────────────────
                    //
                    // `Motion.gauge` is defined as "a bar or a gauge growing
                    // to its reading", and this is a gauge: a deposit landing
                    // is the change a shop most wants to see happen. It used
                    // to be drawn at its new length with nothing in between.
                    .animation(Motion.of(Motion.gauge, unless: reduced), value: paidFraction)
                    // And clear of the separator, which it was sitting on.
                    .padding(.bottom, 2)
                    .help(paidFraction > 0
                          ? words.callIt("mac.pct_paid",
                                         ["n": .number((paidFraction * 100).rounded())])
                          : words.callIt("mac.nothing_paid"))
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
    }
}

private struct EmptyBook: View {
    let shop: Shop

    var body: some View {
        if let problem = shop.problem {
            // DELIBERATELY the system's component and its warning octagon. A
            // book that would not open is a FAILURE, not an empty screen, and
            // the drawn nozzle that says "nothing here yet" would say the
            // wrong thing about it cheerfully.
            ContentUnavailableView {
                Label(shop.words.callIt("mac.book_wont_open"), systemImage: "exclamationmark.octagon")
            } description: {
                Text(problem)
            }
        } else if !shop.search.isEmpty {
            NothingMatched(shop: shop, mark: .jobs)
        } else if shop.stage != nil {
            EmptyHere(title: shop.words.callIt("mac.nothing_at_stage"), message: shop.words.callIt("mac.stage_hint"), mark: .jobs)
        } else {
            // The way in, on the screen that is empty (the Customers rule).
            EmptyHere(title: shop.words.callIt("mac.no_jobs"), mark: .jobs) {
                EmptyAction(shop: shop, title: "mac.new_job") { shop.takingAJob = true }
            }
        }
    }
}

/// Keep which columns are shown and in what order; forget how wide they were.
///
/// ── THE OWED COLUMN THAT WAS THERE AND COULD NOT BE SEEN ─────────────────
///
/// `TableColumnCustomization` stores each column's `currentWidth` alongside
/// its visibility and order (measured: its encoding carries
/// `"currentWidth": 319.5`), and `@SceneStorage` brings those widths back on the
/// next launch. A table last laid out wider — the panel closed, a bigger
/// window — came back at those widths into a narrower slot, and a SwiftUI
/// `Table` does not shrink restored columns to fit: the row ran past the
/// edge and the far column went under the detail panel. In Arabic the far
/// column is on the left, and the alpha.51 review saw Arabic Jobs without
/// Owed at a window size where English showed it.
///
/// Measured in a probe: a customization carrying widths for a 1190pt row,
/// restored into an 879pt slot, drew a 1190pt table — in both directions —
/// and clearing the widths after the table was built changed nothing. Built
/// AFTER they were cleared, the same table laid out at 879.
///
/// So the widths are dropped each time the table appears, before it is
/// built, and it lays itself out to the space it has. What the shop chose — a
/// column hidden, columns reordered — is kept. A column dragged wider by hand
/// lasts until the screen is left; that is the price of never losing a
/// column off the edge.
///
/// Through the type's own Codable form, because there is no API to clear a
/// width. If the form ever changes and the round trip fails, nothing is
/// touched.
enum ColumnWidths {
    static func forgotten<T>(_ c: TableColumnCustomization<T>) -> TableColumnCustomization<T>? {
        guard let data = try? JSONEncoder().encode(c),
              let json = try? JSONSerialization.jsonObject(with: data) else { return nil }
        func strip(_ any: Any) -> Any {
            if let dict = any as? [String: Any] {
                var out: [String: Any] = [:]
                for (k, v) in dict where k != "currentWidth" { out[k] = strip(v) }
                return out
            }
            if let list = any as? [Any] { return list.map(strip) }
            return any
        }
        let stripped = strip(json)
        guard let back = try? JSONSerialization.data(withJSONObject: stripped),
              let restored = try? JSONDecoder().decode(TableColumnCustomization<T>.self, from: back)
        else { return nil }
        return restored
    }

    /// In place, and only when there was a width to forget — a write to the
    /// binding is a SceneStorage write and a redraw.
    static func forget<T>(_ c: inout TableColumnCustomization<T>) {
        guard let data = try? JSONEncoder().encode(c),
              String(decoding: data, as: UTF8.self).contains("currentWidth"),
              let fresh = forgotten(c) else { return }
        c = fresh
    }
}
