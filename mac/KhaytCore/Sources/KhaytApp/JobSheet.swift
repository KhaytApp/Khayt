import SwiftUI
import KhaytCore

/// The job sheet, Edit mode (S1 B3b, Figma Qqxg4imtKVgC3TfNGcRGOk 90:768,
/// "Create and edit · one sheet").
///
/// One sheet for a job: who it is for and when it is due, what is in it, and
/// what it costs — **Job · Parts · Price**, with the total pinned beside
/// Save. It replaces Edit Job (three fields) as what "Edit Job" opens;
/// courier, addresses and the rest stay in Order details… for now, one link
/// away (Turki, Q6).
///
/// ONE SAVE. Everything the shop changed goes through the shared rule in a
/// single write (`Shop.saveJob` → `lib/order-edit.js applyJobEdit`): one
/// undo, and a refusal anywhere leaves the job as it was.
///
/// WHAT IS ON SCREEN IS WHAT SAVE DOES. The pinned total, and the line that
/// says why a save would be refused, are the rule's own answer to the
/// sheet's current contents (`Shop.previewJobSave`), asked again whenever
/// they change — not a second sum kept in Swift.
struct JobSheet: View {
    static let width: CGFloat = 580

    let shop: Shop
    let subject: Shop.PendingHold

    /// One part as the sheet edits it.
    struct PartDraft: Identifiable, Equatable {
        let id: String
        /// The stored part this is; nil for one added here.
        var storedId: String?
        /// Its place among the job's parts as it opened: how a part the book
        /// holds with no id is found again (`Shop.rawPart(_:partId:at:)`).
        var storedIndex: Int?
        var name = ""
        var grams = ""
        var hours = ""
        var qty = 1
        var spoolId: String?
        /// As it opened, for "only what changed" (`EditPartSheet.Opened`).
        var opened: EditPartSheet.Opened?
        /// Already with the customer: fixed.
        var delivered = false

        var fields: EditPartSheet.Opened {
            EditPartSheet.Opened(name: name, grams: grams, hours: hours, qty: qty, spoolId: spoolId)
        }
        /// A figure the cost is made from moved, or the part is new.
        var costMoved: Bool {
            guard let opened else { return true }
            return opened.grams != grams || opened.hours != hours || opened.qty != qty || opened.spoolId != spoolId
        }
    }

    /// Everything but the parts, as one value: what opened, and what is typed.
    struct Form: Equatable {
        var name = ""
        var customerId = ""
        var hasDueDate = false
        var dueDate = Date()
        var priority = "normal"
        var notes = ""
        var nonBusiness = false
        /// The printer a PRINTING job is on (page 29, frame 5). "" is "not known".
        var printingOn = ""
        var discount = ""
        /// A typed total. Empty is "leave the price to the arithmetic".
        var price = ""
        /// The markup, as `marginOf` read it when the sheet opened, or as
        /// typed since. Empty where it cannot be said (a typed price).
        var markup = ""
    }

    @State private var form = Form()
    @State private var opened = Form()
    @State private var parts: [PartDraft] = []
    @State private var openedParts: [PartDraft] = []
    /// The same parts as the book held them, for "changed on another device" (`ListClash`).
    @State private var openedRawParts: JSONValue?
    @State private var started = false
    @State private var saving = false
    @State private var lock: KhaytEngine.PartsLock?
    @State private var customerLock: String?
    /// nil = not read yet; .some(nil) = cannot be said (a typed price).
    @State private var margin: Double??
    /// "Kept as typed at …; the parts now come to …" for a typed price.
    @State private var keptHint: String?
    /// Moves when the price moves under the sheet (a Recalculate saved), so
    /// the hint is read again rather than left describing the old price.
    @State private var hintRevision = 0
    /// The rule's answer to the sheet as it stands.
    @State private var newTotal: String?
    @State private var refusal: String?
    @State private var askingPrice = false
    /// A new markup on a price the customer has seen: asked before it moves.
    @State private var askingMarkup = false
    /// "Recalculate from parts" open (Figma Mac file p.19).
    @State private var recalculating = false

    private var job: Order? { shop.orders.first { $0.id == subject.id } }
    /// The machines a print can be on: in service, as the poller watches them.
    private var printers: [Machine] { shop.machines.filter(\.inService) }

    /// Under "Printing on": what choosing it does, or why it matters.
    @ViewBuilder private var printingOnLine: some View {
        if let m = printers.first(where: { $0.id == form.printingOn }) {
            Text(shop.words.callIt("mac.printing_on_kept", ["machine": .string(m.name)]))
                .font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            Label(shop.words.callIt("mac.printing_on_unknown"), systemImage: "exclamationmark.triangle")
                .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    /// The printer to write, or nil when it was not changed (or not chosen).
    static func printer(was: String, chosen: String, printing: Bool) -> String? {
        guard printing, !chosen.isEmpty, chosen != was else { return nil }
        return chosen
    }
    private var currency: String { (job?.currency.isEmpty == false ? job?.currency : nil) ?? shop.currency }
    private var partsChanged: Bool { parts != openedParts }
    private var partsLocked: Bool { lock?.edit == false }
    private var nameOnly: Bool { lock?.nameOnly == true }
    /// Sent to ZATCA, voided, credited or cancelled: the price stays.
    private var priceLocked: Bool { Shop.priceShut(lock) }
    private var changed: Bool { form != opened || partsChanged }

    var body: some View {
        SheetFrame(width: Self.width) {
            VStack(alignment: .leading, spacing: 2) {
                Text(shop.words.callIt("mac.edit_job")).font(TypeScale.title())
                Text([job?.reference, subject.project].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(TypeScale.body()).foregroundStyle(.secondary).lineLimit(1)
            }
            section("mac.job") { jobFields }
            section("mac.parts") { partRows }
            section("mac.price") { priceFields }
        } footer: {
            footer
        }
        .onAppear(perform: open)
        .task(id: Signature(form: form, parts: parts)) { await preview() }
        .shopSheet(isPresented: $recalculating) {
            RecalculateSheet(shop: shop, jobId: subject.id, currency: currency) { saved in
                recalculating = false
                // Saved: the price, markup and lines moved on disk. Read the
                // job again so this sheet does not save the old price back.
                if saved { started = false; open(); hintRevision += 1 }
            }
        }
        .confirmationDialog(shop.words.callIt("mac.parts_price_q"), isPresented: $askingPrice) {
            Button(shop.words.callIt("mac.parts_keep_price")) { commit(keepPrice: true) }
            Button(shop.words.callIt("mac.parts_use_new_price")) { commit(keepPrice: false) }
            Button(shop.words.callIt("common.cancel"), role: .cancel) {}
        }
        .confirmationDialog(shop.words.callIt("mac.js_markup_q"), isPresented: $askingMarkup) {
            Button(shop.words.callIt("mac.js_markup_change")) { commit(keepPrice: false, priceSeenOk: true) }
            Button(shop.words.callIt("common.cancel"), role: .cancel) {}
        }
    }

    /// The markup field is offered where the rule would take one: a price
    /// made from cost (not typed), on a job whose parts may still change.
    private var markupEditable: Bool {
        if case .some(.some) = margin { return !partsLocked && !nameOnly && shop.canMoveJobs }
        return false
    }
    private var markupChanged: Bool { form.markup != opened.markup }

    private struct Signature: Equatable { let form: Form; let parts: [PartDraft] }

    // MARK: - Job

    private var jobFields: some View {
        Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 9) {
            GridRow {
                label("common.name")
                TextField(shop.words.callIt("mac.what_is_it"), text: $form.name)
                    .textFieldStyle(.roundedBorder)
            }
            GridRow {
                label("mac.customer")
                VStack(alignment: .leading, spacing: 2) {
                    let shut = OrderDetailsSheet.customerShut(lock: customerLock, openedWith: opened.customerId)
                    Picker("", selection: $form.customerId) {
                        Text(shop.words.callIt("mac.job_customer_none")).tag("")
                        ForEach(OrderDetailsSheet.customerChoices(shop.clients, current: form.customerId), id: \.id) { c in
                            Text(c.name).tag(c.id)
                        }
                    }
                    .labelsHidden()
                    .disabled(shut)
                    if shut, let customerLock {
                        Text(Shop.customerLockWords(shop.words)[customerLock] ?? "")
                            .font(TypeScale.caption()).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            GridRow {
                label("doc.due")
                Toggle(isOn: $form.hasDueDate) {
                    if form.hasDueDate {
                        DatePicker("", selection: $form.dueDate, displayedComponents: .date).labelsHidden()
                    } else {
                        Text(shop.words.callIt("mac.no_due_date")).foregroundStyle(.secondary)
                    }
                }
                .toggleStyle(.checkbox)
            }
            GridRow {
                label("waiting.priority_label")
                Picker("", selection: $form.priority) {
                    ForEach(Shop.priorityLevels, id: \.self) { level in
                        Text(shop.words.callIt(EditJobSheet.wordFor(level))).tag(level)
                    }
                }
                .labelsHidden()
                .pickerStyle(.segmented)
                .fixedSize()
            }
            GridRow {
                label("common.notes")
                TextField("", text: $form.notes, axis: .vertical)
                    .textFieldStyle(.roundedBorder)
                    .lineLimit(1...4)
            }
            // PAGE 29, FRAME 5: a job printing on a printer Khayt did not send
            // it to. Without its printer the finish photo and time-lapse have
            // no job to go to.
            if job?.status == "printing" {
                GridRow {
                    label("mac.printing_on")
                    Picker("", selection: $form.printingOn) {
                        ForEach(printers) { m in Text(verbatim: m.name).tag(m.id) }
                        // What the menu shows until a printer is chosen.
                        if !printers.contains(where: { $0.id == form.printingOn }) {
                            Text(shop.words.callIt("mac.choose_printer")).tag(form.printingOn)
                        }
                    }
                    .labelsHidden().fixedSize()
                }
                GridRow {
                    Color.clear.frame(width: 1, height: 1)
                    printingOnLine
                }
            }
            GridRow {
                Color.clear.frame(width: 1, height: 1)
                Toggle(shop.words.callIt("oe.non_business"), isOn: $form.nonBusiness)
                    .toggleStyle(.checkbox)
                    .help(shop.words.callIt("oe.non_business_hint"))
            }
        }
    }

    // MARK: - Parts

    @ViewBuilder private var partRows: some View {
        // What the rule allows, said before the shop tries.
        if let why = lock?.code.flatMap({ Shop.partsRefusalWords(shop.words)[$0] }) {
            Label(why, systemImage: "lock")
                .font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        // A GRID, with a header row: two bare numbers in a row say nothing
        // about which is grams and which is hours (Dev Hub, on the first
        // capture). The header names each column once, as the Figma frame's
        // add row does, and every field carries the same word for VoiceOver.
        Grid(alignment: .leading, horizontalSpacing: 6, verticalSpacing: 6) {
            GridRow {
                header("pe.part")
                header("mac.filament")
                header("mac.grams")
                header("mac.hours")
                header("doc.qty")
                Color.clear.frame(width: 1, height: 1)
            }
            ForEach($parts.byID) { $part in
                let fixed = partsLocked || part.delivered
                GridRow {
                    TextField(shop.words.callIt("mac.a_part"), text: $part.name)
                        .textFieldStyle(.roundedBorder)
                        .disabled(partsLocked)
                        .accessibilityLabel(shop.words.callIt("mac.a_part"))
                    Picker("", selection: $part.spoolId) {
                        Text(shop.words.callIt("mac.filament")).tag(String?.none)
                        ForEach(shop.spools) { spool in
                            Text(spool.label(shop.words, unit: shop.unit(of: spool))).tag(String?.some(spool.id))
                        }
                    }
                    .labelsHidden().frame(width: 130)
                    .disabled(fixed || nameOnly)
                    .accessibilityLabel(shop.words.callIt("mac.filament"))
                    TextField("0", text: $part.grams)
                        .textFieldStyle(.roundedBorder).frame(width: 66).monospacedDigit()
                        .disabled(fixed || nameOnly)
                        .accessibilityLabel(shop.words.callIt("mac.grams"))
                    TextField("0", text: $part.hours)
                        .textFieldStyle(.roundedBorder).frame(width: 58).monospacedDigit()
                        .disabled(fixed || nameOnly)
                        .accessibilityLabel(shop.words.callIt("mac.hours"))
                    Stepper("×\(part.qty)", value: $part.qty, in: 1...999)
                        .monospacedDigit().fixedSize()
                        .disabled(fixed || nameOnly)
                        .accessibilityLabel(shop.words.callIt("doc.qty"))
                    if part.delivered {
                        Image(systemName: "shippingbox.fill").foregroundStyle(Role.ok)
                            .help(shop.words.callIt("mac.parts_delivered_fixed"))
                            .accessibilityLabel(shop.words.callIt("mac.parts_delivered_fixed"))
                    } else {
                        Button {
                            parts.removeAll { $0.id == part.id }
                        } label: {
                            Image(systemName: "minus.circle")
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(.secondary)
                        .help(shop.words.callIt("mac.parts_remove"))
                        .accessibilityLabel(shop.words.callIt("mac.parts_remove"))
                        // The rule refuses the last part and a finished job's.
                        .disabled(lock?.addRemove != true || parts.count <= 1)
                    }
                }
            }
        }
        if lock?.addRemove == true {
            Button {
                parts.append(PartDraft(id: "new-" + UUID().uuidString, spoolId: parts.last?.spoolId))
            } label: {
                Label(shop.words.callIt("mac.add_part"), systemImage: "plus")
            }
            .buttonStyle(.link)
        }
    }

    // MARK: - Price

    private var priceFields: some View {
        Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 9) {
            GridRow {
                // MARKUP, and called that. The price is cost × (1 + this %)
                // (`lib/pricing.js quoteTotal`), so the figure `marginOf`
                // reads back is a markup on cost — 229% on a 142 part sold
                // at 469 — and a margin (profit as a share of the PRICE)
                // would be 70% for the same job. The Catalogue and the
                // product sheet already say Markup for it (Dev Hub, Nov 14).
                label("mac.markup")
                // Read off the job by the shared rule. Where it cannot be
                // said (a typed price), it says so rather than guessing.
                switch margin {
                case .some(.some):
                    // EDITABLE (Dev Hub, Nov 15): the price is worked again
                    // from cost by the shared rule (`applyMarkup`), with the
                    // discount, rush, shipping and rounding as they were.
                    HStack(spacing: 4) {
                        TextField("0", text: $form.markup)
                            .textFieldStyle(.roundedBorder).frame(width: 64).monospacedDigit()
                            .disabled(!markupEditable)
                            .accessibilityLabel(shop.words.callIt("mac.markup"))
                        Text(verbatim: "%").foregroundStyle(.secondary)
                    }
                case .some(.none):
                    VStack(alignment: .leading, spacing: 2) {
                        Text(shop.words.callIt("mac.js_margin_typed")).foregroundStyle(.secondary)
                        // What the parts would come to now (Figma 174:223),
                        // by the same rule Recalculate uses; nothing saved.
                        if let keptHint {
                            Text(keptHint).font(TypeScale.caption()).foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .task(id: "\(subject.id)#\(hintRevision)") { await readKeptHint() }
                case .none:
                    Text(verbatim: " ")
                }
            }
            GridRow {
                label("oe.discount_pct")
                HStack(spacing: 4) {
                    TextField("0", text: $form.discount)
                        .textFieldStyle(.roundedBorder).frame(width: 64).monospacedDigit()
                        .disabled(priceLocked)
                    Text(verbatim: "%").foregroundStyle(.secondary)
                }
            }
            GridRow {
                label("pe.price_override")
                TextField(shop.words.callIt("pe.price_override_ph"), text: $form.price)
                    .textFieldStyle(.roundedBorder).frame(width: 110).monospacedDigit()
                    .disabled(priceLocked)
            }
            GridRow {
                Color.clear.frame(width: 1, height: 1)
                // Back to the arithmetic: a typed or kept price had no way
                // back (Turki, Nov 19). The shared rule's locks decide; a
                // frozen job says why in the sheet.
                Button(shop.words.callIt("mac.rc_link")) { recalculating = true }
                    .buttonStyle(.link)
                    .disabled(changed || parts.isEmpty || priceLocked)
                    .help(changed ? shop.words.callIt("common.save") : "")
            }
            GridRow {
                Color.clear.frame(width: 1, height: 1)
                // Shipping, extra charges, courier, addresses, tags: the
                // order editor, one link away (Turki, Q6).
                Button(shop.words.callIt("mac.js_more")) {
                    let details = subject
                    shop.clearQuestion()
                    shop.pendingDetails = details
                }
                .buttonStyle(.link)
                .disabled(changed)
                .help(changed ? shop.words.callIt("common.save") : "")
            }
        }
    }

    /// The parts whose cost is labour alone, as the sheet stands: a weight or a time typed
    /// here takes its part off the list.
    private var labourOnly: [String] {
        guard var order = Shop.asObject(shop.orderRow(subject.id) ?? .null) else { return [] }
        order["parts"] = .array(parts.map { p in
            var row = p.storedId.flatMap { shop.rawPart(subject.id, partId: $0, at: p.storedIndex) } ?? [:]
            row["name"] = .string(p.name)
            row["printWeight"] = .number(TypedNumber.parse(p.grams) ?? 0)
            row["printTime"] = .number(TypedNumber.parse(p.hours) ?? 0)
            return .object(row)
        })
        return PartFigures.labourOnlyParts(.object(order))
    }

    // MARK: - Footer: the total, pinned

    private var footer: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let refusal {
                Label(refusal, systemImage: "exclamationmark.circle")
                    .font(TypeScale.caption()).foregroundStyle(Khayt.late)
                    .fixedSize(horizontal: false, vertical: true)
            } else if let why = shop.priceNotSet(subject.id) {
                // First: nothing can be sent for this job until a price is typed.
                Label(why, systemImage: "exclamationmark.circle")
                    .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            } else if !labourOnly.isEmpty {
                Label(shop.words.callIt("js.labour_only", ["parts": .string(labourOnly.joined(separator: ", "))]),
                      systemImage: "exclamationmark.circle")
                    .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(shop.words.callIt(newTotal != nil ? "mac.js_new_total" : "common.total"))
                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                    // No price set yet: never "0.00" beside the line that says so.
                    Text(newTotal ?? (job?.needsPrice == true ? shop.words.callIt("job.price_tbd")
                                      : Money.text(job?.figures?.due ?? job?.price ?? 0, currency)))
                        .font(TypeScale.title(weight: .semibold)).monospacedDigit()
                }
                Spacer()
                SaveProblem(text: shop.moveProblem)
                Button(shop.words.callIt("common.cancel")) { shop.clearQuestion() }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("common.save")) {
                    // The customer has seen this price, and what the parts
                    // cost moved: ask before it does.
                    // A new markup moves the price by definition: asked once
                    // the customer has seen it. Otherwise, parts whose cost
                    // moved ask whether to keep the price.
                    if lock?.askPrice == true, markupChanged { askingMarkup = true }
                    else if lock?.askPrice == true, partsCostMoved { askingPrice = true }
                    else { commit(keepPrice: false) }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(saving || !changed || refusal != nil || !shop.canMoveJobs)
            }
        }
    }

    private var partsCostMoved: Bool {
        guard partsChanged else { return false }
        if parts.count != openedParts.count { return true }
        return parts.contains { $0.costMoved }
    }

    // MARK: - Pieces

    private func section<Content: View>(_ key: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(shop.words.callIt(key)).sectionCaps(shop.words)
            content()
        }
    }

    /// A parts column's name, over the fields it names.
    private func header(_ key: String) -> some View {
        Text(shop.words.callIt(key))
            .font(TypeScale.caption()).foregroundStyle(.secondary)
            .lineLimit(1)
    }

    private func label(_ key: String) -> some View {
        Text(shop.words.callIt(key)).foregroundStyle(.secondary).fixedSize()
            .gridColumnAlignment(.trailing)
    }

    private func readKeptHint() async {
        guard case .ready(_, let was, let now, let used, _)? = await shop.previewReprice(subject.id, marginPct: nil),
              let used else { keptHint = nil; return }
        keptHint = shop.words.callIt("mac.rc_kept_hint", [
            "kept": .string(Money.text(was, currency)), "price": .string(Money.text(now, currency)),
            "pct": .string(Money.fieldValue(used))])
    }

    // MARK: - Opening, previewing, saving

    private func open() {
        guard !started else { return }
        started = true
        let fields = shop.orderFields(subject.id)
        let due = Order.day(job?.dueDate)
        var was = Form()
        was.name = job?.project ?? subject.project
        was.customerId = Shop.plainString(fields["clientId"]) ?? ""
        was.hasDueDate = due != nil
        if let due { was.dueDate = due }
        was.priority = shop.priorityOf(job)
        was.notes = Shop.plainString(fields["notes"]) ?? ""
        was.nonBusiness = job?.nonBusiness == true
        was.printingOn = job?.machineId ?? ""
        was.discount = Self.percent(Shop.plainNumber(fields["discountPct"]) ?? 0)
        form = was
        opened = was
        let drafts: [PartDraft] = (job?.parts ?? []).enumerated().map { index, part in
            let o = EditPartSheet.opening(part, raw: shop.rawPart(subject.id, partId: part.id, at: index),
                                          spools: shop.spools)
            return PartDraft(id: part.id, storedId: part.id, storedIndex: index,
                             name: o.name, grams: o.grams, hours: o.hours,
                             qty: o.qty, spoolId: o.spoolId, opened: o, delivered: part.delivered)
        }
        parts = drafts
        openedParts = drafts
        openedRawParts = fields["parts"] ?? .array([])
        Task {
            lock = await shop.partsLock(subject.id)
            customerLock = await shop.customerLock(subject.id)
            if let engine = shop.engine, let row = shop.orderRow(subject.id) {
                let read = try? await engine.marginOf(row)
                margin = .some(read)
                // The field opens on what the job was priced at. Set on both
                // sides, so reading it is not a change.
                if let read {
                    let shown = Self.percent(read)
                    let text = shown.isEmpty ? "0" : shown
                    if form.markup == opened.markup { form.markup = text }
                    opened.markup = text
                }
            }
        }
    }

    /// A stored discount as the box shows it: "10", "12.5", and "" for none.
    static func percent(_ value: Double) -> String {
        guard value > 0 else { return "" }
        return JSSemantics.string(value)
    }

    /// What the sheet changed, and nothing else — the fields a save names.
    static func fields(opened: Form, now: Form) -> [String: JSONValue] {
        var typedPrice: Double?
        let typed = now.price.trimmingCharacters(in: .whitespaces)
        if !typed.isEmpty { typedPrice = TypedNumber.parse(typed) }
        var out = EditJobSheet.fields(
            opened: .init(hasDueDate: opened.hasDueDate, dueDate: opened.hasDueDate ? opened.dueDate : nil,
                          priority: opened.priority),
            hasDueDate: now.hasDueDate, dueDate: now.dueDate, priority: now.priority, price: typedPrice)
        if let renamed = EditJobSheet.renamed(from: opened.name, to: now.name) { out["project"] = .string(renamed) }
        let notes = now.notes.trimmingCharacters(in: .whitespacesAndNewlines)
        if notes != opened.notes.trimmingCharacters(in: .whitespacesAndNewlines) { out["notes"] = .string(notes) }
        let was = TypedNumber.parse(opened.discount) ?? 0
        let pct = min(100, max(0, TypedNumber.parse(now.discount) ?? 0))
        if pct != was { out["discountPct"] = .number(pct) }
        // A markup only when it was changed. An unreadable one is sent as typed
        // so the rule refuses it ('bad_markup') and the sheet says why.
        let typedMarkup = now.markup.trimmingCharacters(in: .whitespaces)
        if typedMarkup != opened.markup.trimmingCharacters(in: .whitespaces), !typedMarkup.isEmpty {
            out["marginPct"] = TypedNumber.parse(typedMarkup).map(JSONValue.number) ?? .string(typedMarkup)
        }
        return out
    }

    private func save(keepPrice: Bool, priceSeenOk: Bool = false) async -> Shop.JobSave {
        var save = Shop.JobSave()
        save.fields = Self.fields(opened: opened, now: form)
        if form.customerId != opened.customerId {
            save.customer = .some(form.customerId.isEmpty ? nil : form.customerId)
        }
        if form.nonBusiness != opened.nonBusiness { save.nonBusiness = form.nonBusiness }
        save.printingOn = Self.printer(was: opened.printingOn, chosen: form.printingOn,
                                       printing: job?.status == "printing")
        if partsChanged {
            let costed = await shop.costedPartsForSave(subject.id, drafts: parts,
                                                       clientId: form.customerId.isEmpty ? nil : form.customerId,
                                                       priceTyped: shop.standsWithoutCosts(subject.id, save.fields))
            save.parts = costed.parts
            save.openedParts = openedRawParts
            save.notCosted = costed.notCosted
            save.notCostedText = costed.why
        }
        save.keepPrice = keepPrice
        save.priceSeenOk = priceSeenOk
        return save
    }

    /// Ask the rule what a save would do, and show it.
    private func preview() async {
        guard started, changed else { newTotal = nil; refusal = nil; return }
        // A breath, so typing a number is one question, not one per key.
        try? await Task.sleep(for: .milliseconds(250))
        if Task.isCancelled { return }
        // As if agreed: the preview shows what the new markup comes to; the
        // question is asked on Save (`askingMarkup`).
        let pending = await save(keepPrice: false, priceSeenOk: true)
        guard !Task.isCancelled, let answer = await shop.previewJobSave(subject.id, pending) else { return }
        switch answer {
        case .success(let after):
            refusal = nil
            let was = job?.price ?? 0
            let price = Shop.plainNumber(Shop.asObject(after)?["price"]) ?? was
            newTotal = abs(price - was) > 0.004 ? Money.text(price, currency) : nil
        case .failure(let refused):
            refusal = refused.sentence
            newTotal = nil
        }
    }

    private func commit(keepPrice: Bool, priceSeenOk: Bool = false) {
        saving = true
        shop.moveProblem = nil
        Task {
            let pending = await save(keepPrice: keepPrice, priceSeenOk: priceSeenOk)
            let wrote = await shop.saveJob(subject.id, pending)
            saving = false
            if wrote, shop.moveProblem == nil { shop.clearQuestion() }
        }
    }
}

extension View {
    /// A group's name over its fields: small capitals in the mono face.
    ///
    /// NOT IN ARABIC. A monospaced face has no joined Arabic forms, so the
    /// system drew each letter standing alone ("ا ل ع م ل" for "العمل") on
    /// the job page, Edit Job and New Job. Found in the beta.37 pre-release
    /// captures. Arabic takes the text face, a little heavier, and has no
    /// capitals to raise.
    @ViewBuilder func sectionCaps(_ words: Words) -> some View {
        if words.isRTL {
            self.font(TypeScale.caption(weight: .semibold)).foregroundStyle(.secondary)
        } else {
            self.textCase(.uppercase).font(TypeScale.caption().monospaced()).foregroundStyle(.secondary)
        }
    }
}
