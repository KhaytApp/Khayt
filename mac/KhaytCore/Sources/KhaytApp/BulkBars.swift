import SwiftUI
import KhaytCore

/// ── THE BULK BARS (Figma page 33, frames A–D) ────────────────────────────
///
/// Under the jobs table and the customers table when two or more rows are
/// chosen: what applies to all of them. The same items are in the
/// right-click menu. Delete is last, set apart, in the destructive style; its
/// confirm (`askToDeleteJobs` / `askToDeleteCustomers`) lists what goes, with
/// Cancel the default, and Edit ▸ Undo takes it back.

/// One item of a bar.
private struct BarButton: View {
    let title: String
    var destructive = false
    let action: () -> Void
    var body: some View {
        Button(title, role: destructive ? .destructive : nil, action: action)
            .buttonStyle(.bordered)
            .controlSize(.small)
            .tint(destructive ? Khayt.late : nil)
    }
}

/// The bar's frame: the count, the items, Delete apart.
private struct BulkBarFrame<Items: View>: View {
    let count: String
    @ViewBuilder let items: () -> Items
    let delete: BarButton
    var body: some View {
        HStack(spacing: 8) {
            Text(count).font(TypeScale.body(weight: .semibold))
            items()
            Spacer(minLength: 16)
            delete
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar)
    }
}

// MARK: - Jobs

struct JobsBulkBar: View {
    @Bindable var shop: Shop
    let ids: [Order.ID]
    @State private var moving: Stage?
    @State private var naming = false
    @State private var messaging = false

    private var w: Words { shop.words }

    var body: some View {
        BulkBarFrame(count: w.callIt("mac.bulk_jobs_selected", ["n": .number(Double(ids.count))])) {
            Menu(w.callIt("mac.bulk_move_to")) {
                ForEach(Shop.bulkMoveStages, id: \.self) { stage in
                    Button(w.callIt(stage.key)) { moving = stage }
                }
            }
            .disabled(!shop.canMoveJobs)
            Menu(w.callIt("mac.bulk_assign_printer")) {
                ForEach(shop.machines) { m in
                    Button(m.name) { Task { await shop.assignPrinter(ids, machineId: m.id) } }
                }
                if !shop.machines.isEmpty { Divider() }
                Button(w.callIt("mac.bulk_no_printer")) { Task { await shop.assignPrinter(ids, machineId: nil) } }
            }
            .disabled(!shop.canMoveJobs)
            Menu(w.callIt("mac.bulk_add_to_kit")) {
                ForEach(shop.kits) { k in
                    Button(k.name) { Task { await shop.fileJobs(ids, inKitNamed: k.name) } }
                }
                if !shop.kits.isEmpty { Divider() }
                Button(w.callIt("mac.new_kit")) { naming = true }
                Button(w.callIt("mac.remove_from_kit")) { Task { await shop.unfileJobs(ids) } }
            }
            .disabled(!shop.canMoveJobs)
            BarButton(title: w.callIt("mac.bulk_save_pdfs")) { Task { await shop.exportInvoices(ids: ids) } }
            BarButton(title: w.callIt("mac.bulk_whatsapp") + "\u{2026}") { messaging = true }
                .disabled(!shop.canMoveJobs || shop.messageTemplates.allSatisfy { !$0.milestone.isEmpty })
        } delete: {
            BarButton(title: w.callIt("mac.bulk_delete") + "\u{2026}", destructive: true) { shop.askToDeleteJobs(ids) }
        }
        .shopSheet(item: $moving) { stage in BulkMoveSheet(shop: shop, ids: ids, stage: stage) }
        .shopSheet(isPresented: $naming) {
            NameAKit(shop: shop, jobs: ids, suggestion: "")
        }
        .shopSheet(isPresented: $messaging) { BulkWhatsAppSheet(shop: shop, ids: ids) }
    }
}

private extension BulkBarFrame {
    init(count: String, @ViewBuilder items: @escaping () -> Items, delete: () -> BarButton) {
        self.count = count
        self.items = items
        self.delete = delete()
    }
}

/// "Move N jobs to <stage>?" — which move, which are skipped and why, asked
/// of the book before anything changes (Figma frame B).
struct BulkMoveSheet: View {
    let shop: Shop
    let ids: [Order.ID]
    let stage: Stage
    @Environment(\.dismiss) private var dismiss
    @State private var plan: Shop.BulkMovePlan?

    private var w: Words { shop.words }
    private func ref(_ id: Order.ID) -> String { shop.orders.first { $0.id == id }?.reference ?? id }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(w.callIt("mac.bulk_move_title", ["n": .number(Double(ids.count)), "stage": .string(w.callIt(stage.key))]))
                .font(TypeScale.title())
            if let plan {
                if !plan.moving.isEmpty {
                    Text(w.callIt("mac.bulk_will_move", ["n": .number(Double(plan.moving.count)),
                                                        "ids": .string(plan.moving.map(ref).joined(separator: ", "))]))
                        .fixedSize(horizontal: false, vertical: true)
                }
                if !plan.skipped.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(plan.skipped, id: \.id) { s in
                            Text(ref(s.id) + " — " + s.why).font(TypeScale.body()).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Khayt.attention.opacity(0.14), in: RoundedRectangle(cornerRadius: 8))
                }
                Text(w.callIt("mac.bulk_move_notes")).font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                ProgressView().controlSize(.small)
            }
            HStack {
                Spacer()
                Button(w.callIt("common.cancel"), role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(w.callIt("mac.bulk_move_n", ["n": .number(Double(plan?.moving.count ?? 0))])) {
                    dismiss()
                    Task { await shop.moveJobs(plan?.moving ?? [], to: stage) }
                }
                .buttonStyle(.borderedProminent)
                .disabled((plan?.moving ?? []).isEmpty)
            }
        }
        .padding(18)
        .frame(width: 460)
        .task { plan = await shop.previewMove(ids, to: stage) }
    }
}

/// One saved message, to each chosen job's customer in turn — the desktop's
/// batch WhatsApp. Each opens WhatsApp for one customer and is logged on them.
struct BulkWhatsAppSheet: View {
    let shop: Shop
    let ids: [Order.ID]
    @Environment(\.dismiss) private var dismiss
    @State private var templateId: String?
    /// The next customer to open, 0-based. A STEPPER (#2966 read, D2): one
    /// press opens ONE chat, which the shop then sends; only that press logs
    /// a message on that customer. Opening them all from one press left every
    /// chat but the last unsent, each logged as sent.
    @State private var step = 0
    @State private var opened = 0
    @State private var working = false
    @State private var problem: String?

    private var w: Words { shop.words }
    private var templates: [MessageTemplate] { shop.messageTemplates.filter { $0.milestone.isEmpty } }
    /// One per CUSTOMER, never per job: two jobs of one customer are one
    /// message. The first chosen job of each stands for them.
    private var recipients: [Order] { Self.oneEachCustomer(shop.orders.filter { ids.contains($0.id) }) }

    /// The jobs, one per customer: by linked customer, else by the name on the
    /// job; a job with neither is its own.
    static func oneEachCustomer(_ jobs: [Order]) -> [Order] {
        var seen = Set<String>()
        return jobs.filter { job in
            let key = job.clientId.map { "id:" + $0 }
                ?? (job.client.isEmpty ? "job:" + job.id : "name:" + job.client.lowercased())
            return seen.insert(key).inserted
        }
    }

    var body: some View {
        let all = recipients
        VStack(alignment: .leading, spacing: 12) {
            Text(w.callIt("mac.bulk_wa_title", ["n": .number(Double(all.count))])).font(TypeScale.title())
            Picker(w.callIt("mac.bulk_wa_template"), selection: $templateId) {
                ForEach(templates, id: \.id) { t in Text(t.name).tag(Optional(t.id)) }
            }
            .disabled(step > 0)
            if step < all.count {
                let job = all[step]
                Text(w.callIt("mac.bulk_wa_next_is", ["name": .string(job.client.isEmpty ? job.project : job.client),
                                                      "ref": .string(job.reference)]))
                    .font(TypeScale.body())
            } else {
                Text(w.callIt("mac.bulk_wa_sent", ["n": .number(Double(opened))])).font(TypeScale.body())
            }
            if let problem {
                Text(problem).font(TypeScale.caption()).foregroundStyle(Khayt.late).fixedSize(horizontal: false, vertical: true)
            }
            Text(w.callIt("mac.bulk_wa_hint")).font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Button(w.callIt("mac.bulk_wa_stop"), role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
                Spacer()
                if step < all.count {
                    Button(w.callIt("mac.bulk_wa_skip")) { step += 1; problem = nil }
                        .disabled(working)
                    Button(w.callIt("mac.bulk_wa_open", ["k": .number(Double(step + 1)), "n": .number(Double(all.count))])) {
                        Task { await open(all[step]) }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(templateId == nil || working)
                }
            }
        }
        .padding(18)
        .frame(width: 440)
        .onAppear { templateId = templates.first?.id }
    }

    /// Open this one customer's chat, with the message filled for their job,
    /// and log it on them — `sendWhatsApp` does both, for this one only.
    private func open(_ job: Order) async {
        guard let t = templates.first(where: { $0.id == templateId }) else { return }
        working = true
        problem = await shop.sendWhatsApp(for: job, text: shop.fillMessage(t, for: job), milestone: nil, lang: nil)
        if problem == nil { opened += 1 }
        step += 1
        working = false
    }
}

// MARK: - Customers

struct CustomersBulkBar: View {
    @Bindable var shop: Shop
    let ids: [Customer.ID]
    @State private var tagging = false
    @State private var tag = ""

    private var w: Words { shop.words }

    var body: some View {
        BulkBarFrame(count: w.callIt("mac.bulk_customers_selected", ["n": .number(Double(ids.count))])) {
            BarButton(title: w.callIt("mac.bulk_add_tag") + "\u{2026}") { tagging = true }
                .disabled(!shop.canMoveJobs)
                .shopPopover(isPresented: $tagging) {
                    HStack {
                        TextField(w.callIt("mac.bulk_tag_prompt"), text: $tag)
                            .frame(width: 200)
                            .onSubmit(apply)
                        Button(w.callIt("mac.bulk_add_tag"), action: apply)
                            .disabled(tag.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                    .padding(12)
                }
            BarButton(title: w.callIt("mac.bulk_export_csv")) { Task { await shop.exportCustomersCsv(ids) } }
        } delete: {
            BarButton(title: w.callIt("mac.bulk_delete") + "\u{2026}", destructive: true) { shop.askToDeleteCustomers(ids) }
        }
    }

    private func apply() {
        let typed = tag
        tagging = false
        tag = ""
        Task { await shop.addCustomerTag(ids, tag: typed) }
    }
}
