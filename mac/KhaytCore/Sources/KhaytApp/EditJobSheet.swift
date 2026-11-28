import SwiftUI
import KhaytCore

/// A job's due date, how urgent it is, and — when the number changed on the
/// phone — what it costs.
///
/// Three fields, not thirty. These are the ones a shop floor actually adjusts
/// — "it slipped a week", "this one first", "we agreed 1,800 in the end" — and
/// the ones whose changes Khayt writes into the job's edit history, because
/// they are what a customer can be told a different answer about later. The
/// price box is empty until typed in: empty means the price stands.
///
/// Everything else the order editor writes is left exactly as it was. That is
/// the shared rule's guarantee, not this sheet's promise: `applyEdit` touches
/// only the fields it is handed.
struct EditJobSheet: View {
    /// How wide this sheet is. A CONSTANT rather than a number in the body,
    /// because `SnapshotTests` photographs the sheet at a size of its own and
    /// the two silently disagreed: the sheet grew and the picture kept the old
    /// width, so the render came back cropped down the middle with no failure.
    /// 460, and the number is the segmented control's doing.
    ///
    /// At 360 the Grid gave the picker its ideal width and the label column
    /// whatever was left, which was about fifty points — so "Mark as priority /
    /// urgent" came out one or two characters to a line, seven lines tall, in
    /// the shipping English app. The labels are `fixedSize` now so the column
    /// is measured from the text rather than from the leftovers, and the sheet
    /// is wide enough to hold both.
    ///
    /// 500 since the alpha.56 review: the English row needs about 450pt —
    /// the label is ~140, and the segmented control will not go below 297
    /// however it is framed — and at 460 that is a 424pt column, so the
    /// control ran through the right margin to the sheet's edge. Measured in
    /// an `NSHostingView` (`EditJobMarginTests`); the snapshot draws the
    /// control as a placeholder of whatever width it is offered, so it cannot
    /// show this.
    static let width: CGFloat = 500

    let shop: Shop
    let subject: Shop.PendingHold

    @State private var hasDueDate = false
    @State private var dueDate = Date()
    @State private var priority = "normal"
    /// A new total, as typed. Empty is "leave it".
    @State private var priceText = ""
    /// The job's name, as it will be saved. Opened on what it is now.
    @State private var name = ""
    @State private var started = false
    /// A test, a gift, something for the shop itself. See `lib/business-scope.js`.
    @State private var nonBusiness = false
    /// The printer a PRINTING job is on (page 29, frame 5). "" is "not known".
    @State private var printingOn = ""

    private var job: Order? { shop.orders.first { $0.id == subject.id } }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(shop.words.callIt("mac.edit_job")).font(.headline)
            Text(subject.project).font(.callout).foregroundStyle(.secondary).lineLimit(1)

            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 10) {
                // The name the invoice is headed with. It could never be
                // changed here once the job was taken, so a typo stayed on
                // the customer's paper.
                GridRow {
                    Text(shop.words.callIt("mac.job")).foregroundStyle(.secondary).fixedSize()
                    TextField(shop.words.callIt("mac.what_is_it"), text: $name)
                        .textFieldStyle(.roundedBorder)
                }
                GridRow {
                    Text(shop.words.callIt("doc.due")).foregroundStyle(.secondary)
                        .fixedSize()
                    // A job with no due date is a real answer, so the sheet has
                    // to be able to say it — a date picker alone cannot.
                    Toggle(isOn: $hasDueDate) {
                        if hasDueDate {
                            DatePicker("", selection: $dueDate, displayedComponents: .date)
                                .labelsHidden()
                        } else {
                            Text(shop.words.callIt("mac.no_due_date")).foregroundStyle(.secondary)
                        }
                    }
                    .toggleStyle(.checkbox)
                }
                GridRow {
                    Text(shop.words.callIt("oe.priority")).foregroundStyle(.secondary)
                        .fixedSize()
                    Picker("", selection: $priority) {
                        ForEach(Shop.priorityLevels, id: \.self) { level in
                            Text(shop.words.callIt(Self.wordFor(level))).tag(level)
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.segmented)
                }
                GridRow {
                    Text(shop.words.callIt("common.total")).foregroundStyle(.secondary)
                        .fixedSize()
                    HStack(spacing: 8) {
                        if let job {
                            // The job's own currency: the price is stored in it.
                            Text(Money.text(job.price, job.currency.isEmpty ? shop.currency : job.currency))
                                .monospacedDigit()
                        }
                        Text(shop.words.callIt("pe.price_override")).foregroundStyle(.secondary)
                        TextField(shop.words.callIt("pe.price_override_ph"), text: $priceText)
                            .textFieldStyle(.roundedBorder).frame(width: 90).monospacedDigit()
                    }
                }
            }

            // PAGE 29, FRAME 5: a job printing on a printer Khayt did not send
            // it to. Without its printer the finish photo and time-lapse have
            // no job to go to (`print-finish-photo.jobFor` matches by machine).
            if job?.status == "printing" {
                printingOnRow
            }

            // In the other app's words, which the shared catalogue has in every
            // language: it leaves the money, and it does not pretend the print
            // never ran.
            VStack(alignment: .leading, spacing: 2) {
                Toggle(shop.words.callIt("oe.non_business"), isOn: $nonBusiness)
                    .toggleStyle(.checkbox)
                Text(shop.words.callIt("oe.non_business_hint"))
                    .font(.callout).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack {
                Spacer()
                SaveProblem(text: shop.moveProblem)
                Button(shop.words.callIt("common.cancel")) { shop.clearQuestion() }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("common.save"), action: commit)
                    .keyboardShortcut(.defaultAction)
            }
        }
        .padding(18)
        .frame(width: Self.width)
        .onAppear {
            guard !started else { return }
            started = true
            let was = Self.opening(job, priority: shop.priorityOf(job))
            opened = was
            hasDueDate = was.hasDueDate
            if let day = was.dueDate { dueDate = day }
            priority = was.priority
            nonBusiness = job?.nonBusiness == true
            name = job?.project ?? subject.project
            printingOn = job?.machineId ?? ""
        }
    }

    /// The machines a print can be on: in service, as the poller watches them.
    private var printers: [Machine] { shop.machines.filter(\.inService) }

    @ViewBuilder private var printingOnRow: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                Text(shop.words.callIt("mac.printing_on")).foregroundStyle(.secondary).fixedSize()
                Picker("", selection: $printingOn) {
                    ForEach(printers) { m in Text(verbatim: m.name).tag(m.id) }
                    // What the menu shows until a printer is chosen.
                    if printingOn.isEmpty || !printers.contains(where: { $0.id == printingOn }) {
                        Text(shop.words.callIt("mac.choose_printer")).tag(printingOn)
                    }
                }
                .labelsHidden().fixedSize()
            }
            if let m = printers.first(where: { $0.id == printingOn }) {
                Text(shop.words.callIt("mac.printing_on_kept", ["machine": .string(m.name)]))
                    .font(.callout).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Label(shop.words.callIt("mac.printing_on_unknown"), systemImage: "exclamationmark.triangle")
                    .font(.callout).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    /// The printer to write, or nil when it was not changed (or not chosen).
    static func printer(was: String?, chosen: String, printing: Bool) -> String? {
        guard printing, !chosen.isEmpty, chosen != (was ?? "") else { return nil }
        return chosen
    }

    /// Khayt names the two raised levels and not the ordinary one, so this app
    /// supplies only the word Khayt has never needed.
    static func wordFor(_ level: String) -> String {
        switch level {
        case "urgent": "ord.priority_urgent"
        case "high": "ord.priority_high"
        default: "mac.priority_normal"
        }
    }

    /// The three fields as the sheet opens a job.
    struct Opened: Equatable {
        var hasDueDate: Bool
        var dueDate: Date?
        var priority: String
    }

    @State private var opened = Opened(hasDueDate: false, dueDate: nil, priority: "normal")

    static func opening(_ job: Order?, priority: String) -> Opened {
        let day = Order.day(job?.dueDate)
        return Opened(hasDueDate: day != nil, dueDate: day, priority: priority)
    }

    /// What the shared rule is handed: ONLY what the shop changed.
    ///
    /// A due date is compared as a DAY — the picker shows days — so a job
    /// whose due date the book holds as `2026-10-05T21:00:00.000Z` keeps that
    /// stamp unless the shop picks a different day. Sending the re-read day
    /// every time re-spelled it as `2026-10-06`, and wrote an edit into the
    /// job's history that nobody made. A priority the rule does not know
    /// (`low`, from somewhere else) is likewise kept unless the shop picks one.
    static func fields(opened: Opened, hasDueDate: Bool, dueDate: Date, priority: String,
                       price: Double?) -> [String: JSONValue] {
        var out: [String: JSONValue] = [:]
        let sameDay = opened.dueDate.map { Calendar.book.isDate($0, inSameDayAs: dueDate) } ?? false
        if hasDueDate != opened.hasDueDate || (hasDueDate && !sameDay) {
            out["dueDate"] = hasDueDate ? .string(Shop.localDay(dueDate)) : .null
        }
        if priority != opened.priority { out["priorityLevel"] = .string(priority) }
        if let price { out["price"] = .number(price) }
        return out
    }

    /// The new name when it was changed to something; nil for unchanged or
    /// emptied (an empty name is "leave it", as the rule reads it).
    static func renamed(from was: String, to typed: String) -> String? {
        let now = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        return now.isEmpty || now == was ? nil : now
    }

    private func commit() {
        let id = subject.id
        let typed = priceText.trimmingCharacters(in: .whitespaces)
        let price = typed.isEmpty ? nil : TypedNumber.parse(typed)
        var fields = Self.fields(opened: opened, hasDueDate: hasDueDate, dueDate: dueDate,
                                 priority: priority, price: price)
        if let renamed = Self.renamed(from: job?.project ?? subject.project, to: name) {
            fields["project"] = .string(renamed)
        }
        let wasNonBusiness = job?.nonBusiness == true
        let nowNonBusiness = nonBusiness
        // Closes when the edit is in the book, not before: see PaymentSheet.
        shop.moveProblem = nil
        // Only when it changed: an edit that did not touch it writes nothing.
        let mark: Bool? = nowNonBusiness != wasNonBusiness ? nowNonBusiness : nil
        let machine = Self.printer(was: job?.machineId, chosen: printingOn, printing: job?.status == "printing")
        Task {
            // ONE write for the fields, the Not business box and the printer.
            // They were two, and a quit between them kept the first and
            // dropped the second.
            if !fields.isEmpty || mark != nil || machine != nil {
                await shop.editJob(id, fields: fields, nonBusiness: mark, printingOn: machine)
            }
            if shop.moveProblem == nil { shop.clearQuestion() }
        }
    }
}
