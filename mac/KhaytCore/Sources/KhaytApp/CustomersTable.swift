import SwiftUI
import KhaytCore

/// The shop's customers, and what each of them owes.
struct CustomersTable: View {
    @Bindable var shop: Shop
    @SceneStorage("customers.columns") private var columns: TableColumnCustomization<Customer>
    @State private var order: [KeyPathComparator<Customer>] = [
        .init(\.owed, order: .reverse)
    ]

    private var rows: [Customer] { shop.shownCustomers.sorted(using: order) }

    var body: some View {
        // Several rows at once, for Delete… — `selectCustomers` keeps the one
        // the details pane shows among them.
        Table(rows, selection: Binding(get: { shop.customerSelections }, set: { shop.selectCustomers($0) }),
              sortOrder: $order,
              columnCustomization: $columns) {
            TableColumn(shop.words.callIt("mac.customer"), value: \.name) { person in
                HStack(spacing: 6) {
                    if person.overdueCount > 0 {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(Khayt.attention)
                            .help(shop.words.callIt("mac.overdue_jobs",
                                            ["n": .number(Double(person.overdueCount))]))
                    }
                    Text(person.name).lineLimit(1)
                    if !person.currency.isEmpty, person.currency != shop.currency {
                        // The desktop's small currency badge: this customer is
                        // invoiced in something other than the shop's own.
                        Text(person.currency)
                            .font(TypeScale.caption(weight: .medium)).foregroundStyle(.secondary)
                            .padding(.horizontal, 5).padding(.vertical, 1)
                            .background(.quaternary, in: Capsule())
                            .help(shop.words.callIt("ce.currency"))
                    }
                    if person.isOverLimit {
                        // The desktop's "Over credit limit" badge, as a mark
                        // that says it on hover: a row has no room for words.
                        Image(systemName: "creditcard.trianglebadge.exclamationmark")
                            .foregroundStyle(Khayt.attention)
                            .help(shop.words.callIt("cl.over_limit"))
                            .accessibilityLabel(shop.words.callIt("cl.over_limit"))
                    }
                }
            }
            // Every column is capped. Without a max the name column absorbs
            // all the slack, the table lays out wider than the space it has,
            // and the right-hand columns are clipped away rather than
            // compressed — Owed, the one this screen is sorted by, first.
            // Hard maxima, summing to well under the space the table has.
            // The table lays itself out wider than the pane it sits in — the
            // detail area is sized before the inspector takes its share — so
            // a column that stretches to fill goes under the inspector and is
            // simply gone. Owed, the column this screen is sorted by, went
            // first. Columns that stop short leave trailing space instead.
            // NO MAXIMUM, so the name takes the slack.
            //
            // Every column here was capped, and the five maxima add up to 720
            // points inside a pane that is eleven hundred wide — so the table
            // could never fill its own window and left a third of it blank
            // behind a trailing divider, which reads as a column somebody
            // forgot to finish. It is the only table in this app that does
            // that; the jobs, expenses, gift-card and catalogue tables all
            // leave their first column unbounded, and a customer's name is the
            // variable-length thing here in the same way.
            .width(min: 140, ideal: 210)

            TableColumn(shop.words.callIt("flow.owed"), value: \.owed) { person in
                // Nothing owed because nothing was ever charged is a dash, not
                // "settled" — the same distinction the jobs table draws.
                if !person.hasAPrice {
                    Text("—")
                        .foregroundStyle(.quaternary)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                } else if person.isSettled {
                    Text(shop.words.callIt("mac.settled"))
                        .font(TypeScale.caption())
                        .foregroundStyle(Khayt.faint)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                } else {
                    Text(Money.figure(person.owed))
                        .foregroundStyle(person.overdueCount > 0 ? AnyShapeStyle(Khayt.attention)
                                                                 : AnyShapeStyle(.primary))
                        .moneyStyle()
                }
            }
            .width(min: 96, ideal: 120, max: 150)
            .alignment(.trailing)
            TableColumn(shop.words.callIt("mac.jobs_count"), value: \.jobCount) { person in
                Text("\(person.jobCount)").moneyStyle()
            }
            .width(min: 48, ideal: 58, max: 70)
            .alignment(.trailing)

            TableColumn(shop.words.callIt("mac.open_count"), value: \.openCount) { person in
                // Zero is a full stop, not a number to read past. Dimming it
                // leaves the column scannable for the ones that are not zero.
                Text(person.openCount == 0 ? "—" : "\(person.openCount)")
                    .foregroundStyle(person.openCount == 0 ? AnyShapeStyle(.quaternary)
                                                           : AnyShapeStyle(.primary))
                    .moneyStyle()
            }
            .width(min: 48, ideal: 60, max: 70)
            .alignment(.trailing)

            TableColumn(shop.words.callIt("mac.last_job"), value: \.lastJobSort) { person in
                if let day = person.lastJob {
                    Text(shop.words.say(day, .dateTime.day().month(.abbreviated).year()))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                } else {
                    Text("—").foregroundStyle(.quaternary)
                }
            }
            // "24 ديسمبر 2026" and "24 de dez. de 2026" need more than the 130 this stopped at.
            .width(min: 90, ideal: 116, max: 190)

        }
        .tableStyle(.inset(alternatesRowBackgrounds: false))
        // The app's ground shows through rather than the system's white — the
        // pane beside this one sits on it, and an opaque table drew a seam
        // down the middle of the window. The alternating row stripes are the
        // system's and still draw.
        .scrollContentBackground(.hidden)
        // Right-click. The two things there are to do to a customer: write them
        // down properly, and take a job for them.
        .contextMenu(forSelectionType: Customer.ID.self) { ids in
            if ids.count == 1, let id = ids.first,
               let person = shop.shownCustomers.first(where: { $0.id == id }),
               shop.canMoveJobs {
                Button(shop.words.callIt(person.record == nil
                                         ? "mac.write_them_down" : "mac.edit_customer")) {
                    shop.editingCustomer = person.record
                        ?? Shop.newCustomer().with(\.nameEn, person.name)
                }
                Divider()
            }
            if ids.count == 1, let id = ids.first,
               let person = shop.shownCustomers.first(where: { $0.id == id }), person.record != nil {
                // Their account, on paper (`Shop+Papers.swift`).
                CustomerPaperItems(shop: shop, person: person)
                Divider()
            }
            CustomerDeleteItems(shop: shop, ids: shop.shownCustomers.map(\.id).filter { ids.contains($0) })
            if ids.count == 1, let id = ids.first,
               let person = shop.shownCustomers.first(where: { $0.id == id }) {
                CustomerPrivacyItems(shop: shop, person: person)
            }
        } primaryAction: { ids in
            // Double-click edits them, which is what a double-click does to a
            // row everywhere else in this app.
            guard shop.canMoveJobs, let id = ids.first,
                  let person = shop.shownCustomers.first(where: { $0.id == id }) else { return }
            shop.editingCustomer = person.record ?? Shop.newCustomer().with(\.nameEn, person.name)
        }
        // ⌫ asks to delete the chosen customers — or says why it may not.
        .onDeleteCommand { shop.askToDeleteFrontmost() }
        // ── ADD, ALWAYS ──────────────────────────────────────────────────────
        //
        // In the system-sidebar window (the default since the redesign) the
        // only ways in were File ▸ New Customer and the empty screen's button,
        // which goes once the first customer exists. The navy strip had its
        // "+" (`ScreenActions`), the default window had none (Nov 10).
        .screenToolbar {
            // Only those who still owe money (the desktop's "Owes money"
            // filter, item 17 part 2).
            ToolbarItem {
                Toggle(isOn: $shop.customersOwingOnly) {
                    Label(shop.words.callIt("mac.bulk_owes_money"), systemImage: "creditcard")
                }
                .toggleStyle(.button)
                .help(shop.words.callIt("mac.bulk_owes_money"))
            }
            ToolbarItem {
                Button {
                    shop.editingCustomer = Shop.newCustomer()
                } label: {
                    Label(shop.words.callIt("mac.new_customer"), systemImage: "plus")
                }
                .disabled(!shop.canMoveJobs)
                .help(shop.canMoveJobs ? shop.words.callIt("mac.new_customer") : shop.lockedReason)
            }
        }
        .overlay {
            if rows.isEmpty {
                if !shop.search.isEmpty || shop.customersOwingOnly {
                    NothingMatched(shop: shop, mark: .clients)
                } else {
                    // The way in, on the screen that is empty — not only in
                    // File ▸ New Customer, which a shop looking here does not see.
                    EmptyHere(title: shop.words.callIt("mac.no_customers"),
                              message: shop.words.callIt("mac.no_customers_hint"), mark: .clients) {
                        Button(shop.words.callIt("mac.add_customer")) {
                            shop.editingCustomer = Shop.newCustomer()
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(!shop.canMoveJobs)
                        .help(shop.canMoveJobs ? "" : shop.lockedReason)
                        // Said, not only hovered: a greyed button with no
                        // reason reads as the app being broken.
                        WhyLockedNote(shop: shop)
                    }
                }
            }
        }
        .background(Khayt.ground)
        // Two or more chosen: what applies to all of them (Figma page 33, C).
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if shop.customerSelections.count > 1 {
                CustomersBulkBar(shop: shop, ids: rows.map(\.id).filter { shop.customerSelections.contains($0) })
            }
        }
    }
}

/// A customer's own data: "Export this customer's data…" and "Erase
/// Customer…" (`Shop+Privacy.swift`). Only for someone written down — a name
/// on old jobs has no record to export or erase.
struct CustomerPrivacyItems: View {
    let shop: Shop
    let person: Customer
    /// In a context menu, set off from Delete by a divider.
    var inMenu = true

    var body: some View {
        if person.record != nil {
            if inMenu { Divider() }
            Button(shop.words.callIt("priv.export_data") + "\u{2026}") {
                Task { await shop.exportCustomerData(person) }
            }
            .disabled(shop.source.build == nil || !shop.lockAllows("clients", "edit"))
            Button(shop.words.callIt("mac.erase_customer"), role: .destructive) {
                Task { await shop.askToEraseCustomer(person) }
            }
            .disabled(!shop.canMoveJobs || !shop.lockAllows("clients", "delete"))
        }
    }
}

/// "Delete…" for the chosen customers, greyed with the reason when none of
/// them may go — "Has 3 jobs" (`Shop.customerDeleteRefusal`).
struct CustomerDeleteItems: View {
    let shop: Shop
    let ids: [Customer.ID]

    var body: some View {
        let people = shop.shownCustomers.filter { ids.contains($0.id) }
        let refusals = people.compactMap { shop.customerDeleteRefusal($0) }
        let free = people.count - refusals.count
        if !people.isEmpty {
            Button(shop.words.callIt("common.delete") + "\u{2026}", role: .destructive) {
                shop.askToDeleteCustomers(ids)
            }
            .disabled(!shop.mayDeleteCustomers || free == 0)
            if free == 0, let why = refusals.first { Text(why) }
        }
    }
}

extension Customer {
    /// `Table` sorts on a comparable value, and `Date?` is not one. Absent dates
    /// sort oldest rather than crashing the column.
    var lastJobSort: Date { lastJob ?? .distantPast }
}

/// One customer: what they owe, and every job you have done for them.
struct CustomerInspector: View {
    let shop: Shop

    /// The line being written in the communications log.
    @State private var newKind = "call"
    @State private var newNote = ""
    @State private var removingLine: RemovingLine?
    /// Why WhatsApp could not be opened on this customer's number, or nil.
    @State private var whatsAppProblem: (id: String, text: String)?

    /// Where this customer stands in the rewards programme. Held in state
    /// because the sum runs in the engine, which is an actor — a view cannot
    /// ask it a question in the middle of drawing.
    @State private var standing: KhaytEngine.LoyaltyStanding?
    @State private var redeeming = false
    @State private var problem: String?

    var body: some View {
        if let person = shop.selectedCustomer {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(person.name)
                            .font(TypeScale.title(weight: .semibold))
                            .textSelection(.enabled)
                        // One is one. `counting` is the same rule the window's
                        // subtitle uses, so a shop is not told "1 jobs" here
                        // and "1 job" there.
                        Text(shop.words.counting(person.jobCount, "mac.jobs_word"))
                            .font(TypeScale.caption())
                            .foregroundStyle(.secondary)
                        if shop.canMoveJobs {
                            Button(shop.words.callIt(person.record == nil
                                                     ? "mac.write_them_down" : "mac.edit_customer")) {
                                // Someone who exists only as a name on old jobs
                                // gets a real record, pre-filled with the name
                                // those jobs already call them.
                                shop.editingCustomer = person.record
                                    ?? Shop.newCustomer().with(\.nameEn, person.name)
                            }
                            .buttonStyle(.link)
                            .font(TypeScale.body())
                        }
                    }
                    LayerRule()
                    // What the shop actually wrote down. Absent entirely before
                    // this app read the `clients` collection, so a customer's
                    // phone number lived only in the Electron window.
                    //
                    // THREE STATES, NOT TWO. There is the customer nobody has
                    // written down, the one written down with a phone number,
                    // and — the one this got wrong — the one written down as a
                    // name and nothing else. That last is ordinary, and it took
                    // the second branch: an empty CLIENT heading, which reads
                    // as a screen that failed to load (the same rule the
                    // machine card states). Told to take the first branch
                    // instead it would say "Not written down yet" about
                    // somebody who is.
                    if let record = person.record, record.hasContactDetails {
                        DetailSection(shop.words.callIt("mac.customer")) {
                            if !record.phone.isEmpty {
                                // Isolated, so the Arabic window does not reorder its groups.
                                DetailLine(shop.words.callIt("ce.phone"), "\u{2066}" + record.phone + "\u{2069}")
                                // Opens a chat with nothing typed — the number
                                // normalised the way `wa.me` needs it, or the
                                // reason it cannot be, said under the button.
                                Button {
                                    Task { whatsAppProblem = await shop.openWhatsAppChat(with: record).map { (record.id, $0) } }
                                } label: {
                                    Label(shop.words.callIt("mac.whatsapp"), systemImage: "bubble.left")
                                }
                                .buttonStyle(.link)
                                .font(TypeScale.body())
                                if let whatsAppProblem, whatsAppProblem.id == record.id {
                                    Text(whatsAppProblem.text).font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                            if !record.email.isEmpty {
                                DetailLine(shop.words.callIt("ce.email"), record.email)
                            }
                            if !record.vat.isEmpty {
                                DetailLine(shop.words.callIt("ce.vat"), record.vat)
                            }
                            if !record.cr.isEmpty {
                                DetailLine(shop.words.callIt("ce.cr"), record.cr)
                            }
                            if !record.notes.isEmpty {
                                Text(record.notes).font(TypeScale.body()).textSelection(.enabled)
                            }
                        }
                        LayerRule()
                    } else if person.record == nil {
                        Label(shop.words.callIt("mac.no_record"), systemImage: "person.crop.circle.badge.questionmark")
                            .font(TypeScale.caption()).foregroundStyle(.secondary)
                        LayerRule()
                    }
                    // A connector's buttons and fields, on a customer written
                    // down (hidden until connectors ship).
                    if ConnectorsSwitch.isOn(), let record = person.record {
                        ConnectorSection(shop: shop, attach: "customer", recordId: record.id)
                    }
                    DetailSection(shop.words.callIt("mac.money")) {
                        DetailLine(shop.words.callIt("mac.billed"), Money.text(person.billed, shop.currency))
                        DetailLine(shop.words.callIt("mac.paid"), Money.text(person.paid, shop.currency), dim: true)
                        DetailLine(shop.words.callIt("flow.owed"), Money.text(person.owed, shop.currency),
                                   strong: !person.isSettled, warn: person.overdueCount > 0)
                        if person.overdueCount > 0 {
                            DetailLine(shop.words.callIt("mac.past_due"), "\(person.overdueCount)", warn: true)
                        }
                        if person.creditLimit > 0 {
                            DetailLine(shop.words.callIt("ce.credit_limit"), Money.text(person.creditLimit, shop.currency),
                                       dim: !person.isOverLimit, warn: person.isOverLimit)
                            if person.isOverLimit {
                                Label(shop.words.callIt("cl.over_limit"), systemImage: "creditcard.trianglebadge.exclamationmark")
                                    .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                            }
                        }
                        // Their terms, and what is past them. Shown only for
                        // a customer on terms: for due on receipt, everything
                        // owed is overdue from the next day and the line would
                        // repeat Owed.
                        if person.paymentTermsDays > 0 {
                            DetailLine(shop.words.callIt("mac.payment_terms"),
                                       shop.words.counting(person.paymentTermsDays, "mac.terms_net"),
                                       dim: true)
                            let late = person.overdueOwed(today: Calendar.book.dayString(Date()))
                            if late >= 0.005 {
                                DetailLine(shop.words.callIt("mac.terms_overdue"),
                                           Money.text(late, shop.currency), warn: true)
                            }
                        }
                    }
                    if shop.loyaltyOn, standing != nil {
                        LayerRule()
                        loyaltySection(person)
                    }
                    LayerRule()
                    // What follows this customer into every job, and what has
                    // been said to them. Only for someone written down: a
                    // name on old jobs has no record to hold any of it.
                    if let record = person.record {
                        if !record.priceList.isEmpty {
                            DetailSection(shop.words.callIt("ce.price_list")) {
                                ForEach(record.priceList) { agreed in
                                    DetailLine(agreed.product, Money.text(agreed.price, shop.currency))
                                    if !agreed.note.isEmpty {
                                        Text(agreed.note).font(TypeScale.caption()).foregroundStyle(.secondary)
                                    }
                                }
                            }
                            LayerRule()
                        }
                        if let schedule = record.standingOrder {
                            DetailSection(shop.words.callIt("mac.standing_order")) {
                                DetailLine(shop.words.callIt("rec.interval"),
                                           shop.words.callIt("rec.interval.\(schedule.interval)",
                                                             fallback: schedule.interval))
                                if let next = schedule.nextDue {
                                    DetailLine(shop.words.callIt("rec.next_due"), next, dim: schedule.paused)
                                }
                                if schedule.paused {
                                    Text(shop.words.callIt("rec.paused"))
                                        .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                                }
                            }
                            LayerRule()
                        }
                        // The log, when there is one — or when a line can be
                        // added. An empty heading over "nothing yet" on a book
                        // that cannot be written is a section that says
                        // nothing, twice.
                        if !record.commLog.isEmpty || shop.canMoveJobs {
                            communications(record)
                            LayerRule()
                        }
                    }
                    DetailSection(shop.words.callIt("mac.jobs_count")) {
                        ForEach(person.orders.sorted { ($0.day ?? .distantPast) > ($1.day ?? .distantPast) }) { job in
                            HStack(alignment: .firstTextBaseline) {
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(job.project).lineLimit(1)
                                    HStack(spacing: 4) {
                                        if let stage = Stage.of(job) {
                                            Text(shop.words.callIt(stage.key))
                                        }
                                        Text("·")
                                        Text(job.reference)
                                    }
                                    .font(TypeScale.caption())
                                    .foregroundStyle(Khayt.faint)
                                }
                                Spacer(minLength: 8)
                                Text(job.needsPrice ? shop.words.callIt("job.price_tbd") : job.price > 0
                                     ? Money.figure(job.isSettled ? job.price : job.owedInOwnCurrency,
                                                    currency: job.currency, shop: shop.currency)
                                     : "—")
                                    .font(TypeScale.body())
                                    .monospacedDigit()
                                    .foregroundStyle(job.price <= 0
                                                     ? AnyShapeStyle(.quaternary)
                                                     : (job.isSettled ? AnyShapeStyle(Khayt.faint)
                                                                      : AnyShapeStyle(.primary)))
                            }
                            .padding(.vertical, 2)
                        }
                    }
                    if person.record != nil {
                        LayerRule()
                        // Their account, on paper: every job, paid and owed.
                        DetailSection(shop.words.callIt("mac.customer_papers")) {
                            CustomerPaperItems(shop: shop, person: person)
                                .buttonStyle(.link)
                                .font(TypeScale.body())
                        }
                        LayerRule()
                        DetailSection(shop.words.callIt("priv.section")) {
                            CustomerPrivacyItems(shop: shop, person: person, inMenu: false)
                                .buttonStyle(.link)
                                .font(TypeScale.body())
                        }
                    }
                }
                .padding(16)
            }
            // Asked again whenever the selection moves, and after a
            // redemption: a balance that still reads as it did before the
            // points were spent is the one thing a customer will notice.
            .task(id: person.id) {
                problem = nil
                standing = await shop.loyalty(of: person.id)
            }
        } else {
            EmptyHere(title: shop.words.callIt("mac.no_customer"), message: shop.words.callIt("mac.no_customer_hint"), mark: .clients)
        }
    }

    /// WHAT THEY HAVE EARNED.
    ///
    /// Drawn only when the shop runs a programme at all — a points line on a
    /// customer who earns none is a screen inventing something the shop never
    /// agreed to. Every figure is `lib/loyalty.js`'s; this app adds none of
    /// them.
    ///
    /// Pulled out of the inspector's body rather than written inline: that
    /// body is long enough that adding a branch to it made the Swift compiler
    /// give up type-checking it outright.
    @ViewBuilder
    private func loyaltySection(_ person: Customer) -> some View {
        // NOT `if let standing` — the shorthand binding of a @State property
        // inside a ViewBuilder crashes the Swift 6.4 compiler outright
        // (an assertion in TypeCheckDecl, no diagnostic, no line). Bound to a
        // name of its own it compiles.
        if let held = standing {
            DetailSection(shop.words.callIt("loyalty.points")) {
                // What is LEFT is the figure a customer asks about; what they
                // have spent only explains why it is not what they earned.
                DetailLine(shop.words.callIt("loyalty.points"),
                           "\(held.available)", strong: held.available > 0)
                if held.redeemed > 0 {
                    DetailLine(shop.words.callIt("inst.paid"),
                               "\(held.redeemed)", dim: true)
                }
                if let tier = held.tier, !tier.isEmpty {
                    DetailLine(shop.words.callIt("set.loyalty"), tier, dim: true)
                }
                if shop.canMoveJobs {
                    Button(shop.words.callIt("loyalty.redeem_btn")) {
                        Task {
                            redeeming = true
                            problem = await shop.redeemPoints(person.id)
                            standing = await shop.loyalty(of: person.id)
                            redeeming = false
                        }
                    }
                    .buttonStyle(.link)
                    .font(TypeScale.body())
                    // Nothing to redeem is said by the button being unavailable,
                    // not by a message after it was pressed.
                    .disabled(held.available <= 0 || redeeming)
                }
                if let said = problem {
                    Text(said).font(TypeScale.caption()).foregroundStyle(.secondary)
                }
            }
        }
    }

    /// Calls, messages and meetings — newest first, and a line to add one.
    ///
    /// Written the moment it is added, not on a Save button: a note about a
    /// call is a fact when the call ends, and the other app writes it to the
    /// record straight away for the same reason. Two shapes are read (see
    /// `CommEntry`); one is written.
    @ViewBuilder
    private func communications(_ record: Client) -> some View {
        DetailSection(shop.words.callIt("ce.comm_log"), count: record.commLog.isEmpty ? nil : record.commLog.count) {
            if record.commLog.isEmpty {
                Text(shop.words.callIt("ce.comm_empty"))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
            }
            // Positions, not ids: a quick note has no id of its own, and two
            // written in one second would share the stand-in.
            let lines = record.commLog.sorted { $0.at > $1.at }
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    VStack(alignment: .leading, spacing: 1) {
                        HStack(spacing: 6) {
                            Text(shop.words.callIt(line.wordKey)).font(TypeScale.body(weight: .medium))
                            Text(line.day).font(TypeScale.caption()).foregroundStyle(Khayt.faint).monospacedDigit()
                            if let delivery = line.deliveryKey {
                                Text(shop.words.callIt(delivery)
                                     + (line.deliveryProblem.map { ": " + $0 } ?? ""))
                                    .font(TypeScale.caption())
                                    .foregroundStyle(delivery == "mac.wa_status_failed"
                                                     ? AnyShapeStyle(Khayt.attention) : AnyShapeStyle(.secondary))
                            }
                        }
                        Text(line.note).font(TypeScale.body()).textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 8)
                    if shop.canMoveJobs {
                        Button {
                            removingLine = RemovingLine(line: line, client: record.id)
                        } label: { Image(systemName: "minus.circle") }
                            .buttonStyle(.plain)
                            .help(shop.words.callIt("common.delete"))
                            .accessibilityLabel(shop.words.callIt("common.delete"))
                    }
                }
                .padding(.vertical, 2)
            }
            if shop.canMoveJobs {
                HStack(spacing: 6) {
                    Picker("", selection: $newKind) {
                        ForEach(CommEntry.kinds, id: \.self) { kind in
                            Text(shop.words.callIt(CommEntry.wordKey(for: kind))).tag(kind)
                        }
                    }
                    .labelsHidden().frame(width: 110)
                    TextField(shop.words.callIt("ce.comm_note_ph"), text: $newNote)
                        .textFieldStyle(.roundedBorder)
                        .onSubmit { addNote(to: record) }
                    Button(shop.words.callIt("common.add")) { addNote(to: record) }
                        .disabled(newNote.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        // A small minus beside every line of the log, no undo behind it: one
        // stray click lost what a customer was told. Named before it goes.
        .askFirst($removingLine,
                  title: { shop.words.callIt("mac.delete_product_q",
                                             ["name": .string(shop.words.callIt($0.line.wordKey)
                                                              + " · " + $0.line.day)]) },
                  message: { $0.line.note + "\n\n" + shop.words.callIt("mac.no_undo") },
                  confirm: shop.words.callIt("common.delete"),
                  cancel: shop.words.callIt("common.cancel")) { chosen in
            Task { await shop.removeCommunication(chosen.line, from: chosen.client) }
        }
    }

    /// One line of the log, chosen for removal and waiting on the answer.
    private struct RemovingLine { let line: CommEntry; let client: String }

    private func addNote(to record: Client) {
        let note = newNote.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !note.isEmpty else { return }
        let line = CommEntry(id: Shop.uid("CMM"), kind: newKind, note: note, at: Date())
        newNote = ""
        Task { await shop.addCommunication(line, to: record.id) }
    }
}
